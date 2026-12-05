import { describe, expect, it } from "bun:test";

/**
 * Phase 2 Red fix round — run-logic tests (RUN-1 to RUN-17, OUT-1 to OUT-3).
 *
 * Track: ci_cd_integration_20260528. Strategy: test-strategy.md section 9
 * plus section 'Phase 2 fix round' (RUN-13 to RUN-17, MU26-MU35).
 * The modules exist (Green Phase 2 landed), so these tests run against the
 * real `graphing-tools/action-run.ts` through a non-literal dynamic import.
 * No test type-imports the new module, so `bun run typecheck` stays green.
 * The diff JSON is an in-memory fixture that matches the shipped `diff.ts`
 * shape; the CLI, the file reader, the GitHub client, `setFailed`, and the
 * summary writer are injected fakes. No network call, no token, no file write.
 *
 * One permitted rewrite: RUN-12 asserted the doubled scan target
 * (`apps/x` in argv with cwd `apps/x`); reviews A F1, B F1, and C C1 prove
 * the real CLI resolves the path twice, so RUN-12 now pins the single
 * target `.` with the working directory as the runner cwd.
 *
 * Contract Green must provide (strategy sections 7.1, 7.2, 7.5):
 *   `runAction(deps): Promise<ActionResult>`.
 *   `deps.env` holds the hyphenated runner keys (`INPUT_BASE-REF`,
 *     `INPUT_WORKING-DIRECTORY`, `INPUT_GITHUB-TOKEN`, `INPUT_COMMENT-ON-PR`,
 *     `INPUT_FAIL-ON-IMPACT`, `INPUT_CRITICAL-PATHS`) plus `GITHUB_BASE_REF`.
 *   `deps.event` holds `{ repository, headRepoFullName, baseSha, headSha }`;
 *     both SHAs are hex strings of 7 to 40 characters (case-insensitive).
 *     A missing, malformed, or dash-led base or head SHA is a usage error
 *     (exit 2, no CLI call, no client call, one `Usage:`-prefixed setFailed).
 *   `deps.client` is the `GitHubClient` of `action-github.ts`:
 *     `listComments({ per_page, page })`, `createComment(body)`,
 *     `updateComment(id, body)`; listed comments carry `user: { login, type }`
 *     and only `type: "Bot"` rows match the marker.
 *   `deps.runCli(argv, { cwd })` returns `{ code, stdout, stderr }`.
 *     On a cache miss Green calls, in this exact order:
 *     `["git", "checkout", "--detach", baseSha]`,
 *     `[binaryPath, "scan", ".", baseDbPath]`,
 *     `["git", "checkout", "--detach", headSha]` (the head restore runs in a
 *     `finally`: also when the scan throws or exits non-zero, and the run
 *     still reports the scan failure as before),
 *     `[binaryPath, "diff", baseDbPath, baseRef, "--json"]`,
 *     all with `cwd` equal to the working directory. On a cache hit Green
 *     makes no checkout call and no scan call. The build is never a
 *     `runCli` call. A failing base checkout is exit 4 with one `setFailed`.
 *   `deps.readFile(path)` is accepted and never called when `event` is
 *     supplied: `runAction` performs no filesystem read outside `runCli`.
 *   `deps.baseDbExists` skips the base scan when true; `deps.baseDbPath` is
 *     the cache path used as the scan output and the diff positional.
 *   `deps.setFailed(message)` records the failure; `deps.writeSummary(text)`
 *     records the job summary and never rejects the run when it throws;
 *     `deps.runUrl` feeds the truncation notice.
 *   `ActionResult` holds `exitCode` (`0 | 1 | 2 | 4`), `outputs` with
 *     `nodesChanged`, `edgesChanged`, `impactReport`, `failed` (whether
 *     `setFailed` ran), and an optional `summary`.
 *   Base ref: `INPUT_BASE-REF`, else `GITHUB_BASE_REF`, else `event.baseSha`.
 *     Empty, whitespace-only, or leading-`-` is a usage error (exit 2, no
 *     scan, no diff, no client call, one `setFailed` whose message starts
 *     with `Usage:`). A non-`true`/`false` boolean input is the same error.
 *   Scan: any nonzero exit is a failure (exit 4, no comment, one `setFailed`).
 *     Diff: exit 1 is success with the stale-file signal kept as a warning;
 *     any other nonzero exit or an unparsable stdout is a failure (exit 4,
 *     no comment, one `setFailed`). A parsed JSON object without `totals`
 *     is a failure (exit 4, no comment, one `setFailed`).
 *   The scan and diff failure text carries the CLI stderr: trimmed, with
 *     every C0/C1 control character escaped as `\uXXXX`, cut at 2000
 *     characters, falling back to stdout when stderr is empty.
 *   Same-repo head with `comment-on-pr: true` upserts the report body built
 *     by the real `buildImpactReport` through the real `upsertComment`.
 *   Fork head (`headRepoFullName !== repository`) still scans and diffs and
 *     sets the outputs, but makes zero client calls, writes one job summary
 *     that holds the fork notice AND the full impact report body, and
 *     succeeds. `result.summary` equals the written text.
 *   `comment-on-pr: false` makes zero client calls but still sets the outputs.
 *   Critical match (a changed file or a `blastRadius` dependent matches
 *     `critical-paths`): with `fail-on-impact: true` call `setFailed` once
 *     with `repo-graph: critical impact in <n> path(s): <paths>` (matched
 *     paths in first-seen order: `files[]` order then dependent order,
 *     deduplicated) and exit 1. Without a match, or with `fail-on-impact:
 *     false`, never call `setFailed` for impact and exit 0.
 *   A missing token with `comment-on-pr: true` is an API failure (exit 4,
 *     no client call, one `setFailed`). A throwing client is exit 4 with
 *     one `setFailed` and no successful comment.
 *   On failure the outputs are `nodesChanged: "unknown"`, `edgesChanged:
 *     "unknown"`, `impactReport: ""`.
 *   Outputs: `nodesChanged` is the decimal sum of `totals.nodes`
 *     added plus removed plus changed; `edgesChanged` is the decimal sum of
 *     `totals.edges` added plus removed; `impactReport` equals
 *     `buildImpactReport(report, { runUrl })`. When every changed file holds
 *     only null counts both count outputs are the string `unknown`.
 */

