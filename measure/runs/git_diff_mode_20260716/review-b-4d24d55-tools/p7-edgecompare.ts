// P7: why does a one-token change of persistence.ts show 28 edges added and 28 removed? Compare a full scan at the
// base (db1, from p6) with a full scan at the head (db2) for edges owned by persistence.ts.
import { Database } from "bun:sqlite";
import { join, spawnSync, SCRATCH, CLI, cleanEnv, git } from "./lib";

const base = join(SCRATCH, "work", "p6");
const root = join(base, "clone");
const tmp = join(base, "tmp");
const db1 = join(base, "real.db");
const db2 = join(base, "head.db");
const sc = spawnSync("bun", [CLI, "scan", root, db2], { env: cleanEnv({ TMPDIR: tmp }), encoding: "utf8", cwd: root });
console.log("scan2 exit", sc.status, "head", git(root, "rev-parse", "HEAD").trim());

const target = join(root, "graphing-tools/persistence.ts");
const keyOf = (e: { source: string; target: string; type: string; direction: string; weight: number | null; metadata: string | null }): string =>
  `${e.source}|${e.target}|${e.type}|${e.direction}|${e.weight ?? 0.5}|${e.metadata ?? ""}`;
function edges(path: string): Map<string, string> {
  const db = new Database(path, { readonly: true });
  const rows = db.prepare(`
    SELECT e.source, e.target, e.type, e.direction, e.weight, e.metadata
    FROM edges e JOIN nodes n ON n.id = e.source WHERE n.file_path = ?
  `).all(target) as any[];
  db.close();
  return new Map(rows.map((r) => [keyOf(r), `${r.type} ${r.source.slice(-60)} -> ${r.target.slice(-70)}`]));
}
const a = edges(db1);
const b = edges(db2);
let onlyA = 0, onlyB = 0;
const exA: string[] = [], exB: string[] = [];
for (const [k, v] of a) if (!b.has(k)) { onlyA++; if (exA.length < 4) exA.push(v); }
for (const [k, v] of b) if (!a.has(k)) { onlyB++; if (exB.length < 4) exB.push(v); }
console.log(`full scan base vs full scan head, persistence.ts edges: base=${a.size} head=${b.size} onlyBase=${onlyA} onlyHead=${onlyB}`);
console.log("onlyBase examples:", exA);
console.log("onlyHead examples:", exB);
