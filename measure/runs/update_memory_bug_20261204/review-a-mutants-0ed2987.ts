#!/usr/bin/env bun
/**
 * Review A mutation runner for track update_memory_bug_20261204 at 0ed2987.
 * Copies pristine files, applies one mutation, runs the two phase test files,
 * restores the files, and prints pass/fail plus the failing test names.
 * The repository under audit is never edited; the copy lives in scratch.
 */
import { copyFileSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

const ROOT = "/home/daniebo/.cache/repo-graph-scratch/review-a-0ed2987/exp5";
const COPY = join(ROOT, "copy");
const PRISTINE = join(ROOT, "pristine");

type Mut = { name: string; files: string[]; apply: (src: string) => string };

const drop = (src: string, needle: string): string => {
  if (!src.includes(needle)) throw new Error(`missing needle: ${needle.slice(0, 60)}`);
  return src.split(needle).join("");
};

const muts: Mut[] = [
  {
    name: "MU-scan-batch",
    files: ["graphing-tools/scanner-core.ts"],
    apply: (s) => drop(s, '  checkMemoryBudget("scan-batch");\n'),
  },
  {
    name: "MU-update-load",
    files: ["graphing-tools/update.ts"],
    apply: (s) => {
      let out = drop(s, '  checkMemoryBudget("update-load", { limitBytes: bytesForMemoryLimit(memoryLimitMiB) });\n');
      out = out.split('  checkMemoryBudget("update-load", {\n    limitBytes: bytesForMemoryLimit(options.memoryLimitMiB),\n  });\n').join("");
      return out;
    },
  },
  {
    name: "MU-update-scan",
    files: ["graphing-tools/update.ts"],
    apply: (s) => s.split('  checkMemoryBudget("update-scan", {\n    limitBytes: bytesForMemoryLimit(options.memoryLimitMiB),\n  });\n').join(""),
  },
  {
    name: "MU-reach-rebuild",
    files: ["graphing-tools/update.ts", "graphing-tools/persistence.ts"],
    apply: (s) => {
      let out = s;
      if (s.includes("update-scan")) return out; // handled per-file below
      return out;
    },
  },
  {
    name: "MU-affected-depth",
    files: ["graphing-tools/affected.ts"],
    apply: (s) => drop(s, '    checkMemoryBudget("affected-depth");\n'),
  },
  {
    name: "MU-impact-depth",
    files: ["graphing-tools/impact.ts"],
    apply: (s) => drop(s, '      checkMemoryBudget("impact-depth");\n'),
  },
  {
    name: "MU-check-after-persist",
    files: ["graphing-tools/update.ts", "graphing-tools/persistence.ts"],
    apply: (s) => s,
  },
  {
    name: "MU-batch-size-1",
    files: ["graphing-tools/batched-scan.ts"],
    apply: (s) => s.replace("const MAX_SOURCE_FILES_PER_BATCH = 32;", "const MAX_SOURCE_FILES_PER_BATCH = 1;"),
  },
  {
    name: "MU-restore-ensureFullProject",
    files: ["graphing-tools/update.ts"],
    apply: (s) => s.replace(
      "  const requestedPaths = candidateFiles.length > 0",
      "  ensureFullProject(project, projectRoot);\n  const requestedPaths = candidateFiles.length > 0",
    ),
  },
  {
    name: "MU-drop-ceiling",
    files: ["graphing-tools/update.ts"],
    apply: (s) => drop(s, '  const ceiling = updateFileCeiling();\n  if (sourceFiles.length > ceiling) {\n    throw new Error(\n      `update closure exceeds REPO_GRAPH_UPDATE_MAX_FILES=${ceiling}; run repo-graph scan`,\n    );\n  }\n'),
  },
  {
    name: "MU-owner-cap-hook",
    files: ["graphing-tools/update.ts"],
    apply: (s) => s.replace(
      '  const raw = process.env.REPO_GRAPH_MAX_RELATIONSHIP_OWNERS;',
      '  const raw: string | undefined = undefined;',
    ),
  },
  {
    name: "MU-default-40960",
    files: ["graphing-tools/memory-guard.ts"],
    apply: (s) => s.replace("const DEFAULT_MEMORY_LIMIT_MIB = 4096;", "const DEFAULT_MEMORY_LIMIT_MIB = 40960;"),
  },
];

function restore(files: string[]): void {
  for (const rel of files) copyFileSync(join(PRISTINE, rel.replace(/^graphing-tools\//, "")), join(COPY, rel));
}

function applyReachOrPersist(mut: Mut): void {
  if (mut.name === "MU-reach-rebuild") {
    for (const rel of ["graphing-tools/update.ts", "graphing-tools/persistence.ts"]) {
      let s = readFileSync(join(COPY, rel), "utf8");
      s = s.split('  checkMemoryBudget("reach-rebuild", {\n    limitBytes: bytesForMemoryLimit(options.memoryLimitMiB),\n  });\n').join("");
      s = s.split('  checkMemoryBudget("reach-rebuild");\n').join("");
      writeFileSync(join(COPY, rel), s);
    }
    return;
  }
  if (mut.name === "MU-check-after-persist") {
    let u = readFileSync(join(COPY, "graphing-tools/update.ts"), "utf8");
    u = u.replace(/\n *checkMemoryBudget\("(update-load|update-scan|reach-rebuild)"[\s\S]*?\}\);/g, "");
    writeFileSync(join(COPY, "graphing-tools/update.ts"), u);
    let p = readFileSync(join(COPY, "graphing-tools/persistence.ts"), "utf8");
    p = p.split('  checkMemoryBudget("reach-rebuild");\n').join("");
    p = p.replace(
      '    if (options.projectRoot) setMeta(db, "project_root", resolve(options.projectRoot));\n  })();\n}',
      '    if (options.projectRoot) setMeta(db, "project_root", resolve(options.projectRoot));\n  })();\n  checkMemoryBudget("reach-rebuild");\n}',
    );
    p = p.replace('  })();\n  return result;', '  })();\n  checkMemoryBudget("reach-rebuild");\n  return result;');
    writeFileSync(join(COPY, "graphing-tools/persistence.ts"), p);
  }
}

function runTests(): { code: number; passes: number; fails: number; failing: string[]; tail: string } {
  const proc = Bun.spawnSync(
    ["bun", "test", "graphing-tools/update-memory.test.ts", "graphing-tools/memory-guard.test.ts"],
    {
      cwd: COPY,
      env: { ...process.env, TMPDIR: join(ROOT, "tmp"), CI: "true", REPO_GRAPH_MAX_RSS_MB: "" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const out = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const failing = out.split("\n").filter((line) => line.includes("(fail)")).map((line) => line.trim());
  const passMatch = /(\d+) pass/.exec(out);
  const failMatch = /(\d+) fail/.exec(out);
  return {
    code: proc.exitCode ?? -1,
    passes: passMatch ? Number(passMatch[1]) : -1,
    fails: failMatch ? Number(failMatch[1]) : -1,
    failing,
    tail: out.split("\n").slice(-8).join("\n"),
  };
}

const only = process.argv[2];
for (const mut of muts) {
  if (only && mut.name !== only) continue;
  restore(mut.files);
  if (mut.name === "MU-reach-rebuild" || mut.name === "MU-check-after-persist") {
    if (mut.name === "MU-reach-rebuild") restore(mut.files);
    applyReachOrPersist(mut);
  } else {
    for (const rel of mut.files) {
      const p = join(COPY, rel);
      writeFileSync(p, mut.apply(readFileSync(p, "utf8")));
    }
  }
  const r = runTests();
  console.log(`MUTANT ${mut.name}: exit=${r.code} pass=${r.passes} fail=${r.fails}`);
  for (const line of r.failing.slice(0, 8)) console.log(`  FAILED ${line}`);
  if (r.failing.length === 0) console.log("  SURVIVED (no failing test)");
  restore(mut.files);
}
