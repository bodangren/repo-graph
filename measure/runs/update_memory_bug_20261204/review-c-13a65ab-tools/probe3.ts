/**
 * Review C probe 3: fallback path, ceiling, batches field, old comparison.
 *
 * Usage: TMPDIR=<own> bun probe3.ts <scratch-root>
 */
import { spawnSync } from "child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "fs";
import { join } from "path";

const scratch = process.argv[2];
if (!scratch) throw new Error("Usage: probe3.ts <scratch-root>");

const head = join(scratch, "head", "graphing-tools", "repo-graph.ts");
const old = join(scratch, "old", "graphing-tools", "repo-graph.ts");
const work = join(scratch, "work");
const project = join(scratch, "project40");
const tmp = join(scratch, "tmp");
mkdirSync(work, { recursive: true });

interface Row {
  name: string;
  cli: "head" | "old";
  argv: string[];
  env: Record<string, string>;
  exit: number | null;
  stdout: string;
  stderr: string;
}

const rows: Row[] = [];

function run(name: string, cli: "head" | "old", argv: string[], env: Record<string, string> = {}): Row {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) base[key] = value;
  }
  const result = spawnSync("bun", [cli === "head" ? head : old, ...argv], {
    cwd: work,
    env: { ...base, TMPDIR: tmp, NO_COLOR: "1", ...env },
    encoding: "utf8",
    timeout: 120_000,
  });
  const row = {
    name,
    cli,
    argv,
    env,
    exit: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
  rows.push(row);
  return row;
}

function show(row: Row, limit = 800): void {
  console.log(`\n## ${row.name} [${row.cli}] exit=${row.exit} env=${JSON.stringify(row.env)}`);
  console.log(`stdout(${row.stdout.length}B): ${JSON.stringify(row.stdout.slice(0, limit))}`);
  console.log(`stderr(${row.stderr.length}B): ${JSON.stringify(row.stderr.slice(0, limit))}`);
}

const baseDb = join(work, "base40.db");
if (existsSync(baseDb)) rmSync(baseDb);
const scan = run("scan 40 default", "head", ["scan", project, baseDb]);
show(scan, 400);
if (scan.exit !== 0) throw new Error("40-file scan failed");
const dbHash = await hashOf(baseDb);

function dbCopy(name: string): string {
  const path = join(work, name);
  if (existsSync(path)) rmSync(path);
  copyFileSync(baseDb, path);
  return path;
}

// ── Fallback path with the default ceiling ──────────────────────────────
const fallbackDb = dbCopy("fallback.db");
const fallback = run("fallback update util --json", "head", ["update", fallbackDb, join(project, "src", "util.ts"), "--json"], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "1" });
show(fallback, 1600);
const fallbackObject = JSON.parse(fallback.stdout) as Record<string, unknown>;
const bench = fallbackObject.benchmark as Record<string, unknown>;
console.log(`fallback mode=${JSON.stringify(fallbackObject.mode)} fallbackReason=${JSON.stringify(fallbackObject.fallbackReason)} fallbackToFullScan=${JSON.stringify(fallbackObject.fallbackToFullScan)}`);
console.log(`fallback batches=${JSON.stringify(bench.batches)} maxActiveProjects=${JSON.stringify(bench.maxActiveProjects)} memoryLimitMiB=${JSON.stringify(bench.memoryLimitMiB)}`);
console.log(`fallback rows nodes=${JSON.stringify((bench.rowCounts as Record<string, unknown>).nodes)} edges=${JSON.stringify((bench.rowCounts as Record<string, unknown>).edges)} files=${JSON.stringify((bench.rowCounts as Record<string, unknown>).files)}`);

const fallbackHumanDb = dbCopy("fallback-human.db");
show(run("fallback update util human", "head", ["update", fallbackHumanDb, join(project, "src", "util.ts")], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "1" }));

// ── Ceiling on the fallback ─────────────────────────────────────────────
const ceilingDb = dbCopy("ceiling40.db");
const before = { mtime: statSync(ceilingDb).mtimeMs, hash: await hashOf(ceilingDb) };
const ceiling = run("ceiling files 1 human", "head", ["update", ceilingDb, join(project, "src", "util.ts")], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "1", REPO_GRAPH_UPDATE_MAX_FILES: "1" });
show(ceiling);
console.log(`ceiling db unchanged: mtime=${statSync(ceilingDb).mtimeMs === before.mtime} hash=${(await hashOf(ceilingDb)) === before.hash}`);
console.log(`ceiling sidecars: ${sidecar(ceilingDb)}`);
console.log(`ceiling stack trace in stderr: ${/\n\s+at /.test(ceiling.stderr)}`);

const ceilingJson = run("ceiling files 1 --json", "head", ["update", ceilingDb, join(project, "src", "util.ts"), "--json"], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "1", REPO_GRAPH_UPDATE_MAX_FILES: "1" });
show(ceilingJson);
console.log(`ceiling json stdout is JSON: ${(() => { try { JSON.parse(ceilingJson.stdout); return true; } catch { return false; } })()}`);

const ceilingEqual = dbCopy("ceiling-equal.db");
show(run("ceiling files 40 (equal)", "head", ["update", ceilingEqual, join(project, "src", "util.ts"), "--json"], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "1", REPO_GRAPH_UPDATE_MAX_FILES: "40" }), 300);
const ceilingBelow = dbCopy("ceiling-below.db");
show(run("ceiling files 39 (below)", "head", ["update", ceilingBelow, join(project, "src", "util.ts")], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "1", REPO_GRAPH_UPDATE_MAX_FILES: "39" }));

// ── Pre-fix comparison on the same fallback ─────────────────────────────
const oldDb = join(work, "old40.db");
if (existsSync(oldDb)) rmSync(oldDb);
const oldScan = run("old scan 40", "old", ["scan", project, oldDb]);
show(oldScan, 200);
const oldFallbackDb = join(work, "old40-update.db");
copyFileSync(oldDb, oldFallbackDb);
const oldFallback = run("old fallback update util --json", "old", ["update", oldFallbackDb, join(project, "src", "util.ts"), "--json"], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "1" });
show(oldFallback, 400);
const oldObject = JSON.parse(oldFallback.stdout) as Record<string, unknown>;
const oldBench = oldObject.benchmark as Record<string, unknown>;
console.log(`old mode=${JSON.stringify(oldObject.mode)} fallbackReason=${JSON.stringify(oldObject.fallbackReason)} batches=${JSON.stringify(oldBench.batches)} memoryLimitMiB=${JSON.stringify(oldBench.memoryLimitMiB)}`);
const oldHumanDb = join(work, "old40-human.db");
if (existsSync(oldHumanDb)) rmSync(oldHumanDb);
copyFileSync(baseDb, oldHumanDb);
console.log(`old human stderr: ${JSON.stringify(run("old fallback human", "old", ["update", oldHumanDb, join(project, "src", "util.ts")], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "1" }).stderr)}`);

const dumpPath = join(scratch, "probe3-rows.json");
await Bun.write(dumpPath, JSON.stringify(rows, null, 2));
console.log(`\nrows: ${rows.length}; dump: ${dumpPath}`);
console.log(`baseline db hash: ${dbHash}`);

async function hashOf(path: string): Promise<string> {
  const data = await Bun.file(path).arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Buffer.from(digest).toString("hex");
}

function sidecar(path: string): string {
  const found = ["-journal", "-wal", "-shm"].filter((suffix) => existsSync(`${path}${suffix}`));
  return found.length === 0 ? "none" : found.join(",");
}
