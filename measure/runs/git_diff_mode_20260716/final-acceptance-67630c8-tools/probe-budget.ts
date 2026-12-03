// Prints the non-"stale file" stderr lines of the 502-file scratch diff. Run: bun probe-budget.ts <bigRepoDir>
import { spawnSync } from "node:child_process";

const repo = process.argv[2];
if (!repo || !repo.startsWith("/home/daniebo/.cache/repo-graph-scratch/final-67630c8/")) throw new Error("bad dir");
const r = spawnSync("bun", ["/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts", "diff", "../graph.db", "HEAD"], {
  cwd: repo,
  encoding: "utf8",
  env: { ...process.env, TMPDIR: "/home/daniebo/.cache/repo-graph-scratch/final-67630c8/tmp" },
  maxBuffer: 256 * 1024 * 1024,
});
const lines = (r.stderr ?? "").trim().split("\n");
const stale = lines.filter((l) => l.startsWith("Diff stale file"));
const other = lines.filter((l) => !l.startsWith("Diff stale file"));
console.log(`exit ${r.status}; stderr lines ${lines.length}; stale lines ${stale.length}`);
for (const l of other) console.log(`OTHER: ${l.slice(0, 400)}`);
