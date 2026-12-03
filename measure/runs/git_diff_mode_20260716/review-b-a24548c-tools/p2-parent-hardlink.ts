// P2: symlink in a PARENT directory of a changed path, and a hardlink. The changed path itself is a regular file for lstat.
// Case A: tracked dir src/lib/ replaced by a symlink to an outside dir that holds a file with the same name (changed path src/lib/x.ts).
// Case B: tracked dir src/mid/ replaced by a symlink to an in-root dir (changed path src/mid/y.ts).
// Case C: a stored file replaced by a hardlink to a user-owned file outside the root.
// Case D: a new file src/nest.ts is a regular file but src/ itself is NOT a symlink (control, parsed).
import { makeProject, commitAll, runDiff, runDiffTraced, readOpens, SCRATCH, join, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync, readFileSync, sha } from "./lib";

const p = makeProject("p2", {
  "src/lib/x.ts": "export const libx = 1;\n",
  "src/mid/y.ts": "export const midy = 1;\n",
  "src/h.ts": "export const h = 1;\n",
});
const outside = join(p.base, "outside");
mkdirSync(join(outside, "lib"), { recursive: true });
writeFileSync(join(outside, "lib/x.ts"), 'export const SECRET_MARKER = "OUTSIDE-SECRET";\n');
writeFileSync(join(outside, "hard.ts"), 'export const HARD_MARKER = "OUTSIDE-HARD";\n');
mkdirSync(join(p.root, "other"), { recursive: true });
writeFileSync(join(p.root, "other/y.ts"), "export const midy = 2;\n");

// Case A
rmSync(join(p.root, "src/lib"), { recursive: true });
symlinkSync(join(outside, "lib"), join(p.root, "src/lib"));
// Case B
rmSync(join(p.root, "src/mid"), { recursive: true });
symlinkSync(join(p.root, "other"), join(p.root, "src/mid"));
// Case C
rmSync(join(p.root, "src/h.ts"));
linkSync(join(outside, "hard.ts"), join(p.root, "src/h.ts"));
// Case D control
writeFileSync(join(p.root, "src/nest.ts"), "export const nest = 1;\n");
commitAll(p.root, "change");

const dbBefore = sha(p.db);
const traceFile = join(p.base, "trace.txt");
const t = runDiffTraced(p.db, ["base", "--json"], p.tmp, traceFile, p.root, 20000);
console.log("exit", t.code, "signal", t.signal, "ms", t.ms);
console.log("stderr:\n" + t.err);
const rep = JSON.parse(t.out);
for (const f of rep.files) console.log(f.path, f.gitStatus, f.status, JSON.stringify(f.nodes), JSON.stringify(f.edges), f.deltaReason ?? "-");
for (const needle of ["src/lib/x.ts", "src/mid/y.ts", "src/h.ts", "src/nest.ts", "outside/lib", "outside/hard.ts"]) {
  const reads = readOpens(t.trace, needle);
  console.log(`--- ${needle}: read-opens=${reads.length}`);
  for (const l of reads.slice(0, 3)) console.log("   READ", l.replace(/^\d+\s+/, "").slice(0, 190));
}
const content = t.out + t.err;
console.log("outside secret marker in output:", content.includes("OUTSIDE-SECRET"), "hardlink marker in output:", content.includes("OUTSIDE-HARD"));
console.log("DB hash unchanged:", dbBefore === sha(p.db));
