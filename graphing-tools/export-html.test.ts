import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Database } from "bun:sqlite";
import type { ExportGraph } from "./contract";
import { selectExportGraph } from "./export-filter";
import {
  buildG1,
  cleanupDir,
  importModule,
  isByteSorted,
  makeSyntheticDb,
  stripComments,
  type G1Fixture,
} from "./export-fixtures.test";
import { buildHostileGraph, capLabel, HOSTILE_NAMES, LABEL_CAP_CASES, NUL_CHAR } from "./export-cli-common.test";

/**
 * Phase 3 Red — failing tests for the HTML exporter (`EH-1` to `EH-10`,
 * `ARC-3`).
 *
 * Track: graph_visualization_export_20260528. Strategy: test-strategy.md
 * section 6.4 and section 10. Every test fails at Red because
 * `graphing-tools/export-html.ts`, `graphing-tools/export-html-client.ts`,
 * and `graphing-tools/export-layout.ts` do not exist yet: the dynamic
 * imports throw `Cannot find module`, and each loader rethrows with the Red
 * reason. No test makes a browser claim (strategy section 1): EH-8 checks
 * pure functions, EH-9 runs a stub harness, and the real render is receipt
 * R2 plus the manual check.
 *
 * Contract names Green must follow (strategy sections 6.1, 6.4, RA-10,
 * RA-11):
 *   `exportHtml(graph: ExportGraph, options?: { title?: string }): string`
 *   is pure. The default title is `repo-graph Visualization`. The page
 *   holds `<!DOCTYPE html>`, `<html lang="en">`, one `<style>`, `<h1>`,
 *   `<canvas id="rg-canvas">`, `<input id="rg-search">`,
 *   `<div id="rg-details">`, `<div id="rg-legend">`, then exactly two
 *   `<script>` elements: the data block
 *   `<script type="application/json" id="rg-data">` and the renderer
 *   `<script>`. The renderer script is `CLIENT_LOGIC + CLIENT_BOOT`
 *   verbatim. `CLIENT_LOGIC` holds plain function declarations with the
 *   section 6.4 names and signatures; views are `{ x, y, k }` with
 *   `screen = world * k + (x, y)`; `legendTypes` returns
 *   `Array<{ type, count }>` with types ascending. `CLIENT_BOOT` reads
 *   `document.getElementById("rg-data").textContent`, draws, and sets
 *   `document.body.dataset.rendered` to `String(nodes.length)`.
 *   `computeLayout(nodeCount: number, edges: Array<[number, number]>)`
 *   returns `{ x, y, interactions }` with one-decimal coordinates.
 *   `stripComments` makes each static scan see code only.
 *
 * This file exports `parseHtmlDocument` and `loadHtml` so
 * `export-html-cli.test.ts` counts HTML statements (A3) without a second
 * parser.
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

/** Typed `exportHtml` behind the missing module. */
export type ExportHtml = (graph: ExportGraph, options?: { title?: string }) => string;

/**
 * Load the HTML exporter or fail for the stated Red reason.
 *
 * @param options Ignored. It keeps call-site parity with Green.
 * @returns The typed `exportHtml` function.
 */
export async function loadHtml(): Promise<ExportHtml> {
  let mod: Record<string, unknown>;
  try {
    mod = await importModule("export-html");
  } catch (err) {
    throw new Error(
      `Red: graphing-tools/export-html.ts is absent: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (typeof mod["exportHtml"] !== "function") {
    throw new Error("Red: graphing-tools/export-html.ts has no exportHtml export");
  }
  return mod["exportHtml"] as ExportHtml;
}

/**
 * Load the client strings or fail for the stated Red reason.
 *
 * @returns `CLIENT_LOGIC` and `CLIENT_BOOT` as strings.
 */
async function loadClient(): Promise<{ logic: string; boot: string }> {
  let mod: Record<string, unknown>;
  try {
    mod = await importModule("export-html-client");
  } catch (err) {
    throw new Error(
      `Red: graphing-tools/export-html-client.ts is absent: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (typeof mod["CLIENT_LOGIC"] !== "string" || typeof mod["CLIENT_BOOT"] !== "string") {
    throw new Error("Red: graphing-tools/export-html-client.ts has no CLIENT_LOGIC and CLIENT_BOOT string exports");
  }
  return { logic: mod["CLIENT_LOGIC"] as string, boot: mod["CLIENT_BOOT"] as string };
}

/**
 * Load the layout function or fail for the stated Red reason.
 *
 * @returns The typed `computeLayout` function.
 */
async function loadLayout(): Promise<{
  (nodeCount: number, edges: Array<[number, number]>): { x: number[]; y: number[]; interactions: number };
}> {
  let mod: Record<string, unknown>;
  try {
    mod = await importModule("export-layout");
  } catch (err) {
    throw new Error(
      `Red: graphing-tools/export-layout.ts is absent: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (typeof mod["computeLayout"] !== "function") {
    throw new Error("Red: graphing-tools/export-layout.ts has no computeLayout export");
  }
  return mod["computeLayout"] as (
    nodeCount: number,
    edges: Array<[number, number]>,
  ) => { x: number[]; y: number[]; interactions: number };
}

/** One parsed HTML data node. */
export interface HtmlDataNode {
  id: string;
  label: string;
  type: string;
  file: string;
  package: string | null;
  x: number;
  y: number;
}

/** Parsed HTML data block. */
export interface HtmlData {
  nodes: HtmlDataNode[];
  edges: number[][];
  edgeTypes: string[];
}

/** Parsed HTML page: headings, the raw and parsed data block, element counts. */
export interface HtmlDocument {
  titleText: string;
  h1Text: string;
  blockRaw: string;
  data: HtmlData;
  scriptOpens: number;
  scriptCloses: number;
  styleOpens: number;
}

const DATA_OPEN = '<script type="application/json" id="rg-data">';

/**
 * Parse one HTML export against the section 6.4 skeleton. The oracle reads
 * the data block with `JSON.parse` (the `\u003c` escapes are valid JSON).
 *
 * @param html Exported page text.
 * @returns The parsed headings, block, and counts.
 */
export function parseHtmlDocument(html: string): HtmlDocument {
  const titleStart = html.indexOf("<title>");
  const titleEnd = html.indexOf("</title>");
  if (titleStart < 0 || titleEnd < 0 || titleEnd < titleStart) throw new Error("the page has no <title> element");
  const h1Start = html.indexOf("<h1>");
  const h1End = html.indexOf("</h1>");
  if (h1Start < 0 || h1End < 0 || h1End < h1Start) throw new Error("the page has no <h1> element");
  const blockStart = html.indexOf(DATA_OPEN);
  if (blockStart < 0) throw new Error("the page has no rg-data block");
  const blockEnd = html.indexOf("</script>", blockStart);
  if (blockEnd < 0) throw new Error("the rg-data block never closes");
  const blockRaw = html.slice(blockStart + DATA_OPEN.length, blockEnd);
  const data = JSON.parse(blockRaw) as HtmlData;
  const scriptOpens = html.split("<script").length - 1;
  const scriptCloses = html.split("</script").length - 1;
  const styleOpens = html.split("<style").length - 1;
  return {
    titleText: html.slice(titleStart + "<title>".length, titleEnd),
    h1Text: html.slice(h1Start + "<h1>".length, h1End),
    blockRaw,
    data,
    scriptOpens,
    scriptCloses,
    styleOpens,
  };
}

/**
 * Escape a title per spec V2: `&`, `<`, `>`, `"`, `'` in order.
 *
 * @param text Raw title text.
 * @returns The escaped heading text.
 */
export function escapeTitle(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Check the one-decimal rule with a float-tolerant bound.
 *
 * @param value Coordinate under test.
 * @returns True when the value holds at most one decimal.
 */
function isOneDecimal(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value * 10 - Math.round(value * 10)) < 1e-9;
}

/** View shape of the client logic (strategy section 6.4). */
interface ClientView {
  x: number;
  y: number;
  k: number;
}

/** Typed client API of `CLIENT_LOGIC` (strategy section 6.4). */
interface ClientApi {
  matchNodesByLabel: (labels: string[], query: string) => number[];
  hitTestNode: (xs: number[], ys: number[], wx: number, wy: number, radius: number) => number;
  hitTestEdge: (
    xs: number[],
    ys: number[],
    edges: Array<[number, number]>,
    wx: number,
    wy: number,
    tolerance: number,
  ) => number;
  screenToWorld: (view: ClientView, sx: number, sy: number) => { x: number; y: number };
  worldToScreen: (view: ClientView, wx: number, wy: number) => { x: number; y: number };
  zoomAt: (view: ClientView, sx: number, sy: number, factor: number, kMin: number, kMax: number) => ClientView;
  fitView: (xs: number[], ys: number[], width: number, height: number, padding: number) => ClientView;
  nodeDetails: (
    nodes: HtmlDataNode[],
    edges: number[][],
    index: number,
  ) => {
    id: string;
    label: string;
    type: string;
    file: string;
    package: string | null;
    incoming: number;
    outgoing: number;
  };
  legendTypes: (nodes: HtmlDataNode[]) => Array<{ type: string; count: number }>;
}

/**
 * Evaluate `CLIENT_LOGIC` with `new Function` and return the typed API.
 *
 * @param logic `CLIENT_LOGIC` source text.
 * @returns The nine pure functions.
 */
function evalClientLogic(logic: string): ClientApi {
  const factory = new Function(
    `${logic}; return { matchNodesByLabel, hitTestNode, hitTestEdge, screenToWorld, worldToScreen, zoomAt, fitView, nodeDetails, legendTypes };`,
  ) as () => ClientApi;
  return factory();
}

/** Run log of the fake-DOM harness. */
interface HarnessLog {
  drawCalls: number;
  innerHTMLWrites: number;
  rafRuns: number;
}

/**
 * Make a permissive element stub. Unknown method gets record nothing and
 * return nothing; `innerHTML` and `outerHTML` writes are counted.
 *
 * @param log Shared run log.
 * @returns The element stub.
 */
function makeElStub(log: HarnessLog): Record<string, unknown> {
  const el: Record<string, unknown> = { style: {}, dataset: {}, textContent: "", value: "" };
  Object.defineProperty(el, "innerHTML", {
    get: () => "",
    set: () => {
      log.innerHTMLWrites += 1;
    },
    configurable: true,
  });
  Object.defineProperty(el, "outerHTML", {
    get: () => "",
    set: () => {
      log.innerHTMLWrites += 1;
    },
    configurable: true,
  });
  el["addEventListener"] = () => {};
  el["removeEventListener"] = () => {};
  el["setAttribute"] = () => {};
  el["focus"] = () => {};
  return el;
}

/**
 * Run `CLIENT_LOGIC + CLIENT_BOOT` against stub DOM with the given data
 * JSON. The stubs are permissive, but the strategy pins hold: the boot
 * reads `rg-data` textContent, draws at least once, and sets
 * `dataset.rendered`.
 *
 * @param logic `CLIENT_LOGIC` source text.
 * @param boot `CLIENT_BOOT` source text.
 * @param dataJson Data block JSON text of the boot run.
 * @returns The run log with the rendered count.
 */
function runBoot(logic: string, boot: string, dataJson: string): HarnessLog & { rendered: unknown } {
  const log: HarnessLog = { drawCalls: 0, innerHTMLWrites: 0, rafRuns: 0 };
  const ctx = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "measureText") {
          return (text: unknown) => {
            log.drawCalls += 1;
            return { width: String(text).length * 6 };
          };
        }
        return (..._args: unknown[]) => {
          log.drawCalls += 1;
          return undefined;
        };
      },
      set() {
        return true;
      },
    },
  );
  const dataEl = makeElStub(log);
  dataEl["textContent"] = dataJson;
  const canvas = makeElStub(log);
  canvas["getContext"] = () => ctx;
  canvas["width"] = 800;
  canvas["height"] = 600;
  canvas["clientWidth"] = 800;
  canvas["clientHeight"] = 600;
  canvas["getBoundingClientRect"] = () => ({ left: 0, top: 0, width: 800, height: 600 });
  const body: Record<string, unknown> = { dataset: {}, appendChild: () => {} };
  const doc: Record<string, unknown> = {
    body,
    getElementById: (id: unknown) => {
      if (id === "rg-data") return dataEl;
      if (id === "rg-canvas") return canvas;
      return makeElStub(log);
    },
    createElement: () => makeElStub(log),
    addEventListener: () => {},
  };
  const win: Record<string, unknown> = {
    devicePixelRatio: 1,
    innerWidth: 800,
    innerHeight: 600,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const raf = (callback: unknown) => {
    if (typeof callback === "function" && log.rafRuns < 3) {
      log.rafRuns += 1;
      (callback as () => void)();
    }
    return 0;
  };
  const runner = new Function("document", "window", "requestAnimationFrame", `${logic}\n${boot}`) as (
    doc: unknown,
    win: unknown,
    raf: unknown,
  ) => unknown;
  runner(doc, win, raf);
  return { ...log, rendered: (body["dataset"] as Record<string, unknown>)["rendered"] };
}

let fx: G1Fixture;
let base = "";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "rg-export-html-"));
  fx = buildG1(base);
});

