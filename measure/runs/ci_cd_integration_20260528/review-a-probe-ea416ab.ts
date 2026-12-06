/**
 * Review A real-data probe for Phase 2 (ci_cd_integration_20260528).
 *
 * Stage 1: runAction with the real CLI runner, the real diff --json, and a fake
 * GitHub client on a copied scratch project. The posted body must equal
 * buildImpactReport(real diff JSON).
 *
 * Stage 2: runAction with a relative working-directory ("apps/x") on a copied
 * monorepo-shaped project, and record the scan argv and cwd that reach the real
 * CLI. The probe prints the resulting DB node count and the run exit code.
 *
 * Scratch only: no repository file is written and no network call is made.
 */
import { rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { runAction } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-run.ts";
import { buildImpactReport } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts";

const CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const ROOT = "/home/daniebo/.cache/repo-graph-scratch/review-a-ea416ab/probe";
const PROJ = `${ROOT}/proj`;
const WD_PARENT = `${ROOT}/wd`;
const RUN_URL = "https://example.test/run/1";

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function spawnCli(argv: string[], cwd: string): { code: number; stdout: string } {
  const proc = Bun.spawnSync([process.execPath, CLI, ...argv.slice(1)], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: proc.exitCode ?? -1, stdout: decode(proc.stdout) };
}

function git(args: string[], cwd: string): string {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return decode(proc.stdout);
}

function nodeCount(dbPath: string): number | string {
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      const row = db.query("SELECT COUNT(*) AS n FROM nodes").get() as { n: number };
      return row.n;
    } finally {
      db.close();
    }
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

interface Harness {
  calls: { list: number; create: string[]; update: Array<{ id: number; body: string }> };
  cli: Array<{ argv: string[]; cwd: string }>;
  setFailed: string[];
  summaries: string[];
}

function makeHarness(): Harness {
  return { calls: { list: 0, create: [], update: [] }, cli: [], setFailed: [], summaries: [] };
}

function makeDeps(
  h: Harness,
  env: Record<string, string | undefined>,
  event: { repository: string; headRepoFullName: string; baseSha: string; headSha: string },
  baseDbExists: boolean,
  baseDbPath: string,
): Parameters<typeof runAction>[0] {
  return {
    env,
    event,
    client: {
      async listComments() {
        h.calls.list += 1;
        return [];
      },
      async createComment(body: string) {
        h.calls.create.push(body);
        return { id: 9001, body };
      },
      async updateComment(id: number, body: string) {
        h.calls.update.push({ id, body });
        return { id, body };
      },
    },
    runCli: async (argv, opts) => {
      h.cli.push({ argv: [...argv], cwd: opts.cwd });
      return spawnCli(argv, opts.cwd);
    },
    readFile: async () => "",
    baseDbExists,
    baseDbPath,
    binaryPath: "/action/bin/repo-graph",
    setFailed: (message) => {
      h.setFailed.push(message);
    },
    writeSummary: (text) => {
      h.summaries.push(text);
    },
    runUrl: RUN_URL,
  };
}

const baseSha = git(["rev-parse", "HEAD"], PROJ).trim();
const wdBaseSha = git(["rev-parse", "HEAD"], `${WD_PARENT}/apps/x`).trim();

// Stage 1: default working directory (absolute project path).
rmSync(`${ROOT}/base.db`, { force: true });
const h1 = makeHarness();
const stage1 = await runAction(
  makeDeps(
    h1,
    {
      "INPUT_GITHUB-TOKEN": "probe-token",
      "INPUT_BASE-REF": baseSha,
      "INPUT_WORKING-DIRECTORY": PROJ,
    },
    { repository: "owner/repo", headRepoFullName: "owner/repo", baseSha, headSha: "head-sha" },
    false,
    `${ROOT}/base.db`,
  ),
);
const independentDiff = spawnCli(["repo-graph", "diff", `${ROOT}/base.db`, baseSha, "--json"], PROJ);
let independentReport: Record<string, unknown> | undefined;
try {
  independentReport = JSON.parse(independentDiff.stdout) as Record<string, unknown>;
} catch {
  independentReport = undefined;
}
const expectedBody = independentReport ? buildImpactReport(independentReport, { runUrl: RUN_URL }) : "";
const posted = h1.calls.create[0];
console.log(JSON.stringify({
  stage: 1,
  baseSha,
  runExit: stage1.exitCode,
  outputs: stage1.outputs,
  setFailed: h1.setFailed,
  cliCalls: h1.cli.map((call) => ({ argv: call.argv, cwd: call.cwd })),
  independentDiffExit: independentDiff.code,
  postedBodyEqualsBuildImpactReport: posted === expectedBody,
  postedBodyEqualsOutput: posted === stage1.outputs.impactReport,
  postedBodyLength: posted?.length ?? 0,
  diffFileCount: Array.isArray(independentReport?.["files"]) ? (independentReport?.["files"] as unknown[]).length : null,
}));

// Stage 2: relative working directory on a monorepo-shaped copy.
process.chdir(WD_PARENT);
rmSync(`${ROOT}/wd-base.db`, { force: true });
rmSync(`${ROOT}/wd-correct.db`, { force: true });
const h2 = makeHarness();
const stage2 = await runAction(
  makeDeps(
    h2,
    {
      "INPUT_GITHUB-TOKEN": "probe-token",
      "INPUT_BASE-REF": wdBaseSha,
      "INPUT_WORKING-DIRECTORY": "apps/x",
    },
    { repository: "owner/repo", headRepoFullName: "owner/repo", baseSha: wdBaseSha, headSha: "head-sha" },
    false,
    `${ROOT}/wd-base.db`,
  ),
);
const scanCall = h2.cli.find((call) => call.argv.includes("scan"));
spawnCli(["repo-graph", "scan", ".", `${ROOT}/wd-correct.db`], `${WD_PARENT}/apps/x`);
const option = (name: string): string | undefined => {
  const index = scanCall?.argv.indexOf(name) ?? -1;
  return index >= 0 ? scanCall?.argv[index + 1] : undefined;
};
console.log(JSON.stringify({
  stage: 2,
  workingDirectoryInput: "apps/x",
  processCwd: WD_PARENT,
  scanArgv: scanCall?.argv ?? null,
  scanCwd: scanCall?.cwd ?? null,
  scanProjectArgument: option("scan"),
  nodeCountOfRunActionDb: nodeCount(`${ROOT}/wd-base.db`),
  nodeCountOfCorrectScan: nodeCount(`${ROOT}/wd-correct.db`),
  runExit: stage2.exitCode,
  failed: stage2.failed,
  setFailed: h2.setFailed,
  commentCalls: h2.calls,
}));
