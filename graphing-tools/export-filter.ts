import { Database } from "bun:sqlite";
import type {
  ExportGraphEdge,
  ExportGraphNode,
  ExportSelectOptions,
  ExportSelection,
  SearchResult,
} from "./contract";
import { getProjectRoot } from "./meta";
import { toRelativePath } from "./paths";
import { resolveNode } from "./resolve";

interface NodeRow {
  id: string;
  type: string;
  name: string;
  file_path: string;
  package_id: string | null;
  tags: string | null;
}

interface EdgeRow {
  source: string;
  target: string;
  type: string;
}

const EMPTY_NOTE = "Note: the selection is empty; the document holds no nodes and no edges";

function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function isPlaceholder(tags: string | null): boolean {
  if (tags === null) return false;
  try {
    const parsed: unknown = JSON.parse(tags);
    return Array.isArray(parsed) && parsed.includes("unresolved");
  } catch {
    return false;
  }
}

function edgeKey(edge: EdgeRow): string {
  return JSON.stringify([edge.source, edge.target, edge.type]);
}

function selectedNode(
  node: NodeRow,
  placeholders: Set<string>,
  packages: string[],
  realTypes: string[],
  includePlaceholders: boolean,
): boolean {
  if (packages.length > 0 && (node.package_id === null || !packages.includes(node.package_id))) return false;
  const placeholder = placeholders.has(node.id);
  if (!realTypes.length && !includePlaceholders) return !placeholder;
  if (!realTypes.length) return placeholder;
  if (placeholder) return includePlaceholders;
  return realTypes.includes(node.type);
}

/**
 * Select nodes and edges for a graph export.
 *
 * @param db Read-only graph database.
 * @param options Node, edge, package, and closure filters.
 * @returns The selected graph, or a typed resolution result.
 */
export function selectExportGraph(db: Database, options: ExportSelectOptions): ExportSelection {
  const rows = db
    .prepare("SELECT id, type, name, file_path, package_id, tags FROM nodes")
    .all() as NodeRow[];
  const nodesById = new Map(rows.map((node) => [node.id, node]));
  const edges = db
    .prepare("SELECT source, target, type FROM edges")
    .all() as EdgeRow[];
  const distinctEdges = [...new Map(edges.map((edge) => [edgeKey(edge), edge])).values()];
  const root = getProjectRoot(db);
  const placeholders = new Set(rows.filter((node) => isPlaceholder(node.tags)).map((node) => node.id));
  const nodeTypes = options.nodeTypes ?? [];
  const includePlaceholders = nodeTypes.includes("unresolved");
  const realTypes = nodeTypes.filter((type) => type !== "unresolved");
  const notes: string[] = [];
  let rootId: string | undefined;
  let pool: Set<string>;

  if (options.from !== undefined) {
    const resolved = resolveNode(db, options.from);
    if (resolved.kind === "none") return { kind: "none", query: options.from };
    if (resolved.kind === "ambiguous") {
      const candidates: SearchResult[] = resolved.matches.map((match) => ({
        ...match,
        filePath: root === undefined || match.filePath === "" ? match.filePath : toRelativePath(match.filePath, root),
      }));
      return { kind: "ambiguous", query: options.from, candidates };
    }
    rootId = resolved.node.id;
    if (placeholders.has(rootId) && !includePlaceholders) return { kind: "none", query: options.from };

    const requestedDepth = options.depth ?? 1;
    const depth = Math.min(requestedDepth, 10);
    if (requestedDepth > 10) notes.push(`Note: depth ${requestedDepth} clamped to 10`);
    pool = new Set([rootId]);
    let frontier = new Set([rootId]);
    for (let hop = 0; hop < depth; hop++) {
      const next = new Set<string>();
      for (const edge of distinctEdges) {
        let candidate: string | undefined;
        if (frontier.has(edge.source)) candidate = edge.target;
        else if (frontier.has(edge.target)) candidate = edge.source;
        if (candidate === undefined || !nodesById.has(candidate)) continue;
        if (placeholders.has(candidate) && !includePlaceholders) continue;
        if (!pool.has(candidate)) next.add(candidate);
      }
      for (const id of next) pool.add(id);
      frontier = next;
      if (frontier.size === 0) break;
    }
  } else {
    pool = new Set(nodesById.keys());
  }

  const prePrune = new Set<string>();
  for (const node of rows) {
    if (pool.has(node.id) && selectedNode(node, placeholders, options.packages ?? [], realTypes, includePlaceholders)) {
      prePrune.add(node.id);
    }
  }
  if (rootId !== undefined) prePrune.add(rootId);

  const allowedEdgeTypes = options.edgeTypes ?? [];
  const filterEdges = allowedEdgeTypes.length > 0;
  const keptEdges: ExportGraphEdge[] = [];
  let dangling = 0;
  let filtered = 0;
  for (const edge of distinctEdges) {
    if (filterEdges && !allowedEdgeTypes.includes(edge.type)) continue;
    const sourceSelected = prePrune.has(edge.source);
    const targetSelected = prePrune.has(edge.target);
    if (sourceSelected && targetSelected) {
      keptEdges.push({ source: edge.source, target: edge.target, type: edge.type });
    } else if (sourceSelected !== targetSelected) {
      const other = sourceSelected ? edge.target : edge.source;
      if (!nodesById.has(other)) dangling++;
      else filtered++;
    }
  }
  if (dangling + filtered > 0) notes.push(`Dropped edges: dangling=${dangling}, filtered=${filtered}`);

  const finalIds = new Set(prePrune);
  if (filterEdges) {
    const connected = new Set<string>();
    for (const edge of keptEdges) {
      connected.add(edge.source);
      connected.add(edge.target);
    }
    for (const id of finalIds) {
      if (id !== rootId && !connected.has(id)) finalIds.delete(id);
    }
  }

  const selectedNodes: ExportGraphNode[] = rows
    .filter((node) => finalIds.has(node.id))
    .map((node) => ({
      id: node.id,
      type: node.type,
      name: node.name,
      file_path: root === undefined || node.file_path === "" ? node.file_path : toRelativePath(node.file_path, root),
      package_id: node.package_id,
    }))
    .sort((a, b) => byteCompare(a.id, b.id));
  const finalEdges = keptEdges
    .filter((edge) => finalIds.has(edge.source) && finalIds.has(edge.target))
    .sort((a, b) => byteCompare(a.source, b.source) || byteCompare(a.target, b.target) || byteCompare(a.type, b.type));

  if (selectedNodes.length === 0) notes.push(EMPTY_NOTE);
  return { kind: "ok", graph: { nodes: selectedNodes, edges: finalEdges }, notes };
}