afterAll(() => {
  cleanupDir(base);
});

describe("HTML page structure", () => {
  it("EH-1 the G1 page holds one data block, one renderer script, and no external URL", async () => {
    const exportHtml = await loadHtml();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("EH-1 precondition: the G1 selection is ok");
      const html = exportHtml(selection.graph, {});
      const parsed = parseHtmlDocument(html);
      expect(parsed.scriptOpens).toBe(2);
      expect(parsed.scriptCloses).toBe(2);
      expect(parsed.styleOpens).toBe(1);
      const marks = [
        "<!DOCTYPE html>",
        '<html lang="en">',
        "<head",
        '<meta charset="utf-8">',
        "<title>",
        "<style",
        "<h1>",
        '<canvas id="rg-canvas"',
        '<input id="rg-search"',
        '<div id="rg-details"',
        '<div id="rg-legend"',
        DATA_OPEN,
        "<script>",
      ];
      let cursor = -1;
      for (const mark of marks) {
        const found = html.indexOf(mark, cursor + 1);
        if (found < 0) throw new Error(`EH-1 skeleton order breaks at: ${mark}`);
        cursor = found;
      }
      const outside = html.slice(0, html.indexOf(DATA_OPEN)) + html.slice(html.indexOf("</script>", html.indexOf(DATA_OPEN)) + "</script>".length);
      for (const token of ["http://", "https://", "<link", "<img", "<iframe", "src=", "href=", "@import", "url("]) {
        expect(outside.includes(token)).toBe(false);
      }
      expect(parsed.titleText).toBe("repo-graph Visualization");
      expect(parsed.h1Text).toBe("repo-graph Visualization");
    } finally {
      db.close();
    }
  });
});

describe("HTML injection rows", () => {
  it("EH-2 the hostile script payload stays inert with an exact round trip", async () => {
    const exportHtml = await loadHtml();
    const graph = buildHostileGraph();
    const html = exportHtml(graph, {});
    const payload = "</script><script>alert(1)</script>";
    expect(html.includes(payload)).toBe(false);
    const parsed = parseHtmlDocument(html);
    expect(parsed.scriptOpens).toBe(2);
    expect(parsed.scriptCloses).toBe(2);
    expect(parsed.data.nodes.length).toBe(graph.nodes.length);
    for (const want of graph.nodes) {
      const got = parsed.data.nodes.find((node) => node.id === want.id);
      if (got === undefined) throw new Error(`EH-2 lost node: ${want.id.slice(0, 60)}`);
      expect(got.label).toBe(capLabel(want.name));
    }
    expect(html.includes(NUL_CHAR)).toBe(false);
  });

  it("EH-2 the data block escapes angle brackets, ampersands, and line separators", async () => {
    const exportHtml = await loadHtml();
    const html = exportHtml(buildHostileGraph(), {});
    const parsed = parseHtmlDocument(html);
    expect(parsed.blockRaw.includes("<")).toBe(false);
    expect(parsed.blockRaw.includes(">")).toBe(false);
    expect(parsed.blockRaw.includes("&")).toBe(false);
    expect(/[\u2028\u2029]/.test(html)).toBe(false);
    expect(parsed.blockRaw.includes("\\u2028")).toBe(true);
    expect(parsed.blockRaw.includes("\\u2029")).toBe(true);
    const separators = HOSTILE_NAMES.filter((name) => /[\u2028\u2029]/.test(name));
    expect(separators.length).toBeGreaterThan(0);
    for (const name of separators) {
      const got = parsed.data.nodes.find((node) => node.label === capLabel(name));
      if (got === undefined) throw new Error("EH-2 lost the separator name round trip");
    }
  });
});

describe("HTML title rows", () => {
  it("EH-3 the title escapes markup in <title> and <h1>", async () => {
    const exportHtml = await loadHtml();
    const graph: ExportGraph = {
      nodes: [{ id: "n1", type: "function", name: "a", file_path: "", package_id: null }],
      edges: [],
    };
    const marked = exportHtml(graph, { title: '<b>&"' });
    const parsedMarked = parseHtmlDocument(marked);
    expect(parsedMarked.titleText).toBe("&lt;b&gt;&amp;&quot;");
    expect(parsedMarked.h1Text).toBe("&lt;b&gt;&amp;&quot;");
    const quoted = exportHtml(graph, { title: "it's" });
    expect(parseHtmlDocument(quoted).titleText).toBe("it&#39;s");
    expect(parseHtmlDocument(quoted).h1Text).toBe("it&#39;s");
  });

  it("EH-3 a closing-title payload adds no script and the default title holds", async () => {
    const exportHtml = await loadHtml();
    const graph: ExportGraph = {
      nodes: [{ id: "n1", type: "function", name: "a", file_path: "", package_id: null }],
      edges: [],
    };
    const attacked = exportHtml(graph, { title: "</title><script>x</script>" });
    expect(attacked.split("<script").length - 1).toBe(2);
    expect(attacked.split("</script").length - 1).toBe(2);
    expect(parseHtmlDocument(attacked).titleText).toBe("&lt;/title&gt;&lt;script&gt;x&lt;/script&gt;");
    const plain = exportHtml(graph, {});
    expect(parseHtmlDocument(plain).titleText).toBe("repo-graph Visualization");
    expect(parseHtmlDocument(plain).h1Text).toBe("repo-graph Visualization");
  });
});

