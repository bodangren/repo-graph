// Review B probe 1: hostile paths and warnings through buildImpactReport.
const { buildImpactReport } = await import(
  "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts"
);

const MARKER = "<!-- repo-graph-impact -->";

function file(path: string) {
  return { path, gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } };
}

const report = {
  ref: "abc",
  committed: false,
  files: [
    file("`@evil-org/ping.ts"),            // backtick then mention
    file("a|b.ts"),                        // pipe
    file("a\nb.ts"),                       // newline
    file("a\rb.ts"),                       // lone carriage return
    file("<script>alert(1)</script>.ts"),  // HTML tag
    file("<!-- repo-graph-impact -->x.ts"),// marker text
    file("`<!--hidden.ts"),                // backtick then HTML comment
    file("![p](https://evil.example/p.png).ts"), // image syntax
    file("[click](https://evil.example)"), // markdown link
    file("#123-ref.ts"),                   // issue ref
    file("a\u200Bb.ts"),                   // zero width
    file("a\u202Eb.ts"),                   // bidi override
    file("-->tail.ts"),                    // comment close
  ],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 13, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  blastRadius: [{ file: "x.ts", dependentCount: 2, dependents: [
    { path: "`@victim-team/dep.ts", group: "source" },
    { path: "normal/dep.ts", group: "test" },
  ]}],
  depth: 1,
  scope: undefined,
  warnings: [
    "Diff stale file @org/team.ts; counts are null. Refresh with repo-graph update '/tmp/db'.",
    "</details> injected @org/ops ![i](https://evil.example/p.png) [l](https://evil.example) #999",
    "<!-- repo-graph-impact -->",
    "plain warning",
  ],
};

const body = buildImpactReport(report);
const lines = body.split("\n");
console.log("=== total lines:", lines.length, "total chars:", body.length);
lines.forEach((l, i) => console.log(`L${i}: ${JSON.stringify(l)}`));

console.log("\n=== checks ===");
console.log("first line is marker:", lines[0] === MARKER);
const markerLineIndexes = lines.map((l, i) => (l.startsWith(MARKER) ? i : -1)).filter((i) => i >= 0);
console.log("lines starting with marker:", JSON.stringify(markerLineIndexes));
console.log("raw warning line with mention present:", lines.some((l) => l.startsWith("- </details> injected @org/ops")));
console.log("table rows count:", lines.filter((l) => l.startsWith("| `")).length, "(expect 13 file rows)");
console.log("row for pipe path:", JSON.stringify(lines.find((l) => l.includes("a\\|b.ts"))));
const crIndex = lines.findIndex((l) => l.includes("a\rb.ts"));
console.log("CR path row raw:", JSON.stringify(lines[crIndex]));
console.log("lines at/after CR row:", JSON.stringify(lines.slice(crIndex, crIndex + 3)));
console.log("backtick-path row raw:", JSON.stringify(lines.find((l) => l.includes("@evil-org/ping"))));
console.log("backtick-HTML row raw:", JSON.stringify(lines.find((l) => l.includes("<!--hidden"))));
console.log("affected backtick row raw:", JSON.stringify(lines.find((l) => l.includes("@victim-team"))));
console.log("bidi char kept:", body.includes("\u202E"));
console.log("zero-width kept:", body.includes("\u200B"));
