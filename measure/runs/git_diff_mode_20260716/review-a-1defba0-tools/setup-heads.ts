// Review A r2 (1defba0): scratch copies of a24548c (Phase 2), 7e470d1 (r1 head) and 1defba0 (r2 head).
// Run: bun measure/runs/git_diff_mode_20260716/review-a-1defba0-tools/setup-heads.ts
import { execFileSync } from "child_process";
import { mkdirSync, rmSync, symlinkSync } from "fs";
import { join } from "path";

const REPO = "/home/daniebo/Desktop/repo-graph";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-a-1defba0";
for (const [name, sha] of [["p2", "a24548c"], ["p3", "7e470d1"], ["p4", "1defba0"]] as const) {
  const dir = join(SCRATCH, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tar = join(SCRATCH, `${name}.tar`);
  execFileSync("git", ["archive", "-o", tar, sha], { cwd: REPO });
  execFileSync("tar", ["-xf", tar, "-C", dir]);
  rmSync(tar);
  symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
  console.log(`${name} ${sha} ready at ${dir}`);
}
