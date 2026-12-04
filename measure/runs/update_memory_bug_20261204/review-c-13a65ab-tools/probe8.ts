/**
 * Review C probe 8: scan parity across 95cb7e0 (pre-batch scanner),
 * 0ed2987 (round 1) and 13a65ab (fix round) on the dep fixture.
 *
 * Usage: TMPDIR=<own> bun probe8.ts <scratch-root>
 */
import { spawnSync } from "child_process";
import { existsSync, rmSync } from "fs";
import { join } from "path";
import { Database } from "bun:sqlite";

const scratch = process.argv[2];
if (!scratch) throw new Error("Usage: probe8.ts <scratch-root>");
const clis = {
  old: join(scratch, "old", "graphing-tools", "repo-graph.ts"),
  prev: join(scratch, "prev", "graphing-tools", "repo-graph.ts"),
  head: join(scratch, "head", "graphing-tools", "repo-graph.ts"),
} as const;
const work = join(scratch, "work");
const tmp = join(scratch, "tmp");
const root = join(scratch, "project-dep");

function run(cli: keyof typeof clis, argv: string[]): { exit: number | null; stdout: string; stderr: string } {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) base[key] = value;
  }
  const result = spawnSync("bun", [clis[cli], ...argv], {
    cwd: work,
    env: { ...base, TMPDIR: tmp, NO_COLOR: "1" },
    encoding: "utf8",
    timeout: 240_000,
  });
  return { exit: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function edges(dbPath: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare("SELECT source, target, type, direction FROM edges ORDER BY source, target, type, direction").all() as Array<Record<string, string>>;
    return rows.map((row) => `${row.source}\u0000${row.target}\u0000${row.type}\u0000${row.direction}`);
  } finally {
    db.close();
  }
}
function diff(left: string[], right: string[]): { onlyLeft: string[]; onlyRight: string[] } {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return { onlyLeft: left.filter((key) => !rightSet.has(key)), onlyRight: right.filter((key) => !leftSet.has(key)) };
}

const dbs: Record<string, string> = {};
for (const cli of ["old", "prev", "head"] as const) {
  const path = join(work, `parity-${cli}.db`);
  if (existsSync(path)) rmSync(path);
  const row = run(cli, ["scan", root, path]);
  console.log(`## scan ${cli}: exit=${row.exit} stderr tail=${JSON.stringify(row.stderr.split("\n").filter((line) => line.length > 0).slice(-1)[0])}`);
  dbs[cli] = path;
}

for (const [left, right] of [["old", "head"], ["prev", "head"], ["old", "prev"]] as const) {
  const d = diff(edges(dbs[left]), edges(dbs[right]));
  console.log(`EDGE ${left} vs ${right}: onlyLeft=${d.onlyLeft.length} onlyRight=${d.onlyRight.length}`);
  if (d.onlyLeft.length > 0) console.log(`  onlyLeft sample: ${JSON.stringify(d.onlyLeft.slice(0, 3))}`);
  if (d.onlyRight.length > 0) console.log(`  onlyRight sample: ${JSON.stringify(d.onlyRight.slice(0, 3))}`);
}
for (const cli of ["old", "prev", "head"] as const) {
  const all = edges(dbs[cli]);
  console.log(`## ${cli}: edges=${all.length} external-module=${all.filter((key) => key.includes("external-module:")).length} dep-target=${all.filter((key) => key.includes("node_modules/dep/index.d.ts")).length}`);
}
