import type { ExportGraph } from "./contract";
import { CLIENT_BOOT, CLIENT_LOGIC } from "./export-html-client";
import { computeLayout } from "./export-layout";

const DEFAULT_TITLE = "repo-graph Visualization";

function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function capLabel(value: string): string {
  const points = [...value.replaceAll("\0", "")];
  return (points.length <= 200 ? points : [...points.slice(0, 199), "…"]).join("");
}

function escapeTitle(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function encodeData(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

const STYLE = `
*{box-sizing:border-box}body{margin:0;background:#f8fafc;color:#172033;font:14px system-ui,sans-serif}
header{padding:16px 22px;background:#fff;border-bottom:1px solid #dbe3ef}h1{font-size:20px;margin:0}
main{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:12px;padding:12px}
canvas{display:block;width:100%;height:min(76vh,760px);min-height:360px;background:#fff;border:1px solid #dbe3ef;border-radius:8px;touch-action:none}
aside{display:flex;flex-direction:column;gap:12px}input{width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px}
#rg-details,#rg-legend{white-space:pre-wrap;overflow-wrap:anywhere;background:#fff;border:1px solid #dbe3ef;border-radius:8px;padding:12px}
@media(max-width:760px){main{grid-template-columns:1fr}canvas{min-height:55vh}aside{display:grid;grid-template-columns:1fr}}
`;

/**
 * Render a selected graph as a deterministic, self-contained interactive HTML page.
 *
 * @param graph Selected graph nodes and edges.
 * @param options Optional page title.
 * @returns HTML document without a trailing newline.
 */
export function exportHtml(graph: ExportGraph, options: { title?: string } = {}): string {
  const title = escapeTitle(options.title ?? DEFAULT_TITLE);
  const nodes = [...graph.nodes].sort((a, b) => byteCompare(a.id, b.id));
  const nodeIndexes = new Map(nodes.map((node, index) => [node.id, index] as const));
  const edgeTypes = [...new Set(graph.edges.map((edge) => edge.type))].sort(byteCompare);
  const edgeTypeIndexes = new Map(edgeTypes.map((type, index) => [type, index] as const));
  const orderedEdges = [...graph.edges].sort(
    (a, b) => byteCompare(a.source, b.source) || byteCompare(a.target, b.target) || byteCompare(a.type, b.type),
  );
  const layoutEdges: Array<[number, number]> = [];
  for (const edge of orderedEdges) {
    const source = nodeIndexes.get(edge.source);
    const target = nodeIndexes.get(edge.target);
    if (source !== undefined && target !== undefined) layoutEdges.push([source, target]);
  }
  const layout = computeLayout(nodes.length, layoutEdges);
  const data = {
    nodes: nodes.map((node, index) => ({
      id: node.id,
      label: capLabel(node.name),
      type: node.type,
      file: node.file_path,
      package: node.package_id,
      x: layout.x[index]!,
      y: layout.y[index]!,
    })),
    edges: orderedEdges.flatMap((edge) => {
      const source = nodeIndexes.get(edge.source);
      const target = nodeIndexes.get(edge.target);
      const type = edgeTypeIndexes.get(edge.type);
      return source === undefined || target === undefined || type === undefined ? [] : [[source, target, type]];
    }),
    edgeTypes,
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<header><h1>${title}</h1></header>
<main>
<canvas id="rg-canvas" width="1200" height="800" aria-label="Interactive graph"></canvas>
<aside>
<input id="rg-search" type="search" placeholder="Search nodes by label" aria-label="Search nodes">
<div id="rg-details" aria-live="polite"></div>
<div id="rg-legend" aria-label="Node type legend"></div>
</aside>
</main>
<script type="application/json" id="rg-data">${encodeData(data)}</script>
<script>${CLIENT_LOGIC}${CLIENT_BOOT}</script>
</body>
</html>`;
}
