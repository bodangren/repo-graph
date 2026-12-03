import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Database } from "bun:sqlite";
import type { ExportGraph } from "./contract";
import { selectExportGraph } from "./export-filter";
import {
  buildG1,
  byteCompare,
  cleanupDir,
  importModule,
  isByteSorted,
  makeSyntheticDb,
  type G1Fixture,
} from "./export-fixtures.test";
import { buildHostileGraph, capLabel, LABEL_CAP_CASES, NUL_CHAR } from "./export-cli-common.test";

/**
 * Phase 2 Red — failing tests for the DOT exporter (`ED-0` to `ED-7`).
 *
 * Track: graph_visualization_export_20260528. Strategy: test-strategy.md
 * section 9. Every test except `ED-0` fails at Red because
 * `graphing-tools/export-dot.ts` does not exist yet: the dynamic import
 * throws `Cannot find module`, and `loadDot` rethrows it with the Red
 * reason. `ED-0` passes at Red by design: it checks the escape-aware DOT
 * validator (real parsing, no exporter) with one valid and five invalid
 * documents.
 *
 * Contract names Green must follow (strategy section 6.3):
 *   `exportDot(graph: ExportGraph): string` is pure. No trailing newline.
 *   First line `digraph repo_graph {`, last line `}`. One statement per
 *   line, each ending with `;`. Clusters come first in `k` order with nodes
 *   sorted by id; nodes with an empty `file_path` follow all clusters. Node
 *   `shape` is `box` (function), `ellipse` (class), `diamond` (interface),
 *   `hexagon` (type_alias); other types carry no `shape`. Edge `label` holds
 *   the edge type. Escape order: drop NUL, truncate (RA-12), escape. Ids are
 *   never truncated. Nodes sort by id and edges by source, target, type in
 *   UTF-8 byte order.
 *
 * This file exports `parseDotDocument` so `export-cli.test.ts` counts DOT
 * statements (A3) without a second parser.
 */

/** Typed `exportDot` behind the missing module. */
export type ExportDot = (graph: ExportGraph) => string;

/**
 * Load the DOT exporter or fail for the stated Red reason.
 *
 * @returns The typed `exportDot` function.
 */
export async function loadDot(): Promise<ExportDot> {
  let mod: Record<string, unknown>;
  try {
    mod = await importModule("export-dot");
  } catch (err) {
    throw new Error(
      `Red: graphing-tools/export-dot.ts is absent: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (typeof mod["exportDot"] !== "function") {
    throw new Error("Red: graphing-tools/export-dot.ts has no exportDot export");
  }
  return mod["exportDot"] as ExportDot;
}

/** One parsed DOT node statement. */
export interface DotParsedNode {
  id: string;
  label: string;
  shape?: string;
  cluster: string | null;
}

/** One parsed DOT edge statement. */
export interface DotParsedEdge {
  source: string;
  target: string;
  label: string;
}

/** One parsed DOT cluster block. */
export interface DotParsedCluster {
  id: string;
  label: string;
  nodeIds: string[];
}

/** Oracle parse of one DOT document (strategy section 9). */
export interface DotDocument {
  clusters: DotParsedCluster[];
  looseIds: string[];
  nodes: DotParsedNode[];
  edges: DotParsedEdge[];
}

/**
 * Unescape one DOT quoted body. Only `\\`, `\"`, and `\n` are valid
 * escapes; any other backslash use, a raw line break, or NUL rejects the
 * document. The validator is independent of the exporter.
 *
 * @param body Quoted body without the surrounding quotes.
 * @returns The unescaped value.
 */
function unescapeDotString(body: string): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i] as string;
    if (ch === "\n" || ch === "\r" || ch === NUL_CHAR) {
      throw new Error("raw line break or NUL inside a DOT string");
    }
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = body[i + 1];
    if (next === "\\" || next === '"') {
      out += next;
      i += 1;
      continue;
    }
    if (next === "n") {
      out += "\n";
      i += 1;
      continue;
    }
    throw new Error(`invalid DOT escape: \\${next ?? ""}`);
  }
  return out;
}

/**
 * Split one statement line into its quoted parts and the bare remainder.
 * A raw quote outside a string rejects the line.
 *
 * @param line One source line without the trailing `;`.
 * @returns The quoted bodies in order with the bare text between them.
 */
