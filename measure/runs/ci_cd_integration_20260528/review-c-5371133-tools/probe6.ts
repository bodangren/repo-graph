/**
 * Review C re-review probe 6 for Phase 1 of ci_cd_integration_20260528.
 * Extracts the pre-fix action-inputs.ts from git and compares it with the
 * fix-round module over a table of glob and path pairs.
 */
import { mkdirSync, writeFileSync } from "fs";

const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-c-p1-5371133";
mkdirSync(SCRATCH, { recursive: true });

const oldPath = `${SCRATCH}/action-inputs-27a74b2.ts`;
const proc = Bun.spawn(["git", "show", "27a74b2acb287ae671d17ffb5bbbb212fbf02694:graphing-tools/action-inputs.ts"], {
  cwd: "/home/daniebo/Desktop/repo-graph",
  stdout: "pipe",
  stderr: "pipe",
});
const source = await new Response(proc.stdout).text();
await proc.exited;
writeFileSync(oldPath, source);
console.log(`old file bytes=${source.length}`);

const oldModule = (await import(oldPath)) as {
  matchesCriticalPath: (path: string, globs: string[]) => boolean;
};
const newModule = (await import("../../../../graphing-tools/action-inputs")) as {
  matchesCriticalPath: (path: string, globs: string[]) => boolean;
};

const globs = ["*.ts", "**/*.ts", "*", "**", "src/*.ts", "src/**/*.ts", "?.ts", "*.md", "**/index.ts"];
const paths = ["a.ts", "index.ts", "src/a.ts", "src/x/y.ts", "a.md", "README.md"];

let differences = 0;
for (const glob of globs) {
  for (const path of paths) {
    const before = oldModule.matchesCriticalPath(path, [glob]);
    const after = newModule.matchesCriticalPath(path, [glob]);
    const flag = before === after ? "same" : "DIFF";
    if (before !== after) differences++;
    console.log(`${flag} glob=${JSON.stringify(glob)} path=${JSON.stringify(path)} old=${before} new=${after}`);
  }
}
console.log(`differences=${differences}`);
