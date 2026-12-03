import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, symlinkSync } from "fs";
import { tmpdir } from "os";
import { basename, dirname, join, resolve } from "path";
import { Database } from "bun:sqlite";
import {
  buildG1,
  cleanupDir,
  importModule,
  makeTinyScanProject,
  stripComments,
  type G1Fixture,
} from "./export-fixtures.test";
import {
  buildPrototypeGraph,
  captureMain,
  defineCommonCliTests,
  expectedRefusalDatabaseLine,
  expectedRefusalDirectoryLine,
  HOSTILE_NAMES,
  LABEL_CAP_CASES,
  makeHostileDb,
  PROTOTYPE_FILE_PATHS,
} from "./export-cli-common.test";
import { loadDot, parseDotDocument, dotExpectedLabel } from "./export-dot.test";

/**
 * Phase 2 Red — failing CLI wiring tests for `export-dot` (`CC-*` through
 * the shared suite, `CD-1` to `CD-3`, `ARC-1`, `ARC-2`).
 *
 * Track: graph_visualization_export_20260528. Strategy: test-strategy.md
 * sections 6.5, 9, and 11. Every test fails at Red: the parser has no
 * `export-dot` case (`parseArgs` throws `Unknown subcommand`), `main`
 * rethrows it, `help export-dot` prints no dot usage, `handleExportDot`
 * is absent, and `graphing-tools/export-dot.ts` plus the `cli.ts` parser,
 * usage constant, and handler do not exist.
 *
 * Contract names Green must follow (strategy sections 6.1 and 6.5):
 *   `EXPORT_DOT_USAGE` is
 *   `Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]`.
 *   `parseExportDotArgs` is strict: a missing `<db>`, an unknown option,
 *   an extra positional, a missing value, the `--flag=value` form, an empty
 *   value, a leading-dash value, and a repeated non-repeatable option are
 *   usage errors; only `--package`, `--node-type`, and `--edge-type`
 *   repeat. `-o` is an alias of `--output`. `depth` follows `parseDiffArgs`:
 *   0, negative, decimal, and `1e1` are usage errors; above 10 clamps to 10.
 *   `depth` without `--from` is a usage error. The handler opens the
 *   database read-only, writes stdout with `console.log`, and exits 0, 1,
 *   2, or 4 by the exit-code table.
 */

const GRAPHING_DIR = join(import.meta.dir, ".");

/** Read a tool source file with comments stripped, or throw a named missing-module error. */
function readTool(name: string): string {
  let source: string;
  try {
    source = readFileSync(join(GRAPHING_DIR, name), "utf8");
  } catch {
    throw new Error(`missing module: graphing-tools/${name}`);
  }
  return stripComments(source);
}

let fx: G1Fixture;
let base = "";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "rg-export-dot-cli-"));
  fx = buildG1(base);
}, 120_000);

afterAll(() => {
  cleanupDir(base);
});

defineCommonCliTests("export-dot", {
  render: async (graph) => (await loadDot())(graph),
  validate: (document) => {
    const parsed = parseDotDocument(document);
    return { nodeCount: parsed.nodes.length, edgeCount: parsed.edges.length };
  },
});

describe("export-dot real scan and hostile database", () => {
  it(
    "CD-1 Criterion 1 on the real scan database gives valid calls-only DOT",
    async () => {
      const tiny = await makeTinyScanProject();
      try {
        const db = new Database(tiny.dbPath, { readonly: true });
        let sqlEdges = 0;
        try {
          const rows = db.query("SELECT COUNT(*) AS n FROM edges WHERE type = 'calls'").all() as Array<{ n: number }>;
          sqlEdges = rows[0]!.n;
        } finally {
          db.close();
        }
        expect(sqlEdges).toBeGreaterThan(0);
        const captured = await captureMain(["bun", "repo-graph", "export-dot", tiny.dbPath, "--package", "root", "--edge-type", "calls"]);
        expect(captured.exitCode).toBe(0);
        const parsed = parseDotDocument(captured.stdout.join("\n"));
        expect(parsed.edges.length).toBeGreaterThan(0);
        for (const edge of parsed.edges) expect(edge.label).toBe("calls");
      } finally {
        cleanupDir(tiny.base);
      }
    },
    120_000,
  );

  it("CD-2 export-dot rejects --title and filters functions to shape=box", async () => {
    const rejected = await captureMain(["bun", "repo-graph", "export-dot", fx.dbPath, "--title", "x"]);
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stdout.join("\n").trim()).toBe("");
    const functions = await captureMain(["bun", "repo-graph", "export-dot", fx.dbPath, "--node-type", "function"]);
    expect(functions.exitCode).toBe(0);
    const parsed = parseDotDocument(functions.stdout.join("\n"));
    expect(parsed.nodes.length).toBeGreaterThan(0);
    for (const node of parsed.nodes) expect(node.shape).toBe("box");
  });

  it(
    "CD-3 hostile database through the CLI round-trips every name",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "rg-export-dot-hostile-"));
      try {
        const dbPath = makeHostileDb(dir);
        const captured = await captureMain(["bun", "repo-graph", "export-dot", dbPath]);
        expect(captured.exitCode).toBe(0);
        const parsed = parseDotDocument(captured.stdout.join("\n"));
        const names = HOSTILE_NAMES.filter((name) => !name.includes(String.fromCharCode(0)));
        expect(parsed.nodes.length).toBe(names.length);
        for (const name of names) {
          const found = parsed.nodes.find((node) => node.label === dotExpectedLabel(name));
          if (found === undefined) throw new Error(`CD-3 lost hostile name: ${name.slice(0, 40)}`);
        }
        const longNode = parsed.nodes.find((node) => node.label.length >= 199 && node.label.endsWith("…"));
        if (longNode === undefined) throw new Error("CD-3 precondition: the long label truncates");
        expect([...longNode.label].length).toBe(200);
        expect(LABEL_CAP_CASES.length).toBe(7);
      } finally {
        cleanupDir(dir);
      }
    },
    60_000,
  );
});