function splitQuoted(line: string): { bodies: string[]; bare: string } {
  const bodies: string[] = [];
  let bare = "";
  let i = 0;
  while (i < line.length) {
    const ch = line[i] as string;
    if (ch !== '"') {
      bare += ch;
      i += 1;
      continue;
    }
    let j = i + 1;
    let closed = false;
    while (j < line.length) {
      const inner = line[j] as string;
      if (inner === "\\") {
        j += 2;
        continue;
      }
      if (inner === '"') {
        closed = true;
        break;
      }
      j += 1;
    }
    if (!closed) throw new Error("unterminated DOT string");
    bodies.push(line.slice(i + 1, j));
    i = j + 1;
  }
  if (bare.includes('"')) throw new Error("raw quote in a DOT statement");
  return { bodies, bare };
}

/**
 * Parse and validate one DOT document against the section 6.3 grammar.
 * The oracle accepts quoted strings with the escapes `\\`, `\"`, `\n`
 * only, balanced braces, and one statement per line.
 *
 * @param text Document text without a trailing newline.
 * @returns The parsed clusters, nodes, and edges.
 */
export function parseDotDocument(text: string): DotDocument {
  if (text.endsWith("\n")) throw new Error("the DOT document has a trailing newline");
  const lines = text.split("\n");
  if (lines[0] !== "digraph repo_graph {") throw new Error("the first line is not the digraph header");
  if (lines[lines.length - 1] !== "}") throw new Error("the last line is not the closing brace");
  const clusters: DotParsedCluster[] = [];
  const nodes: DotParsedNode[] = [];
  const edges: DotParsedEdge[] = [];
  let current: DotParsedCluster | null = null;
  for (const line of lines.slice(1, -1)) {
    const trimmed = line.trim();
    if (trimmed === "") throw new Error("a blank line sits inside the DOT document");
    if (trimmed === "}") {
      if (current === null) throw new Error("a closing brace without an open cluster");
      current = null;
      continue;
    }
    const clusterOpen = /^subgraph\s+(cluster_\d+)\s*\{$/.exec(trimmed);
    if (clusterOpen !== null) {
      if (current !== null) throw new Error("a nested cluster block");
      current = { id: clusterOpen[1] as string, label: "", nodeIds: [] };
      clusters.push(current);
      continue;
    }
    if (!trimmed.endsWith(";")) throw new Error("a statement without a trailing semicolon");
    const { bodies, bare } = splitQuoted(trimmed.slice(0, -1));
    if (bare.includes("->")) {
      if (bodies.length !== 3) throw new Error("an edge statement holds the wrong quoted count");
      if (!/\[\s*label\s*=/.test(bare)) throw new Error("an edge statement without a label attribute");
      edges.push({
        source: unescapeDotString(bodies[0] as string),
        target: unescapeDotString(bodies[1] as string),
        label: unescapeDotString(bodies[2] as string),
      });
      continue;
    }
    if (current !== null && bodies.length === 1 && /^\s*label\s*=/.test(bare)) {
      current.label = unescapeDotString(bodies[0] as string);
      continue;
    }
    if (bodies.length < 2 || bodies.length > 2) throw new Error("a node statement holds the wrong quoted count");
    const id = unescapeDotString(bodies[0] as string);
    const label = unescapeDotString(bodies[1] as string);
    const shapeMatch = /shape\s*=\s*("?)([A-Za-z]+)\1/.exec(bare);
    const shape = shapeMatch === null ? undefined : (shapeMatch[2] as string);
    const node: DotParsedNode = { id, label, cluster: current === null ? null : current.id };
    if (shape !== undefined) node.shape = shape;
    nodes.push(node);
    if (current !== null) current.nodeIds.push(id);
  }
  if (current !== null) throw new Error("a cluster block without a closing brace");
  const looseIds = nodes.filter((node) => node.cluster === null).map((node) => node.id);
  return { clusters, looseIds, nodes, edges };
}

/** Shape of one node type, or `undefined` for types without a shape. */
function shapeOf(type: string): string | undefined {
  if (type === "function") return "box";
  if (type === "class") return "ellipse";
  if (type === "interface") return "diamond";
  if (type === "type_alias") return "hexagon";
  return undefined;
}

/**
 * Collapse every line break (`\r\n`, lone `\r`, lone `\n`) to one `\n`,
 * as the DOT escaping step does (spec lines 60 to 62).
 *
 * @param text Raw id or label text with NUL already dropped.
 * @returns The text with one `\n` per line break.
 */
function collapseBreaks(text: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

/**
 * Expected parsed id of one stored id: NUL dropped, then every line break
 * collapsed to one `\n`, never truncated (spec lines 61, 62, and 64).
 *
 * @param id Stored node id.
 * @returns The id text a spec-following document holds.
 */
export function dotExpectedId(id: string): string {
  return collapseBreaks(id.replaceAll(NUL_CHAR, ""));
}

/**
 * Expected DOT label of one raw name: drop NUL, apply the RA-12 cap, then
 * collapse every line break to one `\n` (spec lines 60 to 62).
 *
 * @param name Raw node display name.
 * @returns The label text a spec-following document holds.
 */
export function dotExpectedLabel(name: string): string {
  return collapseBreaks(capLabel(name));
}

let fx: G1Fixture;
let base = "";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "rg-export-dot-"));
  fx = buildG1(base);
}, 120_000);

