import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import { existsSync, readFileSync, statSync, unlinkSync, renameSync } from "fs";
import { resolve } from "path";
import type { Project } from "ts-morph";
import type { GraphEdge, GraphNode } from "./contract";
import { createIndexes } from "./indexes";
import { createSchema } from "./schema";
import { getMeta, setMeta, setMetadata } from "./meta";
import { syncNodeFts, syncNodeFtsDelete, type FtsNodeRow } from "./search";
import { scanProject } from "./scanner";
import { CONTRACT_LAYER_META_KEY, CONTRACT_UNRESOLVED_META_KEY } from "./contracts";
import { IMPACT_TRAVERSAL_EDGE_TYPES } from "./contract";
import { checkMemoryBudget } from "./memory-guard";
import {
  buildReachTable,
  canUseReachTable,
  finalizeReachState,
  invalidateReachState,
  reachAncestors,
  REACH_MAX_DEPTH,
  refreshReachTable,
} from "./reach";

/** Complete graph data ready for deterministic persistence. */
export interface GraphSnapshot {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Unresolved dynamic fetch-target count per absolute source-file path. */
  contractUnresolved?: Record<string, number>;
}

/** Options shared by full and incremental persistence. */
export interface PersistGraphOptions {
  projectRoot?: string;
  packageMap?: Map<string, string>;
  commitSha?: string | null;
  extraFiles?: string[];
  sourceFilePaths?: string[];
  schemaVersion?: string;
  /** Release scanner rows after the transaction inserts them. */
  releaseSnapshot?: boolean;
}

/** Options for transactionally reconciling a bounded graph closure. */
export interface PartialPersistGraphOptions extends PersistGraphOptions {
  /** Files whose graph-owned nodes and outgoing relationships are replaced. */
  reconcileFilePaths: readonly string[];
  /** Explicit paths whose source contents were changed or added. */
  changedFilePaths: readonly string[];
  /** Explicit paths that no longer exist and must lose freshness rows. */
  deletedFilePaths?: readonly string[];
  /** Custom edges that a configuration owns; the stored rows of their types follow them. */
  configuredEdges?: ConfiguredEdgeSet;
}

/** Custom edges that a configuration owns and the types that hold their stored rows. */
export interface ConfiguredEdgeSet {
  /** Edge types that the configuration owns. */
  types: readonly string[];
  /** The authoritative edges of those types. */
  edges: readonly GraphEdge[];
}

/** Counts returned after a bounded persistence transaction commits. */
export interface PartialPersistResult {
  nodesDeleted: number;
  nodesInserted: number;
  edgesDeleted: number;
  edgesInserted: number;
  filesUpdated: number;
  filesDeleted: number;
  ftsRowsUpdated: number;
  documentationRowsUpdated: number;
  placeholdersReconciled: number;
  packageOwnershipUpdated: number;
}

/**
 * Largest number of source nodes one incremental reach refresh may touch.
 * Larger closures rebuild the full table inside the same transaction.
 * The value equals the default closure file budget times eight nodes.
 */
const REACH_REFRESH_MAX_SOURCES = 4096;

/** Distance, in reverse hops, from a changed edge to the farthest changed source row. */
const REACH_ANCESTOR_HOPS = REACH_MAX_DEPTH - 1;

function traversalSourcesOfEdges(db: Database, nodeIds: readonly string[]): string[] {
  if (nodeIds.length === 0) return [];
  const types = IMPACT_TRAVERSAL_EDGE_TYPES.map(() => "?").join(",");
  const list = sqlPlaceholders(nodeIds);
  return (db.prepare(
    `SELECT DISTINCT source FROM edges
     WHERE (source IN (${list}) OR target IN (${list})) AND type IN (${types})`,
  ).all(...nodeIds, ...nodeIds, ...IMPACT_TRAVERSAL_EDGE_TYPES) as Array<{ source: string }>)
    .map((row) => row.source);
}

function documentationJson(node: GraphNode): string | null {
  return node.documentation ? JSON.stringify(node.documentation) : null;
}

function readContractUnresolved(db: Database): Record<string, number> {
  try {
    const raw = getMeta(db, CONTRACT_UNRESOLVED_META_KEY);
    if (raw === undefined) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const result: Record<string, number> = {};
    for (const [filePath, count] of Object.entries(parsed)) {
      if (typeof count === "number" && Number.isFinite(count) && count > 0) result[filePath] = count;
    }
    return result;
  } catch {
    return {};
  }
}

