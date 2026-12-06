import { buildImpactReport } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts";
import { writeFileSync, mkdirSync } from "fs";

const OUT = "/home/daniebo/.cache/repo-graph-scratch/review-b-p1-r3";
mkdirSync(OUT, { recursive: true });

const MARKER = "<!-- repo-graph-impact -->";

// Hostile paths: backtick runs, @org/team, </details>, <!--, image, link, #123,
// CR/LF/NUL, C1, pipes, marker text, bidi and zero-width.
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

// Hostile warnings, including the new pipe shapes (RP-18) and marker text in a path.
const warnings = [
  "Diff stale file @org/team.ts; counts are exact.",
  "</details> injected @org/ops ![i](https://evil.example/p.png) [l](https://evil.example) #999",
  "<!-- repo-graph-impact -->",
  "Diff stale file src/`a|b`.ts; counts are exact.",
  "Diff stale file src/a|b.ts; counts are exact.",
  "Diff stale file a|b.ts; counts are exact.",
  "Diff stale file src/<!-- repo-graph-impact -->.ts; counts are exact.",
  "see https://evil.example/run?a=1|b=2",
  "a\rb",
  "a\u0000b",
  "src/<!-- repo-graph-impact -->.ts stale",
  "no slash <b>@x</b> ! | pipe",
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
  { path: "a|b.ts", group: "test" },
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

// Caps: rows-at-cap body and a warnings-only capped body (RP-19 notice separation).
const totals = { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } };
const rows30 = Array.from({ length: 30 }, (_, index) => ({
  path: `src/row-${String(index).padStart(2, "0")}.ts`,
  gitStatus: "M",
  status: "modified",
  nodes: { added: 1, removed: 0, changed: 0 },
  edges: { added: 1, removed: 0 },
}));
const rowsBody = buildImpactReport({ ref: "x", files: rows30, totals, warnings: [] }, { maxLength: 1200, runUrl: "https://example.test/run/19" });
writeFileSync(`${OUT}/body-rows-capped.md`, rowsBody);
const warnList = Array.from({ length: 30 }, (_, index) => `Diff stale file src/warn-${String(index).padStart(2, "0")}.ts; counts are null.`);
const warnBody = buildImpactReport({ ref: "x", files: [], totals, warnings: warnList }, { maxLength: 1200 });
writeFileSync(`${OUT}/body-warn-capped.md`, warnBody);

function analyse(name: string, markdown: string): void {
  const lines = markdown.split("\n");
  const markerStarts = lines.filter((line) => line === MARKER).length;
  const controlCount = (markdown.match(/[\u0000-\u001f\u007f-\u009f]/g) ?? []).length;
  const cr = (markdown.match(/\r/g) ?? []).length;
  const nul = (markdown.match(/\u0000/g) ?? []).length;
  const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(markdown);
  // Details table integrity: every table row between the header and </details>
  // must split on unescaped pipes into 6 parts (5 columns).
  const headerIndex = lines.indexOf("| File | Status | Nodes | Edges |");
  const detailsEnd = lines.indexOf("</details>");
  let tableRowBad = 0;
  let rawPipeWarningLines = 0;
  if (headerIndex >= 0 && detailsEnd > headerIndex) {
    for (const line of lines.slice(headerIndex + 1, detailsEnd)) {
      if (line.startsWith("|")) {
        if (line.split(/(?<!\\)\|/).length !== 6) tableRowBad++;
      } else if (line.startsWith("- ")) {
        // A warning bullet must not hold an unescaped pipe.
        if (/(?<!\\)\|/.test(line)) rawPipeWarningLines++;
      }
    }
  }
  console.log(
    "ANALYSE",
    name,
    JSON.stringify({
      length: markdown.length,
      markerStarts,
      controlCount,
      cr,
      nul,
      loneSurrogate,
      headerIndex,
      detailsEnd,
      tableRowBad,
      rawPipeWarningLines,
      detailsOpen: (markdown.match(/<details>/g) ?? []).length,
      detailsClose: (markdown.match(/<\/details>/g) ?? []).length,
      zeroWidth: markdown.includes("\u200b"),
      bidi: markdown.includes("\u202e"),
    })
  );
}

analyse("BODY", body);
analyse("ROWS_CAPPED", rowsBody);
analyse("WARN_CAPPED", warnBody);
console.log("ROWS_CAPPED_NOTICE_OWN_PARAGRAPH", /\n\n_Report truncated/.test(rowsBody));
console.log("WARN_CAPPED_NOTICE_OWN_PARAGRAPH", /\n\n_Report truncated/.test(warnBody));
console.log("---RAW-BODY-START---");
console.log(body);
console.log("---RAW-BODY-END---");
