import { buildImpactReport, summarizeChanges } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts";

const totals = { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } };
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

// 1. Lone surrogate in a path reaches the body and the JSON payload.
const surrogateBody = buildImpactReport({
  ref: "x",
  files: [{ path: "src/a\ud800b.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 1, removed: 0 } }],
  totals,
  warnings: [],
});
console.log("SURROGATE_IN_BODY", loneSurrogate.test(surrogateBody));
const payload = JSON.stringify({ body: surrogateBody });
console.log("SURROGATE_IN_JSON", /\\ud800/.test(payload), "PAYLOAD_LEN", payload.length);

// 2. U+2028 and U+2029 in a path.
const sepBody = buildImpactReport({
  ref: "x",
  files: [{ path: "a\u2028b\u2029c.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 1, removed: 0 } }],
  totals,
  warnings: [],
});
console.log("SEP_U2028", sepBody.includes("\u2028"), "SEP_U2029", sepBody.includes("\u2029"));

// 3. Exact cap boundary, like RP-17, with a check that warnings survive when they fit.
const files: Array<Record<string, unknown>> = [];
for (let index = 0; index < 700; index++) {
  files.push({
    path: `src/m-${String(index).padStart(4, "0")}.ts`,
    gitStatus: "M",
    status: "modified",
    nodes: { added: 1, removed: 0, changed: 0 },
    edges: { added: 1, removed: 0 },
  });
}
const warnings = ["Diff stale file src/m-0000.ts; counts are exact."];
let uncapped = buildImpactReport({ ref: "x", files, totals, warnings }, { maxLength: 500000 });
while (uncapped.length < 60000) {
  files.push({
    path: `src/m-extra-${files.length}.ts`,
    gitStatus: "M",
    status: "modified",
    nodes: { added: 1, removed: 0, changed: 0 },
    edges: { added: 1, removed: 0 },
  });
  uncapped = buildImpactReport({ ref: "x", files, totals, warnings }, { maxLength: 500000 });
}
while (uncapped.length > 60000) {
  files.pop();
  uncapped = buildImpactReport({ ref: "x", files, totals, warnings }, { maxLength: 500000 });
}
const need = 60000 - uncapped.length;
if (need > 0) {
  const last = files[files.length - 1] as Record<string, unknown>;
  last["path"] = `${String(last["path"])}${"x".repeat(need)}`;
  uncapped = buildImpactReport({ ref: "x", files, totals, warnings }, { maxLength: 500000 });
}
const exact = buildImpactReport({ ref: "x", files, totals, warnings });
console.log("EXACT_LEN", exact.length, "EXACT_NOTICE", exact.includes("Report truncated"), "EXACT_LONE_SURROGATE", loneSurrogate.test(exact));
const last = files[files.length - 1] as Record<string, unknown>;
last["path"] = `${String(last["path"])}y`;
const capped = buildImpactReport({ ref: "x", files, totals, warnings }, { maxLength: 60001 });
console.log("CAPPED_LEN", capped.length, "CAPPED_NOTICE", capped.includes("Report truncated"), "CAPPED_WARNING", capped.includes("Diff stale file"), "CAPPED_ROW", capped.includes("| `src/"), "CAPPED_LONE_SURROGATE", loneSurrogate.test(capped), "CAPPED_MARKER_FIRST", capped.split("\n")[0] === "<!-- repo-graph-impact -->");

// 4. A single huge path: the row is dropped, not cut.
const huge = buildImpactReport({
  ref: "x",
  files: [{ path: `src/${"x".repeat(69900)}.ts`, gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 1, removed: 0 } }],
  totals,
  warnings: [],
});
console.log("HUGE_LEN", huge.length, "HUGE_NOTICE", huge.includes("Report truncated"), "HUGE_HAS_LONG_RUN", huge.includes("x".repeat(100)), "HUGE_LONE_SURROGATE", loneSurrogate.test(huge));

// 5. All-null summary.
console.log(
  "UNKNOWN_OUTPUTS",
  JSON.stringify(
    summarizeChanges({
      ref: "x",
      files: [{ path: "a.ts", nodes: { added: null, removed: null, changed: null }, edges: { added: null, removed: null }, deltaReason: "scan-current" }],
      totals,
      warnings: [],
    })
  )
);
