import { MARKER, upsertComment, type GitHubClient } from "./action-github";
import { matchesCriticalPath, parseActionInputs } from "./action-inputs";
import { buildImpactReport, summarizeChanges } from "./action-report";

/** Pull-request facts from the event payload that the run logic reads. */
export interface RunEvent {
  repository: string;
  headRepoFullName: string;
  baseSha: string;
  headSha: string;
}

/** Dependencies injected into the action run, so tests need no network. */
export interface RunDeps {
  env: Record<string, string | undefined>;
  event: RunEvent;
  client: GitHubClient;
  runCli: (argv: string[], opts: { cwd: string }) => Promise<{ code: number; stdout: string; stderr: string }>;
  readFile: (path: string) => Promise<string>;
  baseDbExists: boolean;
  baseDbPath: string;
  binaryPath: string;
  setFailed: (message: string) => void;
  writeSummary: (text: string) => void | Promise<void>;
  runUrl?: string;
}

/** Result of one action run: exit code, outputs, and the failure flag. */
export interface ActionResult {
  exitCode: 0 | 1 | 2 | 4;
  outputs: { nodesChanged: string; edgesChanged: string; impactReport: string };
  failed: boolean;
  summary?: string;
}

type DiffReportInput = Parameters<typeof buildImpactReport>[0];
type CliResult = { code: number; stdout: string; stderr: string };

const UNKNOWN_OUTPUTS = { nodesChanged: "unknown", edgesChanged: "unknown", impactReport: "" };
const SHA_PATTERN = /^[0-9a-f]{7,40}$/i;
const FAILURE_DETAIL_MAX = 2000;

