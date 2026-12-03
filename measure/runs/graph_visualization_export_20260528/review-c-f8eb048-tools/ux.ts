// Review C scratch: three API-user probes.
//   1. --from on a name that has one resolved node and one placeholder (real graph.db copy).
//   2. Candidate order of an ambiguous result (insertion order versus byte order).
//   3. file_path form for a dot directory.
// Usage: bun ux.ts <scratch-root> <graph.db copy>
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createSchema } from "/home/daniebo/Desktop/repo-graph/graphing-tools/schema";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";

const scratch = process.argv[2];
const realCopy = process.argv[3];
if (!scratch || !realCopy) throw new Error("scratch root and graph.db copy arguments required");

// 1. real graph copy
const real = new Database(realCopy, { readonly: true });
const rows = real
  .prepare("SELECT id, name, file_path, tags FROM nodes")
  .all() as Array<{ id: string; name: string; file_path: string; tags: string | null }>;
const isPh = (t: string | null) => {
  try { return t !== null && (JSON.parse(t) as unknown[]).includes("unresolved"); } catch { return false; }
};
const byName = new Map<string, { real: number; ph: number }>();
for (const r of rows) {
  const k = r.name.toLowerCase();
  const e = byName.get(k) ?? { real: 0, ph: 0 };
  if (isPh(r.tags)) e.ph++; else e.real++;
  byName.set(k, e);
}
const oneRealPlusPh = [...byName.entries()].filter(([, v]) => v.real === 1 && v.ph >= 1);
const oneRealNoPh = [...byName.entries()].filter(([, v]) => v.real === 1 && v.ph === 0);
console.log("real copy: nodes", rows.length, "| names with exactly 1 real node and no placeholder:", oneRealNoPh.length,
  "| names with exactly 1 real node plus >=1 placeholder:", oneRealPlusPh.length);
const sample = oneRealPlusPh.map(([k]) => k).sort().slice(0, 3);
for (const name of sample) {
  const r = selectExportGraph(real, { from: name });
  const row = rows.find((x) => x.name.toLowerCase() === name && !isPh(x.tags));
  console.log(`  --from ${JSON.stringify(name)} -> ${r.kind}`, r.kind === "ambiguous" ? `candidates=${r.candidates.length}` : "");
  if (row) {
    const byId = selectExportGraph(real, { from: row.id });
    console.log(`    --from <id of the real node> -> ${byId.kind}`);
  }
}
real.close();

// 2. candidate order: insert in reverse id order
const dir = join(scratch, "ux");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const dbPath = join(dir, "order.db");
const w = new Database(dbPath, { create: true });
createSchema(w);
w.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('project_root', ?)").run("/rg");
const ins = w.prepare("INSERT INTO nodes (id, type, name, file_path, package_id, tags) VALUES (?, 'function', 'dup', ?, 'root', NULL)");
for (const f of ["z.ts", "m.ts", "a.ts"]) ins.run(`function:/rg/src/${f}:dup`, `/rg/src/${f}`);
// 3. dot directory
w.prepare("INSERT INTO nodes (id, type, name, file_path, package_id, tags) VALUES (?, 'function', 'sb', ?, 'root', NULL)")
  .run("function:/rg/.storybook/main.ts:sb", "/rg/.storybook/main.ts");
w.prepare("INSERT INTO nodes (id, type, name, file_path, package_id, tags) VALUES (?, 'function', 'sib', ?, 'root', NULL)")
  .run("function:/rg2/x.ts:sib", "/rg2/x.ts");
w.close();
const ro = new Database(dbPath, { readonly: true });
const amb = selectExportGraph(ro, { from: "dup" });
console.log("candidate order (inserted z, m, a):", amb.kind === "ambiguous" ? amb.candidates.map((c) => c.filePath) : amb.kind);
const all = selectExportGraph(ro, {});
console.log("file_path forms:", all.kind === "ok" ? all.graph.nodes.map((n) => n.file_path) : all.kind);
ro.close();
