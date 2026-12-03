// Review A (7e470d1): scratch copies of the Phase 2 head (a24548c) and the Phase 3 head (7e470d1).
// Run: bun measure/runs/git_diff_mode_20260716/review-a-7e470d1-tools/setup-heads.ts
import { execFileSync } from "child_process";
import { mkdirSync, rmSync, symlinkSync } from "fs";
import { join } from "path";

const REPO = "/home/daniebo/Desktop/repo-graph";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-a-7e470d1";
for (const [name, sha] of [["p2", "a24548c"], ["p3", "7e470d1"]] as const) {
  const dir = join(SCRATCH, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tar = join(SCRATCH, `${name}.tar`);
  execFileSync("git", ["archive", "-o", tar, sha], { cwd: REPO });
  execFileSync("tar", ["-xf", tar, "-C", dir]);
  symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
  console.log(`${name} ${sha} ready at ${dir}`);
}
