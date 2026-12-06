/**
 * Review A re-review probe: the --no-compile-autoload-bunfig build flag.
 *
 * Builds the binary with the repo script (flag on) and a control without the
 * flag, then runs both from a directory that holds a hostile bunfig preload.
 * The flagged binary must run no preload; the control must run it.
 */
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

const scratch = "/home/daniebo/.cache/repo-graph-scratch/review-a-p3/bunfig";
const work = join(scratch, "work");
mkdirSync(work, { recursive: true });
const marker = join(work, "marker.txt");
writeFileSync(join(work, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
writeFileSync(
  join(work, "preload.ts"),
  `import { appendFileSync } from "fs";\nappendFileSync(${JSON.stringify(marker)}, "preloaded\\n");\n`
);

const repo = "/home/daniebo/Desktop/repo-graph";
const flagged = join(repo, "bin", "repo-graph");
const control = join(scratch, "repo-graph-noflag");

const controlBuild = spawnSync(
  "bun",
  ["build", "--compile", "./graphing-tools/repo-graph.ts", "--outfile", control],
  { cwd: repo, encoding: "utf8", timeout: 300000 }
);
console.log("control build exit:", controlBuild.status);

function run(binary: string): { status: number | null; markerLines: number } {
  if (existsSync(marker)) writeFileSync(marker, "");
  const result = spawnSync(binary, ["--help"], { cwd: work, encoding: "utf8", timeout: 60000 });
  const lines = existsSync(marker) ? readFileSync(marker, "utf8").split("\n").filter((l) => l !== "").length : 0;
  return { status: result.status, markerLines: lines };
}

const flaggedRun = run(flagged);
const controlRun = run(control);
console.log("flagged binary:", JSON.stringify(flaggedRun));
console.log("control binary:", JSON.stringify(controlRun));
console.log("flag stops the preload:", flaggedRun.markerLines === 0);
console.log("control runs the preload:", controlRun.markerLines === 1);
