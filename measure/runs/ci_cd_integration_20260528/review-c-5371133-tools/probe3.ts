/**
 * Review C re-review probe 3 for Phase 1 of ci_cd_integration_20260528.
 * Writes truncated report bodies so pandoc can show how the notice renders.
 */
import { mkdirSync, writeFileSync } from "fs";
import { buildImpactReport } from "../../../../graphing-tools/action-report";

const OUT = "/home/daniebo/.cache/repo-graph-scratch/review-c-p1-5371133/out";
mkdirSync(OUT, { recursive: true });

const totals = { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } };

function makeFiles(count: number): Array<Record<string, unknown>> {
  const files: Array<Record<string, unknown>> = [];
  for (let index = 0; index < count; index++) {
    files.push({
      path: `src/m-${String(index).padStart(4, "0")}.ts`,
      gitStatus: "M",
      status: "modified",
      nodes: { added: 1, removed: 0, changed: 0 },
      edges: { added: 1, removed: 0 },
    });
  }
  return files;
}

const fixture = {
  ref: "x",
  files: makeFiles(400),
  totals,
  blastRadius: [
    {
      file: "src/m-0000.ts",
      dependents: [
        { path: "src/dep-a.ts", group: "source" },
        { path: "src/dep-b.ts", group: "test" },
      ],
    },
  ],
  warnings: ["Diff stale file src/m-0000.ts; counts are null."],
};

for (const maxLength of [400, 1200, 5000]) {
  const body = buildImpactReport(fixture as never, { maxLength, runUrl: "https://example.test/run/1" });
  writeFileSync(`${OUT}/trunc-${maxLength}.md`, body);
  console.log(`--- max=${maxLength} length=${body.length}`);
  console.log(body);
  console.log(`--- end max=${maxLength}`);
}

const huge = buildImpactReport(
  {
    ref: "x",
    files: [
      {
        path: `src/${"x".repeat(69900)}.ts`,
        gitStatus: "M",
        status: "modified",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 1, removed: 0 },
      },
    ],
    totals,
    warnings: [],
  } as never,
  { runUrl: "https://example.test/run/2" }
);
writeFileSync(`${OUT}/trunc-huge.md`, huge);
console.log(`--- huge length=${huge.length}`);
console.log(huge);
console.log("--- end huge");
