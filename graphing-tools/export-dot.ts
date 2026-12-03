import type { ExportGraph } from "./contract";

function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function escapeDot(value: string): string {
  return value
    .replaceAll("\0", "")
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replace(/\r\n|\r|\n/g, "\\n");
}

function capLabel(value: string): string {
  const points = [...value.replaceAll("\0", "")];
  return (points.length <= 200 ? points : [...points.slice(0, 199), "…"]).join("");
}

function shape(type: string): string | undefined {
  if (type === "function") return "box";
  if (type === "class") return "ellipse";
  if (type === "interface") return "diamond";
  if (type === "type_alias") return "hexagon";
  return undefined;
}

function renderNode(node: ExportGraph["nodes"][number], indent: string): string {
  const nodeShape = shape(node.type);
  const attr = nodeShape === undefined ? "" : `, shape=${nodeShape}`;
  return `${indent}"${escapeDot(node.id)}" [label="${escapeDot(capLabel(node.name))}"${attr}];`;
}

/**
 * Render a selected graph as deterministic Graphviz DOT.
 *
 * @param graph Selected graph nodes and edges.
 * @returns DOT document without a trailing newline.
 */
export function exportDot(graph: ExportGraph): string {
  const nodes = [...graph.nodes].sort((a, b) => byteCompare(a.id, b.id));
  const edges = [...graph.edges].sort(
    (a, b) => byteCompare(a.source, b.source) || byteCompare(a.target, b.target) || byteCompare(a.type, b.type),
  );
  const nodesByPath = new Map<string, ExportGraph["nodes"]>();
  for (const node of nodes) {
    const group = nodesByPath.get(node.file_path) ?? [];
    group.push(node);
    nodesByPath.set(node.file_path, group);
  }
  const paths = [...nodesByPath.keys()].filter((path) => path !== "").sort(byteCompare);
  const lines = ["digraph repo_graph {"];
  paths.forEach((path, index) => {
    lines.push(`  subgraph cluster_${index} {`);
    lines.push(`    label="${escapeDot(path)}";`);
    for (const node of nodesByPath.get(path) ?? []) {
      lines.push(renderNode(node, "    "));
    }
    lines.push("  }");
  });
  for (const node of nodesByPath.get("") ?? []) {
    lines.push(renderNode(node, "  "));
  }
  for (const edge of edges) {
    lines.push(`  "${escapeDot(edge.source)}" -> "${escapeDot(edge.target)}" [label="${escapeDot(edge.type)}"];`);
  }
  lines.push("}");
  return lines.join("\n");
}
