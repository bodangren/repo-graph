// Run the diff verb with a wall-clock limit and a peak-RSS limit. Polls /proc for VmHWM of the bun process.
import { readFileSync, existsSync } from "fs";
import { CLI, cleanEnv } from "./lib";

export interface Watched {
  code: number | null;
  out: string;
  err: string;
  ms: number;
  peakMB: number;
  killed: "timeout" | "rss" | null;
}

export async function runWatched(db: string, args: string[], tmp: string, cwd: string, limitMs = 120000, rssLimitMB = 8000): Promise<Watched> {
  const t0 = Date.now();
  const child = Bun.spawn(["bun", CLI, "diff", db, ...args], {
    cwd,
    env: cleanEnv({ TMPDIR: tmp }) as Record<string, string>,
    stdout: "pipe",
    stderr: "pipe",
  });
  let peakKB = 0;
  let killed: Watched["killed"] = null;
  const outP = new Response(child.stdout).text();
  const errP = new Response(child.stderr).text();
  const timer = setInterval(() => {
    try {
      const f = `/proc/${child.pid}/status`;
      if (existsSync(f)) {
        const m = readFileSync(f, "utf8").match(/VmHWM:\s+(\d+)/);
        if (m) peakKB = Math.max(peakKB, Number(m[1]));
      }
    } catch { /* process gone */ }
    if (peakKB / 1024 > rssLimitMB && !killed) { killed = "rss"; child.kill("SIGKILL"); }
    if (Date.now() - t0 > limitMs && !killed) { killed = "timeout"; child.kill("SIGKILL"); }
  }, 40);
  const code = await child.exited;
  clearInterval(timer);
  const out = await outP;
  const err = await errP;
  return { code, out, err, ms: Date.now() - t0, peakMB: Math.round(peakKB / 1024), killed };
}

export function brief(w: Watched): string {
  return `exit=${w.code} ms=${w.ms} peakRSS=${w.peakMB}MB killed=${w.killed} outBytes=${w.out.length} errHead=${JSON.stringify(w.err.slice(0, 200))}`;
}
