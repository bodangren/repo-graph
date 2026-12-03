// P1: symlink is the changed path itself. Targets: /etc/hostname, /dev/zero, a FIFO, a directory, dangling, in-root, metadata-matching outside file.
// Every changed path is traced with strace. A read-open of the target would show as openat O_RDONLY.
import { makeProject, commitAll, runDiff, runDiffTraced, readOpens, anyTouch, SCRATCH, join, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, utimesSync, statSync, spawnSync, sha } from "./lib";

const p = makeProject("p1", {
  "src/c.ts": "export const c = 1;\n",
  "src/d.ts": "export const d = 1;\n",
  "src/e.ts": "export const e = 1;\n",
  "src/x.ts": "export const x = 1;\n",
});
const outside = join(p.base, "outside");
mkdirSync(outside, { recursive: true });
writeFileSync(join(outside, "secret.ts"), 'export const SECRET_MARKER = "OUTSIDE-SECRET";\n');
const fifo = join(outside, "fifo.ts");
spawnSync("mkfifo", [fifo]);
// outside file with the same size and mtime as the stored src/e.ts
const eStat = statSync(join(p.root, "src/e.ts"));
writeFileSync(join(outside, "e_same.ts"), "export const e = 1;\n");
utimesSync(join(outside, "e_same.ts"), eStat.atimeMs / 1000, eStat.mtimeMs / 1000);

// stored files replaced by symlinks (modified)
rmSync(join(p.root, "src/a.ts"));
symlinkSync("/etc/hostname", join(p.root, "src/a.ts"));
rmSync(join(p.root, "src/c.ts"));
symlinkSync("/dev/zero", join(p.root, "src/c.ts"));
rmSync(join(p.root, "src/d.ts"));
symlinkSync(fifo, join(p.root, "src/d.ts"));
rmSync(join(p.root, "src/e.ts"));
symlinkSync(join(outside, "e_same.ts"), join(p.root, "src/e.ts"));
// stored file replaced by a directory
rmSync(join(p.root, "src/x.ts"));
mkdirSync(join(p.root, "src/x.ts"));
// added symlinks
symlinkSync("/etc/hostname", join(p.root, "src/link.ts"));
symlinkSync("/dev/zero", join(p.root, "src/zero.ts"));
symlinkSync(fifo, join(p.root, "src/fifo.ts"));
symlinkSync("../..", join(p.root, "src/up.ts"));
symlinkSync("/nonexistent/x.ts", join(p.root, "src/dang.ts"));
symlinkSync("./b.ts", join(p.root, "src/inroot.ts"));
writeFileSync(join(p.root, "src/b.ts"), 'import { a } from "./a";\nexport function b(): number { return a() + 3; }\n');
commitAll(p.root, "change");

const dbBefore = sha(p.db);
const traceFile = join(p.base, "trace.txt");
const t = runDiffTraced(p.db, ["base", "--json"], p.tmp, traceFile, p.root, 15000);
console.log("TRACED exit", t.code, "signal", t.signal, "ms", t.ms, "trace bytes", t.trace.length);
console.log("stderr:\n" + t.err);
console.log("stdout:\n" + t.out);
// Target names never show in a stat of the link path, so count syscalls by name for each changed path and for each target text.
const names = ["src/a.ts", "src/c.ts", "src/d.ts", "src/e.ts", "src/x.ts", "src/link.ts", "src/zero.ts", "src/fifo.ts", "src/up.ts", "src/dang.ts", "src/inroot.ts", "src/b.ts"];
const sysOf = (l: string) => (l.replace(/^\d+\s+/, "").match(/^(\w+)\(/) ?? [, "?"])[1];
for (const needle of [...names, "/etc/hostname", "/dev/zero", "outside/secret", "e_same.ts", "outside/fifo.ts"]) {
  const touch = anyTouch(t.trace, needle).filter((l) => !/^\d+\s+write/.test(l) && !/readlink\("src\//.test(l) && !/newfstatat\(AT_FDCWD, "src\//.test(l));
  const counts: Record<string, number> = {};
  for (const l of touch) counts[sysOf(l)] = (counts[sysOf(l)] ?? 0) + 1;
  const reads = readOpens(t.trace, needle);
  console.log(`--- ${needle}: syscalls=${JSON.stringify(counts)} read-opens=${reads.length}`);
  for (const l of reads.slice(0, 4)) console.log("   READ", l.replace(/^\d+\s+/, "").slice(0, 200));
}
const content = t.out + t.err;
console.log("secret marker in output:", content.includes("OUTSIDE-SECRET"), "hostname text in output:", content.includes(readFileSync("/etc/hostname", "utf8").trim()));
console.log("DB hash unchanged:", dbBefore === sha(p.db));
