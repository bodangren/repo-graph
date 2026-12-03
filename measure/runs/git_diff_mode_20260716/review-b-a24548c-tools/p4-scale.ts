// P4: scale of the changed set. The new changedForClosure code calls files.find() with resolve() for every parse file.
// Usage: bun p4-scale.ts <N added files>  (one N per run; prints wall time, exit code, stderr head)
import { makeProject, commitAll, runDiff, join, mkdirSync, writeFileSync } from "./lib";

const n = Number(process.argv[2] ?? "2000");
const p = makeProject(`p4-${n}`);
mkdirSync(join(p.root, "src/g"), { recursive: true });
for (let i = 0; i < n; i++) writeFileSync(join(p.root, `src/g/f${i}.ts`), `export function g${i}(): number { return ${i}; }\n`);
commitAll(p.root, "many");
const r = runDiff(p.db, ["base", "--json"], p.tmp, { cwd: p.root, timeout: 150000 });
console.log(`N=${n} exit=${r.code} signal=${r.signal} ms=${r.ms} stdoutBytes=${r.out.length} stderr=${JSON.stringify(r.err.slice(0, 160))}`);
