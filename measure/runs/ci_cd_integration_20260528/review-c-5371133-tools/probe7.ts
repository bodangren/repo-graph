/**
 * Review C re-review probe 7 for Phase 1 of ci_cd_integration_20260528.
 * Uses the warning text that graphing-tools/diff.ts emits for a stale file
 * with a pipe in the path, then renders the body with pandoc.
 */
import { mkdirSync, writeFileSync } from "fs";
import { buildImpactReport } from "../../../../graphing-tools/action-report";

const OUT = "/home/daniebo/.cache/repo-graph-scratch/review-c-p1-5371133/out";
mkdirSync(OUT, { recursive: true });

const staleWarning =
  "Diff stale file a|b.ts; counts: nodes added null, removed null, changed null; edges added null, removed null. The graph may miss other changes. Refresh with repo-graph update '/tmp/base.db' '/tmp/work/a|b.ts'.";

const body = buildImpactReport({
  ref: "abc123",
  committed: false,
  files: [
    { path: "src/a.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 1, removed: 0 } },
    { path: "a|b.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
  ],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 1, removed: 0, changed: 1 }, edges: { added: 1, removed: 0 } },
  blastRadius: [{ file: "src/a.ts", dependents: [{ path: "a|b.ts", group: "source" }] }],
  warnings: [staleWarning],
} as never);

writeFileSync(`${OUT}/pipe-warning.md`, body);
console.log(body);
console.log("--- end body");