function failure(deps: RunDeps, exitCode: 2 | 4, message: string): ActionResult {
  deps.setFailed(message);
  return { exitCode, outputs: { ...UNKNOWN_OUTPUTS }, failed: true };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function escapeControlCharacters(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, (character) =>
    `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

function failureDetail(result: CliResult): string {
  const detail = escapeControlCharacters(result.stderr.trim()) || escapeControlCharacters(result.stdout.trim());
  return detail.slice(0, FAILURE_DETAIL_MAX);
}

function resolveBaseRef(env: Record<string, string | undefined>, eventBaseSha: string): string {
  for (const candidate of [env["INPUT_BASE-REF"], env.GITHUB_BASE_REF, eventBaseSha]) {
    const trimmed = candidate?.trim() ?? "";
    if (trimmed) return trimmed;
  }
  return "";
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

function pathOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const path = (value as Record<string, unknown>)["path"];
  return typeof path === "string" ? path : undefined;
}

function matchedCriticalPaths(report: Record<string, unknown>, globs: string[]): string[] {
  const seen = new Set<string>();
  const matched: string[] = [];
  const consider = (rawPath: string): void => {
    const path = normalizePath(rawPath);
    if (seen.has(path)) return;
    seen.add(path);
    if (matchesCriticalPath(path, globs)) matched.push(path);
  };
  const files = Array.isArray(report["files"]) ? report["files"] : [];
  for (const file of files) {
    const path = pathOf(file);
    if (path !== undefined) consider(path);
  }
  const blastRadius = Array.isArray(report["blastRadius"]) ? report["blastRadius"] : [];
  for (const entry of blastRadius) {
    if (typeof entry !== "object" || entry === null) continue;
    const dependents = (entry as Record<string, unknown>)["dependents"];
    if (!Array.isArray(dependents)) continue;
    for (const dependent of dependents) {
      const path = pathOf(dependent);
      if (path !== undefined) consider(path);
    }
  }
  return matched;
}

/**
 * Run the action over injected dependencies and return its result.
 *
 * The run reads the inputs from the environment, uses the base ref from the
 * input, the `GITHUB_BASE_REF` fallback, or the event base SHA, and requires
 * hex event SHAs. On a cache miss it checks out the base SHA, scans `.` in
 * the working directory, and restores the head SHA. It then diffs the
 * working tree against the base database. A same-repository head upserts
 * the report comment; a fork head writes the notice and the full report to
 * the job summary and posts nothing.
 *
 * @param deps Injected environment, event, client, CLI runner, and callbacks.
 * @returns The exit code, the outputs, and whether the run failed.
 */
export async function runAction(deps: RunDeps): Promise<ActionResult> {
  let inputs: ReturnType<typeof parseActionInputs>;
  try {
    inputs = parseActionInputs(deps.env);
  } catch (error) {
    return failure(deps, 2, errorMessage(error, "Usage: invalid action input."));
  }

  const baseRef = resolveBaseRef(deps.env, deps.event.baseSha);
  if (baseRef === "" || baseRef.startsWith("-")) {
    return failure(deps, 2, `Usage: base-ref is empty or invalid: ${JSON.stringify(baseRef)}.`);
  }
  if (!SHA_PATTERN.test(deps.event.baseSha.trim())) {
    return failure(
      deps,
      2,
      `Usage: base sha is missing or not a 7 to 40 character hex string: ${JSON.stringify(deps.event.baseSha)}.`
    );
  }
  if (!SHA_PATTERN.test(deps.event.headSha.trim())) {
    return failure(
      deps,
      2,
      `Usage: head sha is missing or not a 7 to 40 character hex string: ${JSON.stringify(deps.event.headSha)}.`
    );
  }

  const workingDirectory = inputs.workingDirectory;

  if (!deps.baseDbExists) {
    let baseCheckout: CliResult;
    try {
      baseCheckout = await deps.runCli(["git", "checkout", "--detach", deps.event.baseSha], {
        cwd: workingDirectory,
      });
    } catch (error) {
      return failure(deps, 4, `Checkout failed: ${errorMessage(error, "the checkout runner threw.")}`);
    }
    if (baseCheckout.code !== 0) {
      return failure(
        deps,
        4,
        `Checkout failed with exit ${baseCheckout.code}: ${failureDetail(baseCheckout)}`.trim()
      );
    }

    let scan: CliResult | undefined;
    let scanError: unknown;
    try {
      scan = await deps.runCli([deps.binaryPath, "scan", ".", deps.baseDbPath], { cwd: workingDirectory });
    } catch (error) {
      scanError = error;
    }
    let restore: CliResult | undefined;
    let restoreError: unknown;
    try {
      restore = await deps.runCli(["git", "checkout", "--detach", deps.event.headSha], {
        cwd: workingDirectory,
      });
    } catch (error) {
      restoreError = error;
    }
    if (scanError !== undefined) {
      return failure(deps, 4, `Scan failed: ${errorMessage(scanError, "the scan runner threw.")}`);
    }
    if (restoreError !== undefined) {
      return failure(deps, 4, `Checkout failed: ${errorMessage(restoreError, "the checkout runner threw.")}`);
    }
    if (scan === undefined) {
      return failure(deps, 4, "Scan failed: the scan runner returned no result.");
    }
    if (scan.code !== 0) {
      return failure(deps, 4, `Scan failed with exit ${scan.code}: ${failureDetail(scan)}`.trim());
    }
    if (restore === undefined) {
      return failure(deps, 4, "Checkout failed: the checkout runner returned no result.");
    }
    if (restore.code !== 0) {
      return failure(deps, 4, `Checkout failed with exit ${restore.code}: ${failureDetail(restore)}`.trim());
    }
  }

  let diff: CliResult;
  try {
    diff = await deps.runCli([deps.binaryPath, "diff", deps.baseDbPath, baseRef, "--json"], {
      cwd: workingDirectory,
    });
  } catch (error) {
    return failure(deps, 4, `Diff failed: ${errorMessage(error, "the diff runner threw.")}`);
  }
  if (diff.code !== 0 && diff.code !== 1) {
    return failure(deps, 4, `Diff failed with exit ${diff.code}: ${failureDetail(diff)}`.trim());
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(diff.stdout) as unknown;
  } catch {
    return failure(deps, 4, "Diff failed: the diff output is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null) {
    return failure(deps, 4, "Diff failed: the diff report is missing totals.");
  }
  const report = parsed as Record<string, unknown>;
  const totals = report["totals"];
  if (typeof totals !== "object" || totals === null) {
    return failure(deps, 4, "Diff failed: the diff report is missing totals.");
  }

  let outputs: ActionResult["outputs"];
  try {
    const typedReport = report as unknown as DiffReportInput;
    const summary = summarizeChanges(typedReport);
    outputs = {
      nodesChanged: summary.nodesChanged,
      edgesChanged: summary.edgesChanged,
      impactReport: buildImpactReport(typedReport, { runUrl: deps.runUrl }),
    };
  } catch (error) {
    return failure(deps, 4, `Diff failed: ${errorMessage(error, "the diff report is invalid.")}`);
  }

  const matched = matchedCriticalPaths(report, inputs.criticalPaths);
  const applyCritical = (): { exitCode: 0 | 1; failed: boolean } => {
    if (!inputs.failOnImpact || matched.length === 0) return { exitCode: 0, failed: false };
    deps.setFailed(`repo-graph: critical impact in ${matched.length} path(s): ${matched.join(", ")}`);
    return { exitCode: 1, failed: true };
  };

  if (deps.event.headRepoFullName !== deps.event.repository) {
    const notice =
      `Fork PR: ${deps.event.headRepoFullName} is not ${deps.event.repository}; ` +
      "skipping the PR comment and writing the impact report to the job summary.";
    const summaryText = `${notice}\n\n${outputs.impactReport}`;
    try {
      await deps.writeSummary(summaryText);
    } catch {
      // A failing summary writer never rejects the run. The result still carries the summary text.
    }
    const critical = applyCritical();
    return { exitCode: critical.exitCode, outputs, failed: critical.failed, summary: summaryText };
  }

  if (inputs.commentOnPr) {
    if (!inputs.githubToken) {
      return failure(deps, 4, "GitHub API failure: missing github-token while comment-on-pr is true.");
    }
    try {
      await upsertComment(deps.client, MARKER, outputs.impactReport);
    } catch (error) {
      return failure(deps, 4, `GitHub API failure: ${errorMessage(error, "the comment upsert failed.")}`);
    }
  }

  const critical = applyCritical();
  return { exitCode: critical.exitCode, outputs, failed: critical.failed };
}
