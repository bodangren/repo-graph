// P4b: isolate the blast-radius cost. computeAffected once per file (what diff.ts blastRadius does) vs once for all files (what `affected` does).
// usage: bun p4b-time.ts <db> <K1,K2,...>   (DB opened read-only; imports product code, never writes)
import { Database } from "bun:sqlite";
import { computeAffected } from "../../../../graphing-tools/affected";
import { canUseReachTable } from "../../../../graphing-tools/reach";
import { isFileStale } from "../../../../graphing-tools/meta";

const db = new Database(process.argv[2]!, { readonly: true });
const root = (db.prepare("SELECT value FROM meta WHERE key='project_root'").get() as any).value as string;
const Ks = (process.argv[3] ?? "250,500,1000,2000").split(",").map(Number);
const nodeCount = (db.prepare("SELECT COUNT(*) c FROM nodes").get() as any).c;
console.log("nodes", nodeCount, "reach rows", (db.prepare("SELECT COUNT(*) c FROM reach").get() as any).c);
let t = performance.now();
for (let i = 0; i < 200; i++) canUseReachTable(db, 1);
console.log("canUseReachTable per call ms", ((performance.now() - t) / 200).toFixed(2), "reach usable", canUseReachTable(db, 1));
const paths = (K: number) => Array.from({ length: K }, (_, i) => `${root}/src/f${i}.ts`);
for (const K of Ks) {
  const ps = paths(K);
  t = performance.now();
  for (const p of ps) computeAffected(db, [p], { depth: 1, testsOnly: false, filter: undefined, projectRoot: root });
  const perFile = performance.now() - t;
  t = performance.now();
  computeAffected(db, ps, { depth: 1, testsOnly: false, filter: undefined, projectRoot: root });
  const batched = performance.now() - t;
  t = performance.now();
  for (const p of ps) isFileStale(db, p);
  const stale = performance.now() - t;
  console.log(`K=${K}: per-file computeAffected ${perFile.toFixed(0)} ms, batched ${batched.toFixed(0)} ms, isFileStale loop ${stale.toFixed(0)} ms`);
}
