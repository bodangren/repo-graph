// P8b: does the existing update verb read the same symlink dependency? Same project as p8 (zero). Scratch DB copy only.
import { copyFileSync, readFileSync, existsSync } from "fs";
import { join, CLI, cleanEnv, SCRATCH } from "./lib";

const base = join(SCRATCH, "work", "p8-zero");
const db = join(base, "update-copy.db");
copyFileSync(join(base, "proj.db"), db);
const child = Bun.spawn(["bun", CLI, "update", db, join(base, "proj/src/a.ts")], {
  cwd: join(base, "proj"),
  env: cleanEnv({ TMPDIR: join(base, "tmp") }) as Record<string, string>,
  stdout: "pipe",
  stderr: "pipe",
});
const t0 = Date.now();
let peak = 0;
let killed = "";
const timer = setInterval(() => {
  try {
    const f = `/proc/${child.pid}/status`;
    if (existsSync(f)) {
      const m = readFileSync(f, "utf8").match(/VmHWM:\s+(\d+)/);
      if (m) peak = Math.max(peak, Number(m[1]) / 1024);
    }
  } catch { /* gone */ }
  if (peak > 3000 && !killed) { killed = "rss"; child.kill("SIGKILL"); }
  if (Date.now() - t0 > 25000 && !killed) { killed = "timeout"; child.kill("SIGKILL"); }
}, 40);
const code = await child.exited;
clearInterval(timer);
console.log(`update verb on the same project: exit=${code} ms=${Date.now() - t0} peakRSS=${Math.round(peak)}MB killed=${killed || null}`);
