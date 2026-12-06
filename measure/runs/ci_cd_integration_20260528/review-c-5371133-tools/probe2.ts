/**
 * Review C re-review probe 2 for Phase 1 of ci_cd_integration_20260528.
 * Checks the truncation branch, the minimal fallback, and the cap arithmetic.
 */
import { buildImpactReport } from "../../../../graphing-tools/action-report";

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
  blastRadius: [],
  warnings: ["Diff stale file src/m-0000.ts; counts are null."],
};

for (const maxLength of [200, 300, 400, 500, 800, 1200, 2000, 5000]) {
  const body = buildImpactReport(fixture as never, { maxLength, runUrl: "https://example.test/run/1" });
  const hasHeading = body.includes("## \u{1F4CA} repo-graph Impact Report");
  const hasTable = body.includes("| File | Status | Nodes | Edges |");
  const hasNotice = body.includes("Report truncated");
  console.log(
    `max=${maxLength} length=${body.length} heading=${hasHeading} tableHeader=${hasTable} notice=${hasNotice} firstLine=${JSON.stringify(body.split("\n")[0])}`
  );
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
console.log(
  `huge length=${huge.length} notice=${huge.includes("Report truncated")} heading=${huge.includes("repo-graph Impact Report")}`
);
console.log(huge.slice(0, 400));