const MARKER = "<!-- repo-graph-impact -->";
const BINARY = "/action/bin/repo-graph";
const DB_PATH = "/tmp/runner-temp/repo-graph/base.db";
const BASE_SHA = "0123456789abcdef0123456789abcdef01234567";
const HEAD_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const FORK_NOTICE =
  "Fork PR: fork/repo is not owner/repo; skipping the PR comment and writing the impact report to the job summary.";

interface GhComment {
  id: number;
  body: string;
  user?: { login: string; type: string };
}

interface GitHubClient {
  listComments(opts: { per_page: number; page: number }): Promise<GhComment[]>;
  createComment(body: string): Promise<GhComment>;
  updateComment(id: number, body: string): Promise<GhComment>;
}

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface ScriptedResult {
  code: number;
  stdout: string;
  stderr?: string;
}

interface CliCall {
  argv: string[];
  cwd: string;
}

interface RunEvent {
  repository: string;
  headRepoFullName: string;
  baseSha: string;
  headSha: string;
}

interface RunDeps {
  env: Record<string, string | undefined>;
  event: RunEvent;
  client: GitHubClient;
  runCli: (argv: string[], opts: { cwd: string }) => Promise<CliResult>;
  readFile: (path: string) => Promise<string>;
  baseDbExists: boolean;
  baseDbPath: string;
  binaryPath: string;
  setFailed: (message: string) => void;
  writeSummary: (text: string) => void | Promise<void>;
  runUrl?: string;
}

interface ActionResult {
  exitCode: 0 | 1 | 2 | 4;
  outputs: { nodesChanged: string; edgesChanged: string; impactReport: string };
  failed: boolean;
  summary?: string;
}

interface RunModule {
  runAction: (deps: RunDeps) => Promise<ActionResult>;
}

interface ReportModule {
  buildImpactReport: (report: Record<string, unknown>, options?: { runUrl?: string; maxLength?: number }) => string;
  summarizeChanges: (report: Record<string, unknown>) => { nodesChanged: string; edgesChanged: string };
}

/** Load the shipped report module through a non-literal import (keeps typecheck green). */
async function loadReport(): Promise<ReportModule> {
  try {
    return (await import("./" + "action-report")) as ReportModule;
  } catch {
    throw new Error("missing module: graphing-tools/action-report.ts");
  }
}

/** Load the not-yet-existing run module, or throw a named missing-module error. */
async function loadRun(): Promise<RunModule> {
  try {
    return (await import("./" + "action-run")) as RunModule;
  } catch {
    throw new Error("missing module: graphing-tools/action-run.ts");
  }
}

/** Diff fixture that matches the shipped diff JSON shape. */
function diffFixture(): Record<string, unknown> {
  return {
    ref: "base-sha",
    committed: true,
    files: [
      {
        path: "src/a.ts",
        gitStatus: "M",
        status: "modified",
        nodes: { added: 3, removed: 1, changed: 1 },
        edges: { added: 5, removed: 2 },
      },
      {
        path: "src/b.ts",
        gitStatus: "A",
        status: "added",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 1, removed: 0 },
      },
    ],
    unknown: 0,
    ignored: 0,
    totals: { nodes: { added: 3, removed: 1, changed: 1 }, edges: { added: 5, removed: 2 } },
    blastRadius: [
      {
        file: "src/a.ts",
        dependentCount: 1,
        dependents: [{ path: "src/api/router.ts", group: "source" }],
      },
    ],
    depth: 1,
    scope: "project",
    warnings: [],
  };
}

function sameRepoEvent(): RunEvent {
  return {
    repository: "owner/repo",
    headRepoFullName: "owner/repo",
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
  };
}

interface Harness {
  deps: RunDeps;
  cliCalls: CliCall[];
  order: string[];
  setFailedMessages: string[];
  summaries: string[];
  readPaths: string[];
  clientCalls: { list: number; create: string[]; update: Array<{ id: number; body: string }> };
}

