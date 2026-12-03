import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, symlinkSync } from "fs";
import { tmpdir } from "os";
import { basename, dirname, join, resolve } from "path";
import {
  buildG1,
  cleanupDir,
  makeTinyScanProject,
  type G1Fixture,
} from "./export-fixtures.test";
import {
  buildPrototypeGraph,
  capLabel,
  captureMain,
  defineCommonCliTests,
  expectedRefusalDatabaseLine,
  expectedRefusalDirectoryLine,
  HOSTILE_NAMES,
  makeHostileDb,
  PROTOTYPE_FILE_PATHS,
} from "./export-cli-common.test";
import { loadHtml, parseHtmlDocument } from "./export-html.test";

/**
 * Phase 3 Red — failing CLI wiring tests for `export-html` (the CC suite
 * through the shared helper, `HC-1` to `HC-4`, the exact refusal-text row,
 * the prototype-path row, `ARC-3` lives in `export-html.test.ts`).
 *
 * Track: graph_visualization_export_20260528. Strategy: test-strategy.md
 * sections 6.4, 6.5, and 10. Every test fails at Red: the parser has no
 * `export-html` case (`parseArgs` throws `Unknown subcommand`), `main`
 * rethrows it, `handleExportHtml` is absent, and `graphing-tools/export-html.ts`
 * plus the `cli.ts` parser, usage constant, and handler do not exist. The
 * shared CC suite runs through `defineCommonCliTests("export-html", ...)`
 * with the HTML render and validate hooks.
 *
 * Contract names Green must follow (strategy sections 6.1, 6.4, and 6.5):
 *   `EXPORT_HTML_USAGE` is
 *   `Usage: repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]`.
 *   `parseExportHtmlArgs` mirrors `parseExportDotArgs` plus the `--title`
 *   value option (empty and leading-dash values rejected, repeats rejected,
 *   the `--flag=value` form rejected). The handler opens the database
 *   read-only, writes stdout with `console.log`, and exits 0, 1, 2, or 4
 *   by the exit-code table. Refusal lines equal the spec text exactly.
 */

let fx: G1Fixture;
let base = "";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "rg-export-html-cli-"));
  fx = buildG1(base);
}, 120_000);

afterAll(() => {
  cleanupDir(base);
});

defineCommonCliTests("export-html", {
  render: async (graph) => (await loadHtml())(graph, {}),
  validate: (document) => {
    const parsed = parseHtmlDocument(document);
    return { nodeCount: parsed.data.nodes.length, edgeCount: parsed.data.edges.length };
  },
});

describe("export-html criterion and filter rows", () => {
  it(
    "HC-1 Criterion 2 on G1 maps exactly N1 to N6 with six edges",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "rg-export-html-hc1-"));
      try {
        const target = join(dir, "graph.html");
        const captured = await captureMain([
          "bun",
          "repo-graph",
          "export-html",
          fx.dbPath,
          "--from",
          "alpha",
          "--depth",
          "2",
          "-o",
          target,
        ]);
        expect(captured.exitCode).toBe(0);
        expect(captured.stdout.join("\n").trim()).toBe("");
        const parsed = parseHtmlDocument(readFileSync(target, "utf8"));
        expect(parsed.data.nodes.length).toBe(6);
        expect(parsed.data.nodes.map((node) => node.id).sort()).toEqual(
          ["N1", "N2", "N3", "N4", "N5", "N6"].map((key) => fx.ids[key]).sort(),
        );
        const indexOf = new Map(parsed.data.nodes.map((node, i) => [node.id, i] as const));
        const typeIndex = new Map(parsed.data.edgeTypes.map((type, i) => [type, i] as const));
        const got = parsed.data.edges.map(
          (entry) =>
            ({
              source: parsed.data.nodes[entry[0] as number]!.id,
              target: parsed.data.nodes[entry[1] as number]!.id,
              type: parsed.data.edgeTypes[entry[2] as number],
            }) as const,
        );
        const wantKeys = ["e1", "e2", "e3", "e5", "e6", "e7"];
        expect(got.length).toBe(wantKeys.length);
        for (const key of wantKeys) {
          const want = fx.triples[key] as { source: string; target: string; type: string };
          expect(
            got.some(
              (edge) => edge.source === want.source && edge.target === want.target && edge.type === want.type,
            ),
          ).toBe(true);
        }
        expect(indexOf.size).toBe(6);
        expect(typeIndex.size).toBeGreaterThan(0);
      } finally {
        cleanupDir(dir);
      }
    },
    60_000,
  );

  it("HC-2 --title escapes markup in the heading and the title", async () => {
    const captured = await captureMain(["bun", "repo-graph", "export-html", fx.dbPath, "--title", '<b>&"']);
    expect(captured.exitCode).toBe(0);
    const parsed = parseHtmlDocument(captured.stdout.join("\n"));
    expect(parsed.titleText).toBe("&lt;b&gt;&amp;&quot;");
    expect(parsed.h1Text).toBe("&lt;b&gt;&amp;&quot;");
  });

  it("HC-3 --node-type function keeps only function nodes", async () => {
    const captured = await captureMain([
      "bun",
      "repo-graph",
      "export-html",
      fx.dbPath,
      "--node-type",
      "function",
    ]);
    expect(captured.exitCode).toBe(0);
    const parsed = parseHtmlDocument(captured.stdout.join("\n"));
    expect(parsed.data.nodes.length).toBeGreaterThan(0);
    for (const node of parsed.data.nodes) expect(node.type).toBe("function");
  });

  it(
    "HC-4 hostile database through the CLI keeps the payload inert",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "rg-export-html-hostile-"));
      try {
        const dbPath = makeHostileDb(dir);
        const captured = await captureMain(["bun", "repo-graph", "export-html", dbPath]);
        expect(captured.exitCode).toBe(0);
        const document = captured.stdout.join("\n");
        expect(document.split("<script").length - 1).toBe(2);
        expect(document.includes("</script><script>alert(1)</script>")).toBe(false);
        const parsed = parseHtmlDocument(document);
        const names = HOSTILE_NAMES.filter((name) => !name.includes(String.fromCharCode(0)));
        expect(parsed.data.nodes.length).toBe(names.length);
        for (const name of names) {
          const found = parsed.data.nodes.some((node) => node.label === capLabel(name));
          expect(found).toBe(true);
        }
        const longNode = parsed.data.nodes.find((node) => node.label.length >= 199 && node.label.endsWith("…"));
        if (longNode === undefined) throw new Error("HC-4 precondition: the long label truncates");
        expect([...longNode.label].length).toBe(200);
      } finally {
        cleanupDir(dir);
      }
    },
    60_000,
  );
});

