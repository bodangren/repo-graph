// Review B probe 6: does the 60000-char fallback cut ever split a surrogate pair?
const { buildImpactReport } = await import(
  "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts"
);
const base = {
  ref: "abc", committed: false, files: [] as unknown[],
  unknown: 0, ignored: 0,
  totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  warnings: [],
};
const TRAILER = "_Report truncated._\n</details>";
console.log("trailer length:", TRAILER.length);

let found = 0;
for (const pad of [30, 31, 32, 33, 34, 35]) {
  const dependents: unknown[] = [];
  for (let i = 0; i < 2500; i++) dependents.push({ path: `src/\u{1F600}\u{1F600}-${String(i).padStart(4, "0")}-${"z".repeat(pad)}.ts`, group: "source" });
  const body = buildImpactReport({ ...base, blastRadius: [{ file: "x.ts", dependents }] });
  const n = body.length - TRAILER.length; // boundary index of the sliced prefix
  const before = body.charCodeAt(n - 1);
  const after = body.charCodeAt(n);
  const splits = before >= 0xd800 && before <= 0xdbff && !(after >= 0xdc00 && after <= 0xdfff);
  let lone = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const nx = body.charCodeAt(i + 1);
      if (nx >= 0xdc00 && nx <= 0xdfff) { i++; } else lone++;
    } else if (c >= 0xdc00 && c <= 0xdfff) lone++;
  }
  if (splits) found++;
  console.log(`pad=${pad}: len=${body.length} boundarySplitsPair=${splits} loneSurrogates=${lone} jsonHasLoneEscape=${/\\u[dD][89a-fA-F][0-9a-fA-F]{2}/.test(JSON.stringify(body))} markerFirst=${body.split("\n")[0] === "<!-- repo-graph-impact -->"} notice=${body.includes("Report truncated")}`);
}
console.log("fixtures whose cut splits a surrogate pair:", found);