/** Injected fakes: scripted CLI results, recording client, setFailed, summary, reader. */
function harness(options: {
  env?: Record<string, string | undefined>;
  event?: RunEvent;
  scan?: ScriptedResult;
  scanThrows?: Error;
  git?: ScriptedResult;
  diff?: ScriptedResult;
  clientPages?: GhComment[][];
  clientThrows?: Error;
  writeSummaryThrows?: Error;
  baseDbExists?: boolean;
  runUrl?: string;
} = {}): Harness {
  const cliCalls: CliCall[] = [];
  const order: string[] = [];
  const setFailedMessages: string[] = [];
  const summaries: string[] = [];
  const readPaths: string[] = [];
  const clientCalls: Harness["clientCalls"] = { list: 0, create: [], update: [] };
  const pages = options.clientPages ?? [[{ id: 1, body: "plain review" }]];
  let nextId = 9000;
  const client: GitHubClient = {
    async listComments() {
      clientCalls.list += 1;
      if (options.clientThrows) throw options.clientThrows;
      return pages[clientCalls.list - 1] ?? [];
    },
    async createComment(body) {
      if (options.clientThrows) throw options.clientThrows;
      clientCalls.create.push(body);
      order.push("comment");
      nextId += 1;
      return { id: nextId, body };
    },
    async updateComment(id, body) {
      if (options.clientThrows) throw options.clientThrows;
      clientCalls.update.push({ id, body });
      order.push("comment");
      return { id, body };
    },
  };
  const deps: RunDeps = {
    env: { "INPUT_GITHUB-TOKEN": "token", ...(options.env ?? {}) },
    event: options.event ?? sameRepoEvent(),
    client,
    runCli: async (argv, opts) => {
      cliCalls.push({ argv, cwd: opts.cwd });
      if (argv[0] === "git") {
        order.push(`checkout:${argv[3]}`);
        const git = options.git ?? { code: 0, stdout: "" };
        return { code: git.code, stdout: git.stdout, stderr: git.stderr ?? "" };
      }
      if (argv.includes("scan")) {
        order.push("scan");
        if (options.scanThrows) throw options.scanThrows;
        const scan = options.scan ?? { code: 0, stdout: "" };
        return { code: scan.code, stdout: scan.stdout, stderr: scan.stderr ?? "" };
      }
      order.push("diff");
      if (options.diff !== undefined) {
        return { code: options.diff.code, stdout: options.diff.stdout, stderr: options.diff.stderr ?? "" };
      }
      return { code: 0, stdout: JSON.stringify(diffFixture()), stderr: "" };
    },
    readFile: async (path) => {
      readPaths.push(path);
      return "";
    },
    baseDbExists: options.baseDbExists ?? false,
    baseDbPath: DB_PATH,
    binaryPath: BINARY,
    setFailed: (message) => {
      setFailedMessages.push(message);
    },
    writeSummary: (text) => {
      if (options.writeSummaryThrows) throw options.writeSummaryThrows;
      summaries.push(text);
    },
    ...(options.runUrl === undefined ? {} : { runUrl: options.runUrl }),
  };
  return { deps, cliCalls, order, setFailedMessages, summaries, readPaths, clientCalls };
}

/** Read one labeled decimal output (A3: no bare digit search). */
function outputValue(outputs: ActionResult["outputs"], key: "nodesChanged" | "edgesChanged"): string {
  return outputs[key];
}

describe("RUN-1 same-repo head checks out, scans, diffs, and upserts in order", () => {
  it("runs base checkout then scan then head checkout then diff then comment, and exits 0", async () => {
    const run = await loadRun();
    const h = harness();
    const result = await run.runAction(h.deps);
    expect(h.order).toEqual([`checkout:${BASE_SHA}`, "scan", `checkout:${HEAD_SHA}`, "diff", "comment"]);
    expect(h.cliCalls).toEqual([
      { argv: ["git", "checkout", "--detach", BASE_SHA], cwd: "." },
      { argv: [BINARY, "scan", ".", DB_PATH], cwd: "." },
      { argv: ["git", "checkout", "--detach", HEAD_SHA], cwd: "." },
      { argv: [BINARY, "diff", DB_PATH, BASE_SHA, "--json"], cwd: "." },
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.failed).toBe(false);
    expect(h.setFailedMessages).toEqual([]);
    expect(outputValue(result.outputs, "nodesChanged")).toBe("5");
    expect(outputValue(result.outputs, "edgesChanged")).toBe("7");
    expect(result.outputs.impactReport).toBe((await loadReport()).buildImpactReport(diffFixture()));
    expect(result.outputs.impactReport.startsWith(MARKER)).toBe(true);
    expect(h.clientCalls.create).toEqual([(await loadReport()).buildImpactReport(diffFixture())]);
    expect(h.readPaths).toEqual([]);
  });

  it("updates the existing bot marker instead of creating", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      clientPages: [[{ id: 41, body: `${MARKER}\nold`, user: { login: "repo-graph-bot", type: "Bot" } }]],
    });
    const result = await run.runAction(h.deps);
    expect(h.clientCalls.update).toEqual([
      { id: 41, body: (await loadReport()).buildImpactReport(diffFixture()) },
    ]);
    expect(h.clientCalls.create).toEqual([]);
    expect(result.exitCode).toBe(0);
  });
});

