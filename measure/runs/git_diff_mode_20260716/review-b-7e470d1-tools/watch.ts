// Watchdog runner: spawn the diff verb, sample VmRSS of the process tree every 50 ms, kill at a RSS or time cap.
import { cleanEnv, CLI } from "./lib";
import { readFileSync, readdirSync } from "fs";

export interface Watched { code: number | null; signal: string | null; out: string; err: string; ms: number; peakRssKb: number; killedBy: "none" | "rss" | "time" }

function rssOf(pid: number): number {
  let total = 0;
  try {
    const m = readFileSync(`/proc/${pid}/status`, "utf8").match(/VmRSS:\s+(\d+) kB/);
    if (m) total += Number(m[1]);
  } catch {}
  return total;
}

function childrenOf(pid: number): number[] {
  const out: number[] = [];
  try {
    for (const t of readdirSync(`/proc/${pid}/task`)) {
      try {
        const c = readFileSync(`/proc/${pid}/task/${t}/children`, "utf8").trim();
        if (c) out.push(...c.split(/\s+/).map(Number));
      } catch {}
    }
  } catch {}
  return out;
}

function treeRss(pid: number): number {
  let total = rssOf(pid);
  for (const c of childrenOf(pid)) total += treeRss(c);
  return total;
}

/** Run `bun CLI diff <db> <args>` with a watchdog. rssCapKb default 1.2 GB, timeCapMs default 15 s. */
export async function runWatched(db: string, args: string[], tmp: string, cwd: string | undefined, rssCapKb = 1_200_000, timeCapMs = 15_000, verb = "diff"): Promise<Watched> {
  const t0 = Date.now();
  const proc = Bun.spawn(["bun", CLI, verb, db, ...args], {
    env: cleanEnv({ TMPDIR: tmp }) as Record<string, string>,
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  let peak = 0;
  let killedBy: Watched["killedBy"] = "none";
  const timer = setInterval(() => {
    const r = treeRss(proc.pid);
    if (r > peak) peak = r;
    if (r > rssCapKb && killedBy === "none") { killedBy = "rss"; proc.kill(9); }
    else if (Date.now() - t0 > timeCapMs && killedBy === "none") { killedBy = "time"; proc.kill(9); }
  }, 50);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  clearInterval(timer);
  return { code: proc.signalCode ? null : code, signal: proc.signalCode ?? null, out, err, ms: Date.now() - t0, peakRssKb: peak, killedBy };
}