describe("HTML data block", () => {
  it("EH-4 the G1 data block round-trips with indexes, order, and one-decimal coordinates", async () => {
    const exportHtml = await loadHtml();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("EH-4 precondition: the G1 selection is ok");
      expect(selection.graph.edges.length).toBeGreaterThan(0);
      const parsed = parseHtmlDocument(exportHtml(selection.graph, {}));
      expect(Object.keys(parsed.data).sort()).toEqual(["edgeTypes", "edges", "nodes"]);
      for (const node of parsed.data.nodes) {
        expect(Object.keys(node).sort()).toEqual(["file", "id", "label", "package", "type", "x", "y"]);
      }
      expect(isByteSorted(parsed.data.nodes.map((node) => node.id))).toBe(true);
      expect(parsed.data.nodes.map((node) => node.id)).toEqual(selection.graph.nodes.map((node) => node.id));
      const byId = new Map(selection.graph.nodes.map((node) => [node.id, node] as const));
      for (const node of parsed.data.nodes) {
        const want = byId.get(node.id);
        if (want === undefined) throw new Error(`EH-4 unknown node: ${node.id}`);
        expect(node.label).toBe(capLabel(want.name));
        expect(node.type).toBe(want.type);
        expect(node.file).toBe(want.file_path);
        expect(node.package).toBe(want.package_id);
        expect(isOneDecimal(node.x)).toBe(true);
        expect(isOneDecimal(node.y)).toBe(true);
      }
      expect(parsed.data.edges.length).toBe(selection.graph.edges.length);
      const indexOf = new Map(selection.graph.nodes.map((node, i) => [node.id, i] as const));
      const typeIndex = new Map(parsed.data.edgeTypes.map((type, i) => [type, i] as const));
      parsed.data.edges.forEach((entry, i) => {
        const want = selection.graph.edges[i] as ExportGraph["edges"][number];
        expect(entry).toEqual([indexOf.get(want.source)!, indexOf.get(want.target)!, typeIndex.get(want.type)!]);
        for (const n of entry as number[]) {
          expect(Number.isInteger(n)).toBe(true);
          expect(n).toBeGreaterThanOrEqual(0);
        }
      });
      const types = [...new Set(selection.graph.edges.map((edge) => edge.type))].sort();
      expect(parsed.data.edgeTypes).toEqual(types);
      expect(isByteSorted(parsed.data.edgeTypes)).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe("HTML label caps", () => {
  it("EH-5 the page caps labels exactly like DOT", async () => {
    const exportHtml = await loadHtml();
    for (const row of LABEL_CAP_CASES) {
      const graph: ExportGraph = {
        nodes: [{ id: "function:/cap.ts:n", type: "function", name: row.text, file_path: "/cap.ts", package_id: "root" }],
        edges: [],
      };
      const parsed = parseHtmlDocument(exportHtml(graph, {}));
      expect(parsed.data.nodes.length).toBe(1);
      expect(parsed.data.nodes[0]!.label).toBe(capLabel(row.text));
    }
    const capped201 = capLabel("c".repeat(201));
    expect([...capped201].length).toBe(200);
    expect(capped201.endsWith("…")).toBe(true);
    const astral = capLabel(`${"f".repeat(200)}😀`);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(astral)).toBe(false);
  });
});

describe("HTML determinism and layout", () => {
  it("EH-6 equal bytes on reruns with separated pairs and no NaN", async () => {
    const exportHtml = await loadHtml();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("EH-6 precondition: the G1 selection is ok");
      const first = exportHtml(selection.graph, {});
      expect(exportHtml(selection.graph, {})).toBe(first);
      const rotated: ExportGraph = {
        nodes: [...selection.graph.nodes].reverse(),
        edges: [...selection.graph.edges].reverse(),
      };
      expect(exportHtml(rotated, {})).toBe(first);
      const realNow = Date.now;
      Date.now = () => realNow() + 86400000;
      try {
        expect(exportHtml(selection.graph, {})).toBe(first);
      } finally {
        Date.now = realNow;
      }
      const pair: ExportGraph = {
        nodes: [
          { id: "n1", type: "function", name: "a", file_path: "", package_id: null },
          { id: "n2", type: "function", name: "b", file_path: "", package_id: null },
        ],
        edges: [{ source: "n1", target: "n2", type: "calls" }],
      };
      const parsed = parseHtmlDocument(exportHtml(pair, {}));
      const a = parsed.data.nodes[0] as HtmlDataNode;
      const b = parsed.data.nodes[1] as HtmlDataNode;
      expect(a.x === b.x && a.y === b.y).toBe(false);
      for (const node of parsed.data.nodes) {
        expect(Number.isNaN(node.x)).toBe(false);
        expect(Number.isNaN(node.y)).toBe(false);
      }
      expect(first.includes("NaN")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("EH-6 the layout module uses no clock and no unseeded randomness", async () => {
    const layout = readTool("export-layout.ts");
    for (const token of ["Math.random(", "Date.now(", "new Date(", "performance.now("]) {
      expect(layout.includes(token)).toBe(false);
    }
  });

  it(
    "EH-7 computeLayout bounds the interaction cost at 10 000 nodes",
    async () => {
      const computeLayout = await loadLayout();
      const nodeCount = 10000;
      const edges: Array<[number, number]> = [];
      for (let j = 0; j < 13000; j++) {
        const s = j % nodeCount;
        let t = (j * 31 + 17) % nodeCount;
        if (t === s) t = (t + 1) % nodeCount;
        edges.push([s, t]);
      }
      const first = computeLayout(nodeCount, edges);
      expect(first.x.length).toBe(nodeCount);
      expect(first.y.length).toBe(nodeCount);
      expect(first.interactions).toBeLessThanOrEqual(50000000);
      expect(first.interactions).toBeGreaterThanOrEqual(10000);
      const second = computeLayout(nodeCount, edges);
      expect(second.x).toEqual(first.x);
      expect(second.y).toEqual(first.y);
      expect(second.interactions).toBe(first.interactions);
    },
    120_000,
  );
});

describe("HTML client logic", () => {
  it("EH-8 matchNodesByLabel matches substrings without patterns", async () => {
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    expect(typeof api.matchNodesByLabel).toBe("function");
    expect(api.matchNodesByLabel([], "")).toEqual([]);
    expect(api.matchNodesByLabel(["Alpha", "beta"], "   ")).toEqual([]);
    expect(api.matchNodesByLabel(["Alpha", "beta", "alpine"], "alp")).toEqual([0, 2]);
    expect(api.matchNodesByLabel(["Alpha", "beta"], "ALP")).toEqual([0]);
    expect(api.matchNodesByLabel(["axb", "a.b"], "a.b")).toEqual([1]);
  });

  it("EH-8 hitTestNode takes the nearest hit with ties to the lowest index", async () => {
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    expect(api.hitTestNode([0, 10], [0, 0], 3, 0, 5)).toBe(0);
    expect(api.hitTestNode([0, 10], [0, 0], 5, 0, 5)).toBe(0);
    expect(api.hitTestNode([0, 10], [0, 0], 5.001, 0, 5)).toBe(1);
    expect(api.hitTestNode([0, 10], [0, 0], 100, 0, 5)).toBe(-1);
  });

  it("EH-8 hitTestEdge follows segment distance with loops allowed", async () => {
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    expect(api.hitTestEdge([0, 10], [0, 0], [[0, 1]], 5, 1, 2)).toBe(0);
    expect(api.hitTestEdge([0, 10], [0, 0], [[0, 1]], 5, 50, 2)).toBe(-1);
    expect(api.hitTestEdge([4, 0], [4, 0], [[0, 0]], 4, 4, 1)).toBe(0);
    expect(api.hitTestEdge([0, 0], [0, 0], [[0, 1]], 0, 0, 1)).toBe(0);
  });

  it("EH-8 screen and world convert with screen = world * k + offset", async () => {
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    const view: ClientView = { x: 10, y: -5, k: 2 };
    const screen = api.worldToScreen(view, 3, 4);
    expect(screen.x).toBe(16);
    expect(screen.y).toBe(3);
    const world = api.screenToWorld(view, 16, 3);
    expect(Math.abs(world.x - 3)).toBeLessThan(1e-9);
    expect(Math.abs(world.y - 4)).toBeLessThan(1e-9);
  });

  it("EH-8 zoomAt keeps the cursor point fixed and honors the clamp", async () => {
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    const view: ClientView = { x: 10, y: -5, k: 2 };
    const before = api.screenToWorld(view, 16, 3);
    const zoomed = api.zoomAt(view, 16, 3, 2, 0.5, 8);
    expect(zoomed.k).toBe(4);
    const after = api.screenToWorld(zoomed, 16, 3);
    expect(Math.abs(after.x - before.x)).toBeLessThan(1e-9);
    expect(Math.abs(after.y - before.y)).toBeLessThan(1e-9);
    const clamped = api.zoomAt(view, 16, 3, 100, 0.5, 8);
    expect(clamped.k).toBe(8);
    const stuck = api.zoomAt({ x: 10, y: -5, k: 8 }, 16, 3, 2, 0.5, 8);
    expect(stuck).toEqual({ x: 10, y: -5, k: 8 });
  });

  it("EH-8 fitView lands every point inside without dividing by zero", async () => {
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    const view = api.fitView([0, 100, 50], [0, 50, 200], 800, 600, 20);
    for (let i = 0; i < 3; i++) {
      const p = api.worldToScreen(view, [0, 100, 50][i] as number, [0, 50, 200][i] as number);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(800);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(600);
    }
    const single = api.fitView([7], [9], 800, 600, 20);
    expect(Number.isFinite(single.x)).toBe(true);
    expect(Number.isFinite(single.y)).toBe(true);
    expect(Number.isFinite(single.k)).toBe(true);
    const empty = api.fitView([], [], 800, 600, 20);
    expect(Number.isFinite(empty.x)).toBe(true);
    expect(Number.isFinite(empty.y)).toBe(true);
    expect(Number.isFinite(empty.k)).toBe(true);
  });

  it("EH-8 nodeDetails of alpha reports two outgoing and one incoming edge", async () => {
    const exportHtml = await loadHtml();
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("EH-8 precondition: the G1 selection is ok");
      const parsed = parseHtmlDocument(exportHtml(selection.graph, {}));
      const index = parsed.data.nodes.findIndex((node) => node.id === fx.ids["N2"]);
      expect(index).toBeGreaterThanOrEqual(0);
      const details = api.nodeDetails(parsed.data.nodes, parsed.data.edges, index);
      expect(details["id"]).toBe(fx.ids["N2"]);
      expect(details["label"]).toBe("alpha");
      expect(details["type"]).toBe("function");
      expect(details["file"]).toBe("./src/a.ts");
      expect(details["package"]).toBe("root");
      expect(details["outgoing"]).toBe(2);
      expect(details["incoming"]).toBe(1);
    } finally {
      db.close();
    }
  });

  it("EH-8 legendTypes counts distinct types in ascending order", async () => {
    const exportHtml = await loadHtml();
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("EH-8 precondition: the G1 selection is ok");
      const parsed = parseHtmlDocument(exportHtml(selection.graph, {}));
      const legend = api.legendTypes(parsed.data.nodes);
      const counts = new Map<string, number>();
      for (const node of parsed.data.nodes) counts.set(node.type, (counts.get(node.type) ?? 0) + 1);
      const expected = [...counts.entries()].map(([type, count]) => ({ type, count }));
      expect(legend.length).toBe(expected.length);
      expected.forEach((want, index) => {
        expect(legend[index]).toMatchObject(want);
      });
      expect(isByteSorted(legend.map((entry) => entry.type))).toBe(true);
    } finally {
      db.close();
    }
  });

  it("EH-8 the page inlines CLIENT_LOGIC verbatim with no DOM tokens", async () => {
    const exportHtml = await loadHtml();
    const { logic } = await loadClient();
    expect(logic.length).toBeGreaterThan(0);
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("EH-8 precondition: the G1 selection is ok");
      expect(exportHtml(selection.graph, {}).includes(logic)).toBe(true);
    } finally {
      db.close();
    }
    for (const token of ["document", "window", "innerHTML", "eval", "fetch"]) {
      expect(logic.includes(token)).toBe(false);
    }
  });
});

describe("HTML boot harness", () => {
  it("EH-9 the boot draws the G1 page and sets dataset.rendered to 12", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("EH-9 precondition: the G1 selection is ok");
      const parsed = parseHtmlDocument(exportHtml(selection.graph, {}));
      expect(parsed.data.nodes.length).toBe(12);
      const run = runBoot(logic, boot, JSON.stringify(parsed.data));
      expect(run.drawCalls).toBeGreaterThan(0);
      expect(run.rendered).toBe("12");
      expect(run.innerHTMLWrites).toBe(0);
    } finally {
      db.close();
    }
  });

  it("EH-9 the boot renders an empty graph as 0 without innerHTML", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const parsed = parseHtmlDocument(exportHtml({ nodes: [], edges: [] }, {}));
    expect(parsed.data.nodes).toEqual([]);
    const run = runBoot(logic, boot, JSON.stringify(parsed.data));
    expect(run.rendered).toBe("0");
    expect(run.innerHTMLWrites).toBe(0);
  });

  it("EH-9 CLIENT_BOOT reads textContent and avoids sink tokens", async () => {
    const { boot } = await loadClient();
    expect(boot.includes("textContent")).toBe(true);
    for (const token of [
      ".innerHTML",
      "insertAdjacentHTML",
      "outerHTML",
      "document.write",
      "eval(",
      "new Function",
      "fetch(",
      "XMLHttpRequest",
      "WebSocket",
      "import(",
      "http://",
      "https://",
    ]) {
      expect(boot.includes(token)).toBe(false);
    }
  });
});