describe("RUN-2 fork head skips the comment and writes a job summary", () => {
  it("makes zero client calls, names the fork in the summary, and exits 0", async () => {
    const run = await loadRun();
    const h = harness({
      event: { ...sameRepoEvent(), headRepoFullName: "fork/repo" },
      baseDbExists: true,
    });
    const result = await run.runAction(h.deps);
    expect(h.clientCalls.list).toBe(0);
    expect(h.clientCalls.create).toEqual([]);
    expect(h.clientCalls.update).toEqual([]);
    expect(h.summaries.length).toBe(1);
    expect(h.summaries[0]?.toLowerCase().includes("fork")).toBe(true);
    expect(result.summary?.toLowerCase().includes("fork")).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.failed).toBe(false);
    expect(outputValue(result.outputs, "nodesChanged")).toBe("5");
  });

  it("still calls setFailed and exits 1 on a fork with a critical match but posts no comment", async () => {
    const run = await loadRun();
    const h = harness({
      event: { ...sameRepoEvent(), headRepoFullName: "fork/repo" },
      baseDbExists: true,
      env: {
        "INPUT_GITHUB-TOKEN": "token",
        "INPUT_FAIL-ON-IMPACT": "true",
        "INPUT_CRITICAL-PATHS": "src/a.ts",
      },
    });
    const result = await run.runAction(h.deps);
    expect(h.setFailedMessages).toEqual(["repo-graph: critical impact in 1 path(s): src/a.ts"]);
    expect(result.exitCode).toBe(1);
    expect(result.failed).toBe(true);
    expect(h.clientCalls.create).toEqual([]);
    expect(h.clientCalls.update).toEqual([]);
  });
});

describe("RUN-3 cache hit means no base scan", () => {
  it("runs the diff with the DB path and never scans or checks out", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: true });
    const result = await run.runAction(h.deps);
    const kinds = h.cliCalls.map((call) => (call.argv.includes("scan") ? "scan" : "diff"));
    expect(kinds).toEqual(["diff"]);
    expect(h.cliCalls.some((call) => call.argv[0] === "git")).toBe(false);
    expect(h.order).toEqual(["diff", "comment"]);
    expect(h.cliCalls[0]?.argv).toContain(DB_PATH);
    expect(result.exitCode).toBe(0);
  });
});

describe("RUN-4 cache miss means a base scan with the shipped binary path", () => {
  it("scans the single target dot before the diff in the working directory", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: false });
    const result = await run.runAction(h.deps);
    expect(h.order).toEqual([`checkout:${BASE_SHA}`, "scan", `checkout:${HEAD_SHA}`, "diff", "comment"]);
    const scan = h.cliCalls[1];
    expect(scan?.argv).toEqual([BINARY, "scan", ".", DB_PATH]);
    expect(scan?.cwd).toBe(".");
    const diff = h.cliCalls[3];
    expect(diff?.argv[0]).toBe(BINARY);
    expect(diff?.argv).toContain("diff");
    expect(diff?.argv).toContain(DB_PATH);
    expect(diff?.argv).toContain(BASE_SHA);
    expect(diff?.cwd).toBe(".");
    expect(h.readPaths).toEqual([]);
    expect(result.exitCode).toBe(0);
  });

  it("falls back to GITHUB_BASE_REF when INPUT_BASE-REF is empty", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      env: { "INPUT_GITHUB-TOKEN": "token", "INPUT_BASE-REF": "", GITHUB_BASE_REF: "main" },
    });
    const result = await run.runAction(h.deps);
    expect(h.cliCalls[0]?.argv).toContain("main");
    expect(result.exitCode).toBe(0);
  });
});

describe("RUN-5 empty, blank, or dash-led base ref is a usage error", () => {
  it("exits 2 with no scan, no diff, and no client call", async () => {
    const run = await loadRun();
    for (const baseRef of ["", "   "]) {
      const h = harness({
        baseDbExists: false,
        env: { "INPUT_GITHUB-TOKEN": "token", "INPUT_BASE-REF": baseRef },
        event: { ...sameRepoEvent(), baseSha: "" },
      });
      const result = await run.runAction(h.deps);
      expect(result.exitCode).toBe(2);
      expect(result.failed).toBe(true);
      expect(h.setFailedMessages.length).toBe(1);
      expect(h.setFailedMessages[0]?.startsWith("Usage:")).toBe(true);
      expect(h.cliCalls).toEqual([]);
      expect(h.clientCalls.list).toBe(0);
      expect(h.clientCalls.create).toEqual([]);
    }
  });

  it("rejects a ref that starts with a dash", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: false,
      env: { "INPUT_GITHUB-TOKEN": "token", "INPUT_BASE-REF": "--upload-pack" },
      event: { ...sameRepoEvent(), baseSha: "" },
    });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(2);
    expect(h.cliCalls).toEqual([]);
    expect(h.clientCalls.create).toEqual([]);
  });

  it("rejects a non-boolean fail-on-impact value as a usage error", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: false,
      env: { "INPUT_GITHUB-TOKEN": "token", "INPUT_FAIL-ON-IMPACT": "yes" },
    });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(2);
    expect(h.setFailedMessages[0]?.startsWith("Usage:")).toBe(true);
    expect(h.cliCalls).toEqual([]);
    expect(h.clientCalls.create).toEqual([]);
  });
});