afterAll(() => {
  cleanupDir(base);
});

describe("DOT validator controls", () => {
  it("ED-0 accepts one valid document", () => {
    const valid = [
      "digraph repo_graph {",
      "subgraph cluster_0 {",
      'label="./src/a.ts";',
      '"function:/x:alpha" [label="alpha", shape=box];',
      "}",
      '"function:/x:alpha" -> "function:/x:beta" [label="calls"];',
      "}",
    ].join("\n");
    const parsed = parseDotDocument(valid);
    expect(parsed.clusters.length).toBe(1);
    expect(parsed.nodes.length).toBe(1);
    expect(parsed.edges.length).toBe(1);
  });

  it("ED-0 rejects an unterminated string", () => {
    const bad = ['digraph repo_graph {', '"abc [label="x"];', "}"].join("\n");
    expect(() => parseDotDocument(bad)).toThrow();
  });

  it("ED-0 rejects a raw quote inside a label", () => {
    const bad = ['digraph repo_graph {', '"a" [label="b"c"];', "}"].join("\n");
    expect(() => parseDotDocument(bad)).toThrow();
  });

  it("ED-0 rejects a brace imbalance", () => {
    const bad = ["digraph repo_graph {", "subgraph cluster_0 {", 'label="x";', "}"].join("\n");
    expect(() => parseDotDocument(bad)).toThrow();
  });

  it("ED-0 rejects an unquoted id with a colon", () => {
    const bad = ['digraph repo_graph {', 'function:/x:a [label="a"];', "}"].join("\n");
    expect(() => parseDotDocument(bad)).toThrow();
  });

  it("ED-0 rejects a raw line break inside a string", () => {
    const bad = 'digraph repo_graph {\n"a\nb" [label="x"];\n}';
    expect(() => parseDotDocument(bad)).toThrow();
  });
});