describe("HTML sizes", () => {
  it(
    "EH-10 the renderer stays under 100 KB and the 10k file under 20 971 520 bytes",
    async () => {
      const exportHtml = await loadHtml();
      const { logic, boot } = await loadClient();
      const rendererBytes = Buffer.byteLength(logic + boot, "utf8");
      expect(rendererBytes).toBeLessThan(102400);
      const dir = mkdtempSync(join(tmpdir(), "rg-export-html-scale-"));
      try {
        const dbPath = makeSyntheticDb(dir, { nodes: 10000, edges: 13000 });
        const db = new Database(dbPath, { readonly: true });
        try {
          const selection = selectExportGraph(db, {});
          if (selection.kind !== "ok") throw new Error("EH-10 precondition: the scale selection is ok");
          expect(selection.graph.nodes.length).toBe(10000);
          expect(selection.graph.edges.length).toBe(10000);
          const html = exportHtml(selection.graph, {});
          const fileBytes = Buffer.byteLength(html, "utf8");
          expect(fileBytes).toBeGreaterThan(100000);
          expect(fileBytes).toBeLessThan(20971520);
          const parsed = parseHtmlDocument(html);
          expect(parsed.data.nodes.length).toBe(10000);
          expect(parsed.data.edges.length).toBe(10000);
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

describe("HTML module boundary", () => {
  it("ARC-3 exportHtml is pure and imports the client and layout modules", async () => {
    const exportHtml = await loadHtml();
    expect(typeof exportHtml).toBe("function");
    const code = readTool("export-html.ts");
    expect(code).toMatch(/export\s+(function|const)\s+exportHtml/);
    expect(code.includes("./export-html-client")).toBe(true);
    expect(code.includes("./export-layout")).toBe(true);
    for (const token of [
      "bun:sqlite",
      "node:fs",
      'from "fs"',
      "from 'fs'",
      'require("fs")',
      "require('fs')",
      "child_process",
      "console.",
      "process.",
      "Date.now",
      "Math.random",
    ]) {
      expect(code.includes(token)).toBe(false);
    }
  });

  it("ARC-3 the client module exports CLIENT_LOGIC and CLIENT_BOOT as strings", async () => {
    const { logic, boot } = await loadClient();
    expect(logic.length).toBeGreaterThan(0);
    expect(boot.length).toBeGreaterThan(0);
  });

  it("ARC-3 handleExportHtml opens the database read-only without process.exit", () => {
    const entry = readTool("repo-graph.ts");
    const handlerIndex = entry.indexOf("handleExportHtml");
    expect(handlerIndex).toBeGreaterThanOrEqual(0);
    expect(entry.slice(handlerIndex, handlerIndex + 3000).includes("readonly: true")).toBe(true);
    expect(entry.slice(handlerIndex, handlerIndex + 3000).includes("process.exit(")).toBe(false);
  });
});

/**
 * Phase 3 Red r2 — pointer mapping, type colours, and edge-aware layout.
 * Review A F1, Review C B1/N11/N12, Review B S21/S22.
 *
 * Contract names Green must follow (recorded for the Green role; the r2
 * log repeats them):
 *   `clientToCanvas(x, y, rect, canvasWidth, canvasHeight)` is a pure
 *   `CLIENT_LOGIC` function. `rect` is `{ left, top, width, height }` from
 *   `getBoundingClientRect`. It returns `{ x: (x - rect.left) *
 *   canvasWidth / rect.width, y: (y - rect.top) * canvasHeight /
 *   rect.height }`. A zero-size rect (width or height `0`) returns the
 *   input unchanged (`{ x, y }`); this is the documented fallback.
 *   `CLIENT_BOOT` maps every pointer event through it: click,
 *   pointermove, wheel (from `clientX - rect.left`, never `offsetX`), and
 *   pan deltas (a drag of `d` CSS pixels pans the view by `d` times the
 *   scale). The boot suppresses a canvas click that lands within a few CSS
 *   pixels of the point where the last drag ended (the gesture click); a
 *   click farther away is processed normally, and any canvas click clears
 *   the pending drag state. A drag whose pointerup happens outside the
 *   canvas leaves no canvas click, so the next click elsewhere is
 *   processed.
 *   `nodeColor(type)` is a pure `CLIENT_LOGIC` function from node type to
 *   a colour string. It is stable and distinct for at least the contract
 *   order `file, function, class, interface, type_alias, variable,
 *   import, export`. `legendTypes` entries gain `color` equal to
 *   `nodeColor(type)`. Each drawn node uses `nodeColor(node.type)` as its
 *   fill. The legend shows one swatch child per type with an inline style
 *   that holds the colour string; no `innerHTML` is used. `fitView` uses
 *   a loop for the minimum and maximum (no `.apply(`, no spread over the
 *   arrays). `computeLayout` pulls connected nodes together: the mean
 *   edge length over the mean all-pair distance is below `0.6` on the
 *   two-clique and ring fixtures and below `0.8` at 10 000 nodes.
 *   (Known collision, flagged for the orchestrator: `legendTypes` gains
 *   the `color` key, so the EH-8 `toEqual` row needs a Green-side update
 *   when the contract changes. r4 fixed the row to allow extra keys.)
 *   Phase 3 r5 (hub stability, spacing, hit radius, drag reset):
 *   `computeLayout` stays bounded on hubs: every coordinate of a star
 *   with 30, 50, 200 or 1000 leaves, a file node with 60 `contains`
 *   children, and a 160-edge hub mixed with 160 leaf edges is finite,
 *   has absolute value below 5000 (generous: a sane layout of `n` nodes
 *   spans on the order of `sqrt(n)` times the spacing; the canvas is
 *   1200 by 800), and prints without exponent form
 *   (`/^-?\d+(\.\d)?$/`). On seeded sparse graphs the fraction of nodes
 *   with a neighbour closer than 1.0 world unit stays below 0.10. A hub
 *   page fits every node inside the canvas; a 2001-node tree keeps at
 *   least 95 percent inside. A click 0.7 of the drawn unselected radius
 *   (5 world units) off the centre selects the node. A drag that ends
 *   outside the canvas leaves no stuck flag. Each legend swatch pairs
 *   with its own entry colour. A click right after a drag-end is
 *   suppressed only at the drag-end point.
 */

/** Bounding rect shape of `getBoundingClientRect` (CSS pixels). */
interface ClientRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** New pure functions Green adds to `CLIENT_LOGIC` in the r2 fix. */
interface NewClientApi {
  clientToCanvas: (
    x: number,
    y: number,
    rect: ClientRect,
    canvasWidth: number,
    canvasHeight: number,
  ) => { x: number; y: number };
  nodeColor: (type: string) => string;
}

/**
 * Evaluate the new `CLIENT_LOGIC` functions. It throws a `ReferenceError`
 * that names the missing function while Green has not added it.
 *
 * @param logic `CLIENT_LOGIC` source text.
 * @returns The new pure functions.
 */
function evalNewClientApi(logic: string): NewClientApi {
  const factory = new Function(`${logic}; return { clientToCanvas, nodeColor };`) as () => NewClientApi;
  return factory();
}

/** Canvas backing store of the exported page (export-html.ts writes it). */
const BITMAP_WIDTH = 1200;
const BITMAP_HEIGHT = 800;

/** Scaled CSS boxes of the r2 event rows (never the bitmap size). */
const RECT_HALF: ClientRect = { left: 50, top: 100, width: 600, height: 400 };
const RECT_WIDE: ClientRect = { left: 0, top: 0, width: 1600, height: 1000 };
const RECT_TALL: ClientRect = { left: 10, top: 20, width: 800, height: 1000 };

describe("HTML pointer mapping", () => {
  it("T1 clientToCanvas maps CSS pixels to bitmap pixels", async () => {
    const { logic } = await loadClient();
    const api = evalNewClientApi(logic);
    expect(typeof api.clientToCanvas).toBe("function");
    const rows: Array<{ point: [number, number]; rect: ClientRect; want: [number, number] }> = [
      { point: [300, 200], rect: { left: 0, top: 0, width: 1200, height: 800 }, want: [300, 200] },
      { point: [300, 200], rect: RECT_HALF, want: [500, 200] },
      { point: [300, 200], rect: { left: 0, top: 0, width: 1800, height: 1200 }, want: [200, 400 / 3] },
      { point: [300, 200], rect: { left: 0, top: 0, width: 600, height: 800 }, want: [600, 200] },
      { point: [350, 300], rect: RECT_HALF, want: [600, 400] },
    ];
    for (const row of rows) {
      const got = api.clientToCanvas(row.point[0], row.point[1], row.rect, BITMAP_WIDTH, BITMAP_HEIGHT);
      expect(got.x).toBeCloseTo(row.want[0], 10);
      expect(got.y).toBeCloseTo(row.want[1], 10);
    }
  });

  it("T1 a zero-size rect returns the input unchanged without dividing by zero", async () => {
    const { logic } = await loadClient();
    const api = evalNewClientApi(logic);
    for (const rect of [
      { left: 0, top: 0, width: 0, height: 400 },
      { left: 0, top: 0, width: 600, height: 0 },
      { left: 5, top: 5, width: 0, height: 0 },
    ]) {
      const got = api.clientToCanvas(300, 200, rect, BITMAP_WIDTH, BITMAP_HEIGHT);
      expect(got).toEqual({ x: 300, y: 200 });
    }
  });
});

/** One recorded canvas call or property set of the event harness. */
interface CtxRecord {
  name: string;
  args: unknown[];
}

/** Pointer event fields the boot reads. */
interface FakePointerEvent {
  clientX: number;
  clientY: number;
  offsetX: number;
  offsetY: number;
  deltaY: number;
  preventDefault: () => void;
}

/**
 * Build a fake pointer event with consistent CSS and offset fields.
 *
 * @param clientX Client x in CSS pixels.
 * @param clientY Client y in CSS pixels.
 * @param rect CSS box of the canvas.
 * @param deltaY Wheel delta (default 0).
 * @returns The fake event.
 */
function fakePointer(clientX: number, clientY: number, rect: ClientRect, deltaY = 0): FakePointerEvent {
  return {
    clientX,
    clientY,
    offsetX: clientX - rect.left,
    offsetY: clientY - rect.top,
    deltaY,
    preventDefault: () => {},
  };
}

/**
 * Run `CLIENT_LOGIC + CLIENT_BOOT` with listener recording and event
 * dispatch. Unlike the EH-9 no-op stubs, this harness records every
 * `addEventListener` handler, serves several CSS box sizes, and lets the
 * test dispatch click, pointermove, wheel, and drag events. The view comes
 * from the recorded `translate` and `scale` calls, so the test never pins
 * the boot padding.
 *
 * @param logic `CLIENT_LOGIC` source text.
 * @param boot `CLIENT_BOOT` source text.
 * @param dataJson Data block JSON text of the boot run.
 * @param rect CSS box served by `getBoundingClientRect`.
 * @returns Dispatchers, readers, and the recorded calls.
 */
function runBootWithEvents(logic: string, boot: string, dataJson: string, rect: ClientRect): {
  dispatchCanvas: (type: string, event: FakePointerEvent) => void;
  dispatchWindow: (type: string, event: FakePointerEvent) => void;
  detailsText: () => string;
  legendChildren: () => Array<Record<string, unknown>>;
  legendStyles: () => string[];
  fillSequence: () => unknown[];
  view: () => ClientView;
  rendered: () => unknown;
} {
  const canvasHandlers = new Map<string, Array<(event: FakePointerEvent) => void>>();
  const windowHandlers = new Map<string, Array<(event: FakePointerEvent) => void>>();
  const records: CtxRecord[] = [];
  const legendKids: Array<Record<string, unknown>> = [];
  const legendStyles: string[] = [];
  const remember = (store: Map<string, Array<(event: FakePointerEvent) => void>>) => {
    return (type: unknown, fn: unknown) => {
      const list = store.get(String(type)) ?? [];
      list.push(fn as (event: FakePointerEvent) => void);
      store.set(String(type), list);
    };
  };
  const forget = (store: Map<string, Array<(event: FakePointerEvent) => void>>) => {
    return (type: unknown, fn: unknown) => {
      store.set(String(type), (store.get(String(type)) ?? []).filter((item) => item !== fn));
    };
  };
  const styleRecorder = (): Record<string, unknown> =>
    new Proxy(
      {},
      {
        set(_target, prop, value) {
          legendStyles.push(`${String(prop)}=${String(value)}`);
          return true;
        },
        get() {
          return "";
        },
      },
    );
  const childStub = (): Record<string, unknown> => {
    const el: Record<string, unknown> = { textContent: "" };
    el["style"] = styleRecorder();
    el["setAttribute"] = (name: unknown, value: unknown) => {
      legendStyles.push(`${String(name)}=${String(value)}`);
    };
    el["appendChild"] = (kid: unknown) => {
      legendKids.push(kid as Record<string, unknown>);
    };
    el["addEventListener"] = () => {};
    return el;
  };
  const ctx = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "measureText") return (text: unknown) => ({ width: String(text).length * 6 });
        return (...args: unknown[]) => {
          records.push({ name: String(prop), args });
        };
      },
      set(_target, prop, value) {
        records.push({ name: String(prop), args: [value] });
        return true;
      },
    },
  );
  const details: Record<string, unknown> = { textContent: "" };
  details["addEventListener"] = () => {};
  const legend: Record<string, unknown> = { textContent: "" };
  legend["appendChild"] = (kid: unknown) => {
    legendKids.push(kid as Record<string, unknown>);
  };
  legend["addEventListener"] = () => {};
  const search: Record<string, unknown> = { textContent: "", value: "" };
  search["addEventListener"] = () => {};
  const canvas: Record<string, unknown> = {
    width: BITMAP_WIDTH,
    height: BITMAP_HEIGHT,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ ...rect }),
    addEventListener: remember(canvasHandlers),
    removeEventListener: forget(canvasHandlers),
    style: {},
  };
  const dataEl: Record<string, unknown> = { textContent: dataJson };
  dataEl["addEventListener"] = () => {};
  const body: Record<string, unknown> = { dataset: {}, appendChild: () => {} };
  const doc: Record<string, unknown> = {
    body,
    getElementById: (id: unknown) => {
      if (id === "rg-data") return dataEl;
      if (id === "rg-canvas") return canvas;
      if (id === "rg-details") return details;
      if (id === "rg-legend") return legend;
      if (id === "rg-search") return search;
      return childStub();
    },
    createElement: () => childStub(),
    addEventListener: () => {},
  };
  const win: Record<string, unknown> = {
    devicePixelRatio: 1,
    addEventListener: remember(windowHandlers),
    removeEventListener: forget(windowHandlers),
  };
  const runner = new Function("document", "window", "requestAnimationFrame", `${logic}\n${boot}`) as (
    doc: unknown,
    win: unknown,
    raf: unknown,
  ) => unknown;
  runner(doc, win, () => 0);
  const dispatch = (store: Map<string, Array<(event: FakePointerEvent) => void>>, label: string) => {
    return (type: string, event: FakePointerEvent) => {
      const handlers = store.get(type) ?? [];
      if (handlers.length === 0) throw new Error(`T2 precondition: no ${label} handler for ${type}`);
      for (const fn of [...handlers]) fn(event);
    };
  };
  return {
    dispatchCanvas: dispatch(canvasHandlers, "canvas"),
    dispatchWindow: dispatch(windowHandlers, "window"),
    detailsText: () => String(details["textContent"] ?? ""),
    legendChildren: () => legendKids,
    legendStyles: () => legendStyles,
    fillSequence: () => {
      const fills: unknown[] = [];
      let last: unknown;
      for (const record of records) {
        if (record.name === "fillStyle") last = record.args[0];
        if (record.name === "fill") fills.push(last);
      }
      return fills;
    },
    view: () => {
      let x = 0;
      let y = 0;
      let k = 1;
      for (const record of records) {
        if (record.name === "translate" && record.args.length >= 2) {
          x = Number(record.args[0]);
          y = Number(record.args[1]);
        }
        if (record.name === "scale" && record.args.length >= 1) {
          k = Number(record.args[0]);
        }
      }
      return { x, y, k };
    },
    rendered: () => (body["dataset"] as Record<string, unknown>)["rendered"],
  };
}