describe("RUN-6 changed file match calls setFailed once and exits 1", () => {
  it("names the single matched path and still posts the comment", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      env: {
        "INPUT_GITHUB-TOKEN": "token",
        "INPUT_FAIL-ON-IMPACT": "true",
        "INPUT_CRITICAL-PATHS": "src/a.ts",
      },
    });
    const result = await run.runAction(h.deps);
    expect(h.setFailedMessages).toEqual(["repo-graph: critical impact in 1 path(s): src/a.ts"]);
    expect(result.exitCode).toBe(1);
    expect(result.failed).toBe(true);
    expect(h.clientCalls.create.length).toBe(1);
  });

  it("counts every match in first-seen order across files and dependents", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      env: {
        "INPUT_GITHUB-TOKEN": "token",
        "INPUT_FAIL-ON-IMPACT": "TrUe",
        "INPUT_CRITICAL-PATHS": "src/**",
      },
    });
    const result = await run.runAction(h.deps);
    expect(h.setFailedMessages).toEqual([
      "repo-graph: critical impact in 3 path(s): src/a.ts, src/b.ts, src/api/router.ts",
    ]);
    expect(result.exitCode).toBe(1);
  });
});

describe("RUN-7 dependent match calls setFailed", () => {
  it("names the dependent path when no changed file matches", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      env: {
        "INPUT_GITHUB-TOKEN": "token",
        "INPUT_FAIL-ON-IMPACT": "true",
        "INPUT_CRITICAL-PATHS": "src/api/router.ts",
      },
    });
    const result = await run.runAction(h.deps);
    expect(h.setFailedMessages).toEqual([
      "repo-graph: critical impact in 1 path(s): src/api/router.ts",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.failed).toBe(true);
  });
});

describe("RUN-8 no critical match succeeds", () => {
  it("never calls setFailed and exits 0", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      env: {
        "INPUT_GITHUB-TOKEN": "token",
        "INPUT_FAIL-ON-IMPACT": "true",
        "INPUT_CRITICAL-PATHS": "docs/**",
      },
    });
    const result = await run.runAction(h.deps);
    expect(h.setFailedMessages).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(result.failed).toBe(false);
  });

  it("ignores a match when fail-on-impact is false", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      env: {
        "INPUT_GITHUB-TOKEN": "token",
        "INPUT_FAIL-ON-IMPACT": "false",
        "INPUT_CRITICAL-PATHS": "src/a.ts",
      },
    });
    const result = await run.runAction(h.deps);
    expect(h.setFailedMessages).toEqual([]);
    expect(result.exitCode).toBe(0);
  });
});

describe("RUN-9 diff exit 1 is success with the stale warning kept", () => {
  it("exits 0, never calls setFailed, and keeps the warning in the report", async () => {
    const run = await loadRun();
    const stale = { ...diffFixture(), warnings: ["Diff stale file src/a.ts"] };
    const h = harness({
      baseDbExists: true,
      diff: { code: 1, stdout: JSON.stringify(stale) },
    });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(0);
    expect(result.failed).toBe(false);
    expect(h.setFailedMessages).toEqual([]);
    expect(result.outputs.impactReport.includes("Diff stale file")).toBe(true);
    expect(result.outputs.impactReport).toBe((await loadReport()).buildImpactReport(stale));
  });
});

describe("RUN-10 scan, diff, and API failures exit 4 with no comment", () => {
  it("fails closed on a scan exit with one setFailed and unknown outputs", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: false, scan: { code: 4, stdout: "scan failed" } });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(4);
    expect(result.failed).toBe(true);
    expect(h.setFailedMessages.length).toBe(1);
    expect(h.setFailedMessages[0]?.toLowerCase().includes("scan")).toBe(true);
    expect(h.clientCalls.create).toEqual([]);
    expect(h.clientCalls.update).toEqual([]);
    expect(result.outputs).toEqual({ nodesChanged: "unknown", edgesChanged: "unknown", impactReport: "" });
  });

  it("fails closed on a diff exit 4 with one setFailed and no comment", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: true, diff: { code: 4, stdout: "diff failed" } });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(4);
    expect(h.setFailedMessages.length).toBe(1);
    expect(h.setFailedMessages[0]?.toLowerCase().includes("diff")).toBe(true);
    expect(h.clientCalls.create).toEqual([]);
    expect(result.outputs.impactReport).toBe("");
  });

  it("fails closed on unparsable diff JSON", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: true, diff: { code: 0, stdout: "not json" } });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(4);
    expect(h.setFailedMessages.length).toBe(1);
    expect(h.clientCalls.create).toEqual([]);
  });

  it("fails closed when totals are missing (RA-8)", async () => {
    const run = await loadRun();
    const fixture = diffFixture();
    delete (fixture as Record<string, unknown>)["totals"];
    const h = harness({ baseDbExists: true, diff: { code: 0, stdout: JSON.stringify(fixture) } });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(4);
    expect(h.setFailedMessages.length).toBe(1);
    expect(h.clientCalls.create).toEqual([]);
    expect(result.outputs.impactReport).toBe("");
  });

  it("fails closed on a throwing client with one setFailed", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: true, clientThrows: new Error("API failure") });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(4);
    expect(result.failed).toBe(true);
    expect(h.setFailedMessages.length).toBe(1);
    expect(h.clientCalls.create).toEqual([]);
    expect(h.clientCalls.update).toEqual([]);
  });

  it("treats a missing token with comment-on-pr true as an API failure", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      env: { "INPUT_GITHUB-TOKEN": "" },
    });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(4);
    expect(h.setFailedMessages.length).toBe(1);
    expect(h.clientCalls.list).toBe(0);
    expect(h.clientCalls.create).toEqual([]);
  });
});

