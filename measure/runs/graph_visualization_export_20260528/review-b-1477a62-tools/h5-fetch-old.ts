// h5: extract the Phase 2 head (1d63224) graphing-tools tree into the scratch folder with git archive (scratch only).
import { existsSync, mkdirSync } from "fs";
import { join } from "path";
import { SCRATCH } from "./lib";

const dest = join(SCRATCH, "old");
mkdirSync(dest, { recursive: true });
const archive = Bun.spawnSync(["git", "archive", "1d6322430081a61e2d8e8fd0bb37bc6f64ce6007", "--", ".", ":!measure"], {
  cwd: "/home/daniebo/Desktop/repo-graph",
  stdout: "pipe",
  stderr: "pipe",
  maxBuffer: 1 << 28,
});
if (archive.exitCode !== 0) throw new Error("git archive failed: " + archive.stderr.toString());
const tar = Bun.spawnSync(["tar", "-x", "-C", dest], { stdin: archive.stdout, stdout: "pipe", stderr: "pipe" });
if (tar.exitCode !== 0) throw new Error("tar failed: " + tar.stderr.toString());
console.log("extracted", existsSync(join(dest, "graphing-tools", "repo-graph.ts")), "node_modules via parent:", existsSync("/home/daniebo/.cache/repo-graph-scratch/node_modules/ts-morph"));
