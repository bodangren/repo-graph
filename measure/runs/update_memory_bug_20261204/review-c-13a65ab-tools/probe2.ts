/**
 * Review C probe 2: ceiling, boundary, limit bands, JSON shape diff.
 *
 * Usage: TMPDIR=<own> bun probe2.ts <scratch-root>
 */
import { spawnSync } from "child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "fs";
import { join } from "path";

const scratch = process.argv[2];
if (!scratch) throw new Error("Usage: probe2.ts <scratch-root>");

const head = join(scratch, "head", "graphing-tools", "repo-graph.ts");
const old = join(scratch, "old", "graphing-tools", "repo-graph.ts");
const work = join(scratch, "work");
const project = join(scratch, "project");
const tmp = join(scratch, "tmp");
const baseDb = join(work, "base.db");
const oldDb = join(work, "old.db");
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

function show(row: Row, limit = 700): void {
  console.log(`\n## ${row.name} [${row.cli}] exit=${row.exit} env=${JSON.stringify(row.env)}`);
  console.log(`stdout(${row.stdout.length}B): ${JSON.stringify(row.stdout.slice(0, limit))}`);
  console.log(`stderr(${row.stderr.length}B): ${JSON.stringify(row.stderr.slice(0, limit))}`);
}

function dbCopy(name: string, from: string): string {
  const path = join(work, name);
  if (existsSync(path)) rmSync(path);
  copyFileSync(from, path);
  return path;
}