function writeContractUnresolved(db: Database, unresolved: Record<string, number>): void {
  db.prepare("DELETE FROM meta WHERE key = ?").run(CONTRACT_UNRESOLVED_META_KEY);
  const entries = Object.entries(unresolved)
    .filter(([, count]) => count > 0)
    .sort(([left], [right]) => left.localeCompare(right));
  if (entries.length === 0) return;
  setMeta(db, CONTRACT_UNRESOLVED_META_KEY, JSON.stringify(Object.fromEntries(entries)));
}

function clearDerivedState(db: Database): void {
  try {
    db.exec("DELETE FROM nodes_fts");
  } catch {
    // FTS is optional.
  }
  db.exec("DELETE FROM edges");
  db.exec("DELETE FROM nodes");
  db.exec("DELETE FROM files");
}

/**
 * Persist a complete graph snapshot inside the supplied database transaction.
 *
 * @param db Open database receiving the snapshot.
 * @param snapshot Deterministic nodes and edges to store.
 * @param filePaths Exact source paths providing freshness metadata.
 * @param options Project, package, commit, and schema metadata.
 * @returns Nothing; the database is updated in place.
 */
export function persistGraphFromFiles(db: Database, snapshot: GraphSnapshot, filePaths: readonly string[], options: PersistGraphOptions = {}): void {
  checkMemoryBudget("reach-rebuild");
  createSchema(db);
  createIndexes(db);
  const insertNode = db.prepare(`
    INSERT INTO nodes
      (id, type, name, file_path, line_start, line_end, summary, documentation, tags, complexity, language_notes, layer_id, package_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertEdge = db.prepare(`
    INSERT INTO edges (source, target, type, direction, weight, metadata)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  db.transaction(() => {
    invalidateReachState(db);
    clearDerivedState(db);
    for (const node of snapshot.nodes) {
      insertNode.run(
        node.id,
        node.type,
        node.name,
        node.filePath,
        node.lineStart ?? null,
        node.lineEnd ?? null,
        node.summary ?? null,
        documentationJson(node),
        node.tags ? JSON.stringify(node.tags) : null,
        node.complexity ?? null,
        node.languageNotes ?? null,
        node.layerId ?? null,
        node.packageId ?? null,
      );
      const row = db.prepare("SELECT rowid FROM nodes WHERE id = ?").get(node.id) as { rowid: number } | undefined;
      if (row) {
        syncNodeFts(db, {
          rowid: row.rowid,
          id: node.id,
          name: node.name,
          filePath: node.filePath,
          summary: node.summary,
          documentation: documentationJson(node) ?? undefined,
          tags: node.tags ? JSON.stringify(node.tags) : undefined,
        });
      }
    }
    if (options.releaseSnapshot) snapshot.nodes.length = 0;
    for (const edge of snapshot.edges) {
      insertEdge.run(edge.source, edge.target, edge.type, edge.direction, edge.weight ?? 0.5, edge.metadata ?? null);
    }
    if (options.releaseSnapshot) snapshot.edges.length = 0;
    buildReachTable(db);

    for (const filePath of Array.from(new Set(filePaths)).sort()) {
      recordFileMetadataStrict(db, options.projectRoot, filePath);
    }
    for (const filePath of options.extraFiles ?? []) {
      recordFileMetadataStrict(db, options.projectRoot, filePath);
    }
    setMetadata(db, {
      schemaVersion: options.schemaVersion ?? "2.0.0",
      commitSha: options.commitSha ?? null,
      lastIndexedAt: Date.now(),
    });
    writeContractUnresolved(db, snapshot.contractUnresolved ?? {});
    // A full snapshot carries complete contract data, so mark the contract
    // layer initialized. Bounded updates never set this marker; the audit
    // reports an incomplete diagnostic for graphs without it.
    setMeta(db, CONTRACT_LAYER_META_KEY, "1");
    if (options.projectRoot) setMeta(db, "project_root", resolve(options.projectRoot));
  })();
}

/**
 * Persist only the rows owned by a bounded reconciliation closure.
 *
 * Nodes and outgoing relationships for the closure are replaced while
 * untouched node, edge, FTS, freshness, documentation, and package rows are
 * left in place. All mutations, including file metadata and graph metadata,
 * commit as one SQLite transaction and therefore roll back together.
 *
 * @param db Open graph database receiving the reconciliation.
 * @param snapshot Bounded scanner output, including read-only context nodes.
 * @param options Reconciliation ownership, changed paths, and metadata.
 * @returns Row and surface mutation counts after commit.
 */
export function persistPartialGraph(
  db: Database,
  snapshot: GraphSnapshot,
  options: PartialPersistGraphOptions,
): PartialPersistResult {
  checkMemoryBudget("reach-rebuild");
  let refreshExistingReach = canUseReachTable(db, REACH_MAX_DEPTH);
  createSchema(db);
  createIndexes(db);

  const reconcilePaths = new Set(options.reconcileFilePaths.map((filePath) => resolve(filePath)));
  const changedPaths = new Set(options.changedFilePaths.map((filePath) => resolve(filePath)));
  const deletedPaths = new Set((options.deletedFilePaths ?? []).map((filePath) => resolve(filePath)));
  const snapshotPaths = new Map(snapshot.nodes.map((node) => [node.id, node.filePath]));
  const result: PartialPersistResult = {
    nodesDeleted: 0,
    nodesInserted: 0,
    edgesDeleted: 0,
    edgesInserted: 0,
    filesUpdated: 0,
    filesDeleted: 0,
    ftsRowsUpdated: 0,
    documentationRowsUpdated: 0,
    placeholdersReconciled: 0,
    packageOwnershipUpdated: 0,
  };

  db.transaction(() => {
    // The marker returns only when this transaction finishes the reach refresh.
    invalidateReachState(db);
    const oldNodes = readNodesForPaths(db, reconcilePaths);
    const oldNodeIds = oldNodes.map((node) => node.id);
    // Rows that route through a removed edge go stale. Capture the sources of every
    // edge about to be deleted, plus their ancestors, while the old edges still exist.
    let staleReachSources: Set<string> | undefined;
    if (refreshExistingReach) {
      staleReachSources = reachAncestors(
        db,
        [...oldNodeIds, ...traversalSourcesOfEdges(db, oldNodeIds)],
        REACH_ANCESTOR_HOPS,
        REACH_REFRESH_MAX_SOURCES,
      );
      if (!staleReachSources) refreshExistingReach = false;
    }
    const oldNodeIdSet = new Set(oldNodeIds);
    const insertedNodeIds = new Set<string>();
    const oldPlaceholderIds = new Set<string>();
    // The snapshot lists the nodes of the scanned files. An edge of a file
    // outside the scan keeps its stored row.
    const scannedNodeIds = new Set(snapshot.nodes.map((node) => node.id));
    if (oldNodeIds.length > 0) {
      const placeholders = placeholdersReferencedByOwnedEdges(db, oldNodeIds);
      for (const id of placeholders) oldPlaceholderIds.add(id);
      for (const node of oldNodes) {
        syncNodeFtsDelete(db, toFtsRow(node));
      }
      // Edges that point into a reconciled node stay when their source file was
      // not scanned. The source file still owns the edge, the reconciled node id
      // does not change, and the bounded scan never saw the source file.
      const incomingEdges = readIncomingEdgeRows(db, reconcilePaths);
      const nodePlaceholders = sqlPlaceholders(oldNodeIds);
      const edgeDelete = db.prepare(
        `DELETE FROM edges WHERE source IN (${nodePlaceholders})`,
      ).run(...oldNodeIds);
      result.edgesDeleted += edgeDelete.changes;
      // A scanned source file makes the snapshot authoritative for its edges.
      result.edgesDeleted += deleteScannedIncomingEdges(db, incomingEdges, scannedNodeIds, oldNodeIdSet);
      const nodeDelete = db.prepare("DELETE FROM nodes WHERE file_path IN (" + sqlPlaceholders(reconcilePaths) + ")")
        .run(...reconcilePaths);
      result.nodesDeleted += nodeDelete.changes;
    }

    if (deletedPaths.size > 0) {
      const deletedRows = db.prepare(
        `DELETE FROM files WHERE path IN (${sqlPlaceholders(deletedPaths)})`,
      ).run(...deletedPaths);
      result.filesDeleted += deletedRows.changes;
    }
    for (const path of changedPaths) {
      if (!existsSync(path) && !deletedPaths.has(path)) {
        const deleted = db.prepare("DELETE FROM files WHERE path = ?").run(path);
        result.filesDeleted += deleted.changes > 0 ? deleted.changes : 1;
      }
    }

    const existingIds = new Set(
      (db.prepare("SELECT id FROM nodes").all() as Array<{ id: string }>).map((row) => row.id),
    );
    const existingNodePaths = new Set(
      (db.prepare("SELECT DISTINCT file_path FROM nodes WHERE file_path <> ''").all() as Array<{ file_path: string }>)
        .map((row) => row.file_path),
    );
    const newlyDiscoveredContextPaths = new Set<string>();
    for (const node of snapshot.nodes) {
      if (
        node.filePath !== ""
        && !reconcilePaths.has(node.filePath)
        && !existingNodePaths.has(node.filePath)
      ) {
        newlyDiscoveredContextPaths.add(node.filePath);
      }
    }
    const ownedSourceNodeIds = new Set<string>();
    for (const node of snapshot.nodes) {
      if (
        node.filePath !== ""
        && (reconcilePaths.has(node.filePath) || newlyDiscoveredContextPaths.has(node.filePath))
      ) {
        ownedSourceNodeIds.add(node.id);
      }
    }
    const admittedPlaceholderIds = new Set<string>();
    for (const edge of snapshot.edges) {
      if (!ownedSourceNodeIds.has(edge.source)) continue;
      if (snapshotPaths.get(edge.target) === "") admittedPlaceholderIds.add(edge.target);
    }
    const insertNode = db.prepare(`
      INSERT INTO nodes
        (id, type, name, file_path, line_start, line_end, summary, documentation, tags, complexity, language_notes, layer_id, package_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const node of snapshot.nodes) {
      const owned = node.filePath !== ""
        ? reconcilePaths.has(node.filePath) || newlyDiscoveredContextPaths.has(node.filePath)
        : admittedPlaceholderIds.has(node.id);
      if (!owned || existingIds.has(node.id)) continue;
      insertNode.run(
        node.id,
        node.type,
        node.name,
        node.filePath,
        node.lineStart ?? null,
        node.lineEnd ?? null,
        node.summary ?? null,
        documentationJson(node),
        node.tags ? JSON.stringify(node.tags) : null,
        node.complexity ?? null,
        node.languageNotes ?? null,
        node.layerId ?? null,
        node.packageId ?? null,
      );
      existingIds.add(node.id);
      insertedNodeIds.add(node.id);
      const row = db.prepare("SELECT rowid FROM nodes WHERE id = ?").get(node.id) as { rowid: number } | undefined;
      if (row) {
        syncNodeFts(db, toFtsRow({
          rowid: row.rowid,
          id: node.id,
          type: node.type,
          name: node.name,
          file_path: node.filePath,
          line_start: node.lineStart ?? null,
          line_end: node.lineEnd ?? null,
          summary: node.summary ?? null,
          documentation: documentationJson(node),
          tags: node.tags ? JSON.stringify(node.tags) : null,
          complexity: node.complexity ?? null,
          language_notes: node.languageNotes ?? null,
          layer_id: node.layerId ?? null,
          package_id: node.packageId ?? null,
        }));
        result.ftsRowsUpdated++;
      }
      result.nodesInserted++;
      if (node.documentation) result.documentationRowsUpdated++;
      if (node.packageId) result.packageOwnershipUpdated++;
      if (node.filePath === "" && (oldPlaceholderIds.has(node.id) || !oldNodeIdSet.has(node.id))) {
        result.placeholdersReconciled++;
      }
    }

    const snapshotPathById = new Map(snapshot.nodes.map((node) => [node.id, node.filePath]));
    const edgeKeys = new Set<string>();
    const addedTraversalSources = new Set<string>();
    const insertEdge = db.prepare(`
      INSERT INTO edges (source, target, type, direction, weight, metadata)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const edge of snapshot.edges) {
      const sourcePath = snapshotPathById.get(edge.source) ?? persistedNodePath(db, edge.source);
      const targetPath = snapshotPathById.get(edge.target) ?? persistedNodePath(db, edge.target);
      // A target-owned edge may only be restored when the snapshot holds the
      // edge of a scanned source file. A regenerated edge of a file outside the
      // scan keeps the stored row, so the insert would duplicate it.
      const owned = (sourcePath !== undefined && sourcePath !== "" && reconcilePaths.has(sourcePath))
        || insertedNodeIds.has(edge.source)
        || (scannedNodeIds.has(edge.source) && (
          (targetPath !== undefined && targetPath !== "" && reconcilePaths.has(targetPath))
          || insertedNodeIds.has(edge.target)
        ));
      if (!owned) continue;
      const key = edgeKey(edge);
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      insertEdge.run(edge.source, edge.target, edge.type, edge.direction, edge.weight ?? 0.5, edge.metadata ?? null);
      result.edgesInserted++;
      if ((IMPACT_TRAVERSAL_EDGE_TYPES as readonly string[]).includes(edge.type)) {
        addedTraversalSources.add(edge.source);
      }
    }

    // A configured custom edge type belongs to the configuration. The stored
    // rows of those types follow the authoritative set: a row without a stored
    // match is inserted, and a stored row that the configuration no longer
    // generates is removed.
    const configured = options.configuredEdges;
    if (configured && configured.types.length > 0) {
      const authoritative = new Map<string, GraphEdge>();
      for (const edge of configured.edges) {
        if (!configured.types.includes(edge.type)) continue;
        if (!existingIds.has(edge.source) || !existingIds.has(edge.target)) continue;
        authoritative.set(edgeKey(edge), edge);
      }
      const storedRows = db.prepare(
        `SELECT id, source, target, type, direction, weight, metadata
         FROM edges WHERE type IN (${sqlPlaceholders(configured.types)})`,
      ).all(...configured.types) as Array<{
        id: number;
        source: string;
        target: string;
        type: string;
        direction: string;
        weight: number;
        metadata: string | null;
      }>;
      for (const row of storedRows) {
        if (authoritative.delete(edgeKey(row))) continue;
        db.prepare("DELETE FROM edges WHERE id = ?").run(row.id);
        result.edgesDeleted++;
        staleReachSources?.add(row.source);
      }
      for (const edge of authoritative.values()) {
        insertEdge.run(edge.source, edge.target, edge.type, edge.direction, edge.weight ?? 0.5, edge.metadata ?? null);
        result.edgesInserted++;
        if ((IMPACT_TRAVERSAL_EDGE_TYPES as readonly string[]).includes(edge.type)) {
          addedTraversalSources.add(edge.source);
        }
      }
    }

    // A reconciled symbol that the snapshot no longer holds leaves the edges
    // that point into it stale. Remove them so the graph matches a clean scan.
    // A removed file node keeps its edges: the scanner records an unresolved
    // import edge for a target file that no longer exists.
    const removedSymbolIds = oldNodes
      .filter((node) => node.type !== "file" && !existingIds.has(node.id))
      .map((node) => node.id);
    if (removedSymbolIds.length > 0) {
      const staleEdges = db.prepare(
        `DELETE FROM edges WHERE target IN (${sqlPlaceholders(removedSymbolIds)})`,
      ).run(...removedSymbolIds);
      result.edgesDeleted += staleEdges.changes;
    }

    if (oldPlaceholderIds.size > 0) {
      const orphanPlaceholderRows = db.prepare(`
        SELECT rowid, id, type, name, file_path, line_start, line_end, summary,
               documentation, tags, complexity, language_notes, layer_id, package_id
        FROM nodes
        WHERE id IN (${sqlPlaceholders(oldPlaceholderIds)})
          AND file_path = ''
          AND NOT EXISTS (
            SELECT 1 FROM edges WHERE edges.source = nodes.id OR edges.target = nodes.id
          )
      `).all(...oldPlaceholderIds) as StoredNodeRow[];
      for (const placeholder of orphanPlaceholderRows) {
        syncNodeFtsDelete(db, toFtsRow(placeholder));
      }
      const orphanPlaceholders = db.prepare(`
        DELETE FROM nodes
        WHERE id IN (${sqlPlaceholders(oldPlaceholderIds)})
          AND file_path = ''
          AND NOT EXISTS (
            SELECT 1 FROM edges WHERE edges.source = nodes.id OR edges.target = nodes.id
          )
      `).run(...oldPlaceholderIds);
      result.nodesDeleted += orphanPlaceholders.changes;
      result.placeholdersReconciled += orphanPlaceholders.changes;
    }

    // Contract nodes are global (file_path = ''): a reconciliation that removes
    // a contract's last provider or consumer edge must also remove the node so
    // the bounded result matches a clean scan.
    const staleContractRows = db.prepare(`
      SELECT rowid, id, type, name, file_path, line_start, line_end, summary,
             documentation, tags, complexity, language_notes, layer_id, package_id
      FROM nodes
      WHERE type = 'contract'
        AND NOT EXISTS (
          SELECT 1 FROM edges WHERE edges.source = nodes.id OR edges.target = nodes.id
        )
    `).all() as StoredNodeRow[];
    for (const staleContract of staleContractRows) {
      syncNodeFtsDelete(db, toFtsRow(staleContract));
    }
    if (staleContractRows.length > 0) {
      const staleContracts = db.prepare(`
        DELETE FROM nodes
        WHERE type = 'contract'
          AND NOT EXISTS (
            SELECT 1 FROM edges WHERE edges.source = nodes.id OR edges.target = nodes.id
          )
      `).run();
      result.nodesDeleted += staleContracts.changes;
      result.placeholdersReconciled += staleContracts.changes;
    }

    // Merge per-file unresolved fetch counts: reconciled files replace their
    // entries; untouched files keep theirs.
    const mergedUnresolved = readContractUnresolved(db);
    for (const path of reconcilePaths) delete mergedUnresolved[path];
    for (const [path, count] of Object.entries(snapshot.contractUnresolved ?? {})) {
      if (count > 0) mergedUnresolved[path] = count;
      else delete mergedUnresolved[path];
    }
    writeContractUnresolved(db, mergedUnresolved);

    // Add the rows that route through a new edge, found on the new edges. Rows from
    // before the mutation were captured above. A closure beyond the budget rebuilds
    // the full table in this transaction.
    let refreshSources: Set<string> | undefined;
    if (refreshExistingReach && staleReachSources) {
      const newSources = reachAncestors(
        db,
        [...insertedNodeIds, ...addedTraversalSources],
        REACH_ANCESTOR_HOPS,
        REACH_REFRESH_MAX_SOURCES,
      );
      if (newSources) {
        refreshSources = new Set([
          ...staleReachSources,
          ...newSources,
          ...oldNodeIds,
          ...oldPlaceholderIds,
        ]);
      }
    }
    if (refreshSources && refreshSources.size <= REACH_REFRESH_MAX_SOURCES) {
      refreshReachTable(db, [...refreshSources]);
      finalizeReachState(db);
    } else {
      buildReachTable(db);
    }

    for (const path of [...changedPaths].sort()) {
      if (existsSync(path)) {
        recordFileMetadataStrict(db, options.projectRoot, path);
        result.filesUpdated++;
      }
    }
    for (const path of [...snapshotPaths.values()].filter((path) => path !== "" && !reconcilePaths.has(path))) {
      if (!existingFileRow(db, path) && existsSync(path)) recordFileMetadataStrict(db, options.projectRoot, path);
    }
    setMetadata(db, {
      schemaVersion: options.schemaVersion ?? "2.0.0",
      commitSha: options.commitSha ?? null,
      lastIndexedAt: Date.now(),
    });
    if (options.projectRoot) setMeta(db, "project_root", resolve(options.projectRoot));
  })();
  return result;
}

/**
 * Apply a bounded graph reconciliation to an on-disk database.
 *
 * @param dbPath Destination graph database path.
 * @param snapshot Bounded scanner output.
 * @param options Reconciliation ownership, changed paths, and metadata.
 * @returns Row and surface mutation counts after commit.
 */
export function persistPartialSnapshotAtomically(
  dbPath: string,
  snapshot: GraphSnapshot,
  options: PartialPersistGraphOptions,
): PartialPersistResult {
  const db = new Database(resolve(dbPath));
  try {
    return persistPartialGraph(db, snapshot, options);
  } finally {
    db.close();
  }
}

interface StoredNodeRow {
  rowid: number;
  id: string;
  type: string;
  name: string;
  file_path: string;
  line_start: number | null;
  line_end: number | null;
  summary: string | null;
  documentation: string | null;
  tags: string | null;
  complexity: string | null;
  language_notes: string | null;
  layer_id: string | null;
  package_id: string | null;
}

function toFtsRow(node: StoredNodeRow): FtsNodeRow {
  return {
    rowid: node.rowid,
    id: node.id,
    name: node.name,
    filePath: node.file_path,
    summary: node.summary ?? undefined,
    documentation: node.documentation ?? undefined,
    tags: node.tags ?? undefined,
  };
}

function readNodesForPaths(db: Database, paths: ReadonlySet<string>): StoredNodeRow[] {
  if (paths.size === 0) return [];
  return db.prepare(`
    SELECT rowid, id, type, name, file_path, line_start, line_end, summary,
           documentation, tags, complexity, language_notes, layer_id, package_id
    FROM nodes
    WHERE file_path IN (${sqlPlaceholders(paths)})
    ORDER BY id
  `).all(...paths) as StoredNodeRow[];
}

function placeholdersReferencedByOwnedEdges(db: Database, nodeIds: readonly string[]): string[] {
  if (nodeIds.length === 0) return [];
  return (db.prepare(`
    SELECT DISTINCT edges.target AS id
    FROM edges
    JOIN nodes ON nodes.id = edges.target
    WHERE edges.source IN (${sqlPlaceholders(nodeIds)}) AND nodes.file_path = ''
    ORDER BY id
  `).all(...nodeIds) as Array<{ id: string }>).map((row) => row.id);
}

/** One stored edge row that points into a reconciled node. */
interface IncomingEdgeRow {
  id: number;
  source: string;
}

/**
 * Read the stored edges that point into the nodes of the reconciled files.
 *
 * @param db Open graph database inside the reconciliation transaction.
 * @param reconcilePaths Absolute paths of the reconciled files.
 * @returns Stored edge rows with their source node ids.
 */
function readIncomingEdgeRows(db: Database, reconcilePaths: ReadonlySet<string>): IncomingEdgeRow[] {
  if (reconcilePaths.size === 0) return [];
  return db.prepare(`
    SELECT edges.id AS id, edges.source AS source
    FROM edges
    JOIN nodes ON nodes.id = edges.target
    WHERE nodes.file_path IN (${sqlPlaceholders(reconcilePaths)})
  `).all(...reconcilePaths) as IncomingEdgeRow[];
}

/**
 * Delete the incoming edges whose source file was scanned in the same bounded scan.
 *
 * The snapshot lists every scanned node and holds the current edges of those
 * files, so the stored edge is replaced by the snapshot. An edge from a file
 * that was not scanned stays, because the bounded scan cannot restore it.
 *
 * @param db Open graph database inside the reconciliation transaction.
 * @param incomingEdges Stored edges that point into a reconciled node.
 * @param scannedNodeIds Node ids the bounded scan listed.
 * @param reconciledNodeIds Reconciled node ids whose own edges are already gone.
 * @returns Number of deleted edge rows.
 */
function deleteScannedIncomingEdges(
  db: Database,
  incomingEdges: readonly IncomingEdgeRow[],
  scannedNodeIds: ReadonlySet<string>,
  reconciledNodeIds: ReadonlySet<string>,
): number {
  if (incomingEdges.length === 0) return 0;
  const staleIds = incomingEdges
    .filter((row) => scannedNodeIds.has(row.source) && !reconciledNodeIds.has(row.source))
    .map((row) => row.id);
  let changes = 0;
  const CHUNK = 500;
  for (let offset = 0; offset < staleIds.length; offset += CHUNK) {
    const chunk = staleIds.slice(offset, offset + CHUNK);
    changes += db.prepare(`DELETE FROM edges WHERE id IN (${sqlPlaceholders(chunk)})`).run(...chunk).changes;
  }
  return changes;
}

function persistedNodePath(db: Database, nodeId: string): string | undefined {
  const row = db.prepare("SELECT file_path FROM nodes WHERE id = ?").get(nodeId) as { file_path: string } | undefined;
  return row?.file_path;
}

function existingFileRow(db: Database, filePath: string): boolean {
  const row = db.prepare("SELECT 1 AS present FROM files WHERE path = ?").get(filePath) as { present: number } | undefined;
  return !!row;
}

function recordFileMetadataStrict(db: Database, _projectRoot: string | undefined, filePath: string): boolean {
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    return false;
  }
  const contentHash = (() => {
    try {
      return "sha256:" + createHash("sha256").update(readFileSync(filePath)).digest("hex");
    } catch {
      return "sha256:unreadable";
    }
  })();
  const nodeCount = (db.prepare("SELECT COUNT(*) AS c FROM nodes WHERE file_path = ?").get(filePath) as { c: number } | undefined)?.c ?? 0;
  db.prepare(`
    INSERT OR REPLACE INTO files
      (path, content_hash, size, modified_at, indexed_at, node_count, errors)
    VALUES (?, ?, ?, ?, ?, ?, NULL)
  `).run(filePath, contentHash, stat.size, Math.floor(stat.mtimeMs), Date.now(), nodeCount);
  return true;
}

