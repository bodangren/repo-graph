import { spawn } from "child_process";
import { appendFileSync, existsSync } from "fs";
import { readFile } from "fs/promises";
import { join, resolve, sep } from "path";
import * as core from "@actions/core";
import { runAction } from "../../../graphing-tools/action-run";
import type { RunDeps, RunEvent } from "../../../graphing-tools/action-run";
import type { GhComment, GitHubClient } from "../../../graphing-tools/action-github";

/**
 * The thin entrypoint of the composite action.
 *
 * It reads the runner environment and the event payload, builds the real run
 * dependencies, and calls the run module. The run module owns the base
 * checkout, the base scan, the head checkout, the diff, the comment, and the
 * fork guard.
 */

const DEFAULT_GITHUB_API = "https://api.github.com";

/** One fetch response as the entrypoint reads it. */
interface FetchResult {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/** The fetch shape that the entrypoint and its tests supply. */
type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string }
) => Promise<FetchResult>;

/** One process result as the entrypoint runner returns it. */
interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** The options that build the real run dependencies. */
export interface EntryOptions {
  env: Record<string, string | undefined>;
  event: unknown;
  exec: (argv: string[], opts: { cwd: string }) => Promise<CliResult>;
  fetchImpl: FetchLike;
  append: (path: string, text: string) => void;
  setFailed: (message: string) => void;
  repoRoot: string;
}

/**
 * Escape the characters that a workflow command uses.
 *
 * A carriage return becomes `%0D`, a line feed becomes `%0A`, and `::`
 * becomes `%3A%3A`, so a hostile path cannot inject a workflow command.
 *
 * @param text Text that reaches a step summary or a failure message.
 * @returns The escaped text.
 */
export function escapeCoreText(text: string): string {
  return text.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/::/g, "%3A%3A");
}

/** Resolve the working directory against the repository root, and keep it inside. */
function resolveWorkingDirectory(workingDirectory: string, repoRoot: string): string {
  const root = resolve(repoRoot);
  const target = resolve(root, workingDirectory);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`Usage: working-directory leaves the repository root: ${workingDirectory}`);
  }
  return target;
}

/** The built binary of the runner, with the Windows name. */
function defaultBinaryPath(repoRoot: string): string {
  const name = process.platform === "win32" ? "repo-graph.exe" : "repo-graph";
  return join(repoRoot, "bin", name);
}

/** Read the pull-request facts of the event payload. */
function readEventFacts(payload: unknown): RunEvent {
  const event = (payload ?? {}) as Record<string, unknown>;
  const pullRequest = (event["pull_request"] ?? {}) as Record<string, unknown>;
  const repository = (event["repository"] ?? {}) as Record<string, unknown>;
  const base = (pullRequest["base"] ?? {}) as Record<string, unknown>;
  const head = (pullRequest["head"] ?? {}) as Record<string, unknown>;
  const headRepository = (head["repo"] ?? {}) as Record<string, unknown>;
  return {
    repository: String(repository["full_name"] ?? ""),
    headRepoFullName: String(headRepository["full_name"] ?? ""),
    baseSha: String(base["sha"] ?? ""),
    headSha: String(head["sha"] ?? ""),
  };
}

/** The pull-request number of the event payload. */
function issueNumberOf(payload: unknown): number {
  const event = (payload ?? {}) as Record<string, unknown>;
  const pullRequest = (event["pull_request"] ?? {}) as Record<string, unknown>;
  return Number(pullRequest["number"] ?? 0);
}

/** Map one raw comment row to the comment shape of the run module. */
function mapComment(row: unknown): GhComment {
  const comment = (row ?? {}) as Record<string, unknown>;
  const user = (comment["user"] ?? {}) as Record<string, unknown>;
  return {
    id: Number(comment["id"]),
    body: String(comment["body"] ?? ""),
    user: { login: String(user["login"] ?? ""), type: String(user["type"] ?? "") },
  };
}

/** Build the GitHub client that the comment upsert uses. */
function createGitHubClient(options: {
  apiUrl: string;
  token: string;
  repository: string;
  issueNumber: number;
  fetchImpl: FetchLike;
}): GitHubClient {
  const headers = (): Record<string, string> => ({
    accept: "application/vnd.github+json",
    authorization: `Bearer ${options.token}`,
    "x-github-api-version": "2022-11-28",
  });
  const commentsUrl = (): string =>
    `${options.apiUrl.replace(/\/+$/, "")}/repos/${options.repository}/issues/${options.issueNumber}/comments`;
  return {
    listComments: async (opts) => {
      const url = `${commentsUrl()}?per_page=${opts.per_page}&page=${opts.page}`;
      const response = await options.fetchImpl(url, { method: "GET", headers: headers() });
      if (!response.ok) {
        throw new Error(`GitHub API failure: the comment list returned ${response.status}.`);
      }
      const rows = (await response.json()) as unknown;
      return Array.isArray(rows) ? rows.map(mapComment) : [];
    },
    createComment: async (body) => {
      const response = await options.fetchImpl(commentsUrl(), {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ body }),
      });
      if (!response.ok) {
        throw new Error(`GitHub API failure: the comment creation returned ${response.status}.`);
      }
      return mapComment(await response.json());
    },
    updateComment: async (id, body) => {
      const response = await options.fetchImpl(`${commentsUrl()}/${id}`, {
        method: "PATCH",
        headers: headers(),
        body: JSON.stringify({ body }),
      });
      if (!response.ok) {
        throw new Error(`GitHub API failure: the comment update returned ${response.status}.`);
      }
      return mapComment(await response.json());
    },
  };
}

