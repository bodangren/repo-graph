// P2: strace of read-opens for unsafe changed paths in the new D4 loop. Kill after 6 s (the /dev/zero and FIFO cases never finish).
import { makeProject, commitAll, runDiffTraced, anyTouch, join, mkdirSync, writeFileSync, symlinkSync, rmSync, spawnSync, statSync, utimesSync } from "./lib";

const cases: Record<string, (p: ReturnType<typeof makeProject>, o: string) => string[]> = {
  "zero-symlink": (p) => { rmSync(join(p.root, "src/a.ts")); symlinkSync("/dev/zero", join(p.root, "src/a.ts")); return ["/dev/zero"]; },
  "fifo-symlink": (p, o) => { const f = join(o, "fifo.ts"); spawnSync("mkfifo", [f]); rmSync(join(p.root, "src/a.ts")); symlinkSync(f, join(p.root, "src/a.ts")); return ["outside/fifo.ts"]; },
  "outside-file-nomatch": (p, o) => { writeFileSync(join(o, "secret.ts"), "export const S = 1;\n"); rmSync(join(p.root, "src/a.ts")); symlinkSync(join(o, "secret.ts"), join(p.root, "src/a.ts")); return ["outside/secret.ts"]; },
  "outside-file-match": (p, o) => {
    const st = statSync(join(p.root, "src/a.ts"));
    writeFileSync(join(o, "same.ts"), "export function a(): number { return 1; }\n");
    utimesSync(join(o, "same.ts"), st.atimeMs / 1000, st.mtimeMs / 1000);
    rmSync(join(p.root, "src/a.ts")); symlinkSync(join(o, "same.ts"), join(p.root, "src/a.ts")); return ["outside/same.ts"]; },
};
for (const [name, setup] of Object.entries(cases)) {
  const p = makeProject("p2-" + name);
  const outside = join(p.base, "outside");
  mkdirSync(outside, { recursive: true });
  const needles = setup(p, outside);
  commitAll(p.root, "change");
  const t = runDiffTraced(p.db, ["base", "--json"], p.tmp, join(p.base, "trace.txt"), p.root, 3000);
  console.log(`CASE ${name}: exit=${t.code} signal=${t.signal} ms=${t.ms}`);
  for (const n of needles) {
    const lines = anyTouch(t.trace, n).filter((l) => /openat|open\(/.test(l));
    const reads = lines.filter((l) => /O_RDONLY/.test(l) && !/O_PATH|O_DIRECTORY/.test(l) && !/ENOENT/.test(l));
    console.log(`  target ${n}: opens=${lines.length} read-opens=${reads.length}`);
    for (const l of reads.slice(0, 3)) console.log("    ", l.replace(/^\d+\s+/, "").slice(0, 170));
  }
  // the changed link path itself: open for read counts too (the open follows the link)
  const linkReads = anyTouch(t.trace, "src/a.ts").filter((l) => /openat/.test(l) && /O_RDONLY/.test(l) && !/O_PATH|O_DIRECTORY/.test(l));
  console.log(`  link src/a.ts read-opens=${linkReads.length}`);
  for (const l of linkReads.slice(0, 3)) console.log("    ", l.replace(/^\d+\s+/, "").slice(0, 170));
}
