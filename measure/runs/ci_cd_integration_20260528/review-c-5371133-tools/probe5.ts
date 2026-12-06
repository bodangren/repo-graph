/**
 * Review C re-review probe 5 for Phase 1 of ci_cd_integration_20260528.
 * Writes a report body with hostile paths so pandoc can show the render.
 */
import { mkdirSync, writeFileSync } from "fs";
import { buildImpactReport } from "../../../../graphing-tools/action-report";

const OUT = "/home/daniebo/.cache/repo-graph-scratch/review-c-p1-5371133/out";
mkdirSync(OUT, { recursive: true });

const body = buildImpactReport({
  ref: "abc123",
  committed: false,
  files: [
    { path: "a|b.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
    { path: "a`b.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
    { path: "src/normal.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  ],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 0, removed: 0, changed: 3 }, edges: { added: 0, removed: 0 } },
  warnings: [
    "Diff stale file a|b.ts; counts are null.",
    "Diff parse budget 2000 exceeded; over-budget skipped: src/x.ts",
  ],
} as never);

mkdirSync(OUT, { recursive: true });
const file = `${OUT}/hostile.md`;
const { writeFileSync: write } = await import("fs");
write(file, body);
console.log(body);
