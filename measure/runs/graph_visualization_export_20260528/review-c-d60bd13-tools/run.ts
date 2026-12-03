// Review C scratch: run the real CLI and show exit code, stdout and stderr apart.
// Usage: bun run.ts <scratch-root> <label> -- <cli args...>   (cwd = $S/cwd unless RUN_CWD is set)
import { join } from "node:path";

const S = process.argv[2]!;
const label = process.argv[3]!;
const sep = process.argv.indexOf("--");
const args = process.argv.slice(sep + 1);
const r = Bun.spawnSync(["bun", "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts", ...args], {
  cwd: process.env.RUN_CWD ?? join(S, "cwd"),
  env: { ...process.env, TMPDIR: join(S, "tmp") },
});
const out = r.stdout.toString();
const err = r.stderr.toString();
const max = Number(process.env.MAXLINES ?? 12);
const clip = (s: string) => {
  const lines = s.split("\n");
  return lines.length > max ? lines.slice(0, max).join("\n") + `\n... (${lines.length - max} more lines)` : s;
};
console.log(`### ${label}\n$ repo-graph ${args.map((a) => JSON.stringify(a)).join(" ")}\nexit=${r.exitCode} stdoutBytes=${out.length} stderrBytes=${err.length}`);
console.log("--stdout--\n" + clip(out));
console.log("--stderr--\n" + clip(err));
console.log("");
