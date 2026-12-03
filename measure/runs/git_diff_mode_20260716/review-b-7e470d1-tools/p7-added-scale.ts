// P7: S15 Map fix check. N added files (not in the DB), one run each, wall time and exit code.
import { makeProject, commitAll, runDiff, join, mkdirSync, writeFileSync } from "./lib";
for (const N of [1000, 2000, 4000, 10000, 20000]) {
  const p = makeProject("p7-added-" + N);
  mkdirSync(join(p.root, "src/gen"), { recursive: true });
  for (let i = 0; i < N; i++) writeFileSync(join(p.root, `src/gen/g${i}.ts`), `export const g${i} = ${i};\n`);
  commitAll(p.root, "add");
  const r = runDiff(p.db, ["base", "--json"], p.tmp, { cwd: p.root, timeout: 120000 });
  console.log(`N=${N}: exit ${r.code} signal ${r.signal} ms ${r.ms} stdoutKB ${Math.round(r.out.length / 1024)} err0 ${JSON.stringify(r.err.split("\n")[0]!.slice(0, 110))}`);
}
