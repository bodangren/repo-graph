// Review B probe 2: 60000-char cap boundary, truncation shape, surrogate safety.
const { buildImpactReport } = await import(
  "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts"
);

const MARKER = "<!-- repo-graph-impact -->";

const small = {
  ref: "abc",
  committed: false,
  files: [{ path: "a.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } }],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  warnings: [],
};

// Exact boundary: maxLength equal to natural length must NOT truncate.
const natural = buildImpactReport(small);
const atExact = buildImpactReport(small, { maxLength: natural.length });
const oneUnder = buildImpactReport(small, { maxLength: natural.length - 1 });
console.log("natural length:", natural.length);
console.log("at exact boundary truncated?", atExact.includes("Report truncated"), "len", atExact.length);
console.log("one under boundary truncated?", oneUnder.includes("Report truncated"), "len", oneUnder.length, "<= max?", oneUnder.length <= natural.length - 1);
console.log("marker first at boundary:", atExact.split("\n")[0] === MARKER, oneUnder.split("\n")[0] === MARKER);

// Default cap with a body over 60000 (RP-7 style, 400 rows).
const files: unknown[] = [];
for (let i = 0; i < 400; i++) {
  files.push({ path: `src/long/module-${String(i).padStart(3, "0")}-with-a-very-long-name-to-fill-space-${"x".repeat(60)}.ts`, gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 1, removed: 0 } });
}
const big = { ...small, files, totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } } };
const capped = buildImpactReport(big, { runUrl: "https://example.test/run/9" });
console.log("\nbig body length:", capped.length, "<=60000:", capped.length <= 60000, "<65536:", capped.length < 65536);
console.log("marker first:", capped.split("\n")[0] === MARKER);
console.log("notice present:", capped.includes("_Report truncated; see the run log: https://example.test/run/9._"));
console.log("heading kept:", capped.includes("## \u{1F4CA} repo-graph Impact Report"));
console.log("marker intact (raw prefix):", capped.startsWith(MARKER + "\n"));

// Cut inside a code span: prefix (affected list) alone exceeds maxLength.
const dependents: unknown[] = [];
for (let i = 0; i < 2500; i++) dependents.push({ path: `src/filler-${String(i).padStart(4, "0")}-${"y".repeat(40)}.ts`, group: "source" });
const hugeAffected = { ...small, blastRadius: [{ file: "x.ts", dependents }], files: [] };
const forced = buildImpactReport(hugeAffected);
console.log("\nhuge-affected body length:", forced.length, "<=60000:", forced.length <= 60000);
console.log("marker first in forced cut:", forced.split("\n")[0] === MARKER);
console.log("notice present in forced cut:", forced.includes("Report truncated"));
const backtickCount = (forced.match(/`/g) ?? []).length;
console.log("backtick count in forced cut (odd => unbalanced):", backtickCount, backtickCount % 2 === 1 ? "UNBALANCED" : "balanced");

// Cut inside a surrogate pair: astral chars in the affected list straddle the cut.
const astral: unknown[] = [];
for (let i = 0; i < 2000; i++) astral.push({ path: `src/emoji-\u{1F600}${String(i).padStart(4, "0")}-${"z".repeat(40)}.ts`, group: "source" });
const astralBody = buildImpactReport({ ...small, blastRadius: [{ file: "x.ts", dependents: astral }], files: [] });
let lone = 0;
for (let i = 0; i < astralBody.length; i++) {
  const c = astralBody.charCodeAt(i);
  if (c >= 0xd800 && c <= 0xdbff) {
    const n = astralBody.charCodeAt(i + 1);
    if (!(n >= 0xdc00 && n <= 0xdfff)) { lone++; i++; }
  } else if (c >= 0xdc00 && c <= 0xdfff) {
    lone++;
  }
}
console.log("\nastral body length:", astralBody.length, "<=60000:", astralBody.length <= 60000);
console.log("marker first (astral):", astralBody.split("\n")[0] === MARKER);
console.log("notice present (astral):", astralBody.includes("Report truncated"));
console.log("lone surrogates in body:", lone);
console.log("JSON well-formed (no lone \\ud escape):", !/\\ud[89a-f]/i.test(JSON.stringify(astralBody)));
