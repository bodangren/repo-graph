/**
 * Review A real-git probe for the Phase 2 fix round (ci_cd_integration_20260528).
 *
 * Stages:
 *   1. main: cache miss in apps/x with a detached HEAD. Checks the call order,
 *      that the base DB holds the base commit, that HEAD returns to the head
 *      commit, that the worktree is clean, and that the posted body equals
 *      buildImpactReport of the real diff --json.
 *   2. refmismatch: GITHUB_BASE_REF points at the head commit, so the diff ref
 *      differs from the scanned base; records the report file count.
 *   3. dirty: a dirty file that differs between base and head; records the
 *      base-checkout failure, the head, and the worktree status.
 *   4. restore: a valid hex head SHA that is absent; records the restore
 *      failure, the head after the run, and the call list.
 *   5. shallow: a --depth 1 clone that lacks the base commit; records the
 *      base-checkout failure and the head.
 *
 * Scratch only: no repository file is written and no network call is made.
 */
import { rmSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { runAction } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-run.ts";
import { buildImpactReport } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts";

const CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const ROOT = "/home/daniebo/.cache/repo-graph-scratch/review-a-ceb4a69/realgit";
const BASE = "881096d9d6be17ca5f44600c10c7e33ca9e494cb";
const HEAD = "765d59ac11e8785be2934df454a0c2e8c936a25d";
const BOGUS_HEAD = "0123456789abcdef0123456789abcdef01234567";
const RUN_URL = "https://example.test/run/1";

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function spawn(argv: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  return { code: proc.exitCode ?? -1, stdout: decode(proc.stdout), stderr: decode(proc.stderr) };
}

function git(args: string[], cwd: string): string {
  const result = spawn(["git", ...args], cwd);
  return result.stdout.trim();
}

function realCli(args: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  return spawn([process.execPath, CLI, ...args], cwd);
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
  calls: Array<{ argv: string[]; cwd: string; code: number }>;
  setFailed: string[];
  summaries: string[];
  create: string[];
  update: Array<{ id: number; body: string }>;
  list: number;
}

function makeHarness(): Harness {
  return { calls: [], setFailed: [], summaries: [], create: [], update: [], list: 0 };
}

function makeDeps(
  h: Harness,
  env: Record<string, string | undefined>,
  event: { repository: string; headRepoFullName: string; baseSha: string; headSha: string },
  baseDbPath: string,
): Parameters<typeof runAction>[0] {
  return {
    env,
    event,
    client: {
      async listComments() {
        h.list += 1;
        return [];
      },
      async createComment(body: string) {
        h.create.push(body);
        return { id: 9001, body, user: { login: "repo-graph-bot", type: "Bot" } };
      },
      async updateComment(id: number, body: string) {
        h.update.push({ id, body });
        return { id, body, user: { login: "repo-graph-bot", type: "Bot" } };
      },
    },
    runCli: async (argv, opts) => {
      const result = argv[0] === "git"
        ? spawn(["git", ...argv.slice(1)], opts.cwd)
        : realCli(argv.slice(1), opts.cwd);
      h.calls.push({ argv: [...argv], cwd: opts.cwd, code: result.code });
      return result;
    },
    readFile: async () => "",
    baseDbExists: false,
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

function state(stageDir: string): { head: string; status: string; branch: string } {
  const cwd = `${stageDir}/apps/x`;
  return {
    head: git(["rev-parse", "HEAD"], cwd),
    status: git(["status", "--porcelain"], cwd),
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"], cwd),
  };
}

async function stageMain(): Promise<void> {
  const dir = `${ROOT}/proj`;
  const db = `${ROOT}/main.db`;
  rmSync(db, { force: true });
  process.chdir(dir);
  const h = makeHarness();
  const result = await runAction(makeDeps(
    h,
    { "INPUT_GITHUB-TOKEN": "t", "INPUT_BASE-REF": BASE, "INPUT_WORKING-DIRECTORY": "apps/x" },
    { repository: "owner/repo", headRepoFullName: "owner/repo", baseSha: BASE, headSha: HEAD },
    db,
  ));
  const s = state(dir);
  const independent = realCli(["diff", db, BASE, "--json"], `${dir}/apps/x`);
  let expected = "";
  let diffFiles: unknown = null;
  try {
    const report = JSON.parse(independent.stdout) as Record<string, unknown>;
    expected = buildImpactReport(report, { runUrl: RUN_URL });
    diffFiles = Array.isArray(report["files"]) ? (report["files"] as unknown[]).length : null;
  } catch {
    expected = "";
  }
  const posted = h.create[0];
  console.log(JSON.stringify({
    stage: "main",
    runExit: result.exitCode,
    failed: result.failed,
    setFailed: h.setFailed,
    callOrder: h.calls.map((call) => call.argv[0] === "git" ? `git:${call.argv[3]}` : (call.argv.includes("scan") ? "scan" : "diff")),
    callDetails: h.calls,
    headAfter: s.head,
    expectedHead: HEAD,
    branchAfter: s.branch,
    statusAfter: s.status,
    dbNodes: nodeCount(db),
    independentDiffExit: independent.code,
    diffFileCount: diffFiles,
    postedBodyEqualsBuildImpactReport: posted === expected,
    postedBodyEqualsOutput: posted === result.outputs.impactReport,
    postedBodyLength: posted?.length ?? 0,
    summaryCalls: h.summaries.length,
  }));
}

async function stageRefMismatch(): Promise<void> {
  const dir = `${ROOT}/proj`;
  const db = `${ROOT}/refmismatch.db`;
  rmSync(db, { force: true });
  process.chdir(dir);
  const h = makeHarness();
  const result = await runAction(makeDeps(
    h,
    { "INPUT_GITHUB-TOKEN": "t", "INPUT_WORKING-DIRECTORY": "apps/x", GITHUB_BASE_REF: HEAD },
    { repository: "owner/repo", headRepoFullName: "owner/repo", baseSha: BASE, headSha: HEAD },
    db,
  ));
  const posted = h.create[0] ?? "";
  const diffCall = h.calls.find((call) => call.argv.includes("diff"));
  console.log(JSON.stringify({
    stage: "refmismatch",
    runExit: result.exitCode,
    diffRef: diffCall?.argv[3] ?? null,
    scannedBaseSha: BASE,
    postedBodyLength: posted.length,
    nodesChanged: result.outputs.nodesChanged,
    fileRowCount: (posted.match(/^\| `/gm) ?? []).length,
  }));
}

async function stageDirty(): Promise<void> {
  const dir = `${ROOT}/dirty`;
  const db = `${ROOT}/dirty.db`;
  rmSync(db, { force: true });
  writeFileSync(`${dir}/apps/x/src/a.ts`, "export const dirtyWorkingTree = 1;\n");
  const before = state(dir);
  process.chdir(dir);
  const h = makeHarness();
  const result = await runAction(makeDeps(
    h,
    { "INPUT_GITHUB-TOKEN": "t", "INPUT_BASE-REF": BASE, "INPUT_WORKING-DIRECTORY": "apps/x" },
    { repository: "owner/repo", headRepoFullName: "owner/repo", baseSha: BASE, headSha: HEAD },
    db,
  ));
  const after = state(dir);
  console.log(JSON.stringify({
    stage: "dirty",
    headBefore: before.head,
    statusBefore: before.status,
    runExit: result.exitCode,
    failed: result.failed,
    setFailed: h.setFailed,
    calls: h.calls.map((call) => call.argv.join(" ")),
    headAfter: after.head,
    statusAfter: after.status,
    dbNodes: nodeCount(db),
  }));
}

async function stageRestore(): Promise<void> {
  const dir = `${ROOT}/restore`;
  const db = `${ROOT}/restore.db`;
  rmSync(db, { force: true });
  process.chdir(dir);
  const h = makeHarness();
  const result = await runAction(makeDeps(
    h,
    { "INPUT_GITHUB-TOKEN": "t", "INPUT_BASE-REF": BASE, "INPUT_WORKING-DIRECTORY": "apps/x" },
    { repository: "owner/repo", headRepoFullName: "owner/repo", baseSha: BASE, headSha: BOGUS_HEAD },
    db,
  ));
  const after = state(dir);
  console.log(JSON.stringify({
    stage: "restore",
    runExit: result.exitCode,
    failed: result.failed,
    setFailed: h.setFailed,
    callOrder: h.calls.map((call) => call.argv[0] === "git" ? `git:${call.argv[3]}` : (call.argv.includes("scan") ? "scan" : "diff")),
    headAfter: after.head,
    baseSha: BASE,
    statusAfter: after.status,
    dbNodes: nodeCount(db),
  }));
}

async function stageShallow(): Promise<void> {
  const dir = `${ROOT}/shallow`;
  const db = `${ROOT}/shallow.db`;
  rmSync(dir, { recursive: true, force: true });
  rmSync(db, { force: true });
  const clone = spawn(["git", "clone", "--depth", "1", `file://${ROOT}/proj`, dir], ROOT);
  if (clone.code !== 0) {
    console.log(JSON.stringify({ stage: "shallow", cloneExit: clone.code, cloneStderr: clone.stderr.trim() }));
    return;
  }
  const basePresent = spawn(["git", "cat-file", "-e", BASE], dir).code === 0;
  const before = state(dir);
  process.chdir(dir);
  const h = makeHarness();
  const result = await runAction(makeDeps(
    h,
    { "INPUT_GITHUB-TOKEN": "t", "INPUT_BASE-REF": BASE, "INPUT_WORKING-DIRECTORY": "apps/x" },
    { repository: "owner/repo", headRepoFullName: "owner/repo", baseSha: BASE, headSha: HEAD },
    db,
  ));
  const after = state(dir);
  console.log(JSON.stringify({
    stage: "shallow",
    cloneExit: clone.code,
    baseCommitPresent: basePresent,
    headBefore: before.head,
    runExit: result.exitCode,
    failed: result.failed,
    setFailed: h.setFailed,
    calls: h.calls.map((call) => call.argv.join(" ")),
    headAfter: after.head,
    statusAfter: after.status,
    dbNodes: nodeCount(db),
  }));
}

await stageMain();
await stageRefMismatch();
await stageDirty();
await stageRestore();
await stageShallow();
