#!/usr/bin/env bun
/**
 * Review A round-2 mutation runner for track update_memory_bug_20261204 at 13a65ab.
 * Applies one mutation in a scratch copy, runs memory-guard.test.ts, and
 * restores the file. The repository under audit is never edited.
 */
import { copyFileSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

const ROOT = "/home/daniebo/.cache/repo-graph-scratch/review-a-13a65ab/exp5";
const COPY = join(ROOT, "copy");
const PRISTINE = join(ROOT, "pristine");

const UPDATE_SCAN_BLOCK = `  checkMemoryBudget(
    "update-scan",
    options.memory ?? { limitBytes: bytesForMemoryLimit(options.memoryLimitMiB) },
  );
`;

function restore(name: string): void {
  copyFileSync(join(PRISTINE, name), join(COPY, "graphing-tools", name));
}

function patch(name: string, fn: (src: string) => string): void {
  restore(name);
  const p = join(COPY, "graphing-tools", name);
  writeFileSync(p, fn(readFileSync(p, "utf8")));
}

const mutants: { name: string; run: () => void }[] = [
  {
    name: "MU-update-scan-removed",
    run: () => patch("update.ts", (s) => s.split(UPDATE_SCAN_BLOCK).join("")),
  },
  {
    name: "MU-affected-check-outside-loop",
    run: () => patch("affected.ts", (s) => {
      let out = s.split('      checkMemoryBudget("affected-depth", opts.memory);\n').join("");
      out = out.split('    checkMemoryBudget("affected-depth", opts.memory);\n').join("");
      return out.replace(
        "  if (changedFiles.length === 0) return [];\n",
        '  if (changedFiles.length === 0) return [];\n  checkMemoryBudget("affected-depth", opts.memory);\n',
      );
    }),
  },
  {
    name: "MU-impact-check-outside-loop",
    run: () => patch("impact.ts", (s) => {
      const out = s.split('      checkMemoryBudget("impact-depth", memory);\n').join("");
      return out.replace(
        "    while (frontier.length > 0 && maxDepth > 0 && !truncated) {\n",
        '    checkMemoryBudget("impact-depth", memory);\n    while (frontier.length > 0 && maxDepth > 0 && !truncated) {\n',
      );
    }),
  },
];

for (const mut of mutants) {
  mut.run();
  const proc = Bun.spawnSync(
    ["bun", "test", "graphing-tools/memory-guard.test.ts"],
    {
      cwd: COPY,
      env: { ...process.env, TMPDIR: join(ROOT, "tmp"), CI: "true", REPO_GRAPH_MAX_RSS_MB: "" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const out = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const failing = out.split("\n").filter((line) => line.includes("(fail)")).map((line) => line.trim());
  const pass = /(\d+) pass/.exec(out);
  const fail = /(\d+) fail/.exec(out);
  console.log(`MUTANT ${mut.name}: exit=${proc.exitCode} pass=${pass?.[1]} fail=${fail?.[1]}`);
  for (const line of failing.slice(0, 6)) console.log(`  FAILED ${line}`);
  if (failing.length === 0) console.log("  SURVIVED (no failing test)");
  restore("update.ts");
  restore("affected.ts");
  restore("impact.ts");
}