/**
 * CSS position of a world point under the recorded view.
 *
 * @param view Recorded view from the draw calls.
 * @param wx World x.
 * @param wy World y.
 * @param rect CSS box of the canvas.
 * @returns The CSS pixel position.
 */
function cssOfNode(view: ClientView, wx: number, wy: number, rect: ClientRect): { x: number; y: number } {
  return {
    x: rect.left + (wx * view.k + view.x) * (rect.width / BITMAP_WIDTH),
    y: rect.top + (wy * view.k + view.y) * (rect.height / BITMAP_HEIGHT),
  };
}

/**
 * G1 data nodes, edges, and edge types of one boot run.
 *
 * @param dataJson Data block JSON text.
 * @returns The parsed nodes, edges, and edge types.
 */
function g1PageData(dataJson: string): HtmlData {
  return JSON.parse(dataJson) as HtmlData;
}

describe("HTML pointer events on scaled boxes", () => {
  for (const rect of [RECT_HALF, RECT_WIDE, RECT_TALL]) {
    it(`T2 clicking each drawn node selects it at ${rect.width}x${rect.height}`, async () => {
      const exportHtml = await loadHtml();
      const { logic, boot } = await loadClient();
      const db = new Database(fx.dbPath, { readonly: true });
      try {
        const selection = selectExportGraph(db, {});
        if (selection.kind !== "ok") throw new Error("T2 precondition: the G1 selection is ok");
        const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
        expect(page.nodes.length).toBe(12);
        const harness = runBootWithEvents(logic, boot, JSON.stringify(page), rect);
        expect(harness.rendered()).toBe("12");
        for (const node of page.nodes) {
          const css = cssOfNode(harness.view(), node.x, node.y, rect);
          harness.dispatchCanvas("click", fakePointer(css.x, css.y, rect));
          const text = harness.detailsText();
          expect(text.includes(node.label)).toBe(true);
          expect(text.includes(`(${node.type})`)).toBe(true);
        }
      } finally {
        db.close();
      }
    }, 60_000);

    it(`T2 hovering each edge midpoint shows its type at ${rect.width}x${rect.height}`, async () => {
      const exportHtml = await loadHtml();
      const { logic, boot } = await loadClient();
      const api = evalClientLogic(logic);
      const db = new Database(fx.dbPath, { readonly: true });
      try {
        const selection = selectExportGraph(db, {});
        if (selection.kind !== "ok") throw new Error("T2 precondition: the G1 selection is ok");
        const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
        const xs = page.nodes.map((node) => node.x);
        const ys = page.nodes.map((node) => node.y);
        const harness = runBootWithEvents(logic, boot, JSON.stringify(page), rect);
        expect(harness.rendered()).toBe("12");
        for (const edge of page.edges) {
          const view = harness.view();
          const midX = (xs[edge[0] as number]! + xs[edge[1] as number]!) / 2;
          const midY = (ys[edge[0] as number]! + ys[edge[1] as number]!) / 2;
          const oracle = api.hitTestEdge(xs, ys, page.edges as Array<[number, number]>, midX, midY, 7 / view.k);
          expect(oracle).toBeGreaterThanOrEqual(0);
          const want = page.edgeTypes[(page.edges[oracle] as number[])[2] as number] as string;
          const css = cssOfNode(harness.view(), midX, midY, rect);
          harness.dispatchCanvas("pointermove", fakePointer(css.x, css.y, rect));
          expect(harness.detailsText().includes(want)).toBe(true);
        }
      } finally {
        db.close();
      }
    }, 60_000);
  }

  it("T2 a wheel zoom keeps the world point under the cursor fixed", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const api = evalClientLogic(logic);
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("T2 precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_WIDE);
      const before = harness.view();
      const node = page.nodes[1] as HtmlDataNode;
      const css = cssOfNode(before, node.x, node.y, RECT_WIDE);
      harness.dispatchCanvas("click", fakePointer(css.x, css.y, RECT_WIDE));
      expect(harness.detailsText().includes(node.label)).toBe(true);
      const bitmap = {
        x: ((css.x - RECT_WIDE.left) * BITMAP_WIDTH) / RECT_WIDE.width,
        y: ((css.y - RECT_WIDE.top) * BITMAP_HEIGHT) / RECT_WIDE.height,
      };
      const worldBefore = api.screenToWorld(before, bitmap.x, bitmap.y);
      harness.dispatchCanvas("wheel", fakePointer(css.x, css.y, RECT_WIDE, -100));
      const after = harness.view();
      expect(after.k).toBeGreaterThan(before.k);
      const worldAfter = api.screenToWorld(after, bitmap.x, bitmap.y);
      expect(Math.abs(worldAfter.x - worldBefore.x)).toBeLessThan(1e-6);
      expect(Math.abs(worldAfter.y - worldBefore.y)).toBeLessThan(1e-6);
      const moved = cssOfNode(after, node.x, node.y, RECT_WIDE);
      harness.dispatchCanvas("click", fakePointer(moved.x, moved.y, RECT_WIDE));
      expect(harness.detailsText().includes(node.label)).toBe(true);
    } finally {
      db.close();
    }
  }, 60_000);

  it("T2 a drag of d CSS pixels pans the view by d times the scale", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("T2 precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_HALF);
      const node = page.nodes[1] as HtmlDataNode;
      const start = cssOfNode(harness.view(), node.x, node.y, RECT_HALF);
      harness.dispatchCanvas("click", fakePointer(start.x, start.y, RECT_HALF));
      expect(harness.detailsText().includes(node.label)).toBe(true);
      const before = harness.view();
      harness.dispatchCanvas("pointerdown", fakePointer(start.x, start.y, RECT_HALF));
      harness.dispatchWindow("pointermove", fakePointer(start.x + 60, start.y, RECT_HALF));
      harness.dispatchWindow("pointerup", fakePointer(start.x + 60, start.y, RECT_HALF));
      const after = harness.view();
      expect(after.k).toBe(before.k);
      expect(after.x - before.x).toBeCloseTo(60 * (BITMAP_WIDTH / RECT_HALF.width), 6);
      expect(after.y - before.y).toBeCloseTo(0, 6);
      const moved = cssOfNode(after, node.x, node.y, RECT_HALF);
      harness.dispatchCanvas("click", fakePointer(moved.x, moved.y, RECT_HALF));
      expect(harness.detailsText().includes(node.label)).toBe(true);
    } finally {
      db.close();
    }
  }, 60_000);

  it("T2 a click that ends a drag does not clear the selection", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("T2 precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_HALF);
      const node = page.nodes[1] as HtmlDataNode;
      const start = cssOfNode(harness.view(), node.x, node.y, RECT_HALF);
      harness.dispatchCanvas("click", fakePointer(start.x, start.y, RECT_HALF));
      expect(harness.detailsText().includes(node.label)).toBe(true);
      harness.dispatchCanvas("pointerdown", fakePointer(start.x, start.y, RECT_HALF));
      harness.dispatchWindow("pointermove", fakePointer(start.x + 60, start.y, RECT_HALF));
      harness.dispatchWindow("pointerup", fakePointer(start.x + 60, start.y, RECT_HALF));
      harness.dispatchCanvas("click", fakePointer(start.x + 60, start.y, RECT_HALF));
      expect(harness.detailsText().includes(node.label)).toBe(true);
    } finally {
      db.close();
    }
  }, 60_000);
});