describe("RUN-11 comment-on-pr false posts nothing but still decides", () => {
  it("sets the outputs, still calls setFailed on a critical match, and exits 1", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      env: {
        "INPUT_GITHUB-TOKEN": "token",
        "INPUT_COMMENT-ON-PR": "false",
        "INPUT_FAIL-ON-IMPACT": "true",
        "INPUT_CRITICAL-PATHS": "src/a.ts",
      },
    });
    const result = await run.runAction(h.deps);
    expect(h.clientCalls.list).toBe(0);
    expect(h.clientCalls.create).toEqual([]);
    expect(h.clientCalls.update).toEqual([]);
    expect(outputValue(result.outputs, "nodesChanged")).toBe("5");
    expect(outputValue(result.outputs, "edgesChanged")).toBe("7");
    expect(result.outputs.impactReport).toBe((await loadReport()).buildImpactReport(diffFixture()));
    expect(h.setFailedMessages).toEqual(["repo-graph: critical impact in 1 path(s): src/a.ts"]);
    expect(result.exitCode).toBe(1);
  });
});

describe("RUN-12 working directory is the runner cwd with a single scan target", () => {
  it("runs every CLI in apps/x with scan dot and never runs a build", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: false,
      env: { "INPUT_GITHUB-TOKEN": "token", "INPUT_WORKING-DIRECTORY": "apps/x" },
    });
    const result = await run.runAction(h.deps);
    expect(h.order).toEqual([`checkout:${BASE_SHA}`, "scan", `checkout:${HEAD_SHA}`, "diff", "comment"]);
    expect(h.cliCalls).toEqual([
      { argv: ["git", "checkout", "--detach", BASE_SHA], cwd: "apps/x" },
      { argv: [BINARY, "scan", ".", DB_PATH], cwd: "apps/x" },
      { argv: ["git", "checkout", "--detach", HEAD_SHA], cwd: "apps/x" },
      { argv: [BINARY, "diff", DB_PATH, BASE_SHA, "--json"], cwd: "apps/x" },
    ]);
    for (const call of h.cliCalls) {
      expect(call.cwd).toBe("apps/x");
      expect(call.argv.includes("apps/x")).toBe(false);
    }
    expect(h.cliCalls.some((call) => call.argv.includes("build"))).toBe(false);
    expect(result.exitCode).toBe(0);
  });
});

describe("RUN-13 cache miss checks out the base, scans, and restores the head", () => {
  it("fails when the base checkout fails and never scans", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: false,
      git: { code: 1, stdout: "", stderr: "error: pathspec did not match" },
    });
    const result = await run.runAction(h.deps);
    expect(h.order).toEqual([`checkout:${BASE_SHA}`]);
    expect(h.cliCalls.some((call) => call.argv.includes("scan"))).toBe(false);
    expect(result.exitCode).toBe(4);
    expect(result.failed).toBe(true);
    expect(h.setFailedMessages.length).toBe(1);
    expect(h.setFailedMessages[0]?.toLowerCase().includes("checkout")).toBe(true);
    expect(h.clientCalls.create).toEqual([]);
  });

  it("restores the head when the scan exits non-zero and still reports the scan failure", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: false, scan: { code: 4, stdout: "scan failed" } });
    const result = await run.runAction(h.deps);
    expect(h.order).toEqual([`checkout:${BASE_SHA}`, "scan", `checkout:${HEAD_SHA}`]);
    expect(result.exitCode).toBe(4);
    expect(h.setFailedMessages.length).toBe(1);
    expect(h.setFailedMessages[0]?.toLowerCase().includes("scan")).toBe(true);
    expect(h.clientCalls.create).toEqual([]);
    expect(result.outputs.impactReport).toBe("");
  });

  it("restores the head when the scan runner throws and still reports the scan failure", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: false, scanThrows: new Error("runner blew up") });
    const result = await run.runAction(h.deps);
    expect(h.order).toEqual([`checkout:${BASE_SHA}`, "scan", `checkout:${HEAD_SHA}`]);
    expect(result.exitCode).toBe(4);
    expect(h.setFailedMessages).toEqual(["Scan failed: runner blew up"]);
    expect(h.clientCalls.create).toEqual([]);
  });
});

