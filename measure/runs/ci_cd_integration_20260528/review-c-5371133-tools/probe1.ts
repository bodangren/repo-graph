/**
 * Review C re-review probe 1 for Phase 1 of ci_cd_integration_20260528.
 * Builds report bodies from the shipped diff JSON shape and writes each
 * body as a Markdown file so pandoc can render it.
 */
import { mkdirSync, writeFileSync } from "fs";
import { buildImpactReport, summarizeChanges } from "../../../../graphing-tools/action-report";

const OUT = "/home/daniebo/.cache/repo-graph-scratch/review-c-p1-5371133/out";
mkdirSync(OUT, { recursive: true });

const totals = { nodes: { added: 3, removed: 1, changed: 1 }, edges: { added: 5, removed: 2 } };

const modified = {
  ref: "abc123",
  committed: false,
  files: [
    {
      path: "src/a.ts",
      gitStatus: "M",
      status: "modified",
      nodes: { added: 2, removed: 0, changed: 1 },
      edges: { added: 3, removed: 1 },
    },
    {
      path: "src/b.ts",
      gitStatus: "A",
      status: "added",
      nodes: { added: 1, removed: 0, changed: 0 },
      edges: { added: 2, removed: 1 },
    },
  ],
  unknown: 0,
  ignored: 0,
  totals,
  blastRadius: [
    {
      file: "src/a.ts",
      dependentCount: 2,
      dependents: [
        { path: "src/api/router.ts", group: "source" },
        { path: "src/api/router.test.ts", group: "test" },
      ],
    },
  ],
  depth: 1,
  warnings: [
    "Diff stale file src/a.ts; counts are exact.",
    "Diff parse budget 2000 exceeded; over-budget skipped: src/x.ts, src/y.ts",
  ],
};

const clean = {
  ref: "abc123",
  committed: false,
  files: [],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  warnings: [],
};

const allNull = {
  ref: "abc123",
  committed: false,
  files: [
    {
      path: "src/null-a.ts",
      gitStatus: "M",
      status: "modified",
      nodes: { added: null, removed: null, changed: null },
      edges: { added: null, removed: null },
      deltaReason: "scan-current",
    },
    {
      path: "src/null-b.ts",
      gitStatus: "M",
      status: "modified",
      nodes: { added: null, removed: null, changed: null },
      edges: { added: null, removed: null },
      deltaReason: "scan-current",
    },
  ],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  warnings: ["Diff scan-current files src/null-a.ts, src/null-b.ts; counts are null."],
};

const bigFiles: Array<Record<string, unknown>> = [];
for (let index = 0; index < 200; index++) {
  bigFiles.push({
    path: `src/components/feature-${String(index).padStart(3, "0")}/module-${index}.ts`,
    gitStatus: "M",
    status: "modified",
    nodes: { added: 1, removed: 0, changed: 0 },
    edges: { added: 1, removed: 0 },
  });
}
const big = {
  ref: "abc123",
  committed: false,
  files: bigFiles,
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 200, removed: 0, changed: 0 }, edges: { added: 200, removed: 0 } },
  blastRadius: [],
  warnings: Array.from(
    { length: 5 },
    (_, index) => `Diff stale file src/components/feature-${index}/module-${index}.ts; counts are null.`
  ),
};

const cases: Array<[string, Record<string, unknown>, { runUrl?: string; maxLength?: number } | undefined]> = [
  ["modified", modified, undefined],
  ["clean", clean, undefined],
  ["allnull", allNull, undefined],
  ["big", big, { runUrl: "https://github.com/o/r/actions/runs/1" }],
];

for (const [name, report, options] of cases) {
  const body = buildImpactReport(report as never, options as never);
  writeFileSync(`${OUT}/${name}.md`, body);
  console.log(`=== ${name}: length=${body.length} outputs=${JSON.stringify(summarizeChanges(report as never))}`);
  console.log(body);
  console.log(`=== end ${name}`);
}