function sqlPlaceholders(values: Iterable<unknown>): string {
  const count = Array.from(values).length;
  return Array.from({ length: count }, () => "?").join(",");
}

/**
 * Build the identity key of one edge row.
 *
 * @param edge Stored or generated edge with its source, target, type, direction, weight, and metadata.
 * @returns A key that is equal for two rows with the same identity.
 */
export function edgeKey(edge: {
  source: string;
  target: string;
  type: string;
  direction: string;
  weight?: number | null;
  metadata?: string | null;
}): string {
  return `${edge.source}\u0000${edge.target}\u0000${edge.type}\u0000${edge.direction}\u0000${edge.weight ?? 0.5}\u0000${edge.metadata ?? ""}`;
}

/**
 * Persist a graph using source paths from an existing ts-morph Project.
 *
 * @param db Open database receiving the snapshot.
 * @param snapshot Deterministic nodes and edges to store.
 * @param project Project supplying source paths for compatibility callers.
 * @param options Project, package, commit, and schema metadata.
 * @returns Nothing; the database is updated in place.
 */
export function persistGraph(
  db: Database,
  snapshot: GraphSnapshot,
  project: Project,
  options: PersistGraphOptions = {},
): void {
  const filePaths = options.sourceFilePaths
    ?? project.getSourceFiles().map((sourceFile) => sourceFile.getFilePath());
  persistGraphFromFiles(db, snapshot, filePaths, options);
}