describe("HTML colours follow the node type", () => {
  it("T3 nodeColor is stable and distinct for the first eight node types", async () => {
    const { logic } = await loadClient();
    const api = evalNewClientApi(logic);
    expect(typeof api.nodeColor).toBe("function");
    const types = ["file", "function", "class", "interface", "type_alias", "variable", "import", "export"];
    const colours = types.map((type) => api.nodeColor(type));
    for (const colour of colours) {
      expect(typeof colour).toBe("string");
      expect(colour.length).toBeGreaterThan(0);
    }
    expect(new Set(colours).size).toBe(types.length);
    expect(api.nodeColor("function")).toBe(colours[1]);
  });

  it("T3 legendTypes entries carry the colour of their type", async () => {
    const exportHtml = await loadHtml();
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    const coloured = evalNewClientApi(logic);
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("T3 precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const legend = api.legendTypes(page.nodes);
      expect(legend.length).toBeGreaterThan(0);
      for (const entry of legend) {
        expect((entry as { color?: unknown }).color).toBe(coloured.nodeColor(entry.type));
      }
    } finally {
      db.close();
    }
  });

  it("T3 every drawn node fills with nodeColor of its type", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const coloured = evalNewClientApi(logic);
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("T3 precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_HALF);
      expect(harness.rendered()).toBe("12");
      const fills = harness.fillSequence();
      expect(fills.length).toBe(page.nodes.length);
      page.nodes.forEach((node, index) => {
        expect(fills[index]).toBe(coloured.nodeColor(node.type));
      });
    } finally {
      db.close();
    }
  });

  it("T3 the legend shows one swatch child per type with the colour inline", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const api = evalClientLogic(logic);
    const coloured = evalNewClientApi(logic);
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("T3 precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_HALF);
      const legend = api.legendTypes(page.nodes);
      expect(harness.legendChildren().length).toBeGreaterThanOrEqual(legend.length);
      const styles = harness.legendStyles().join("\n");
      for (const entry of legend) {
        expect(styles.includes(coloured.nodeColor(entry.type))).toBe(true);
      }
    } finally {
      db.close();
    }
  });
});

/**
 * Build the edges of two 20-node cliques joined by one edge.
 *
 * @returns The 381 index pairs.
 */
function buildCliqueEdges(): Array<[number, number]> {
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < 20; i++) {
    for (let j = i + 1; j < 20; j++) {
      edges.push([i, j]);
      edges.push([20 + i, 20 + j]);
    }
  }
  edges.push([19, 20]);
  return edges;
}

/**
 * Build the edges of a ring of `count` nodes.
 *
 * @param count Node count.
 * @returns The ring index pairs.
 */
function buildRingEdges(count: number): Array<[number, number]> {
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) edges.push([i, (i + 1) % count]);
  return edges;
}

/**
 * Mean edge length over mean all-pair distance. A force-directed layout
 * pulls connected nodes together, so the ratio sits well below `1`;
 * a layout that ignores edges keeps the start order and scores about `1`.
 *
 * @param x Layout x coordinates.
 * @param y Layout y coordinates.
 * @param edges Index pairs.
 * @returns The edge-to-pair distance ratio.
 */
function meanEdgePairRatio(x: number[], y: number[], edges: Array<[number, number]>): number {
  let edgeSum = 0;
  for (const [source, target] of edges) {
    const dx = x[target]! - x[source]!;
    const dy = y[target]! - y[source]!;
    edgeSum += Math.sqrt(dx * dx + dy * dy);
  }
  let pairSum = 0;
  let pairs = 0;
  for (let i = 0; i < x.length; i++) {
    for (let j = i + 1; j < x.length; j++) {
      const dx = x[j]! - x[i]!;
      const dy = y[j]! - y[i]!;
      pairSum += Math.sqrt(dx * dx + dy * dy);
      pairs += 1;
    }
  }
  return edgeSum / edges.length / (pairSum / pairs);
}

describe("HTML layout uses the edges", () => {
  it("T4 two cliques joined by one edge group tightly", async () => {
    const computeLayout = await loadLayout();
    const edges = buildCliqueEdges();
    const first = computeLayout(40, edges);
    expect(first.x.length).toBe(40);
    expect(first.y.length).toBe(40);
    expect(meanEdgePairRatio(first.x, first.y, edges)).toBeLessThan(0.6);
    const second = computeLayout(40, edges);
    expect(second.x).toEqual(first.x);
    expect(second.y).toEqual(first.y);
    for (const value of [...first.x, ...first.y]) {
      expect(Number.isFinite(value)).toBe(true);
      expect(isOneDecimal(value)).toBe(true);
    }
  });

  it("T4 a ring of 200 nodes closes the loop", async () => {
    const computeLayout = await loadLayout();
    const edges = buildRingEdges(200);
    const first = computeLayout(200, edges);
    expect(meanEdgePairRatio(first.x, first.y, edges)).toBeLessThan(0.6);
    const second = computeLayout(200, edges);
    expect(second.x).toEqual(first.x);
    expect(second.y).toEqual(first.y);
  });

  it(
    "T4 the 10 000-node graph keeps edges shorter than random pairs",
    async () => {
      const computeLayout = await loadLayout();
      const edges: Array<[number, number]> = [];
      for (let j = 0; j < 10000; j++) {
        const s = j % 10000;
        let t = (j * 31 + 17) % 10000;
        if (t === s) t = (t + 1) % 10000;
        edges.push([s, t]);
      }
      const layout = computeLayout(10000, edges);
      expect(layout.interactions).toBeLessThanOrEqual(50000000);
      expect(meanEdgePairRatio(layout.x, layout.y, edges)).toBeLessThan(0.8);
    },
    120_000,
  );
});