describe("DOT export", () => {
  it("ED-1 the G1 default selection renders with shapes and order", async () => {
    const exportDot = await loadDot();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("ED-1 precondition: the G1 selection is ok");
      const document = exportDot(selection.graph);
      const parsed = parseDotDocument(document);
      const lines = document.split("\n");
      expect(lines[0]).toBe("digraph repo_graph {");
      expect(lines[lines.length - 1]).toBe("}");
      expect(document.endsWith("\n")).toBe(false);
      const byId = new Map(selection.graph.nodes.map((node) => [node.id, node] as const));
      const grouped = new Map<string, string[]>();
      for (const node of selection.graph.nodes) {
        const list = grouped.get(node.file_path) ?? [];
        list.push(node.id);
        grouped.set(node.file_path, list);
      }
      const expectedOrder: string[] = [];
      for (const path of [...grouped.keys()].filter((path) => path !== "").sort(byteCompare)) {
        expectedOrder.push(...(grouped.get(path) as string[]).sort(byteCompare));
      }
      expectedOrder.push(...((grouped.get("") ?? []).sort(byteCompare)));
      expect(parsed.nodes.map((node) => node.id)).toEqual(expectedOrder);
      for (const node of parsed.nodes) {
        const want = byId.get(node.id);
        if (want === undefined) throw new Error(`ED-1 unknown node: ${node.id}`);
        expect(node.label).toBe(want.name);
        expect(node.shape).toBe(shapeOf(want.type));
        if (want.type === "file" || want.type === "param") expect(node.shape).toBeUndefined();
      }
      expect(parsed.edges).toEqual(
        selection.graph.edges.map((edge) => ({ source: edge.source, target: edge.target, label: edge.type })),
      );
      const seen = new Set<string>();
      for (const node of parsed.nodes) {
        expect(seen.has(node.id)).toBe(false);
        seen.add(node.id);
      }
    } finally {
      db.close();
    }
  });

  it("ED-2 hostile graph round-trips through escaping", async () => {
    const exportDot = await loadDot();
    const graph = buildHostileGraph();
    const document = exportDot(graph);
    const parsed = parseDotDocument(document);
    expect(parsed.nodes.length).toBe(graph.nodes.length);
    for (let i = 0; i < graph.nodes.length; i++) {
      const want = graph.nodes[i] as ExportGraph["nodes"][number];
      const wantId = dotExpectedId(want.id);
      const got = parsed.nodes.find((node) => node.id === wantId);
      if (got === undefined) throw new Error(`ED-2 lost node: ${want.id.slice(0, 60)}`);
      expect(got.label).toBe(dotExpectedLabel(want.name));
      expect(got.id).toBe(wantId);
    }
    expect(document.includes('"trail\\\\"')).toBe(true);
    expect(document.includes('"\\\\N"')).toBe(true);
    expect(document.includes(NUL_CHAR)).toBe(false);
    const longId = graph.nodes[graph.nodes.length - 1]!.id;
    expect(parsed.nodes.some((node) => node.id === longId)).toBe(true);
    expect(parsed.edges.some((edge) => edge.label === 'ca"lls\\')).toBe(true);
    const hostCluster = parsed.clusters.find((cluster) => cluster.label.includes('"'));
    expect(hostCluster !== undefined).toBe(true);
  });

  it("ED-3 the label-cap table caps at 200 code points", async () => {
    const exportDot = await loadDot();
    for (const row of LABEL_CAP_CASES) {
      const graph: ExportGraph = {
        nodes: [{ id: "function:/cap.ts:n", type: "function", name: row.text, file_path: "/cap.ts", package_id: "root" }],
        edges: [],
      };
      const parsed = parseDotDocument(exportDot(graph));
      expect(parsed.nodes.length).toBe(1);
      expect(parsed.nodes[0]!.label).toBe(capLabel(row.text));
    }
    const capped201 = capLabel("c".repeat(201));
    expect([...capped201].length).toBe(200);
    expect(capped201.endsWith("…")).toBe(true);
    expect([...capLabel("a".repeat(199))].length).toBe(199);
    const astral = capLabel(`${"f".repeat(200)}😀`);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(astral)).toBe(false);
    const wholeAfterNul = `g${NUL_CHAR}${"h".repeat(198)}${NUL_CHAR}i`;
    expect([...capLabel(wholeAfterNul)].length).toBe(200);
    expect(capLabel(wholeAfterNul).includes(NUL_CHAR)).toBe(false);
    expect(capLabel(wholeAfterNul).endsWith("…")).toBe(false);
    const overAfterNul = `g${NUL_CHAR}${"h".repeat(199)}${NUL_CHAR}i`;
    const overParsed = parseDotDocument(
      exportDot({
        nodes: [
          { id: "function:/cap.ts:n", type: "function", name: overAfterNul, file_path: "/cap.ts", package_id: "root" },
        ],
        edges: [],
      }),
    );
    expect(overParsed.nodes.length).toBe(1);
    expect(overParsed.nodes[0]!.label).toBe(`g${"h".repeat(198)}…`);
    expect([...overParsed.nodes[0]!.label].length).toBe(200);
  });

  it("ED-4 clusters run in byte order with placeholders last", async () => {
    const exportDot = await loadDot();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, { nodeTypes: ["function", "unresolved"] });
      if (selection.kind !== "ok") throw new Error("ED-4 precondition: the function selection is ok");
      const parsed = parseDotDocument(exportDot(selection.graph));
      expect(parsed.clusters.map((cluster) => cluster.label)).toEqual([
        "./misc.ts",
        "./src/a.ts",
        "./src/b.ts",
        "./src/d.ts",
        "./src/lone.ts",
        "./web/c.ts",
      ]);
      expect(parsed.clusters.map((cluster) => cluster.id)).toEqual([
        "cluster_0",
        "cluster_1",
        "cluster_2",
        "cluster_3",
        "cluster_4",
        "cluster_5",
      ]);
      for (const cluster of parsed.clusters) {
        expect(isByteSorted(cluster.nodeIds)).toBe(true);
      }
      const clustered = new Set(parsed.clusters.flatMap((cluster) => cluster.nodeIds));
      for (const id of clustered) expect(parsed.looseIds.includes(id)).toBe(false);
      const placeholderIds = selection.graph.nodes.filter((node) => node.file_path === "").map((node) => node.id);
      expect(placeholderIds.length).toBe(3);
      expect([...parsed.looseIds].sort()).toEqual([...placeholderIds].sort());
      expect(isByteSorted(parsed.looseIds)).toBe(true);
      expect(parsed.nodes.length).toBe(selection.graph.nodes.length);
    } finally {
      db.close();
    }
  });

  it("ED-5 output is deterministic in UTF-8 byte order", async () => {
    const exportDot = await loadDot();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("ED-5 precondition: the G1 selection is ok");
      const first = exportDot(selection.graph);
      const rotated: ExportGraph = {
        nodes: [...selection.graph.nodes].reverse(),
        edges: [...selection.graph.edges].reverse(),
      };
      expect(exportDot(rotated)).toBe(first);
      const realNow = Date.now;
      Date.now = () => realNow() + 86400000;
      try {
        expect(exportDot(selection.graph)).toBe(first);
      } finally {
        Date.now = realNow;
      }
      const byteGraph: ExportGraph = {
        nodes: [
          { id: "n\uFF5E", type: "function", name: "a", file_path: "", package_id: null },
          { id: "n😀", type: "function", name: "b", file_path: "", package_id: null },
        ],
        edges: [],
      };
      expect(byteCompare("n\uFF5E", "n😀")).toBeLessThan(0);
      const parsed = parseDotDocument(exportDot(byteGraph));
      expect(parsed.nodes.map((node) => node.id)).toEqual(["n\uFF5E", "n😀"]);
    } finally {
      db.close();
    }
  });

  it("ED-6 the empty graph gives the exact empty document", async () => {
    const exportDot = await loadDot();
    const document = exportDot({ nodes: [], edges: [] });
    expect(document).toBe("digraph repo_graph {\n}");
    const parsed = parseDotDocument(document);
    expect(parsed.nodes).toEqual([]);
    expect(parsed.edges).toEqual([]);
    expect(parsed.clusters).toEqual([]);
  });

  it(
    "ED-7 the 10 000-node database renders 10 000 node statements",
    async () => {
      const exportDot = await loadDot();
      const dir = mkdtempSync(join(tmpdir(), "rg-export-dot-scale-"));
      try {
        const dbPath = makeSyntheticDb(dir, { nodes: 10000, edges: 13000 });
        const db = new Database(dbPath, { readonly: true });
        try {
          const selection = selectExportGraph(db, {});
          if (selection.kind !== "ok") throw new Error("ED-7 precondition: the scale selection is ok");
          expect(selection.graph.nodes.length).toBe(10000);
          expect(selection.graph.edges.length).toBe(10000);
          const parsed = parseDotDocument(exportDot(selection.graph));
          expect(parsed.nodes.length).toBe(10000);
          expect(new Set(parsed.nodes.map((node) => node.id)).size).toBe(10000);
          expect(parsed.edges.length).toBe(10000);
          expect(parsed.edges.length).toBe(selection.graph.edges.length);
        } finally {
          db.close();
        }
      } finally {
        cleanupDir(dir);
      }
    },
    120_000,
  );
});