/**
 * Build the real run dependencies of the action.
 *
 * The working directory resolves against the repository root, the base
 * database path and the binary path come from the environment, and the
 * failure handler escapes the message and writes it to the job summary.
 *
 * @param options Environment, event payload, and the injected process, network, and file ports.
 * @returns The run dependencies of the run module.
 */
export function createRunDeps(options: EntryOptions): RunDeps {
  const env: Record<string, string | undefined> = { ...options.env };
  env["INPUT_WORKING-DIRECTORY"] = resolveWorkingDirectory(
    env["INPUT_WORKING-DIRECTORY"] ?? ".",
    options.repoRoot
  );
  const baseDbPath = env["REPO_GRAPH_BASE_DB"] ?? "";
  const writeSummary = (text: string): void => {
    const path = env["GITHUB_STEP_SUMMARY"];
    if (!path) return;
    options.append(path, text);
  };
  const setFailed = (message: string): void => {
    options.setFailed(message);
    writeSummary(escapeCoreText(message));
  };
  return {
    env,
    event: readEventFacts(options.event),
    client: createGitHubClient({
      apiUrl: env["GITHUB_API_URL"] ?? DEFAULT_GITHUB_API,
      token: env["INPUT_GITHUB-TOKEN"] ?? "",
      repository: env["GITHUB_REPOSITORY"] ?? "",
      issueNumber: issueNumberOf(options.event),
      fetchImpl: options.fetchImpl,
    }),
    runCli: (argv, opts) => options.exec(argv, opts),
    readFile: (path) => readFile(path, "utf8"),
    baseDbExists: baseDbPath !== "" && existsSync(baseDbPath),
    baseDbPath,
    binaryPath: env["REPO_GRAPH_BINARY"] ?? defaultBinaryPath(options.repoRoot),
    setFailed,
    writeSummary,
  };
}

/** The options of the process runner: a working directory and an environment. */
export interface ProcessOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

/**
 * Build the child environment: unset values and every TOKEN variable are dropped.
 *
 * @param source The environment of the parent process.
 * @returns The environment that the child process receives.
 */
function childEnvironment(source: Record<string, string | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || /TOKEN/i.test(key)) continue;
    result[key] = value;
  }
  return result;
}

/**
 * Run one process and collect its exit code, stdout, and stderr.
 *
 * The child never receives a TOKEN variable from the environment.
 *
 * @param command The executable, by name or by absolute path.
 * @param args The arguments that follow the executable.
 * @param options The working directory and the environment of the child.
 * @returns The exit code, stdout, and stderr of the child.
 */
export function runProcess(
  command: string,
  args: string[],
  options: ProcessOptions = {}
): Promise<CliResult> {
  return new Promise((done) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: childEnvironment(options.env ?? process.env),
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => done({ code: code ?? 0, stdout, stderr }));
    child.on("error", () => done({ code: 1, stdout, stderr }));
  });
}

/**
 * Read the event payload of the runner, when it exists.
 *
 * @returns The parsed payload, or an empty object when the runner sets no path.
 */
async function readEventPayload(): Promise<unknown> {
  const eventPath = process.env["GITHUB_EVENT_PATH"];
  if (!eventPath) return {};
  let text: string;
  try {
    text = await readFile(eventPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Usage: the event file is missing: ${eventPath}`);
    }
    throw new Error(`Action failed: the event file could not be read: ${eventPath}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Action failed: the event file is not valid JSON: ${eventPath}`);
  }
}

/**
 * Run the action, set the outputs, and set the exit code.
 *
 * Every throw ends here. The cause reaches the failure annotation, the job
 * summary gets the escaped cause, and the exit code is 2 for a usage problem
 * and 4 for a runtime error. No stack trace is printed.
 */
export async function main(): Promise<void> {
  try {
    const deps = createRunDeps({
      env: process.env,
      event: await readEventPayload(),
      exec: (argv, opts) => runProcess(argv[0] ?? "", argv.slice(1), { cwd: opts.cwd }),
      fetchImpl: fetch as unknown as FetchLike,
      append: (path, text) => {
        appendFileSync(path, text);
      },
      setFailed: (message) => core.setFailed(message),
      repoRoot: process.env["GITHUB_WORKSPACE"] ?? process.cwd(),
    });
    const result = await runAction(deps);
    core.setOutput("nodes-changed", result.outputs.nodesChanged);
    core.setOutput("edges-changed", result.outputs.edgesChanged);
    core.setOutput("impact-report", result.outputs.impactReport);
    process.exitCode = result.exitCode;
  } catch (error) {
    const message = error instanceof Error && error.message !== "" ? error.message : String(error);
    core.setFailed(message);
    const summaryPath = process.env["GITHUB_STEP_SUMMARY"];
    if (summaryPath) appendFileSync(summaryPath, escapeCoreText(message));
    process.exitCode = /^Usage:/.test(message) ? 2 : 4;
  }
}

if (import.meta.main) {
  await main();
}
