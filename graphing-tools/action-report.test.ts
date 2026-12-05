import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

/**
 * Phase 1 Red — failing impact-report tests for the action (RP-1 to RP-11).
 *
 * Track: ci_cd_integration_20260528. Strategy: test-strategy.md section 8.
 * Every test fails at Red: `graphing-tools/action-report.ts` is absent, so
 * the loader throws the named missing-module error (RP-10 also throws its
 * named missing-file error on the source read). No test type-imports the new
 * module, so `bun run typecheck` stays green. The fixture object matches the
 * shipped `DiffReport` JSON shape of `graphing-tools/diff.ts`.
 *
 * Contract names Green must provide (strategy sections 7.1 to 7.3):
 *   `buildImpactReport(report, options?)` takes the local `DiffReportJson`
 *   type and returns the Markdown body. `options` holds `runUrl` and
 *   `maxLength` (default 60000). `summarizeChanges(report)` returns
 *   `{ nodesChanged, edgesChanged }` as decimal strings; null file counts
 *   are skipped, never summed. A report with no `totals` throws an `Error`
 *   that names `totals`.
 *   The body starts with `<!-- repo-graph-impact -->`, then the heading
 *   `## 📊 repo-graph Impact Report`, then the five labeled total rows in
 *   order (values are integers from `totals`, or `n/a` when absent).
 *   The affected section `### 🔥 Affected Entry Points` lists each
 *   `blastRadius[].dependents` path in a code span, source group before test
 *   group; the section is absent when `blastRadius` is absent or empty.
 *   The details block holds `<details>`, `<summary>Full diff</summary>`, one
 *   row per changed file in `files[]` order, then the `warnings` list in
 *   order, then `</details>`. A file row is
 *   `| \`path\` | status | <nodes> | <edges> |` with `n/a` for null counts.
 *   Paths use forward slashes (`\` becomes `/`, one leading `./` is cut; a
 *   Windows drive prefix stays). In a table cell `|` renders `\|`, a backtick
 *   renders `\`` inside a code span, a newline renders a space, and `<` and
 *   `>` stay literal inside a code span. Above `maxLength` the detail rows
 *   are cut and the notice `_Report truncated; see the run log: <url>._`
 *   (or `_Report truncated._` when `runUrl` is absent) is appended; the
 *   marker stays first and the heading plus metric table stay.
 */

const GRAPHING_DIR = join(import.meta.dir, ".");
const MARKER = "<!-- repo-graph-impact -->";
const HEADING = "## \u{1F4CA} repo-graph Impact Report";
const AFFECTED_HEADING = "### \u{1F525} Affected Entry Points";

interface ReportModule {
  buildImpactReport: (report: Record<string, unknown>, options?: { runUrl?: string; maxLength?: number }) => string;
  summarizeChanges: (report: Record<string, unknown>) => { nodesChanged: string; edgesChanged: string };
}

/** Load the not-yet-existing report module, or throw a named missing-module error. */
async function loadReport(): Promise<ReportModule> {
  try {
    return (await import("./" + "action-report")) as ReportModule;
  } catch {
    throw new Error("missing module: graphing-tools/action-report.ts");
  }
}

/** Read one labeled integer from a `| Metric | Count |` table row (A3: no digit-only count). */
function rowValue(body: string, metric: string): number {
  const line = body.split("\n").find((entry) => entry.includes(metric));
  if (line === undefined) throw new Error(`Red: metric row absent: ${metric}`);
  const match = line.match(new RegExp(`\\|\\s*${metric}\\s*\\|\\s*(\\d+)\\s*\\|`));
  if (match === null) throw new Error(`Red: metric row holds no labeled integer: ${metric}`);
  return Number(match[1]);
}