describe("export-dot module boundary", () => {
  it("ARC-1 exportDot is pure and no non-test file imports the fixtures helper", async () => {
    const dot = await importModule("export-dot");
    if (typeof dot["exportDot"] !== "function") {
      throw new Error("Red: graphing-tools/export-dot.ts has no exportDot export");
    }
    const code = readTool("export-dot.ts");
    expect(code).toMatch(/export\s+(function|const)\s+exportDot/);
    for (const token of ["bun:sqlite", "node:fs", "from \"fs\"", "from 'fs'", "child_process", "console.", "process.", "Date.now", "new Date", "Math.random"]) {
      expect(code.includes(token)).toBe(false);
    }
    const entry = readTool("repo-graph.ts");
    expect(entry.includes("process.stdout.write")).toBe(false);
    const handlerIndex = entry.indexOf("handleExportDot");
    expect(handlerIndex).toBeGreaterThanOrEqual(0);
    expect(entry.slice(handlerIndex, handlerIndex + 3000).includes("process.exit(")).toBe(false);
    const commands = readTool("commands.ts");
    expect(commands).toMatch(/export\s+(function|const)\s+printDisambiguation/);
    const tools = readdirSync(GRAPHING_DIR).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    expect(tools.length).toBeGreaterThan(0);
    for (const name of tools) {
      const stripped = stripComments(readFileSync(join(GRAPHING_DIR, name), "utf8"));
      expect(stripped.includes("export-fixtures")).toBe(false);
      expect(stripped.includes("export-cli-common")).toBe(false);
    }
  });

  it("ARC-2 handleExportDot opens the database read-only", () => {
    const entry = readTool("repo-graph.ts");
    const handlerIndex = entry.indexOf("handleExportDot");
    expect(handlerIndex).toBeGreaterThanOrEqual(0);
    expect(entry.slice(handlerIndex, handlerIndex + 3000).includes("readonly: true")).toBe(true);
  });
});

describe("export-dot exact refusal text", () => {
  it(
    "every --output refusal row prints the full spec line (Review A N6, Review C N10)",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "rg-export-dot-refusal-"));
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
          { name: "directory", target: dir, line: expectedRefusalDirectoryLine(resolve(dir)) },
        ];
        for (const row of rows) {
          const captured = await captureMain(["bun", "repo-graph", "export-dot", fx.dbPath, "--output", row.target]);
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

describe("export-dot prototype grouping", () => {
  it("file paths with prototype keys group exactly (Review B S19)", async () => {
    const exportDot = await loadDot();
    expect(PROTOTYPE_FILE_PATHS).toEqual(["__proto__", "constructor"]);
    const parsed = parseDotDocument(exportDot(buildPrototypeGraph()));
    expect(parsed.clusters.map((cluster) => cluster.label)).toEqual(["./a.ts", "__proto__", "constructor"]);
    expect(parsed.clusters.map((cluster) => cluster.id)).toEqual(["cluster_0", "cluster_1", "cluster_2"]);
    for (const path of PROTOTYPE_FILE_PATHS) {
      const cluster = parsed.clusters.find((entry) => entry.label === path);
      if (cluster === undefined) throw new Error(`prototype-path row lost cluster: ${path}`);
      expect(cluster.nodeIds.length).toBe(1);
    }
    expect(parsed.looseIds.length).toBe(1);
    expect(parsed.nodes.length).toBe(4);
  });
});