// ── Ceiling: force the fallback with the owner-cap hook ─────────────────
const ceilingDb = dbCopy("ceiling2.db", baseDb);
const before = { mtime: statSync(ceilingDb).mtimeMs, size: statSync(ceilingDb).size };
show(run("owners 8 alone (fallback, no ceiling)", "head", ["update", ceilingDb, join(project, "src", "hub.ts"), "--json"], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" }));
console.log(`mtime changed: ${statSync(ceilingDb).mtimeMs !== before.mtime}`);

const ceilingDb2 = dbCopy("ceiling3.db", baseDb);
const before2 = { mtime: statSync(ceilingDb2).mtimeMs, size: statSync(ceilingDb2).size, hash: await hashOf(ceilingDb2) };
show(run("owners 8 + files 1 (ceiling)", "head", ["update", ceilingDb2, join(project, "src", "hub.ts")], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8", REPO_GRAPH_UPDATE_MAX_FILES: "1" }));
show(run("owners 8 + files 1 --json (ceiling)", "head", ["update", ceilingDb2, join(project, "src", "hub.ts"), "--json"], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8", REPO_GRAPH_UPDATE_MAX_FILES: "1" }));
console.log(`db unchanged after ceiling: mtime=${statSync(ceilingDb2).mtimeMs === before2.mtime} size=${statSync(ceilingDb2).size === before2.size} hash=${(await hashOf(ceilingDb2)) === before2.hash}`);
console.log(`sidecars after ceiling: ${sidecar(ceilingDb2)}`);

const ceilingDb3 = dbCopy("ceiling4.db", baseDb);
show(run("owners 8 + files 12 (at ceiling)", "head", ["update", ceilingDb3, join(project, "src", "hub.ts"), "--json"], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8", REPO_GRAPH_UPDATE_MAX_FILES: "12" }));
const ceilingDb4 = dbCopy("ceiling5.db", baseDb);
show(run("owners 8 + files 11 (one below)", "head", ["update", ceilingDb4, join(project, "src", "hub.ts")], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8", REPO_GRAPH_UPDATE_MAX_FILES: "11" }));

// ── Limit bands ─────────────────────────────────────────────────────────
const bandDb = dbCopy("band-200.db", baseDb);
show(run("update limit 200", "head", ["update", bandDb, join(project, "src", "leaf-2.ts")], { REPO_GRAPH_MAX_RSS_MB: "200" }));

const bandDb2 = dbCopy("band-2048.db", baseDb);
const row2048 = run("update limit 2048 --json", "head", ["update", bandDb2, join(project, "src", "leaf-2.ts"), "--json"], { REPO_GRAPH_MAX_RSS_MB: "2048" });
show(row2048, 200);
const parsed2048 = JSON.parse(row2048.stdout) as { benchmark?: Record<string, unknown> };
console.log(`2048 benchmark.memoryLimitMiB=${JSON.stringify(parsed2048.benchmark?.memoryLimitMiB)} batches=${JSON.stringify(parsed2048.benchmark?.batches)} maxActiveProjects=${JSON.stringify(parsed2048.benchmark?.maxActiveProjects)}`);

// ── Exact-limit message boundary (module level) ─────────────────────────
const guardModule = await import(join(scratch, "head", "graphing-tools", "memory-guard.ts"));
const MiB = 1024 * 1024;
try {
  guardModule.checkMemoryBudget("scan-batch", { limitBytes: 4096 * MiB, readRss: 4096 * MiB });
} catch (error) {
  console.log(`\n## exact-limit message: ${JSON.stringify((error as Error).message)}`);
}
try {
  guardModule.checkMemoryBudget("scan-batch", { limitBytes: 4096 * MiB, readRss: 4096 * MiB + 512 * 1024 });
} catch (error) {
  console.log(`## limit+0.5MiB message: ${JSON.stringify((error as Error).message)}`);
}

// ── JSON shape diff: old vs head on the same small update ───────────────
const headJsonDb = dbCopy("shape-head.db", baseDb);
const headShape = run("shape head", "head", ["update", headJsonDb, join(project, "src", "leaf-1.ts"), "--json"]);
const oldJsonDb = dbCopy("shape-old.db", oldDb);
const oldShape = run("shape old", "old", ["update", oldJsonDb, join(project, "src", "leaf-1.ts"), "--json"]);
if (headShape.exit !== 0 || oldShape.exit !== 0) throw new Error("shape rows failed");
const headObject = JSON.parse(headShape.stdout) as Record<string, unknown>;
const oldObject = JSON.parse(oldShape.stdout) as Record<string, unknown>;
console.log(`\n## JSON top-level keys`);
console.log(`  old:  ${Object.keys(oldObject).join(",")}`);
console.log(`  head: ${Object.keys(headObject).join(",")}`);
console.log(`  added: ${Object.keys(headObject).filter((key) => !(key in oldObject)).join(",")}`);
console.log(`  removed: ${Object.keys(oldObject).filter((key) => !(key in headObject)).join(",")}`);
const headBench = headObject.benchmark as Record<string, unknown>;
const oldBench = oldObject.benchmark as Record<string, unknown>;
console.log(`  benchmark old keys:  ${Object.keys(oldBench).join(",")}`);
console.log(`  benchmark head keys: ${Object.keys(headBench).join(",")}`);
console.log(`  benchmark added: ${Object.keys(headBench).filter((key) => !(key in oldBench)).join(",")}`);
console.log(`  benchmark removed: ${Object.keys(oldBench).filter((key) => !(key in headBench)).join(",")}`);
for (const key of ["batches", "maxActiveProjects", "memoryLimitMiB"]) {
  const value = headBench[key];
  console.log(`  head ${key}=${JSON.stringify(value)} type=${value === null ? "null" : typeof value} integer=${Number.isInteger(value)}`);
}
for (const key of Object.keys(oldBench)) {
  const same = JSON.stringify(oldBench[key]) === JSON.stringify(headBench[key]) && typeof oldBench[key] === typeof headBench[key];
  console.log(`  shared ${key}: equal=${same} old=${JSON.stringify(oldBench[key])} head=${JSON.stringify(headBench[key])}`);
}
for (const key of Object.keys(oldObject)) {
  if (key === "benchmark") continue;
  const same = JSON.stringify(oldObject[key]) === JSON.stringify(headObject[key]);
  console.log(`  top ${key}: equal=${same} old=${JSON.stringify(oldObject[key]).slice(0, 120)} head=${JSON.stringify(headObject[key]).slice(0, 120)}`);
}

// ── Normal-run stderr discipline: old vs head labels ────────────────────
const normalHeadDb = dbCopy("normal-head.db", baseDb);
const normalHead = run("normal head update", "head", ["update", normalHeadDb, join(project, "src", "leaf-2.ts")]);
const normalOldDb = dbCopy("normal-old.db", oldDb);
const normalOld = run("normal old update", "old", ["update", normalOldDb, join(project, "src", "leaf-2.ts")]);
console.log(`\nnormal update stderr equal: ${normalHead.stderr === normalOld.stderr}`);
if (normalHead.stderr !== normalOld.stderr) {
  console.log(`  head: ${JSON.stringify(normalHead.stderr)}`);
  console.log(`  old:  ${JSON.stringify(normalOld.stderr)}`);
}
console.log(`normal update head has [mem]/debug line: ${/\[mem\]|debug/i.test(normalHead.stderr)}`);

// ── Empty/whitespace env with a JSON consumer ───────────────────────────
const jsonEnvDb = dbCopy("json-env.db", baseDb);
show(run("update --json invalid env abc", "head", ["update", jsonEnvDb, join(project, "src", "leaf-3.ts"), "--json"], { REPO_GRAPH_MAX_RSS_MB: "abc" }));
show(run("help with invalid env", "head", ["help"], { REPO_GRAPH_MAX_RSS_MB: "abc" }));
show(run("version with invalid env", "head", ["version"], { REPO_GRAPH_MAX_RSS_MB: "abc" }));

const dumpPath = join(scratch, "probe2-rows.json");
await Bun.write(dumpPath, JSON.stringify(rows, null, 2));
console.log(`\nrows: ${rows.length}; dump: ${dumpPath}`);

async function hashOf(path: string): Promise<string> {
  const data = await Bun.file(path).arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Buffer.from(digest).toString("hex");
}

function sidecar(path: string): string {
  const found = ["-journal", "-wal", "-shm"].filter((suffix) => existsSync(`${path}${suffix}`));
  return found.length === 0 ? "none" : found.join(",");
}