/** One fixture object uses the shipped DiffReport JSON shape of diff.ts. */
function baseFixture(): Record<string, unknown> {
  return {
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
      {
        path: "src/c.ts",
        gitStatus: "D",
        status: "removed",
        nodes: { added: 0, removed: 1, changed: 0 },
        edges: { added: 0, removed: 0 },
      },
    ],
    unknown: 0,
    ignored: 1,
    totals: { nodes: { added: 3, removed: 1, changed: 1 }, edges: { added: 5, removed: 2 } },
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
    warnings: ["Diff stale file src/a.ts; counts are exact."],
  };
}

describe("action report", () => {
  it("RP-1 zero totals give the marker first, then the heading, then five zero rows", async () => {
    const { buildImpactReport } = await loadReport();
    const body = buildImpactReport({
      ref: "abc123",
      committed: false,
      files: [],
      unknown: 0,
      ignored: 0,
      totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      warnings: [],
    });
    expect(body.split("\n")[0]).toBe(MARKER);
    expect(body).toContain(HEADING);
    expect(body.indexOf(MARKER)).toBe(0);
    expect(body.indexOf(HEADING)).toBeGreaterThan(0);
    expect(rowValue(body, "Nodes added")).toBe(0);
    expect(rowValue(body, "Nodes removed")).toBe(0);
    expect(rowValue(body, "Nodes changed")).toBe(0);
    expect(rowValue(body, "Edges added")).toBe(0);
    expect(rowValue(body, "Edges removed")).toBe(0);
  });

  it("RP-2 the five rows equal totals, parsed as labeled integers", async () => {
    const { buildImpactReport, summarizeChanges } = await loadReport();
    const fixture = baseFixture();
    const body = buildImpactReport(fixture);
    expect(rowValue(body, "Nodes added")).toBe(3);
    expect(rowValue(body, "Nodes removed")).toBe(1);
    expect(rowValue(body, "Nodes changed")).toBe(1);
    expect(rowValue(body, "Edges added")).toBe(5);
    expect(rowValue(body, "Edges removed")).toBe(2);
    expect(summarizeChanges(fixture)).toEqual({ nodesChanged: "5", edgesChanged: "7" });
  });

  it("RP-3 details list each file in order, then a truncation notice when rows exceed the budget", async () => {
    const { buildImpactReport } = await loadReport();
    const fixture = baseFixture();
    const files = fixture["files"] as Array<Record<string, unknown>>;
    for (let index = 0; index < 6; index++) {
      files.push({
        path: `src/extra-${index}.ts`,
        gitStatus: "M",
        status: "modified",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 1, removed: 0 },
      });
    }
    const full = buildImpactReport(fixture);
    const rowA = "| `src/a.ts` | modified |";
    const rowB = "| `src/b.ts` | added |";
    const rowC = "| `src/c.ts` | removed |";
    expect(full).toContain(rowA);
    expect(full).toContain(rowB);
    expect(full).toContain(rowC);
    expect(full.indexOf(rowA)).toBeLessThan(full.indexOf(rowB));
    expect(full.indexOf(rowB)).toBeLessThan(full.indexOf(rowC));
    const cut = buildImpactReport(fixture, { maxLength: 1000, runUrl: "https://example.test/run/1" });
    expect(cut.split("\n")[0]).toBe(MARKER);
    expect(cut.length).toBeLessThanOrEqual(1000);
    expect(cut).toContain("Report truncated");
    expect(cut).toContain("https://example.test/run/1");
    expect(cut).toContain(HEADING);
    expect(rowValue(cut, "Nodes added")).toBe(3);
  });

  it("RP-4 a null-count file renders n/a, stays listed, and adds nothing to the totals rows", async () => {
    const { buildImpactReport, summarizeChanges } = await loadReport();
    const fixture = baseFixture();
    (fixture["files"] as Array<Record<string, unknown>>).push({
      path: "src/null.ts",
      gitStatus: "M",
      status: "modified",
      nodes: { added: null, removed: null, changed: null },
      edges: { added: null, removed: null },
      deltaReason: "scan-current",
    });
    const body = buildImpactReport(fixture);
    expect(body).toContain("| `src/null.ts` | modified | n/a | n/a |");
    expect(rowValue(body, "Nodes added")).toBe(3);
    expect(rowValue(body, "Nodes removed")).toBe(1);
    expect(rowValue(body, "Nodes changed")).toBe(1);
    expect(rowValue(body, "Edges added")).toBe(5);
    expect(rowValue(body, "Edges removed")).toBe(2);
    expect(summarizeChanges(fixture)).toEqual({ nodesChanged: "5", edgesChanged: "7" });
  });

  it("RP-5 a missing blastRadius gives no affected section, a present one lists source before test", async () => {
    const { buildImpactReport } = await loadReport();
    const bare = baseFixture();
    delete bare["blastRadius"];
    expect(buildImpactReport(bare)).not.toContain(AFFECTED_HEADING);
    const body = buildImpactReport(baseFixture());
    expect(body).toContain(AFFECTED_HEADING);
    expect(body).toContain("- `src/api/router.ts`");
    expect(body).toContain("- `src/api/router.test.ts`");
    expect(body.indexOf("- `src/api/router.ts`")).toBeLessThan(body.indexOf("- `src/api/router.test.ts`"));
  });

  it("RP-6 warnings appear inside the details block after the file rows, in order", async () => {
    const { buildImpactReport } = await loadReport();
    const fixture = baseFixture();
    fixture["warnings"] = ["first warning line", "second warning line"];
    const body = buildImpactReport(fixture);
    const detailsStart = body.indexOf("<details>");
    const summaryIndex = body.indexOf("<summary>Full diff</summary>");
    const detailsEnd = body.indexOf("</details>");
    expect(detailsStart).toBeGreaterThanOrEqual(0);
    expect(summaryIndex).toBeGreaterThan(detailsStart);
    expect(detailsEnd).toBeGreaterThan(summaryIndex);
    const lastFileRow = Math.max(body.indexOf("| `src/a.ts`"), body.indexOf("| `src/c.ts`"));
    expect(body.indexOf("first warning line")).toBeGreaterThan(lastFileRow);
    expect(body.indexOf("second warning line")).toBeGreaterThan(body.indexOf("first warning line"));
    expect(body.indexOf("second warning line")).toBeLessThan(detailsEnd);
  });

  it("RP-7 a body above 60000 characters is capped with the marker first and the run URL notice", async () => {
    const { buildImpactReport } = await loadReport();
    const fixture = baseFixture();
    const files = fixture["files"] as Array<Record<string, unknown>>;
    files.length = 0;
    for (let index = 0; index < 400; index++) {
      files.push({
        path: `src/long/module-${String(index).padStart(3, "0")}-with-a-very-long-name-to-fill-space-${"x".repeat(60)}.ts`,
        gitStatus: "M",
        status: "modified",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 1, removed: 0 },
      });
    }
    fixture["totals"] = { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } };
    const body = buildImpactReport(fixture, { runUrl: "https://example.test/run/9" });
    expect(body.length).toBeLessThanOrEqual(60000);
    expect(body.split("\n")[0]).toBe(MARKER);
    expect(body).toContain("Report truncated");
    expect(body).toContain("https://example.test/run/9");
    expect(body).toContain(HEADING);
    expect(rowValue(body, "Nodes added")).toBe(0);
  });

  it("RP-8 backslash paths render with forward slashes and a drive prefix stays", async () => {
    const { buildImpactReport } = await loadReport();
    const body = buildImpactReport({
      ref: "abc123",
      committed: false,
      files: [
        {
          path: "src\\api\\router.ts",
          gitStatus: "M",
          status: "modified",
          nodes: { added: 1, removed: 0, changed: 0 },
          edges: { added: 0, removed: 0 },
        },
        {
          path: "C:\\x\\y.ts",
          gitStatus: "A",
          status: "added",
          nodes: { added: 1, removed: 0, changed: 0 },
          edges: { added: 0, removed: 0 },
        },
      ],
      unknown: 0,
      ignored: 0,
      totals: { nodes: { added: 2, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      warnings: [],
    });
    expect(body).toContain("`src/api/router.ts`");
    expect(body).toContain("`C:/x/y.ts`");
    expect(body).not.toContain("\\");
  });

  it("RP-9 hostile paths render inert with a longer delimiter run and visible control escapes", async () => {
    const { buildImpactReport } = await loadReport();
    const body = buildImpactReport({
      ref: "abc123",
      committed: false,
      files: [
        { path: "a|b.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "a`b.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "a``b.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "`lead.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "trail.ts`", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "@org/team.md", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "<!--x.md", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "[l](u).md", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "![i](u).md", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "#1.md", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "a<b>.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "a\rb.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "a\nb.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
      ],
      unknown: 0,
      ignored: 0,
      totals: { nodes: { added: 0, removed: 0, changed: 13 }, edges: { added: 0, removed: 0 } },
      warnings: [],
    });
    expect(body).toContain("`a\\|b.ts`");
    expect(body).toContain("``a`b.ts``");
    expect(body).toContain("```a``b.ts```");
    expect(body).toContain("`` `lead.ts ``");
    expect(body).toContain("`` trail.ts` ``");
    expect(body).toContain("`@org/team.md`");
    expect(body).toContain("`<!--x.md`");
    expect(body).toContain("`[l](u).md`");
    expect(body).toContain("`![i](u).md`");
    expect(body).toContain("`#1.md`");
    expect(body).toContain("`a<b>.ts`");
    expect(body).toContain("`a\\u000db.ts`");
    expect(body).toContain("`a\\u000ab.ts`");
    expect(body).not.toContain("`a\\`b.ts`");
    expect(body).not.toContain("`a b.ts`");
    expect(body.includes("\r")).toBe(false);
    const dataRows = body.split("\n").filter((line) => line.startsWith("| ") && line.includes("`"));
    expect(dataRows.length).toBe(13);
    expect(rowValue(body, "Nodes changed")).toBe(13);
  });

  it("RP-10 two calls on one fixture give equal bytes and the source uses no clock or random", async () => {
    const { buildImpactReport } = await loadReport();
    const fixture = baseFixture();
    expect(buildImpactReport(fixture)).toBe(buildImpactReport(baseFixture()));
    let source = "";
    try {
      source = readFileSync(join(GRAPHING_DIR, "action-report.ts"), "utf8");
    } catch {
      throw new Error("missing file: graphing-tools/action-report.ts");
    }
    const stripped = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/.*$/gm, "$1");
    expect(stripped.includes("Date.now")).toBe(false);
    expect(stripped.includes("Math.random")).toBe(false);
  });

  it("RP-11 a report with no totals returns an error and builds no body", async () => {
    const { buildImpactReport } = await loadReport();
    let message = "";
    try {
      buildImpactReport({ ref: "abc123", committed: false, files: [], unknown: 0, ignored: 0, warnings: [] });
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message.length).toBeGreaterThan(0);
    expect(message).toMatch(/totals/i);
  });

  it("RP-12 warnings are neutralised so no mention tag link image heading or marker stays live", async () => {
    const { buildImpactReport } = await loadReport();
    const fixture = baseFixture();
    fixture["warnings"] = [
      "Diff stale file @org/team.ts; counts are exact.",
      "</details> injected @org/ops ![i](https://evil.example/p.png) [l](https://evil.example) #999",
      "<!-- repo-graph-impact -->",
    ];
    const body = buildImpactReport(fixture);
    const detailsStart = body.indexOf("<details>");
    const detailsEnd = body.indexOf("</details>");
    expect(detailsStart).toBeGreaterThanOrEqual(0);
    expect(detailsEnd).toBeGreaterThan(detailsStart);
    expect(body.indexOf("Diff stale file")).toBeGreaterThan(detailsStart);
    expect(body.indexOf("Diff stale file")).toBeLessThan(detailsEnd);
    expect(body.includes("- Diff stale file @org")).toBe(false);
    expect(body.includes("- </details> injected")).toBe(false);
    const inert = body.replace(/(`+)(.+?)\1/g, "");
    expect(inert.includes("![i](https://evil.example")).toBe(false);
    expect(inert.includes("[l](https://evil.example")).toBe(false);
    expect(inert.includes(" #999")).toBe(false);
    expect(body.includes("\n- <!-- repo-graph-impact -->")).toBe(false);
    expect(body.split("\n")[0]).toBe(MARKER);
    expect(body.split("\n").filter((line) => line.startsWith(MARKER)).length).toBe(1);
    const checked = body.split("\n").filter((line) => line.startsWith("- ") || line.startsWith("| "));
    for (const line of checked) {
      const stripped = line.replace(/(`+)(.+?)\1/g, "");
      expect(stripped.match(/(?<!\\)[@#<\[!]/)).toBe(null);
    }
  });

  it("RP-13 lone CR LF NUL and C0 C1 controls render as visible escapes and the marker stays first and unique", async () => {
    const { buildImpactReport } = await loadReport();
    const body = buildImpactReport({
      ref: "abc123",
      committed: false,
      files: [
        { path: "a\rb.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "c\nd.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "e\u0000f.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "g\u0001h.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "i\u0085j.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
        { path: "<!-- repo-graph-impact -->.ts", gitStatus: "M", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
      ],
      unknown: 0,
      ignored: 0,
      totals: { nodes: { added: 0, removed: 0, changed: 6 }, edges: { added: 0, removed: 0 } },
      warnings: [],
    });
    expect(body).toContain("`a\\u000db.ts`");
    expect(body).toContain("`c\\u000ad.ts`");
    expect(body).toContain("`e\\u0000f.ts`");
    expect(body).toContain("`g\\u0001h.ts`");
    expect(body).toContain("`i\\u0085j.ts`");
    expect(body.includes("\r")).toBe(false);
    expect(body.includes("\u0000")).toBe(false);
    expect(body.includes("\u0001")).toBe(false);
    expect(body.includes("\u0085")).toBe(false);
    const dataRows = body.split("\n").filter((line) => line.startsWith("| ") && line.includes(".ts"));
    expect(dataRows.length).toBe(6);
    expect(body.split("\n")[0]).toBe(MARKER);
    expect(body.split("\n").filter((line) => line.startsWith(MARKER)).length).toBe(1);
  });

  it("RP-14 the details block has a blank line after the summary plus a header and delimiter row", async () => {
    const { buildImpactReport } = await loadReport();
    const body = buildImpactReport(baseFixture());
    expect(body).toContain("<summary>Full diff</summary>\n\n");
    expect(body).toContain("| File | Status | Nodes | Edges |");
    expect(body).toMatch(/\|\s*-+\s*\|\s*-+\s*\|\s*-+\s*\|\s*-+\s*\|/);
    const summaryIndex = body.indexOf("<summary>Full diff</summary>");
    const headerIndex = body.indexOf("| File | Status | Nodes | Edges |");
    const firstRowIndex = body.indexOf("| `src/a.ts`");
    expect(headerIndex).toBeGreaterThan(summaryIndex);
    expect(firstRowIndex).toBeGreaterThan(headerIndex);
  });

  it("RP-15 all-null counts read unknown not zero in the rows and the outputs", async () => {
    const { buildImpactReport, summarizeChanges } = await loadReport();
    const fixture = {
      ref: "abc123",
      committed: false,
      files: [
        { path: "src/null-a.ts", gitStatus: "M", status: "modified", nodes: { added: null, removed: null, changed: null }, edges: { added: null, removed: null }, deltaReason: "scan-current" },
        { path: "src/null-b.ts", gitStatus: "M", status: "modified", nodes: { added: null, removed: null, changed: null }, edges: { added: null, removed: null }, deltaReason: "scan-current" },
      ],
      unknown: 0,
      ignored: 0,
      totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      warnings: ["Diff stale file src/null-a.ts; counts are null."],
    };
    const body = buildImpactReport(fixture);
    expect(body).toContain("| Nodes added | n/a |");
    expect(body).toContain("| Nodes removed | n/a |");
    expect(body).toContain("| Nodes changed | n/a |");
    expect(body).toContain("| Edges added | n/a |");
    expect(body).toContain("| Edges removed | n/a |");
    expect(summarizeChanges(fixture)).toEqual({ nodesChanged: "unknown", edgesChanged: "unknown" });
    expect(body.toLowerCase()).toContain("unknown");
  });

  it("RP-16 the affected list holds no duplicate entries with source before test", async () => {
    const { buildImpactReport } = await loadReport();
    const body = buildImpactReport({
      ref: "abc123",
      committed: false,
      files: [
        { path: "src/a.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
        { path: "src/b.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      ],
      unknown: 0,
      ignored: 0,
      totals: { nodes: { added: 2, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
      blastRadius: [
        { file: "src/a.ts", dependents: [{ path: "src/api/router.ts", group: "source" }, { path: "src/other.ts", group: "source" }] },
        { file: "src/b.ts", dependents: [{ path: "src/api/router.ts", group: "source" }, { path: "src/api/router.test.ts", group: "test" }] },
      ],
      warnings: [],
    });
    expect(body).toContain(AFFECTED_HEADING);
    const dupeCount = body.split("- `src/api/router.ts`").length - 1;
    expect(dupeCount).toBe(1);
    expect(body.indexOf("- `src/api/router.ts`")).toBeLessThan(body.indexOf("- `src/api/router.test.ts`"));
  });

  it("RP-17 the exact cap boundary holds rows survive and no lone surrogate remains", async () => {
    const { buildImpactReport } = await loadReport();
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
    const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    let files = makeFiles(700);
    let uncapped = buildImpactReport({ ref: "x", files, totals, warnings: [] }, { maxLength: 500000 });
    while (uncapped.length < 60000) {
      files.push({
        path: `src/m-extra-${files.length}.ts`,
        gitStatus: "M",
        status: "modified",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 1, removed: 0 },
      });
      uncapped = buildImpactReport({ ref: "x", files, totals, warnings: [] }, { maxLength: 500000 });
    }
    while (uncapped.length > 60000) {
      files.pop();
      uncapped = buildImpactReport({ ref: "x", files, totals, warnings: [] }, { maxLength: 500000 });
    }
    const need = 60000 - uncapped.length;
    if (need > 0) {
      const last = files[files.length - 1] as Record<string, unknown>;
      last["path"] = `${String(last["path"])}${"x".repeat(need)}`;
      uncapped = buildImpactReport({ ref: "x", files, totals, warnings: [] }, { maxLength: 500000 });
    }
    expect(uncapped.length).toBe(60000);
    const exact = buildImpactReport({ ref: "x", files, totals, warnings: [] });
    expect(exact.length).toBe(60000);
    expect(exact).not.toContain("Report truncated");
    expect(exact.split("\n")[0]).toBe(MARKER);
    const last2 = files[files.length - 1] as Record<string, unknown>;
    last2["path"] = `${String(last2["path"])}y`;
    const over = buildImpactReport({ ref: "x", files, totals, warnings: [] }, { maxLength: 500001 });
    expect(over.length).toBe(60001);
    const capped = buildImpactReport({ ref: "x", files, totals, warnings: [] });
    expect(capped.length).toBeLessThanOrEqual(60000);
    expect(capped).toContain("Report truncated");
    expect(capped.split("\n")[0]).toBe(MARKER);
    expect(capped).toContain("| `src/");
    expect(loneSurrogate.test(capped)).toBe(false);
    const huge = buildImpactReport(
      {
        ref: "x",
        files: [{ path: `src/${"x".repeat(69900)}.ts`, gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 1, removed: 0 } }],
        totals,
        warnings: [],
      }
    );
    expect(huge.length).toBeLessThanOrEqual(60000);
    expect(huge).toContain("Report truncated");
    expect(huge).not.toContain("x".repeat(100));
    expect(loneSurrogate.test(huge)).toBe(false);
    const dependents: Array<{ path: string; group: string }> = [];
    for (let index = 0; index < 400; index++) {
      dependents.push({ path: `src/dep-${index}-\u{1F4E6}.ts`, group: index % 2 === 0 ? "source" : "test" });
    }
    const emojiFixture = { ref: "x", files: makeFiles(5), totals, blastRadius: [{ file: "src/a.ts", dependents }], warnings: [] };
    for (let max = 300; max < 360; max++) {
      const cut = buildImpactReport(emojiFixture, { maxLength: max });
      expect(loneSurrogate.test(cut)).toBe(false);
    }
  });

  it("RP-18 a warning that holds a pipe keeps the details table at five columns", async () => {
    const { buildImpactReport } = await loadReport();
    const body = buildImpactReport({
      ref: "abc123",
      committed: false,
      files: [
        { path: "src/ok.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 1, removed: 0 } },
      ],
      unknown: 0,
      ignored: 0,
      totals: { nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 1, removed: 0 } },
      warnings: [
        "Diff stale file src/a|b.ts; counts are exact.",
        "Diff stale file a|b.ts; counts are exact.",
      ],
    });
    expect(body).toContain("`Diff stale file src/a\\|b.ts; counts are exact.`");
    expect(body).toContain("- Diff stale file a\\|b.ts; counts are exact.");
    const lines = body.split("\n");
    const headerIndex = lines.indexOf("| File | Status | Nodes | Edges |");
    expect(headerIndex).toBeGreaterThan(-1);
    expect(lines[headerIndex].split(/(?<!\\)\|/).length).toBe(6);
    const detailsEnd = lines.indexOf("</details>");
    expect(detailsEnd).toBeGreaterThan(headerIndex);
    for (const line of lines.slice(headerIndex + 1, detailsEnd)) {
      if (line.startsWith("|")) {
        expect(line.split(/(?<!\\)\|/).length).toBe(6);
      } else {
        expect(line.startsWith("- ") || line === "").toBe(true);
        expect(line.match(/(?<!\\)\|/)).toBe(null);
      }
    }
  });

  it("RP-19 the truncation notice sits on its own paragraph after a blank line", async () => {
    const { buildImpactReport } = await loadReport();
    const totals = { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } };
    const rows: Array<Record<string, unknown>> = [];
    for (let index = 0; index < 30; index++) {
      rows.push({
        path: `src/row-${String(index).padStart(2, "0")}.ts`,
        gitStatus: "M",
        status: "modified",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 1, removed: 0 },
      });
    }
    const rowsBody = buildImpactReport({ ref: "x", files: rows, totals, warnings: [] }, { maxLength: 1200, runUrl: "https://example.test/run/19" });
    expect(rowsBody.length).toBeLessThanOrEqual(1200);
    expect(rowsBody).toMatch(/\n\n_Report truncated/);
    expect(rowsBody).toContain("https://example.test/run/19");
    expect(rowsBody.split("\n")[0]).toBe(MARKER);
    const warningList: string[] = [];
    for (let index = 0; index < 30; index++) {
      warningList.push(`Diff stale file src/warn-${String(index).padStart(2, "0")}.ts; counts are null.`);
    }
    const warningsBody = buildImpactReport({ ref: "x", files: [], totals, warnings: warningList }, { maxLength: 1200 });
    expect(warningsBody.length).toBeLessThanOrEqual(1200);
    expect(warningsBody).toMatch(/\n\n_Report truncated/);
    expect(warningsBody.split("\n")[0]).toBe(MARKER);
  });
});