describe("HTML fitView at scale", () => {
  it("T5 fitView on 200 000 points does not throw and uses no apply", async () => {
    const { logic } = await loadClient();
    const api = evalClientLogic(logic);
    const big = Array.from({ length: 200000 }, (_, index) => index * 0.5);
    const view = api.fitView(big, big, BITMAP_WIDTH, BITMAP_HEIGHT, 36);
    expect(Number.isFinite(view.x)).toBe(true);
    expect(Number.isFinite(view.y)).toBe(true);
    expect(Number.isFinite(view.k)).toBe(true);
    const stripped = readTool("export-html-client.ts");
    expect(stripped.includes(".apply(")).toBe(false);
    const start = stripped.indexOf("function fitView");
    const end = stripped.indexOf("\n}", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(stripped.slice(start, end).includes("...")).toBe(false);
  });
});

/**
 * Phase 3 Red r5 — hub-stable layout, spacing, hit radius, drag reset.
 * Review A F2, Review B S27/S29, Review C B2/N23/N24.
 *
 * Contract names Green must follow (recorded for the Green role; the r5
 * log repeats them with reference results that prove reachability):
 *   `computeLayout` divides each spring force by the larger endpoint
 *   degree, multiplies it by cooling, caps each node step, and keeps a
 *   pair-repulsion floor, so hubs stay bounded and neighbours keep their
 *   distance. The hit radius covers the drawn node circle. The boot
 *   suppresses only the canvas click at the drag-end point. Each legend
 *   swatch pairs with its own entry colour.
 */

/**
 * Build the edges of a star: one hub node with `leaves` leaf nodes.
 *
 * @param leaves Leaf count.
 * @returns The hub index pairs.
 */
function buildStarEdges(leaves: number): Array<[number, number]> {
  return Array.from({ length: leaves }, (_, i) => [0, i + 1] as [number, number]);
}

/**
 * Build the hub-with-clusters graph: two 20-node cliques, each with a
 * 40-leaf hub, joined by one edge between the hubs.
 *
 * @returns The node count with the index pairs.
 */
function buildHubClusters(): { nodeCount: number; edges: Array<[number, number]> } {
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < 20; i++) {
    for (let j = i + 1; j < 20; j++) {
      edges.push([i, j]);
      edges.push([60 + i, 60 + j]);
    }
  }
  for (let i = 0; i < 40; i++) {
    edges.push([0, 20 + i]);
    edges.push([60, 80 + i]);
  }
  edges.push([0, 60]);
  return { nodeCount: 120, edges };
}

/**
 * Build a deterministic sparse edge list with a fixed seed (no
 * `Math.random`, so the fixture is byte-equal on every run).
 *
 * @param nodeCount Node count.
 * @param edgeCount Edge count.
 * @returns The index pairs.
 */
function buildSeededEdges(nodeCount: number, edgeCount: number): Array<[number, number]> {
  let state = 123456789;
  const next = (): number => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const edges: Array<[number, number]> = [];
  for (let j = 0; j < edgeCount; j++) {
    const s = Math.floor(next() * nodeCount) % nodeCount;
    let t = Math.floor(next() * nodeCount) % nodeCount;
    if (t === s) t = (t + 1) % nodeCount;
    edges.push([s, t]);
  }
  return edges;
}

/**
 * Fraction of nodes whose nearest neighbour is closer than 1.0 world
 * unit. A pair-repulsion floor keeps this fraction near zero; a layout
 * that stacks nodes scores above one half at 5 000 nodes.
 *
 * @param x Layout x coordinates.
 * @param y Layout y coordinates.
 * @returns The close-neighbour fraction.
 */
function nearFraction(x: number[], y: number[]): number {
  let close = 0;
  for (let i = 0; i < x.length; i++) {
    let best = Infinity;
    for (let j = 0; j < x.length; j++) {
      if (j === i) continue;
      const dx = x[j]! - x[i]!;
      const dy = y[j]! - y[i]!;
      const distanceSquared = dx * dx + dy * dy;
      if (distanceSquared < best) best = distanceSquared;
      if (best < 1.0) break;
    }
    if (best < 1.0) close++;
  }
  return close / x.length;
}

describe("HTML layout stays bounded on hubs", () => {
  const hubCases: Array<{ name: string; nodeCount: number; edges: Array<[number, number]> }> = [
    { name: "star of 30 leaves", nodeCount: 31, edges: buildStarEdges(30) },
    { name: "star of 50 leaves", nodeCount: 51, edges: buildStarEdges(50) },
    { name: "star of 200 leaves", nodeCount: 201, edges: buildStarEdges(200) },
    { name: "star of 1000 leaves", nodeCount: 1001, edges: buildStarEdges(1000) },
    { name: "file node with 60 contains children", nodeCount: 61, edges: buildStarEdges(60) },
    {
      name: "hub with 160 edges mixed with 160 leaf edges",
      nodeCount: 322,
      edges: [
        ...Array.from({ length: 80 }, (_, i) => [0, i + 1] as [number, number]),
        ...Array.from({ length: 80 }, (_, i) => [i + 81, 0] as [number, number]),
        ...Array.from({ length: 160 }, (_, i) => [i + 161, i + 162] as [number, number]),
      ],
    },
  ];
  for (const hub of hubCases) {
    it(`L1 ${hub.name} stays finite, bounded, and exponent-free`, async () => {
      const computeLayout = await loadLayout();
      const layout = computeLayout(hub.nodeCount, hub.edges);
      expect(layout.x.length).toBe(hub.nodeCount);
      expect(layout.y.length).toBe(hub.nodeCount);
      for (const value of [...layout.x, ...layout.y]) {
        expect(Number.isFinite(value)).toBe(true);
        expect(Math.abs(value)).toBeLessThan(5000);
        expect(JSON.stringify(value)).toMatch(/^-?\d+(\.\d)?$/);
      }
    });
  }
});

describe("HTML layout keeps its spacing", () => {
  it(
    "L2 a seeded 5 000-node graph keeps neighbours apart within the cost bound",
    async () => {
      const computeLayout = await loadLayout();
      const edges = buildSeededEdges(5000, 7500);
      const layout = computeLayout(5000, edges);
      expect(nearFraction(layout.x, layout.y)).toBeLessThan(0.1);
      expect(layout.interactions).toBeLessThanOrEqual(50000000);
    },
    120_000,
  );

  it(
    "L2 a seeded 10 000-node graph keeps neighbours apart within the cost bound",
    async () => {
      const computeLayout = await loadLayout();
      const edges = buildSeededEdges(10000, 10000);
      const layout = computeLayout(10000, edges);
      expect(nearFraction(layout.x, layout.y)).toBeLessThan(0.1);
      expect(layout.interactions).toBeLessThanOrEqual(50000000);
    },
    120_000,
  );
});

describe("HTML whole page fits the canvas", () => {
  it(
    "L3 a hub page keeps every node inside the canvas",
    async () => {
      const exportHtml = await loadHtml();
      const { logic, boot } = await loadClient();
      const children: ExportGraph["nodes"] = Array.from({ length: 100 }, (_, i) => ({
        id: `function:/r.ts:f${i}`,
        type: "function",
        name: `f${i}`,
        file_path: "/r.ts",
        package_id: "root" as string | null,
      }));
      const isolated: ExportGraph["nodes"] = Array.from({ length: 100 }, (_, i) => ({
        id: `function:/s.ts:g${i}`,
        type: "function",
        name: `g${i}`,
        file_path: "/s.ts",
        package_id: "root" as string | null,
      }));
      const graph: ExportGraph = {
        nodes: [{ id: "file:/r.ts", type: "file", name: "r.ts", file_path: "/r.ts", package_id: "root" }, ...children, ...isolated],
        edges: children.map((node) => ({ source: "file:/r.ts", target: node.id, type: "contains" })),
      };
      const page = g1PageData(parseHtmlDocument(exportHtml(graph, {})).blockRaw);
      expect(page.nodes.length).toBe(201);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_HALF);
      expect(harness.rendered()).toBe("201");
      const view = harness.view();
      for (const node of page.nodes) {
        const bitmapX = node.x * view.k + view.x;
        const bitmapY = node.y * view.k + view.y;
        expect(bitmapX).toBeGreaterThanOrEqual(0);
        expect(bitmapX).toBeLessThanOrEqual(BITMAP_WIDTH);
        expect(bitmapY).toBeGreaterThanOrEqual(0);
        expect(bitmapY).toBeLessThanOrEqual(BITMAP_HEIGHT);
      }
    },
    60_000,
  );

  it(
    "L3 a 2001-node tree page draws at least 95 percent of its nodes",
    async () => {
      const exportHtml = await loadHtml();
      const { logic, boot } = await loadClient();
      const nodes: ExportGraph["nodes"] = [
        { id: "file:/r.ts", type: "file", name: "r.ts", file_path: "/r.ts", package_id: "root" },
      ];
      const edges: ExportGraph["edges"] = [];
      for (let i = 0; i < 40; i++) {
        const childId = `function:/r.ts:c${i}`;
        nodes.push({ id: childId, type: "function", name: `c${i}`, file_path: "/r.ts", package_id: "root" });
        edges.push({ source: "file:/r.ts", target: childId, type: "contains" });
        for (let j = 0; j < 49; j++) {
          const leafId = `function:/r.ts:c${i}l${j}`;
          nodes.push({ id: leafId, type: "function", name: `c${i}l${j}`, file_path: "/r.ts", package_id: "root" });
          edges.push({ source: childId, target: leafId, type: "contains" });
        }
      }
      const page = g1PageData(parseHtmlDocument(exportHtml({ nodes, edges }, {})).blockRaw);
      expect(page.nodes.length).toBe(2001);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_HALF);
      expect(harness.rendered()).toBe("2001");
      const view = harness.view();
      let inside = 0;
      for (const node of page.nodes) {
        const bitmapX = node.x * view.k + view.x;
        const bitmapY = node.y * view.k + view.y;
        if (bitmapX >= 0 && bitmapX <= BITMAP_WIDTH && bitmapY >= 0 && bitmapY <= BITMAP_HEIGHT) inside++;
      }
      expect(inside / page.nodes.length).toBeGreaterThanOrEqual(0.95);
    },
    60_000,
  );
});