describe("export-html refusal text", () => {
  it(
    "exact refusal lines equal the spec text for every --output refusal row",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "rg-export-html-refusal-"));
      try {
        const dbDir = dirname(fx.dbPath);
        const dbBase = basename(fx.dbPath);
        const link = join(dir, "link.db");
        symlinkSync(fx.dbPath, link);
        const rows: Array<{ name: string; target: string; line: string }> = [
          { name: "database path", target: fx.dbPath, line: expectedRefusalDatabaseLine(resolve(fx.dbPath)) },
          {
            name: "dot alias",
            target: join(dbDir, ".", dbBase),
            line: expectedRefusalDatabaseLine(resolve(join(dbDir, ".", dbBase))),
          },
          { name: "symlink", target: link, line: expectedRefusalDatabaseLine(resolve(link)) },
          {
            name: "directory",
            target: dir,
            line: expectedRefusalDirectoryLine(resolve(dir)),
          },
        ];
        for (const row of rows) {
          const captured = await captureMain(["bun", "repo-graph", "export-html", fx.dbPath, "--output", row.target]);
          expect(captured.exitCode).toBe(2);
          expect(captured.stdout.join("\n").trim()).toBe("");
          expect(captured.stderr).toEqual([row.line]);
        }
      } finally {
        cleanupDir(dir);
      }
    },
    60_000,
  );
});

describe("export-html prototype paths", () => {
  it("file paths with prototype keys survive the data block intact", async () => {
    const exportHtml = await loadHtml();
    expect(PROTOTYPE_FILE_PATHS.length).toBe(2);
    const parsed = parseHtmlDocument(exportHtml(buildPrototypeGraph(), {}));
    expect(parsed.data.nodes.length).toBe(4);
    for (const path of [...PROTOTYPE_FILE_PATHS, "./a.ts", ""]) {
      const found = parsed.data.nodes.find((node) => node.file === path);
      if (found === undefined) throw new Error(`prototype-path row lost file: ${path}`);
    }
  });
});

describe("export-html real scan row", () => {
  it(
    "HC-1 companion: the tiny scan database exports valid HTML",
    async () => {
      const tiny = await makeTinyScanProject();
      try {
        const captured = await captureMain(["bun", "repo-graph", "export-html", tiny.dbPath]);
        expect(captured.exitCode).toBe(0);
        const parsed = parseHtmlDocument(captured.stdout.join("\n"));
        expect(parsed.data.nodes.length).toBeGreaterThan(0);
        expect(parsed.scriptOpens).toBe(2);
      } finally {
        cleanupDir(tiny.base);
      }
    },
    120_000,
  );
});