/**
 * Extract a deterministic snapshot and persist it into an open database.
 *
 * @param db Open database receiving the snapshot.
 * @param project Project to scan.
 * @param options Persistence metadata and package ownership.
 * @returns The snapshot that was persisted.
 */
export function scanAndPersist(db: Database, project: Project, options: PersistGraphOptions = {}): GraphSnapshot {
  const snapshot = scanProject(project, options.packageMap);
  persistGraph(db, snapshot, project, options);
  if (options.projectRoot) setMeta(db, "project_root", resolve(options.projectRoot));
  return snapshot;
}

/**
 * Replace an on-disk graph using atomic temporary-file promotion.
 *
 * @param dbPath Destination graph database path.
 * @param project Project to scan.
 * @param options Persistence metadata and package ownership.
 * @returns The snapshot that was persisted.
 */
export function scanAndPersistAtomically(dbPath: string, project: Project, options: PersistGraphOptions = {}): GraphSnapshot {
  const absolutePath = resolve(dbPath);
  const temporaryPath = `${absolutePath}.tmp.${process.pid}.${Date.now()}`;
  let db: Database | undefined;
  try {
    db = new Database(temporaryPath);
    createSchema(db);
    createIndexes(db);
    const snapshot = scanAndPersist(db, project, options);
    db.close();
    db = undefined;
    renameSync(temporaryPath, absolutePath);
    return snapshot;
  } catch (error) {
    try { db?.close(); } catch { /* best effort */ }
    try { if (existsSync(temporaryPath)) unlinkSync(temporaryPath); } catch { /* best effort */ }
    throw error;
  }
}

