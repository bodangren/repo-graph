import { describe, expect, it } from "bun:test";

/**
 * Phase 2 Red — failing run-logic tests for the action
 * (RUN-1 to RUN-12, OUT-1 to OUT-3).
 *
 * Track: ci_cd_integration_20260528. Strategy: test-strategy.md section 9.
 * Every test fails at Red: `graphing-tools/action-run.ts` is absent, so the
 * loader throws the named missing-module error. No test type-imports the new
 * module, so `bun run typecheck` stays green. The diff JSON is an in-memory
 * fixture that matches the shipped `diff.ts` shape; the CLI, the file reader,
 * the GitHub client, `setFailed`, and the summary writer are injected fakes.
 * No network call, no token, no file write.
 *
 * Contract names Green must provide (strategy sections 7.1, 7.2, 7.5):
 *   `runAction(deps): Promise<ActionResult>`.
 *   `deps.env` holds the hyphenated runner keys (`INPUT_BASE-REF`,
 *     `INPUT_WORKING-DIRECTORY`, `INPUT_GITHUB-TOKEN`, `INPUT_COMMENT-ON-PR`,
 *     `INPUT_FAIL-ON-IMPACT`, `INPUT_CRITICAL-PATHS`) plus `GITHUB_BASE_REF`.
 *   `deps.event` holds `{ repository, headRepoFullName, baseSha, headSha }`.
 *   `deps.client` is the `GitHubClient` of `action-github.ts`:
 *     `listComments({ per_page, page })`, `createComment(body)`,
 *     `updateComment(id, body)`.
 *   `deps.runCli(argv, { cwd })` returns `{ code, stdout }`; Green calls it
 *     with `[binaryPath, "scan", workingDirectory, baseDbPath]` for the base
 *     scan and `[binaryPath, "diff", baseDbPath, baseRef, "--json"]` for the
 *     diff, both with `cwd` equal to the working directory. The build is
 *     never a `runCli` call.
 *   `deps.readFile(path)` is accepted and never called when `event` is
 *     supplied: `runAction` performs no filesystem read outside `runCli`.
 *   `deps.baseDbExists` skips the base scan when true; `deps.baseDbPath` is
 *     the cache path used as the scan output and the diff positional.
 *   `deps.setFailed(message)` records the failure; `deps.writeSummary(text)`
 *     records the job summary; `deps.runUrl` feeds the truncation notice.
 *   `ActionResult` holds `exitCode` (`0 | 1 | 2 | 4`), `outputs` with
 *     `nodesChanged`, `edgesChanged`, `impactReport`, `failed` (whether
 *     `setFailed` ran), and an optional `summary`.
 *   Base ref: `INPUT_BASE-REF`, else `GITHUB_BASE_REF`, else `event.baseSha`.
 *     Empty, whitespace-only, or leading-`-` is a usage error (exit 2, no
 *     scan, no diff, no client call, one `setFailed` whose message starts
 *     with `Usage:`). A non-`true`/`false` boolean input is the same error.
 *   Scan: any nonzero exit is a failure (exit 4, no comment, one `setFailed`).
 *   Diff: exit 1 is success with the stale-file signal kept as a warning;
 *     any other nonzero exit or an unparsable stdout is a failure (exit 4,
 *     no comment, one `setFailed`). A parsed JSON object without `totals`
 *     is a failure (exit 4, no comment, one `setFailed`).
 *   Same-repo head with `comment-on-pr: true` upserts the report body built
 *     by the real `buildImpactReport` through the real `upsertComment`.
 *   Fork head (`headRepoFullName !== repository`) still scans and diffs and
 *     sets the outputs, but makes zero client calls, writes one job summary
 *     notice that names the fork, and succeeds.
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

interface GhComment {
  id: number;
  body: string;
}

interface GitHubClient {
  listComments(opts: { per_page: number; page: number }): Promise<GhComment[]>;
  createComment(body: string): Promise<GhComment>;
  updateComment(id: number, body: string): Promise<GhComment>;
}

interface CliResult {
  code: number;
  stdout: string;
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
    baseSha: "base-sha",
    headSha: "head-sha",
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
  scan?: CliResult;
  diff?: CliResult;
  clientPages?: GhComment[][];
  clientThrows?: Error;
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
      if (argv.includes("scan")) {
        order.push("scan");
        return options.scan ?? { code: 0, stdout: "" };
      }
      order.push("diff");
      if (options.diff !== undefined) return options.diff;
      return { code: 0, stdout: JSON.stringify(diffFixture()) };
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

describe("RUN-1 same-repo head scans, diffs, and upserts in order", () => {
  it("runs scan then diff then comment, sets the fixture outputs, and exits 0", async () => {
    const run = await loadRun();
    const h = harness();
    const result = await run.runAction(h.deps);
    expect(h.order).toEqual(["scan", "diff", "comment"]);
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
  it("runs the diff with the DB path and never scans", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: true });
    const result = await run.runAction(h.deps);
    const kinds = h.cliCalls.map((call) => (call.argv.includes("scan") ? "scan" : "diff"));
    expect(kinds).toEqual(["diff"]);
    expect(h.cliCalls[0]?.argv).toContain(DB_PATH);
    expect(result.exitCode).toBe(0);
  });
});

describe("RUN-4 cache miss means a base scan with the shipped binary path", () => {
  it("scans before the diff in the working directory", async () => {
    const run = await loadRun();
    const h = harness({ baseDbExists: false });
    const result = await run.runAction(h.deps);
    expect(h.order).toEqual(["scan", "diff", "comment"]);
    const scan = h.cliCalls[0];
    expect(scan?.argv[0]).toBe(BINARY);
    expect(scan?.argv).toContain("scan");
    expect(scan?.argv).toContain(DB_PATH);
    expect(scan?.cwd).toBe(".");
    const diff = h.cliCalls[1];
    expect(diff?.argv[0]).toBe(BINARY);
    expect(diff?.argv).toContain("diff");
    expect(diff?.argv).toContain(DB_PATH);
    expect(diff?.argv).toContain("base-sha");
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

describe("RUN-12 working directory reaches the scan and the diff", () => {
  it("runs both CLIs in apps/x and never runs a build", async () => {
    const run = await loadRun();
    const h = harness({
      baseDbExists: false,
      env: { "INPUT_GITHUB-TOKEN": "token", "INPUT_WORKING-DIRECTORY": "apps/x" },
    });
    const result = await run.runAction(h.deps);
    expect(h.cliCalls.length).toBe(2);
    for (const call of h.cliCalls) {
      expect(call.cwd).toBe("apps/x");
      expect(call.argv[0]).toBe(BINARY);
    }
    expect(h.cliCalls[0]?.argv).toContain("apps/x");
    expect(h.cliCalls.some((call) => call.argv.includes("build"))).toBe(false);
    expect(result.exitCode).toBe(0);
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
