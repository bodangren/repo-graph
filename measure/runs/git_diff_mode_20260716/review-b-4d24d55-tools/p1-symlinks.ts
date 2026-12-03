// P1: symlinks and out-of-root paths in the changed set. Which outside files does diff open?
import { makeProject, git, commitAll, runDiff, runDiffTraced, SCRATCH, join, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync } from "./lib";

const p = makeProject("p1", { "src/c.ts": "export const c = 1;\n", "src/d.ts": "export const d = 1;\n" });
const outside = join(p.base, "outside");
mkdirSync(join(outside, "dir"), { recursive: true });
writeFileSync(join(outside, "secret.ts"), 'export const SECRET_MARKER = "OUTSIDE-SECRET";\nimport "./second";\n');
writeFileSync(join(outside, "second.ts"), "export const second = 2;\n");
writeFileSync(join(outside, "dir", "inner.ts"), "export const inner = 1;\n");

// changed set
rmSync(join(p.root, "src/a.ts"));
symlinkSync("../../outside/secret.ts", join(p.root, "src/a.ts")); // stored file replaced by symlink (T)
symlinkSync("/etc/hostname", join(p.root, "src/link.ts")); // added symlink to file outside root
symlinkSync("../..", join(p.root, "src/up.ts")); // added symlink to a directory above root
symlinkSync("../../outside/dir", join(p.root, "src/dirlink.ts")); // added symlink to outside dir
symlinkSync("/nonexistent/x.ts", join(p.root, "src/dang.ts")); // dangling
rmSync(join(p.root, "src/c.ts"));
symlinkSync("/etc/hostname", join(p.root, "src/c.ts")); // stored file replaced by symlink to /etc/hostname
// a changed real file whose relative import goes through a symlink to an outside file
writeFileSync(join(p.root, "src/d.ts"), 'import { SECRET_MARKER } from "./viaLink";\nexport const d = SECRET_MARKER;\n');
symlinkSync("../../outside/secret.ts", join(p.root, "src/viaLink.ts"));
commitAll(p.root, "change");

const plain = runDiff(p.db, ["base", "--json"], p.tmp, { cwd: p.root });
console.log("PLAIN exit", plain.code, "ms", plain.ms);
console.log(plain.out);
console.log("stderr:", plain.err.slice(0, 600));

const traceFile = join(p.base, "trace.txt");
const t = runDiffTraced(p.db, ["base", "--json"], p.tmp, traceFile, p.root);
console.log("TRACED exit", t.code, "signal", t.signal, "trace bytes", t.trace.length);
if (t.trace.length === 0) console.log("strace stderr:", t.err.slice(0, 400));
const lines = t.trace.split("\n");
const interesting = ["/etc/hostname", "outside", "/nonexistent"];
for (const needle of interesting) {
  const hits = lines.filter((l) => l.includes(needle));
  console.log(`--- trace lines containing ${needle}: ${hits.length}`);
  for (const l of hits.slice(0, 12)) console.log("   ", l.replace(/^\d+\s+/, ""));
}
const content = t.out + t.err;
console.log("secret marker in output:", content.includes("OUTSIDE-SECRET"), "hostname text in output:", content.includes(readFileSync("/etc/hostname", "utf8").trim()));