/**
 * Atomically persist a caller-supplied snapshot from exact source paths.
 *
 * @param dbPath Destination graph database path.
 * @param snapshot Nodes and edges to persist.
 * @param filePaths Exact source paths providing freshness metadata.
 * @param options Persistence metadata and package ownership.
 * @returns Nothing; failed writes leave the previous destination untouched.
 */
export function persistSnapshotFromFilesAtomically(
  dbPath: string,
  snapshot: GraphSnapshot,
  filePaths: readonly string[],
  options: PersistGraphOptions = {},
): void {
  const absolutePath = resolve(dbPath);
  const temporaryPath = `${absolutePath}.tmp.${process.pid}.${Date.now()}`;
  let db: Database | undefined;
  try {
    db = new Database(temporaryPath);
    createSchema(db);
    createIndexes(db);
    persistGraphFromFiles(db, snapshot, filePaths, options);
    if (options.projectRoot) setMeta(db, "project_root", resolve(options.projectRoot));
    db.close();
    db = undefined;
    renameSync(temporaryPath, absolutePath);
  } catch (error) {
    try { db?.close(); } catch { /* best effort */ }
    try {
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    } catch {
      /* best effort */
    }
    throw error;
  }
}

/**
 * Atomically promote a caller-supplied snapshot using Project source paths.
 *
 * @param dbPath Destination graph database path.
 * @param snapshot Nodes and edges to persist.
 * @param project Project supplying file metadata for compatibility callers.
 * @param options Persistence metadata and package ownership.
 * @returns Nothing; failed writes leave the previous destination untouched.
 */
export function persistSnapshotAtomically(
  dbPath: string,
  snapshot: GraphSnapshot,
  project: Project,
  options: PersistGraphOptions = {},
): void {
  const filePaths = options.sourceFilePaths
    ?? project.getSourceFiles().map((sourceFile) => sourceFile.getFilePath());
  persistSnapshotFromFilesAtomically(dbPath, snapshot, filePaths, options);
}

/**
 * Build the package ownership map used by full and incremental scans.
 *
 * @param project Project whose source files are mapped.
 * @param packageMap Optional existing ownership map.
 * @returns A complete map with root ownership as the fallback.
 */
export function packageMapForProject(project: Project, packageMap?: Map<string, string>): Map<string, string> {
  const result = new Map<string, string>();
  for (const sourceFile of project.getSourceFiles()) {
    result.set(sourceFile.getFilePath(), packageMap?.get(sourceFile.getFilePath()) ?? "root");
  }
  return result;
}
