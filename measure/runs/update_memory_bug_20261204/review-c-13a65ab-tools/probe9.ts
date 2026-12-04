/**
 * Review C probe 9: show the pre-fix fallback defect on the dep fixture and
 * the head fallback parity. Both start from their own fresh scan.
 *
 * Usage: TMPDIR=<own> bun probe9.ts <scratch-root>
 */
import { spawnSync } from "child_process";
import { copyFileSync, existsSync, rmSync } from "fs";
import { join } from "path";
import { Database } from "bun:sqlite";

const scratch = process.argv[2];
if (!scratch) throw new Error("Usage: probe9.ts <scratch-root>");
const clis = {
  prev: join(scratch, "prev", "graphing-tools", "repo-graph.ts"),
  head: join(scratch, "head", "graphing-tools", "repo-graph.ts"),
} as const;
const work = join(scratch, "work");
const tmp = join(scratch, "tmp");
const root = join(scratch, "project-dep");
const hub = join(root, "src", "hub.ts");

function run(cli: keyof typeof clis, argv: string[], env: Record<string, string> = {}): { exit: number | null; stdout: string; stderr: string } {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) base[key] = value;
  }
  const result = spawnSync("bun", [clis[cli], ...argv], {
    cwd: work,
    env: { ...base, TMPDIR: tmp, NO_COLOR: "1", ...env },
    encoding: "utf8",
    timeout: 240_000,
  });
  return { exit: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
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
function diff(left: string[], right: string[]): { onlyLeft: string[]; onlyRight: string[] } {
  const rightSet = new Set(right);
  const leftSet = new Set(left);
  return { onlyLeft: left.filter((key) => !rightSet.has(key)), onlyRight: right.filter((key) => !leftSet.has(key)) };
}

for (const cli of ["prev", "head"] as const) {
  const scanDb = join(work, `p9-${cli}-scan.db`);
  const updateDb = join(work, `p9-${cli}-update.db`);
  if (existsSync(scanDb)) rmSync(scanDb);
  if (existsSync(updateDb)) rmSync(updateDb);
  const scan = run(cli, ["scan", root, scanDb]);
  if (scan.exit !== 0) throw new Error(`${cli} scan failed: ${scan.stderr}`);
  copyFileSync(scanDb, updateDb);
  const update = run(cli, ["update", updateDb, hub, "--json"], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" });
  const object = update.exit === 0 ? JSON.parse(update.stdout) as Record<string, unknown> : undefined;
  const bench = object ? object.benchmark as Record<string, unknown> : undefined;
  console.log(`\n## ${cli} fallback update: exit=${update.exit} mode=${JSON.stringify(object?.mode)} batches=${JSON.stringify(bench?.batches)} memoryLimitMiB=${JSON.stringify(bench?.memoryLimitMiB)}`);
  const humanDb = join(work, `p9-${cli}-human.db`);
  copyFileSync(scanDb, humanDb);
  const human = run(cli, ["update", humanDb, hub], { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" });
  console.log(`   human tail: ${JSON.stringify(human.stderr.split("\n").filter((line) => line.length > 0).slice(-1)[0])}`);
  const d = diff(edgeRows(updateDb), edgeRows(scanDb));
  console.log(`   edges vs its own fresh scan: onlyUpdated=${d.onlyLeft.length} onlyFresh=${d.onlyRight.length}`);
  if (d.onlyLeft.length > 0) console.log(`   onlyUpdated sample: ${JSON.stringify(d.onlyLeft.slice(0, 2))}`);
  if (d.onlyRight.length > 0) console.log(`   onlyFresh sample: ${JSON.stringify(d.onlyRight.slice(0, 2))}`);
  const all = edgeRows(updateDb);
  console.log(`   external-module edges=${all.filter((key) => key.includes("external-module:dep")).length} dep-file-target edges=${all.filter((key) => key.includes("node_modules/dep/index.d.ts")).length}`);
}
