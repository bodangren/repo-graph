// Q2b: strace window of the D4 loop. Between the last ts-morph read of a changed file and the first stderr warning line there is only
// in-memory work if the D4 loop does not touch the file system. Print every file-related syscall in that window and in the window after
// the first warning (blast radius). usage: bun q2-d4-window.ts <case-name>...   (cases live in the scratch work dir from q1)
import { runDiffTraced, join, SCRATCH, readFileSync } from "./lib";

for (const name of process.argv.slice(2)) {
  const base = join(SCRATCH, "work", "q1-" + name);
  const root = join(base, "proj");
  const t = runDiffTraced(join(base, "proj.db"), ["base", "--json", "--strict"], join(base, "tmp"), join(base, "trace-d4.txt"), root, 20000, "file,write,read,pread64,openat");
  const lines = t.trace.split("\n").filter(Boolean);
  const firstWarn = lines.findIndex((l) => /write\(2, "Diff /.test(l));
  // last syscall that mentions the project root or a source file before the first warning
  let lastProjectTouch = -1;
  for (let i = 0; i < firstWarn; i++) if (lines[i]!.includes(root + "/") && !/\/tmp-own|TMPDIR/.test(lines[i]!)) lastProjectTouch = i;
  console.log(`CASE ${name}: exit=${t.code} lines=${lines.length} firstWarn=${firstWarn} lastProjectTouchBeforeWarn=${lastProjectTouch}`);
  const windowLines = lines.slice(lastProjectTouch + 1, firstWarn).filter((l) => !/futex|mmap|munmap|madvise|brk|clock|epoll|sched|getrandom|rt_sig|mprotect/.test(l));
  console.log(`  D4 window (after last project touch, before first warning): ${windowLines.length} traced file/read/write syscalls`);
  for (const l of windowLines.slice(0, 12)) console.log("    ", l.replace(/^\d+\s+/, "").slice(0, 150));
  const afterAll = lines.slice(firstWarn).filter((l) => /openat|stat|access|readlink|getdents/.test(l) && l.includes(root + "/"));
  const tail = afterAll.filter((l) => !l.includes("proj.db"));
  console.log(`  after first warning: project-path file syscalls = ${afterAll.length}, of which not on proj.db / -wal / -journal = ${tail.length}`);
  for (const l of tail.slice(0, 6)) console.log("    ", l.replace(/^\d+\s+/, "").slice(0, 150));
}
void readFileSync;