describe("RUN-14 malformed event SHAs are usage errors", () => {
  it("exits 2 with no CLI and no client call for a non-hex base or head SHA", async () => {
    const run = await loadRun();
    const cases: RunEvent[] = [
      { ...sameRepoEvent(), baseSha: "zzz-not-hex" },
      { ...sameRepoEvent(), headSha: "head-sha" },
      { ...sameRepoEvent(), headSha: "" },
      { ...sameRepoEvent(), baseSha: "abc123" },
      { ...sameRepoEvent(), baseSha: `${BASE_SHA}e` },
      { ...sameRepoEvent(), baseSha: "-abcdef1" },
    ];
    for (const event of cases) {
      const h = harness({ baseDbExists: false, event });
      const result = await run.runAction(h.deps);
      expect(result.exitCode).toBe(2);
      expect(result.failed).toBe(true);
      expect(h.setFailedMessages.length).toBe(1);
      expect(h.setFailedMessages[0]?.startsWith("Usage:")).toBe(true);
      expect(h.cliCalls).toEqual([]);
      expect(h.clientCalls.list).toBe(0);
      expect(h.clientCalls.create).toEqual([]);
    }
  });

  it("accepts a 7-character and an uppercase 40-character SHA", async () => {
    const run = await loadRun();
    for (const sha of ["abcdef1", BASE_SHA.toUpperCase()]) {
      const h = harness({
        baseDbExists: true,
        event: { ...sameRepoEvent(), baseSha: sha, headSha: sha },
      });
      const result = await run.runAction(h.deps);
      expect(result.exitCode).toBe(0);
      expect(h.cliCalls[0]?.argv).toContain(sha);
    }
  });
});

describe("RUN-15 fork summary carries the notice and the full report", () => {
  it("writes the exact notice plus the report body and returns it as summary", async () => {
    const run = await loadRun();
    const report = (await loadReport()).buildImpactReport(diffFixture());
    const h = harness({
      event: { ...sameRepoEvent(), headRepoFullName: "fork/repo" },
      baseDbExists: true,
    });
    const result = await run.runAction(h.deps);
    expect(h.summaries).toEqual([`${FORK_NOTICE}\n\n${report}`]);
    expect(result.summary).toBe(`${FORK_NOTICE}\n\n${report}`);
    expect(h.clientCalls.list).toBe(0);
    expect(h.clientCalls.create).toEqual([]);
    expect(h.clientCalls.update).toEqual([]);
    expect(outputValue(result.outputs, "nodesChanged")).toBe("5");
    expect(result.exitCode).toBe(0);
  });

  it("still scans and diffs on a fork cache miss so the summary carries the report", async () => {
    const run = await loadRun();
    const report = (await loadReport()).buildImpactReport(diffFixture());
    const h = harness({
      event: { ...sameRepoEvent(), headRepoFullName: "fork/repo" },
      baseDbExists: false,
    });
    const result = await run.runAction(h.deps);
    expect(h.order).toEqual([`checkout:${BASE_SHA}`, "scan", `checkout:${HEAD_SHA}`, "diff"]);
    expect(h.clientCalls.create).toEqual([]);
    expect(h.summaries).toEqual([`${FORK_NOTICE}\n\n${report}`]);
    expect(result.exitCode).toBe(0);
  });
});

describe("RUN-16 failure text carries the CLI stderr", () => {
  it("escapes control characters in the scan stderr", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: false,
      scan: { code: 4, stdout: "", stderr: "memory budget exceeded\nRSS 244 MiB > limit 1 MiB" },
    });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(4);
    expect(h.setFailedMessages.length).toBe(1);
    const message = h.setFailedMessages[0] ?? "";
    expect(message.includes("memory budget exceeded\\u000aRSS 244 MiB")).toBe(true);
    expect(message.includes("memory budget exceeded\nRSS 244 MiB")).toBe(false);
    expect(h.clientCalls.create).toEqual([]);
  });

  it("cuts the stderr text at 2000 characters", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: false,
      scan: { code: 4, stdout: "scan failed", stderr: `${"x".repeat(2500)}\ntainted` },
    });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(4);
    const message = h.setFailedMessages[0] ?? "";
    expect(message.includes("x".repeat(100))).toBe(true);
    expect(message.length).toBeLessThanOrEqual("Scan failed with exit 4: ".length + 2000);
    expect(message.includes("tainted")).toBe(false);
  });

  it("carries the diff stderr when the diff exits non-zero", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: true,
      diff: { code: 2, stdout: "", stderr: "not inside a git work tree: /proj" },
    });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(4);
    expect(h.setFailedMessages.length).toBe(1);
    expect(h.setFailedMessages[0]?.includes("not inside a git work tree")).toBe(true);
    expect(h.clientCalls.create).toEqual([]);
  });
});

