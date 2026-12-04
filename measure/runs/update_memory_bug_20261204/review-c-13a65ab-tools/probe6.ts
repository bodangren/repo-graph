/**
 * Review C probe 6: round-2 checks.
 *  A. Forced fallback on a project whose leaves import a node_modules
 *     package: the update result and the four graph tables must equal a
 *     fresh scan; print the human summary and JSON fields.
 *  B. affected and impact output equality between 0ed2987 and 13a65ab on
 *     the same database, depths 1 to 3, human and --json.
 *  C. The optional memory parameter is not reachable from the CLI.
 *  D. The exact-boundary message still reads equal values.
 *
 * Usage: TMPDIR=<own> bun probe6.ts <scratch-root>
 */
import { spawnSync } from "child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { Database } from "bun:sqlite";

const scratch = process.argv[2];
if (!scratch) throw new Error("Usage: probe6.ts <scratch-root>");
const head = join(scratch, "head", "graphing-tools", "repo-graph.ts");
const prev = join(scratch, "prev", "graphing-tools", "repo-graph.ts");
const work = join(scratch, "work");
const tmp = join(scratch, "tmp");
mkdirSync(work, { recursive: true });

function run(cli: "head" | "prev", argv: string[], env: Record<string, string> = {}): { exit: number | null; stdout: string; stderr: string } {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) base[key] = value;
  }
  const result = spawnSync("bun", [cli === "head" ? head : prev, ...argv], {
    cwd: work,
    env: { ...base, TMPDIR: tmp, NO_COLOR: "1", ...env },
    encoding: "utf8",
    timeout: 240_000,
  });
  return { exit: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

// ── A. dep fixture and fallback equivalence ──────────────────────────────
const depRoot = join(scratch, "project-dep");
const src = join(depRoot, "src");
const depDir = join(depRoot, "node_modules", "dep");
mkdirSync(src, { recursive: true });
mkdirSync(depDir, { recursive: true });
writeFileSync(join(depRoot, "tsconfig.json"), JSON.stringify({
  compilerOptions: { target: "es2020", module: "commonjs", strict: true, moduleResolution: "node" },
  include: ["src/**/*"],
}, null, 2));
writeFileSync(join(depDir, "package.json"), JSON.stringify({ name: "dep", version: "1.0.0", main: "index.js", types: "index.d.ts" }, null, 2));
writeFileSync(join(depDir, "index.js"), "module.exports.dep = function dep() { return 1; };\n");
writeFileSync(join(depDir, "index.d.ts"), "export declare function dep(): number;\n");
const hubPath = join(src, "hub.ts");
writeFileSync(hubPath, "/** Hub module shared by every leaf. */\nexport function hub(): number {\n  return 1;\n}\n");
for (let index = 0; index < 40; index += 1) {
  writeFileSync(join(src, `leaf${index}.ts`), [
    'import { dep } from "dep";',
    'import { hub } from "./hub";',
    `export const leaf${index}: number = hub() + dep();`,
    "",
  ].join("\n"));
}
writeFileSync(join(src, "main.ts"), 'import { dep } from "dep";\nexport const main: number = dep();\n');

const depBaseDb = join(work, "dep-base.db");
if (existsSync(depBaseDb)) rmSync(depBaseDb);
const depScan = run("head", ["scan", depRoot, depBaseDb]);
if (depScan.exit !== 0) throw new Error(`dep scan failed: ${depScan.stderr}`);
const updateJsonDb = join(work, "dep-update-json.db");
copyFileSync(depBaseDb, updateJsonDb);
appendFileSync(hubPath, "/** Probe export added after the base scan. */\nexport function hubProbe(): number {\n  return 2;\n}\n");
const updateJson = run("head", ["update", updateJsonDb, hubPath, "--json"], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" });
const updateHumanDb = join(work, "dep-update-human.db");
copyFileSync(depBaseDb, updateHumanDb);
const updateHuman = run("head", ["update", updateHumanDb, hubPath], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" });
const freshDb = join(work, "dep-fresh.db");
if (existsSync(freshDb)) rmSync(freshDb);
const fresh = run("head", ["scan", depRoot, freshDb]);

console.log(`\n## A dep fixture: update-json exit=${updateJson.exit}; update-human exit=${updateHuman.exit}; fresh exit=${fresh.exit}`);
console.log(`JSON summary: mode=${JSON.stringify((JSON.parse(updateJson.stdout) as Record<string, unknown>).mode)} fallbackReason=${JSON.stringify((JSON.parse(updateJson.stdout) as Record<string, unknown>).fallbackReason)}`);
const upObject = JSON.parse(updateJson.stdout) as Record<string, unknown>;
const bench = upObject.benchmark as Record<string, unknown>;
console.log(`JSON benchmark: batches=${JSON.stringify(bench.batches)} maxActiveProjects=${JSON.stringify(bench.maxActiveProjects)} memoryLimitMiB=${JSON.stringify(bench.memoryLimitMiB)} rowCounts=${JSON.stringify(bench.rowCounts)}`);
console.log(`JSON filesScanned=${JSON.stringify(upObject.filesScanned)} affectedFileCount=${JSON.stringify(upObject.affectedFileCount)}`);
console.log(`HUMAN stderr tail: ${JSON.stringify(updateHuman.stderr.split("\n").filter((line) => line.length > 0).slice(-1)[0])}`);
console.log(`FRESH stderr tail: ${JSON.stringify(fresh.stderr.split("\n").filter((line) => line.length > 0).slice(-1)[0])}`);

function readRows(dbPath: string, sql: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;
    return rows.map((row) => JSON.stringify(row));
  } finally {
    db.close();
  }
}
function edgeRows(dbPath: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare("SELECT source, target, type, direction FROM edges ORDER BY source, target, type, direction").all() as Array<Record<string, string>>;
    return rows.map((row) => `${row.source}\u0000${row.target}\u0000${row.type}\u0000${row.direction}`);
  } finally {
    db.close();
  }
}
function diff(updated: string[], freshRows: string[]): { onlyUpdated: string[]; onlyFresh: string[] } {
  const freshSet = new Set(freshRows);
  const updatedSet = new Set(updated);
  return {
    onlyUpdated: updated.filter((key) => !freshSet.has(key)),
    onlyFresh: freshRows.filter((key) => !updatedSet.has(key)),
  };
}
const tables: Array<[string, string]> = [
  ["nodes", "SELECT id, type, name, file_path, line_start, line_end FROM nodes ORDER BY id"],
  ["files", "SELECT path, content_hash, size, node_count FROM files ORDER BY path"],
  ["reach", "SELECT source, target, depth, extra_paths FROM reach ORDER BY source, target, depth"],
];
for (const [name, sql] of tables) {
  const d = diff(readRows(updateHumanDb, sql), readRows(freshDb, sql));
  console.log(`TABLE ${name}: updated=${readRows(updateHumanDb, sql).length} fresh=${readRows(freshDb, sql).length} onlyUpdated=${d.onlyUpdated.length} onlyFresh=${d.onlyFresh.length}`);
  if (d.onlyUpdated.length > 0) console.log(`  onlyUpdated sample: ${JSON.stringify(d.onlyUpdated.slice(0, 3))}`);
  if (d.onlyFresh.length > 0) console.log(`  onlyFresh sample: ${JSON.stringify(d.onlyFresh.slice(0, 3))}`);
}
const edgeDiff = diff(edgeRows(updateHumanDb), edgeRows(freshDb));
console.log(`TABLE edges: onlyUpdated=${edgeDiff.onlyUpdated.length} onlyFresh=${edgeDiff.onlyFresh.length}`);
if (edgeDiff.onlyUpdated.length > 0) console.log(`  onlyUpdated sample: ${JSON.stringify(edgeDiff.onlyUpdated.slice(0, 3))}`);
if (edgeDiff.onlyFresh.length > 0) console.log(`  onlyFresh sample: ${JSON.stringify(edgeDiff.onlyFresh.slice(0, 3))}`);
const updatedEdges = edgeRows(updateHumanDb);
const freshEdges = edgeRows(freshDb);
const leafTarget = (rows: string[]): string[] => rows.filter((key) => key.includes("leaf0.ts")).map((key) => key.split(String.fromCharCode(0))[1]);
console.log(`leaf0 targets updated: ${JSON.stringify(leafTarget(updatedEdges))}`);
console.log(`leaf0 targets fresh:   ${JSON.stringify(leafTarget(freshEdges))}`);
console.log(`external-module:dep edges updated=${updatedEdges.filter((key) => key.includes("external-module:dep")).length} fresh=${freshEdges.filter((key) => key.includes("external-module:dep")).length}`);

// ── B. affected and impact equality prev vs head ─────────────────────────
const base40 = join(work, "base40.db");
if (!existsSync(base40)) throw new Error("missing base40.db from probe3");
const affectedRows: Array<[string, string[]]> = [];
for (const depth of ["1", "2", "3"]) {
  affectedRows.push([`affected util depth ${depth}`, ["affected", base40, join(scratch, "project40", "src", "util.ts"), "--depth", depth]]);
  affectedRows.push([`affected leaf0 depth ${depth}`, ["affected", base40, join(scratch, "project40", "src", "leaf-0.ts"), "--depth", depth]]);
  affectedRows.push([`affected util depth ${depth} --json`, ["affected", base40, join(scratch, "project40", "src", "util.ts"), "--depth", depth, "--json"]]);
  affectedRows.push([`impact util depth ${depth}`, ["impact", base40, join(scratch, "project40", "src", "util.ts"), "--depth", depth]]);
}
for (const [name, argv] of affectedRows) {
  const headRow = run("head", argv);
  const prevRow = run("prev", argv);
  const sameExit = headRow.exit === prevRow.exit;
  const sameStdout = headRow.stdout === prevRow.stdout;
  const sameStderr = headRow.stderr === prevRow.stderr;
  console.log(`EQ ${name}: exit head=${headRow.exit} prev=${prevRow.exit} sameExit=${sameExit} sameStdout=${sameStdout} sameStderr=${sameStderr} bytes=${headRow.stdout.length}`);
  if (!sameStdout) {
    console.log(`  head: ${JSON.stringify(headRow.stdout.slice(0, 400))}`);
    console.log(`  prev: ${JSON.stringify(prevRow.stdout.slice(0, 400))}`);
  }
}

// ── C. CLI reachability of the optional memory parameter ────────────────
const cliDb = join(work, "cli-memory.db");
copyFileSync(depBaseDb, cliDb);
const cliMemoryUpdate = run("head", ["update", cliDb, join(src, "leaf-1.ts"), "--memory", "999999"], { REPO_GRAPH_MAX_RSS_MB: "64" });
console.log(`\n## C update --memory 999999 with limit 64: exit=${cliMemoryUpdate.exit} stdout=${JSON.stringify(cliMemoryUpdate.stdout.slice(0, 120))} stderr=${JSON.stringify(cliMemoryUpdate.stderr.slice(0, 200))}`);
const cliMemoryAffected = run("head", ["affected", cliDb, join(src, "leaf-1.ts"), "--memory", "64"]);
console.log(`## C affected --memory 64: exit=${cliMemoryAffected.exit} stdout=${JSON.stringify(cliMemoryAffected.stdout.slice(0, 160))} stderr=${JSON.stringify(cliMemoryAffected.stderr.slice(0, 200))}`);
const cliHelp = run("head", ["help", "update"]);
console.log(`## C help update holds 'memory': ${/memory/i.test(cliHelp.stdout)}; text=${JSON.stringify(cliHelp.stdout)}`);

// ── D. exact-boundary message ────────────────────────────────────────────
const guardModule = await import(join(scratch, "head", "graphing-tools", "memory-guard.ts"));
const MiB = 1024 * 1024;
try {
  guardModule.checkMemoryBudget("scan-batch", { limitBytes: 4096 * MiB, readRss: 4096 * MiB });
} catch (error) {
  console.log(`\n## D exact-limit message: ${JSON.stringify((error as Error).message)}`);
}