describe("HTML hub clusters group tightly", () => {
  it(
    "L4 two cliques with 40-leaf hubs group tightly with bounded coordinates",
    async () => {
      const computeLayout = await loadLayout();
      const hub = buildHubClusters();
      const layout = computeLayout(hub.nodeCount, hub.edges);
      expect(layout.x.length).toBe(hub.nodeCount);
      expect(meanEdgePairRatio(layout.x, layout.y, hub.edges)).toBeLessThan(0.6);
      const second = computeLayout(hub.nodeCount, hub.edges);
      expect(second.x).toEqual(layout.x);
      expect(second.y).toEqual(layout.y);
      for (const value of [...layout.x, ...layout.y]) {
        expect(Number.isFinite(value)).toBe(true);
        expect(Math.abs(value)).toBeLessThan(5000);
      }
    },
    120_000,
  );
});

describe("HTML hit radius covers the node circle", () => {
  it("P1 a click inside a drawn node but off its centre selects that node", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("P1 precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const seen = new Set(page.nodes.map((node) => `${node.x},${node.y}`));
      expect(seen.size).toBe(page.nodes.length);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_WIDE);
      expect(harness.rendered()).toBe("12");
      const view = harness.view();
      const drawnRadiusCss = 5 * view.k * (RECT_WIDE.width / BITMAP_WIDTH);
      const scale = RECT_WIDE.width / BITMAP_WIDTH;
      for (const node of page.nodes) {
        let near = -1;
        let nearDistance = Infinity;
        page.nodes.forEach((other, j) => {
          if (other.id === node.id) return;
          const distance = Math.hypot(other.x - node.x, other.y - node.y);
          if (distance < nearDistance) {
            nearDistance = distance;
            near = j;
          }
        });
        const away = page.nodes[near] as HtmlDataNode;
        const length = Math.hypot(node.x - away.x, node.y - away.y) || 1;
        const offsetWorld = 0.7 * 5;
        const targetX = node.x + ((node.x - away.x) / length) * offsetWorld;
        const targetY = node.y + ((node.y - away.y) / length) * offsetWorld;
        const css = cssOfNode(view, node.x, node.y, RECT_WIDE);
        const probe = {
          x: css.x + ((targetX - node.x) * view.k * scale),
          y: css.y + ((targetY - node.y) * view.k * scale),
        };
        expect(Math.hypot(probe.x - css.x, probe.y - css.y)).toBeCloseTo(0.7 * drawnRadiusCss, 6);
        harness.dispatchCanvas("click", fakePointer(probe.x, probe.y, RECT_WIDE));
        const text = harness.detailsText();
        expect(text.includes(node.label)).toBe(true);
        expect(text.includes(`(${node.type})`)).toBe(true);
      }
    } finally {
      db.close();
    }
  }, 60_000);
});

describe("HTML drag state resets outside the canvas", () => {
  it("P2 a drag that ends outside the canvas does not poison the next click", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("P2 precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_HALF);
      expect(harness.rendered()).toBe("12");
      const node = page.nodes[1] as HtmlDataNode;
      const start = cssOfNode(harness.view(), node.x, node.y, RECT_HALF);
      harness.dispatchCanvas("click", fakePointer(start.x, start.y, RECT_HALF));
      expect(harness.detailsText().includes(node.label)).toBe(true);
      const dragEnd = { x: start.x + 60, y: start.y };
      harness.dispatchCanvas("pointerdown", fakePointer(start.x, start.y, RECT_HALF));
      harness.dispatchWindow("pointermove", fakePointer(dragEnd.x, dragEnd.y, RECT_HALF));
      harness.dispatchWindow("pointerup", fakePointer(dragEnd.x, dragEnd.y, RECT_HALF));
      let target = page.nodes[0] as HtmlDataNode;
      let targetDistance = -1;
      for (const candidate of page.nodes) {
        const css = cssOfNode(harness.view(), candidate.x, candidate.y, RECT_HALF);
        const distance = Math.hypot(css.x - dragEnd.x, css.y - dragEnd.y);
        if (distance > targetDistance) {
          targetDistance = distance;
          target = candidate;
        }
      }
      expect(targetDistance).toBeGreaterThan(100);
      const css = cssOfNode(harness.view(), target.x, target.y, RECT_HALF);
      harness.dispatchCanvas("click", fakePointer(css.x, css.y, RECT_HALF));
      const text = harness.detailsText();
      expect(text.includes(target.label)).toBe(true);
      expect(text.includes(`(${target.type})`)).toBe(true);
    } finally {
      db.close();
    }
  }, 60_000);
});

describe("HTML legend swatches pair with their entries", () => {
  it("P3a each legend swatch pairs with its own type colour", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const coloured = evalNewClientApi(logic);
    const graph: ExportGraph = {
      nodes: [
        { id: "class:/p.ts:Box", type: "class", name: "Box", file_path: "./p.ts", package_id: "root" },
        { id: "file:/p.ts", type: "file", name: "p.ts", file_path: "./p.ts", package_id: "root" },
      ],
      edges: [],
    };
    const page = g1PageData(parseHtmlDocument(exportHtml(graph, {})).blockRaw);
    const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_WIDE);
    expect(harness.rendered()).toBe("2");
    const swatches = harness.legendStyles().filter((entry) => entry.startsWith("background"));
    expect(swatches).toEqual([
      `backgroundColor=${coloured.nodeColor("class")}`,
      `backgroundColor=${coloured.nodeColor("file")}`,
    ]);
  });
});

describe("HTML drag-end click suppression", () => {
  it("P3b a click immediately after a drag-end at another spot keeps the selection", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const api = evalClientLogic(logic);
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("P3b precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_HALF);
      expect(harness.rendered()).toBe("12");
      const node = page.nodes[1] as HtmlDataNode;
      const start = cssOfNode(harness.view(), node.x, node.y, RECT_HALF);
      harness.dispatchCanvas("click", fakePointer(start.x, start.y, RECT_HALF));
      expect(harness.detailsText().includes(node.label)).toBe(true);
      const xs = page.nodes.map((item) => item.x);
      const ys = page.nodes.map((item) => item.y);
      const view = harness.view();
      const bitmap = (px: number, py: number): [number, number] => [
        ((px - RECT_HALF.left) * BITMAP_WIDTH) / RECT_HALF.width,
        ((py - RECT_HALF.top) * BITMAP_HEIGHT) / RECT_HALF.height,
      ];
      const candidates = [
        { x: RECT_HALF.left + 20, y: RECT_HALF.top + 20 },
        { x: RECT_HALF.left + RECT_HALF.width - 20, y: RECT_HALF.top + 20 },
        { x: RECT_HALF.left + 20, y: RECT_HALF.top + RECT_HALF.height - 20 },
        { x: RECT_HALF.left + RECT_HALF.width - 20, y: RECT_HALF.top + RECT_HALF.height - 20 },
      ];
      let drag: { x: number; y: number } | null = null;
      for (const corner of candidates) {
        const end = { x: corner.x + 60, y: corner.y };
        const [bx, by] = bitmap(end.x, end.y);
        const hit = api.hitTestNode(xs, ys, bx, by, 1000);
        if (page.nodes[hit]!.id !== node.id) {
          drag = { x: corner.x, y: corner.y };
          break;
        }
      }
      if (drag === null) throw new Error("P3b precondition: no empty drag end found");
      const end = { x: drag.x + 60, y: drag.y };
      const [ebx, eby] = bitmap(end.x, end.y);
      expect(api.hitTestNode(xs, ys, ebx, eby, 10 / view.k)).toBe(-1);
      harness.dispatchCanvas("pointerdown", fakePointer(drag.x, drag.y, RECT_HALF));
      harness.dispatchWindow("pointermove", fakePointer(end.x, end.y, RECT_HALF));
      harness.dispatchWindow("pointerup", fakePointer(end.x, end.y, RECT_HALF));
      harness.dispatchCanvas("click", fakePointer(end.x, end.y, RECT_HALF));
      const text = harness.detailsText();
      expect(text.includes(node.label)).toBe(true);
      expect(text.includes(`(${node.type})`)).toBe(true);
    } finally {
      db.close();
    }
  }, 60_000);

  it("P3b a click on a node after a suppressed click selects it", async () => {
    const exportHtml = await loadHtml();
    const { logic, boot } = await loadClient();
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const selection = selectExportGraph(db, {});
      if (selection.kind !== "ok") throw new Error("P3b precondition: the G1 selection is ok");
      const page = g1PageData(parseHtmlDocument(exportHtml(selection.graph, {})).blockRaw);
      const harness = runBootWithEvents(logic, boot, JSON.stringify(page), RECT_HALF);
      expect(harness.rendered()).toBe("12");
      const node = page.nodes[1] as HtmlDataNode;
      const start = cssOfNode(harness.view(), node.x, node.y, RECT_HALF);
      harness.dispatchCanvas("click", fakePointer(start.x, start.y, RECT_HALF));
      expect(harness.detailsText().includes(node.label)).toBe(true);
      const end = { x: RECT_HALF.left + 20 + 60, y: RECT_HALF.top + 20 };
      harness.dispatchCanvas("pointerdown", fakePointer(RECT_HALF.left + 20, RECT_HALF.top + 20, RECT_HALF));
      harness.dispatchWindow("pointermove", fakePointer(end.x, end.y, RECT_HALF));
      harness.dispatchWindow("pointerup", fakePointer(end.x, end.y, RECT_HALF));
      harness.dispatchCanvas("click", fakePointer(end.x, end.y, RECT_HALF));
      let target = page.nodes[0] as HtmlDataNode;
      let targetDistance = -1;
      for (const candidate of page.nodes) {
        const css = cssOfNode(harness.view(), candidate.x, candidate.y, RECT_HALF);
        const distance = Math.hypot(css.x - end.x, css.y - end.y);
        if (distance > targetDistance) {
          targetDistance = distance;
          target = candidate;
        }
      }
      expect(targetDistance).toBeGreaterThan(100);
      const css = cssOfNode(harness.view(), target.x, target.y, RECT_HALF);
      harness.dispatchCanvas("click", fakePointer(css.x, css.y, RECT_HALF));
      const text = harness.detailsText();
      expect(text.includes(target.label)).toBe(true);
      expect(text.includes(`(${target.type})`)).toBe(true);
    } finally {
      db.close();
    }
  }, 60_000);
});