describe("RUN-17 a throwing summary write does not reject the run", () => {
  it("still reports exit 0 with the summary on a fork when writeSummary throws", async () => {
    const run = await loadRun();
    const report = (await loadReport()).buildImpactReport(diffFixture());
    const h = harness({
      event: { ...sameRepoEvent(), headRepoFullName: "fork/repo" },
      baseDbExists: true,
      writeSummaryThrows: new Error("summary write failed"),
    });
    const result = await run.runAction(h.deps);
    expect(result.exitCode).toBe(0);
    expect(result.failed).toBe(false);
    expect(result.summary).toBe(`${FORK_NOTICE}\n\n${report}`);
    expect(outputValue(result.outputs, "nodesChanged")).toBe("5");
    expect(h.clientCalls.create).toEqual([]);
  });
});

describe("OUT-1 nodes-changed is the labeled totals sum as a decimal string", () => {
  it("sums totals nodes and skips a null-count file", async () => {
    const run = await loadRun();
    const fixture = diffFixture() as Record<string, unknown>;
    (fixture["files"] as Array<Record<string, unknown>>).push({
      path: "src/c.ts",
      gitStatus: "M",
      status: "modified",
      nodes: { added: null, removed: null, changed: null },
      edges: { added: null, removed: null, changed: null },
      deltaReason: "scan-current",
    });
    const h = harness({ baseDbExists: true, diff: { code: 0, stdout: JSON.stringify(fixture) } });
    const result = await run.runAction(h.deps);
    expect(outputValue(result.outputs, "nodesChanged")).toBe("5");
    expect(result.exitCode).toBe(0);
  });

  it("reads unknown when every changed file holds only null counts", async () => {
    const run = await loadRun();
    const unknown = {
      ref: "base-sha",
      committed: true,
      files: [
        {
          path: "src/c.ts",
          gitStatus: "M",
          status: "modified",
          nodes: { added: null, removed: null, changed: null },
          edges: { added: null, removed: null, changed: null },
          deltaReason: "scan-current",
        },
      ],
      unknown: 1,
      ignored: 0,
      totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      warnings: [],
    };
    const h = harness({ baseDbExists: true, diff: { code: 0, stdout: JSON.stringify(unknown) } });
    const result = await run.runAction(h.deps);
    expect(outputValue(result.outputs, "nodesChanged")).toBe("unknown");
    expect(result.exitCode).toBe(0);
  });
});

describe("OUT-2 edges-changed is the labeled totals sum as a decimal string", () => {
  it("sums totals edges rather than the node field", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: true });
    const result = await run.runAction(h.deps);
    expect(outputValue(result.outputs, "edgesChanged")).toBe("7");
  });

  it("reads unknown when every changed file holds only null counts", async () => {
    const run = await loadRun();
    const unknown = {
      ref: "base-sha",
      committed: true,
      files: [
        {
          path: "src/c.ts",
          gitStatus: "M",
          status: "modified",
          nodes: { added: null, removed: null, changed: null },
          edges: { added: null, removed: null, changed: null },
          deltaReason: "scan-current",
        },
      ],
      unknown: 1,
      ignored: 0,
      totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      warnings: [],
    };
    const h = harness({ baseDbExists: true, diff: { code: 0, stdout: JSON.stringify(unknown) } });
    const result = await run.runAction(h.deps);
    expect(outputValue(result.outputs, "edgesChanged")).toBe("unknown");
  });
});

describe("OUT-3 impact-report equals the built report", () => {
  it("matches buildImpactReport and reports zero totals as 0", async () => {
    const run = await loadRun();
    const zero = {
      ref: "base-sha",
      committed: true,
      files: [],
      unknown: 0,
      ignored: 0,
      totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      warnings: [],
    };
    const h = harness({ baseDbExists: true, diff: { code: 0, stdout: JSON.stringify(zero) } });
    const result = await run.runAction(h.deps);
    expect(result.outputs.impactReport).toBe((await loadReport()).buildImpactReport(zero));
    expect(outputValue(result.outputs, "nodesChanged")).toBe("0");
    expect(outputValue(result.outputs, "edgesChanged")).toBe("0");
  });

  it("caps a large body at 60000 characters with the truncation notice", async () => {
    const run = await loadRun();
    const files = [];
    for (let index = 0; index < 3000; index++) {
      files.push({
        path: `src/file-${index}.ts`,
        gitStatus: "M",
        status: "modified",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 2, removed: 0 },
      });
    }
    const large = {
      ref: "base-sha",
      committed: true,
      files,
      unknown: 0,
      ignored: 0,
      totals: { nodes: { added: 3000, removed: 0, changed: 0 }, edges: { added: 6000, removed: 0 } },
      warnings: [],
    };
    const h = harness({
      baseDbExists: true,
      diff: { code: 0, stdout: JSON.stringify(large) },
      runUrl: "https://example.test/run/1",
    });
    const result = await run.runAction(h.deps);
    expect(result.outputs.impactReport).toBe(
      (await loadReport()).buildImpactReport(large, { runUrl: "https://example.test/run/1" })
    );
    expect(result.outputs.impactReport.length).toBeLessThanOrEqual(60000);
    expect(result.outputs.impactReport.includes("Report truncated")).toBe(true);
  });
});
