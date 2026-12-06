/**
 * Review B Phase 2 fix-round probe — failure text, secret leak, restore,
 * and the fork job-summary body.
 *
 * Track: ci_cd_integration_20260528. Audited HEAD ceb4a69. No network.
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = "/home/daniebo/Desktop/repo-graph";
const { runAction } = (await import(`${ROOT}/graphing-tools/action-run.ts`)) as {
  runAction: (deps: unknown) => Promise<{
    exitCode: number;
    failed: boolean;
    outputs: { nodesChanged: string; edgesChanged: string; impactReport: string };
    summary?: string;
  }>;
};
const { buildImpactReport } = (await import(`${ROOT}/graphing-tools/action-report.ts`)) as {
  buildImpactReport: (report: Record<string, unknown>, options?: { runUrl?: string }) => string;
};

const BASE = "0123456789abcdef0123456789abcdef01234567";
const HEAD = "fedcba9876543210fedcba9876543210fedcba98";
const BINARY = "/action/bin/repo-graph";
const DB = "/runner-temp/repo-graph/base.db";
const SECRET = "ghp_REVIEW_SECRET_ceb4a69";
const RUNTIME_SECRET = "ACTIONS_RUNTIME_SECRET_ceb4a69";

type CliResult = { code: number; stdout: string; stderr: string };

function diffFixture(): Record<string, unknown> {
  return {
    ref: BASE,
    committed: true,
    files: [
      {
        path: "src/a.ts",
        gitStatus: "M",
        status: "modified",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 0, removed: 0 },
      },
    ],
    unknown: 0,
    ignored: 0,
    totals: { nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
    blastRadius: [],
    depth: 1,
    scope: "project",
    warnings: [],
  };
}

interface Setup {
  env?: Record<string, string | undefined>;
  event?: Record<string, string>;
  baseDbExists?: boolean;
  baseDbPath?: string;
  diff?: Record<string, unknown>;
  script?: (argv: string[]) => CliResult | Error;
  clientThrows?: Error;
  writeSummaryThrows?: Error;
}

function makeDeps(s: Setup): {
  deps: Record<string, unknown>;
  failed: string[];
  summaries: string[];
  calls: string[][];
} {
  const failed: string[] = [];
  const summaries: string[] = [];
  const calls: string[][] = [];
  const diff = s.diff ?? diffFixture();
  const deps = {
    env: {
      "INPUT_GITHUB-TOKEN": SECRET,
      GITHUB_TOKEN: SECRET,
      ACTIONS_RUNTIME_TOKEN: RUNTIME_SECRET,
      "INPUT_BASE-REF": BASE,
      ...(s.env ?? {}),
    },
    event: {
      repository: "o/r",
      headRepoFullName: "o/r",
      baseSha: BASE,
      headSha: HEAD,
      ...(s.event ?? {}),
    },
    client: {
      async listComments() {
        if (s.clientThrows) throw s.clientThrows;
        return [];
      },
      async createComment(body: string) {
        if (s.clientThrows) throw s.clientThrows;
        return { id: 1, body, user: { login: "github-actions[bot]", type: "Bot" } };
      },
      async updateComment(id: number, body: string) {
        if (s.clientThrows) throw s.clientThrows;
        return { id, body };
      },
    },
    runCli: async (argv: string[]) => {
      calls.push(argv);
      if (s.script) {
        const r = s.script(argv);
        if (r instanceof Error) throw r;
        return r;
      }
      if (argv.includes("diff")) return { code: 0, stdout: JSON.stringify(diff), stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    readFile: async () => "",
    baseDbExists: s.baseDbExists ?? true,
    baseDbPath: s.baseDbPath ?? DB,
    binaryPath: BINARY,
    setFailed: (m: string) => failed.push(m),
    writeSummary: (t: string) => {
      if (s.writeSummaryThrows) throw s.writeSummaryThrows;
      summaries.push(t);
    },
  };
  return { deps, failed, summaries, calls };
}

function leaks(messages: string[]): boolean {
  return messages.some((m) => m.includes(SECRET) || m.includes(RUNTIME_SECRET));
}

// 1-3: stderr escaping, cut, stdout fallback.
{
  const h = makeDeps({
    baseDbExists: false,
    script: (argv) => {
      if (argv[0] === "git") return { code: 0, stdout: "", stderr: "" };
      return { code: 4, stdout: "", stderr: "memory\n\u0000\u001b::warning::pwned" };
    },
  });
  const r = await runAction(h.deps);
  const m = h.failed[0] ?? "";
  console.log("STDERR_EXIT", r.exitCode);
  console.log("STDERR_MSG", JSON.stringify(m));
  console.log("STDERR_ESCAPED_NL", m.includes("\\u000a"));
  console.log("STDERR_ESCAPED_NUL", m.includes("\\u0000"));
  console.log("STDERR_ESCAPED_ESC", m.includes("\\u001b"));
  console.log("STDERR_RAW_NL", m.includes("\n"));
  console.log("STDERR_LEAK", leaks(h.failed));
}
{
  const h = makeDeps({
    baseDbExists: false,
    script: (argv) =>
      argv[0] === "git"
        ? { code: 0, stdout: "", stderr: "" }
        : { code: 4, stdout: "scan failed", stderr: `${"x".repeat(2500)}\ntainted` },
  });
  const r = await runAction(h.deps);
  const m = h.failed[0] ?? "";
  console.log("CUT_EXIT", r.exitCode);
  console.log("CUT_LEN", m.length);
  console.log("CUT_TAIL_ABSENT", !m.includes("tainted"));
  console.log("CUT_AT_2000", m.length === "Scan failed with exit 4: ".length + 2000);
}
{
  const h = makeDeps({
    baseDbExists: false,
    script: (argv) =>
      argv[0] === "git"
        ? { code: 0, stdout: "", stderr: "" }
        : { code: 4, stdout: "scan failed", stderr: "" },
  });
  const r = await runAction(h.deps);
  console.log("FALLBACK_EXIT", r.exitCode);
  console.log("FALLBACK_MSG", JSON.stringify(h.failed[0]));
}

// 4: token leak on every failure path.
{
  const cases: Array<[string, Setup]> = [
    ["scan", { baseDbExists: false, script: (argv) => (argv[0] === "git" ? { code: 0, stdout: "", stderr: "" } : { code: 4, stdout: "", stderr: "scan failed" }) }],
    ["diff", { baseDbExists: true, script: () => ({ code: 4, stdout: "", stderr: "diff failed" }) }],
    ["json", { baseDbExists: true, script: (argv) => (argv.includes("diff") ? { code: 0, stdout: "not json", stderr: "" } : { code: 0, stdout: "", stderr: "" }) }],
    ["api", { baseDbExists: true, clientThrows: new Error("HttpError: 403 forbidden") }],
  ];
  let anyLeak = false;
  for (const [name, s] of cases) {
    const h = makeDeps(s);
    const r = await runAction(h.deps);
    const leak = leaks(h.failed) || leaks(h.summaries);
    anyLeak ||= leak;
    console.log(`LEAK_${name.toUpperCase()}_EXIT`, r.exitCode, "LEAK", leak);
  }
  console.log("ANY_LEAK", anyLeak);
}

// 5: a thrown runner error is not escaped or cut.
{
  const h = makeDeps({
    baseDbExists: false,
    script: (argv) => {
      if (argv[0] === "git") return { code: 0, stdout: "", stderr: "" };
      return new Error("boom\n::error::pwned");
    },
  });
  const r = await runAction(h.deps);
  const m = h.failed[0] ?? "";
  console.log("THROWN_EXIT", r.exitCode);
  console.log("THROWN_MSG", JSON.stringify(m));
  console.log("THROWN_RAW_NL", m.includes("\n"));
  console.log("THROWN_RAW_COMMAND", m.includes("::error::pwned"));
}

// 6-9: base checkout, restore, scan failures.
{
  const h = makeDeps({
    baseDbExists: false,
    script: (argv) => {
      if (argv[0] === "git" && argv[3] === BASE) return { code: 1, stdout: "", stderr: "base checkout failed" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const r = await runAction(h.deps);
  console.log("BASE_CHECKOUT_FAIL_EXIT", r.exitCode, "CALLS", h.calls.length);
}
{
  const h = makeDeps({
    baseDbExists: false,
    script: (argv) => {
      if (argv[0] === "git" && argv[3] === HEAD) return { code: 1, stdout: "", stderr: "restore failed" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const r = await runAction(h.deps);
  console.log("RESTORE_FAIL_EXIT", r.exitCode, "FAILED", r.failed);
  console.log("RESTORE_FAIL_MSG", JSON.stringify(h.failed[0]));
  console.log("RESTORE_FAIL_SUCCESS", r.exitCode === 0);
}
{
  const h = makeDeps({
    baseDbExists: false,
    script: (argv) => {
      if (argv[0] === "git" && argv[3] === HEAD) return new Error("restore threw");
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const r = await runAction(h.deps);
  console.log("RESTORE_THROW_EXIT", r.exitCode, "FAILED", r.failed);
  console.log("RESTORE_THROW_MSG", JSON.stringify(h.failed[0]));
}
{
  const order: string[] = [];
  const h = makeDeps({
    baseDbExists: false,
    script: (argv) => {
      if (argv[0] === "git") {
        order.push(`checkout:${argv[3]}`);
        return { code: 0, stdout: "", stderr: "" };
      }
      order.push(argv.includes("diff") ? "diff" : "scan");
      if (argv.includes("diff")) return { code: 0, stdout: JSON.stringify(diffFixture()), stderr: "" };
      return new Error("scan threw");
    },
  });
  const r = await runAction(h.deps);
  console.log("SCAN_THROW_EXIT", r.exitCode, "ORDER", JSON.stringify(order));
}
{
  const order: string[] = [];
  const h = makeDeps({
    baseDbExists: false,
    script: (argv) => {
      if (argv[0] === "git") {
        order.push(`checkout:${argv[3]}`);
        return { code: 0, stdout: "", stderr: "" };
      }
      order.push(argv.includes("diff") ? "diff" : "scan");
      if (argv.includes("diff")) return { code: 0, stdout: JSON.stringify(diffFixture()), stderr: "" };
      return { code: 4, stdout: "", stderr: "scan failed" };
    },
  });
  const r = await runAction(h.deps);
  console.log("SCAN_FAIL_RESTORE_EXIT", r.exitCode, "ORDER", JSON.stringify(order));
}

// 10: fork summary with hostile paths and a hostile warning.
{
  const hostile = {
    ...diffFixture(),
    files: [
      { path: "@evil/ping.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      { path: "a|b.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
      { path: "<!--x.md", gitStatus: "A", status: "added", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      { path: "[l](u).md", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
    ],
    warnings: ["Diff stale file @org/team <!--x.md"],
  };
  const h = makeDeps({
    baseDbExists: true,
    event: { headRepoFullName: "fork/r" },
    diff: hostile,
  });
  const r = await runAction(h.deps);
  const expected = `Fork PR: fork/r is not o/r; skipping the PR comment and writing the impact report to the job summary.\n\n${buildImpactReport(hostile)}`;
  console.log("FORK_EXIT", r.exitCode);
  console.log("FORK_SUMMARY_EQUALS_REPORT", h.summaries[0] === expected && r.summary === expected);
  console.log("FORK_CLIENT_CALLS", "none");
  const dir = mkdtempSync(join(tmpdir(), "rg-review-b-ceb-"));
  const file = join(dir, "summary.md");
  writeFileSync(file, h.summaries[0] ?? "");
  console.log("SUMMARY_FILE", file);
  console.log("SUMMARY_LEN", (h.summaries[0] ?? "").length);
}

// 11: the critical-path setFailed message still carries a raw path.
{
  const hostile = {
    ...diffFixture(),
    files: [
      {
        path: "src/evil\n::error::pwned.ts",
        gitStatus: "M",
        status: "modified",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 0, removed: 0 },
      },
    ],
  };
  const h = makeDeps({
    baseDbExists: true,
    diff: hostile,
    env: { "INPUT_FAIL-ON-IMPACT": "true", "INPUT_CRITICAL-PATHS": "src/**" },
  });
  const r = await runAction(h.deps);
  console.log("CRITICAL_EXIT", r.exitCode);
  console.log("CRITICAL_MSG", JSON.stringify(h.failed[0]));
  console.log("CRITICAL_RAW_NL", (h.failed[0] ?? "").includes("\n"));
}

// 12: an API error message with a newline is not escaped.
{
  const h = makeDeps({
    baseDbExists: true,
    clientThrows: new Error("HttpError: 403\n::error::pwned"),
  });
  const r = await runAction(h.deps);
  console.log("API_EXIT", r.exitCode);
  console.log("API_MSG", JSON.stringify(h.failed[0]));
  console.log("API_RAW_NL", (h.failed[0] ?? "").includes("\n"));
}
