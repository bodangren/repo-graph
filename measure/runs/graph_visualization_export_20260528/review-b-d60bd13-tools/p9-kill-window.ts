// p9: kill the CLI exactly while its temp file exists (poll the folder), then look for leftovers.
import { mkdirSync, readdirSync, rmSync, statSync, unlinkSync } from "fs";
import { join } from "path";
import { CLI, SCRATCH, TMP } from "./lib";

const big = join(SCRATCH, "scale-longid-1000-20000-15000.sqlite");
const dir = join(SCRATCH, "p9");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

for (const sig of ["SIGKILL", "SIGINT", "SIGTERM"] as const) {
  const out = join(dir, `out-${sig}.dot`);
  const p = Bun.spawn(["bun", CLI, "export-dot", big, "-o", out], { cwd: dir, env: { ...process.env, TMPDIR: TMP }, stdout: "pipe", stderr: "pipe" });
  let seen: string | null = null;
  const t0 = Date.now();
  while (p.exitCode === null && Date.now() - t0 < 30000) {
    const tmp = readdirSync(dir).find((f) => f.startsWith(".repo-graph-") && f.endsWith(".tmp"));
    if (tmp) {
      seen = `${tmp}:${statSync(join(dir, tmp)).size}`;
      p.kill(sig);
      break;
    }
    await new Promise((r) => setImmediate(r));
  }
  await p.exited;
  const left = readdirSync(dir).filter((f) => f.startsWith(".repo-graph-"));
  console.log(
    `${sig}: tempSeenWhileRunning=${seen} exitCode=${p.exitCode} signalCode=${p.signalCode} leftover=${JSON.stringify(left.map((f) => `${f}:${statSync(join(dir, f)).size}`))} targetExists=${readdirSync(dir).includes(`out-${sig}.dot`)}`,
  );
  for (const f of left) unlinkSync(join(dir, f));
}
