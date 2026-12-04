/**
 * Review C probe 4: natural fallback (271-file closure over the 256 owner
 * cap) on the pre-fix and head CLI; compare the user-visible JSON shape.
 *
 * Usage: TMPDIR=<own> bun probe4.ts <scratch-root>
 */
import { spawnSync } from "child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "fs";
import { join } from "path";

const scratch = process.argv[2];
if (!scratch) throw new Error("Usage: probe4.ts <scratch-root>");

const head = join(scratch, "head", "graphing-tools", "repo-graph.ts");
const old = join(scratch, "old", "graphing-tools", "repo-graph.ts");
const work = join(scratch, "work");
const project = join(scratch, "project270");
const tmp = join(scratch, "tmp");
mkdirSync(work, { recursive: true });

interface Row {
  name: string;
  cli: "head" | "old";
  argv: string[];
  exit: number | null;
  stdout: string;
  stderr: string;
}

function run(name: string, cli: "head" | "old", argv: string[]): Row {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) base[key] = value;
  }
  const started = performance.now();
  const result = spawnSync("bun", [cli === "head" ? head : old, ...argv], {
    cwd: work,
    env: { ...base, TMPDIR: tmp, NO_COLOR: "1" },
    encoding: "utf8",
    timeout: 240_000,
  });
  const row = {
    name,
    cli,
    argv,
    exit: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
  console.log(`\n## ${row.name} [${row.cli}] exit=${row.exit} wall=${Math.round(performance.now() - started)}ms`);
  return row;
}

const headDb = join(work, "huge-head.db");
const oldDb = join(work, "huge-old.db");
for (const path of [headDb, oldDb]) if (existsSync(path)) rmSync(path);

const headScan = run("head scan 271", "head", ["scan", project, headDb]);
console.log(`head scan stderr tail: ${JSON.stringify(headScan.stderr.slice(-160))}`);
const oldScan = run("old scan 271", "old", ["scan", project, oldDb]);
console.log(`old scan stderr tail: ${JSON.stringify(oldScan.stderr.slice(-160))}`);
if (headScan.exit !== 0 || oldScan.exit !== 0) throw new Error("scan failed");

const headUpdateDb = join(work, "huge-head-update.db");
copyFileSync(headDb, headUpdateDb);
const headUpdate = run("head update util --json", "head", ["update", headUpdateDb, join(project, "src", "util.ts"), "--json"]);
const oldUpdateDb = join(work, "huge-old-update.db");
copyFileSync(oldDb, oldUpdateDb);
const oldUpdate = run("old update util --json", "old", ["update", oldUpdateDb, join(project, "src", "util.ts"), "--json"]);

for (const row of [headUpdate, oldUpdate]) {
  console.log(`\n### ${row.name}`);
  console.log(`stderr: ${JSON.stringify(row.stderr)}`);
  if (row.exit !== 0) {
    console.log(`stdout: ${JSON.stringify(row.stdout.slice(0, 500))}`);
    continue;
  }
  const object = JSON.parse(row.stdout) as Record<string, unknown>;
  const bench = object.benchmark as Record<string, unknown>;
  console.log(`mode=${JSON.stringify(object.mode)} fallbackReason=${JSON.stringify(object.fallbackReason)} fallbackToFullScan=${JSON.stringify(object.fallbackToFullScan)}`);
  console.log(`filesScanned=${JSON.stringify(object.filesScanned)} affectedFileCount=${JSON.stringify(object.affectedFileCount)}`);
  console.log(`benchmark keys: ${Object.keys(bench).join(",")}`);
  console.log(`batches=${JSON.stringify(bench.batches)} maxActiveProjects=${JSON.stringify(bench.maxActiveProjects)} memoryLimitMiB=${JSON.stringify(bench.memoryLimitMiB)}`);
  console.log(`rowCounts=${JSON.stringify(bench.rowCounts)} peakRssMiB=${Math.round(Number(bench.peakRssBytes) / 1024 / 1024)}`);
}

if (headUpdate.exit === 0 && oldUpdate.exit === 0) {
  const headObject = JSON.parse(headUpdate.stdout) as Record<string, unknown>;
  const oldObject = JSON.parse(oldUpdate.stdout) as Record<string, unknown>;
  const same = (key: string): string => JSON.stringify(headObject[key]) === JSON.stringify(oldObject[key]) ? "equal" : `DIFF head=${JSON.stringify(headObject[key]).slice(0, 100)} old=${JSON.stringify(oldObject[key]).slice(0, 100)}`;
  for (const key of Object.keys(oldObject)) {
    if (key === "benchmark") continue;
    console.log(`top ${key}: ${same(key)}`);
  }
  const headBench = headObject.benchmark as Record<string, unknown>;
  const oldBench = oldObject.benchmark as Record<string, unknown>;
  for (const key of ["repositoryFileCount", "graphFileCount", "changedFileCount", "affectedFileCount", "scannedFileCount", "rowCounts", "fallback"]) {
    console.log(`bench ${key}: ${JSON.stringify(oldBench[key]) === JSON.stringify(headBench[key]) ? "equal" : `DIFF head=${JSON.stringify(headBench[key])} old=${JSON.stringify(oldBench[key])}`}`);
  }
}
