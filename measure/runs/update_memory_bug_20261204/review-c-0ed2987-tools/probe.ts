/**
 * Review C probe: run the head CLI and the pre-fix CLI on small inputs.
 *
 * Usage: TMPDIR=<own> bun probe.ts <scratch-root>
 *
 * Captures stdout, stderr and the exit code of every row, then prints a
 * compact report. No shell, no redirection.
 */
import { spawnSync } from "child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "fs";
import { join } from "path";

const scratch = process.argv[2];
if (!scratch) throw new Error("Usage: probe.ts <scratch-root>");

const head = join(scratch, "head", "graphing-tools", "repo-graph.ts");
const old = join(scratch, "old", "graphing-tools", "repo-graph.ts");
const work = join(scratch, "work");
const project = join(scratch, "project");
const tmp = join(scratch, "tmp");

interface Row {
  name: string;
  cli: "head" | "old";
  argv: string[];
  env?: Record<string, string>;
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
  const childEnv = { ...base, TMPDIR: tmp, NO_COLOR: "1", ...env };
  const result = spawnSync("bun", [cli === "head" ? head : old, ...argv], {
    cwd: work,
    env: childEnv,
    encoding: "utf8",
    timeout: 120_000,
  });
  const row: Row = {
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

function show(row: Row): void {
  console.log(`\n## ${row.name} [${row.cli}] exit=${row.exit} env=${JSON.stringify(row.env)}`);
  console.log(`argv: ${JSON.stringify(row.argv)}`);
  console.log(`stdout(${row.stdout.length}B): ${JSON.stringify(row.stdout.slice(0, 900))}`);
  console.log(`stderr(${row.stderr.length}B): ${JSON.stringify(row.stderr.slice(0, 900))}`);
}

mkdirSync(work, { recursive: true });
mkdirSync(tmp, { recursive: true });
if (!existsSync(project)) throw new Error(`missing fixture: ${project}`);

function freshDb(name: string): string {
  const path = join(work, name);
  if (existsSync(path)) rmSync(path);
  return path;
}

// ── Baseline data: one scan, then copies for the update probes ────────────
const baseDb = freshDb("base.db");
const scanDefault = run("scan default", "head", ["scan", project, baseDb]);
show(scanDefault);

const defaultScanStderr = scanDefault.stderr;
const probeLine = (label: string, text: string) => {
  const lines = text.split("\n").filter((line) => line.length > 0);
  console.log(`\n### ${label}: ${lines.length} stderr lines`);
  for (const line of lines) console.log(`  ${JSON.stringify(line)}`);
};
probeLine("scan default stderr lines", defaultScanStderr);

if (scanDefault.exit !== 0) throw new Error("baseline scan failed");

const dbA = join(work, "guard.db");
copyFileSync(baseDb, dbA);

// ── Help, version, no args, invalid env on cheap verbs ────────────────────
show(run("help", "head", ["help"]));
show(run("help update", "head", ["help", "update"]));
show(run("version", "head", ["version"]));
const noArgs = run("no args", "head", []);
show(noArgs);

const invalidValues = ["abc", "-1", "64.5", " ", "64abc", "1e3"];
for (const value of invalidValues) {
  show(run(`version invalid env ${JSON.stringify(value)}`, "head", ["version"], { REPO_GRAPH_MAX_RSS_MB: value }));
}

// Compare with sibling verbs' usage errors.
show(run("benchmark usage", "head", ["benchmark", "--bogus"]));
show(run("diff usage", "head", ["diff", "guard.db"]));
show(run("export-dot usage", "head", ["export-dot", "guard.db", "--depth", "x"]));

// ── scan guard: scan-batch ───────────────────────────────────────────────
const scanGuardPath = freshDb("guard-scan.db");
const scanGuard = run("scan guard 64", "head", ["scan", project, scanGuardPath], { REPO_GRAPH_MAX_RSS_MB: "64" });
show(scanGuard);
console.log(`scan guard db exists: ${existsSync(scanGuardPath)}`);

const scanJsonPath = freshDb("guard-scan-json.db");
show(run("scan guard 64 with --json", "head", ["scan", project, scanJsonPath, "--json"], { REPO_GRAPH_MAX_RSS_MB: "64" }));

// ── update guard: update-load, human and JSON ────────────────────────────
const updateDefaultDb = join(work, "guard-update.db");
copyFileSync(baseDb, updateDefaultDb);
const updateDefault = run("update default", "head", ["update", updateDefaultDb, join(project, "src", "leaf-0.ts")], {});
show(updateDefault);

const updateJsonDb = join(work, "guard-update-json.db");
copyFileSync(baseDb, updateJsonDb);
show(run("update default --json", "head", ["update", updateJsonDb, join(project, "src", "leaf-1.ts"), "--json"], {}));

const updateGuardDb = join(work, "guard-update-64.db");
copyFileSync(baseDb, updateGuardDb);
show(run("update guard 64", "head", ["update", updateGuardDb, join(project, "src", "leaf-2.ts")], { REPO_GRAPH_MAX_RSS_MB: "64" }));

const updateGuardJsonDb = join(work, "guard-update-64-json.db");
copyFileSync(baseDb, updateGuardJsonDb);
show(run("update guard 64 --json", "head", ["update", updateGuardJsonDb, join(project, "src", "leaf-3.ts"), "--json"], { REPO_GRAPH_MAX_RSS_MB: "64" }));

// ── affected and impact guard stages ─────────────────────────────────────
show(run("affected guard 64", "head", ["affected", baseDb, join(project, "src", "leaf-4.ts")], { REPO_GRAPH_MAX_RSS_MB: "64" }));
show(run("impact guard 64", "head", ["impact", baseDb, join(project, "src", "hub.ts")], { REPO_GRAPH_MAX_RSS_MB: "64" }));
show(run("affected guard 64 --json", "head", ["affected", baseDb, join(project, "src", "leaf-5.ts"), "--json"], { REPO_GRAPH_MAX_RSS_MB: "64" }));
show(run("impact guard 64 --json", "head", ["impact", baseDb, join(project, "src", "hub.ts"), "--json"], { REPO_GRAPH_MAX_RSS_MB: "64" }));

// ── Disable values and empty value ───────────────────────────────────────
for (const [value, label] of [["0", "0"], ["off", "off"], ["OFF", "OFF"], ["", "empty"]] as const) {
  const db = join(work, `disable-${label}.db`);
  copyFileSync(baseDb, db);
  const row = run(`update env ${JSON.stringify(value)}`, "head", ["update", db, join(project, "src", "leaf-6.ts"), "--json"], { REPO_GRAPH_MAX_RSS_MB: value });
  show(row);
  if (row.exit === 0) {
    const parsed = JSON.parse(row.stdout) as { benchmark?: { memoryLimitMiB?: unknown } };
    console.log(`  memoryLimitMiB=${JSON.stringify(parsed.benchmark?.memoryLimitMiB)}`);
  }
}

// ── Ceiling REPO_GRAPH_UPDATE_MAX_FILES ──────────────────────────────────
const ceilingDb = join(work, "ceiling.db");
copyFileSync(baseDb, ceilingDb);
const before = statSync(ceilingDb).mtimeMs;
show(run("update ceiling 1 (no owner hook)", "head", ["update", ceilingDb, join(project, "src", "hub.ts")], { REPO_GRAPH_UPDATE_MAX_FILES: "1" }));
console.log(`ceiling db mtime unchanged: ${statSync(ceilingDb).mtimeMs === before}`);
show(run("update ceiling 1 + owners 0", "head", ["update", ceilingDb, join(project, "src", "hub.ts")], { REPO_GRAPH_UPDATE_MAX_FILES: "1", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "0" }));
console.log(`ceiling db mtime unchanged after forced fallback: ${statSync(ceilingDb).mtimeMs === before}`);
show(run("update ceiling invalid abc", "head", ["update", ceilingDb, join(project, "src", "leaf-7.ts")], { REPO_GRAPH_UPDATE_MAX_FILES: "abc" }));
show(run("update owners invalid abc", "head", ["update", ceilingDb, join(project, "src", "leaf-8.ts")], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "abc" }));

// ── Old CLI shape comparison ─────────────────────────────────────────────
const oldDb = freshDb("old.db");
show(run("old scan default", "old", ["scan", project, oldDb]));
if (!existsSync(oldDb)) throw new Error("old scan produced no database");
const oldUpdateDb = join(work, "old-update.db");
copyFileSync(oldDb, oldUpdateDb);
show(run("old update default --json", "old", ["update", oldUpdateDb, join(project, "src", "leaf-0.ts"), "--json"], {}));

// ── Normal-run stderr noise (head default verbs) ─────────────────────────
show(run("head stats default", "head", ["stats", baseDb]));
show(run("head affected default", "head", ["affected", baseDb, join(project, "src", "leaf-0.ts")]));
show(run("head impact default", "head", ["impact", baseDb, join(project, "src", "hub.ts")]));
show(run("old stats default", "old", ["stats", oldDb]));

// ── machine-readable dump ────────────────────────────────────────────────
const dumpPath = join(scratch, "probe-rows.json");
await Bun.write(dumpPath, JSON.stringify(rows, null, 2));
console.log(`\nrows: ${rows.length}; dump: ${dumpPath}`);
