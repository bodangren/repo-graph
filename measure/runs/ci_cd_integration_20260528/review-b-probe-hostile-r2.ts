import { buildImpactReport } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts";
import { writeFileSync } from "fs";

const OUT = "/home/daniebo/.cache/repo-graph-scratch/review-b-p1-r2";
const paths = [
  "a|b.ts",
  "a`b.ts",
  "a``b.ts",
  "`lead.ts",
  "trail.ts`",
  "`both`",
  "``x```y`",
  "@org/team.md",
  "src/</details>.ts",
  "<!--x.md",
  "![i](https://evil.example/p.png)",
  "[l](https://evil.example)",
  "#123.md",
  "a\rb.ts",
  "a\nb.ts",
  "a\u0000b.ts",
  "a\u0001b.ts",
  "a\u0085b.ts",
  "src/<!-- repo-graph-impact -->.ts",
  "spoof\n<!-- repo-graph-impact -->",
  "\u2028line.ts",
  "a\ud800b.ts",
  "\\@org/team.ts",
  "`".repeat(40) + ".ts",
  "|`|`|.ts",
  "a|`b.ts",
  "a\u200bb.ts",
  "a\u202eb.ts",
];

const warnings = [
  "Diff stale file @org/team.ts; counts are exact.",
  "</details> injected @org/ops ![i](https://evil.example/p.png) [l](https://evil.example) #999",
  "<!-- repo-graph-impact -->",
  "Diff stale file src/`a|b`.ts; counts are exact.",
  "see https://evil.example/run",
  "a\rb",
  "src/<!-- repo-graph-impact -->.ts stale",
  "no slash <b>@x</b> !",
];

const files = paths.map((path) => ({
  path,
  gitStatus: "M",
  status: "modified",
  nodes: { added: 0, removed: 0, changed: 1 },
  edges: { added: 0, removed: 0 },
}));

const dependents = [
  { path: "`dep`|.ts", group: "source" },
  { path: "@dep/team.ts", group: "test" },
  { path: "src/<!-- repo-graph-impact -->.ts", group: "test" },
];

const body = buildImpactReport(
  {
    ref: "abc123",
    files,
    totals: { nodes: { added: 0, removed: 0, changed: paths.length }, edges: { added: 0, removed: 0 } },
    blastRadius: [{ file: "a.ts", dependents }],
    warnings,
  },
  { runUrl: "https://example.invalid/run/1" }
);

writeFileSync(`${OUT}/body.md`, body);

const lines = body.split("\n");
const markerStarts = lines.filter((line) => line.startsWith("<!-- repo-graph-impact -->"));
const controlCount = (body.match(/[\u0000-\u001f\u007f-\u009f]/g) ?? []).length;
const cr = (body.match(/\r/g) ?? []).length;
const nul = (body.match(/\u0000/g) ?? []).length;
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(body);

console.log("BODY_LENGTH", body.length);
console.log("MARKER_START_LINES", markerStarts.length);
console.log("CONTROL_CHARS", controlCount, "CR", cr, "NUL", nul);
console.log("LONE_SURROGATE", loneSurrogate);
console.log("FIRST_LINE_IS_MARKER", lines[0] === "<!-- repo-graph-impact -->");
console.log("DETAILS_OPEN", (body.match(/<details>/g) ?? []).length, "DETAILS_CLOSE", (body.match(/<\/details>/g) ?? []).length);
console.log("ZERO_WIDTH_U200B", body.includes("\u200b"), "BIDI_U202E", body.includes("\u202e"));
console.log("---RAW-BODY-START---");
console.log(body);
console.log("---RAW-BODY-END---");
