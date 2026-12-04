import { Database } from "bun:sqlite";
import { Project } from "ts-morph";
import { existsSync } from "fs";
import { resolve } from "path";
import { getMetadata } from "./meta";
import { createSchema } from "./schema";
import { SCHEMA_VERSION } from "./schema";
import {
  persistGraph,
  persistPartialGraph,
  persistPartialSnapshotAtomically,
  persistSnapshotAtomically,
  type GraphSnapshot,
  type PartialPersistResult,
} from "./persistence";
import { scanProject } from "./scanner";
import { scanSourceFilesInBatches } from "./batched-scan";
import { applyCustomEdges } from "./config";
import { syncNodeFts } from "./search";
import {
  discoverIncrementalClosure,
  normalizeChangedFiles,
  packageMapForPaths,
  readStoredOwnership,
  type IncrementalClosure,
} from "./incremental";
import type {
  CustomEdgeDef,
  EdgeType,
  GraphEdge,
  GraphNode,
  ReconciliationClosureBudget,
  ReconciliationMutationCounts,
  UpdateDiagnosticEvent,
  UpdateDiagnosticObserver,
  UpdateFallback,
  UpdateFallbackReason,
} from "./contract";
import { DEFAULT_RECONCILIATION_CLOSURE_BUDGET, SCANNER_EDGE_TYPES } from "./contract";
import { checkMemoryBudget, parseMemoryLimit } from "./memory-guard";
import type { MemoryBudgetOptions } from "./memory-guard";

/** Options controlling graph update mode and persistence. */
export interface RunUpdateOptions {
  /** Treat the input list as authoritative: include a remove-only pass for files no longer present in `project`. */
  detectDeletions?: boolean;
  /** Force a full scan regardless of file list. */
  fullScan?: boolean;
  /** When true, on schema mismatch the existing DB is deleted and rebuilt from scratch. */
  resetOnConflict?: boolean;
  /** Optional commit SHA recorded in the graph metadata after success. */
  commitSha?: string | null;
  /** Schema version the caller expects. Defaults to SCHEMA_VERSION. */
  currentVersion?: string;
  /** Package ownership resolved from the project's tsconfig boundaries. */
  packageMap?: Map<string, string>;
  /** Absolute project root used for freshness and path resolution. */
  projectRoot?: string;
  /** Custom edge definitions loaded from the project configuration. */
  customEdgeDefs?: CustomEdgeDef[];
  /** Optional safety limits for bounded changed-file reconciliation. */
  closureBudget?: ReconciliationClosureBudget;
  /** Optional observer for stderr-only lifecycle diagnostics. */
  onDiagnostic?: UpdateDiagnosticObserver;
  /** Effective RSS limit reported in the benchmark receipt. */
  memoryLimitMiB?: number | null;
  /** Optional memory reader and limit for in-process budget checks. */
  memory?: MemoryBudgetOptions;
}

interface UpdateCounts {
  nodes: number;
  edges: number;
}

/** Counts and mode returned by a graph update. */
export interface RunUpdateResult {
  mode: "incremental" | "full-rescan";
  conflict: boolean;
  fallbackToFullScan: boolean;
  metadataWritten: boolean;
  filesUpdated: number;
  filesDeleted: number;
  nodesDeleted: number;
  nodesInserted: number;
  edgesDeleted: number;
  edgesInserted: number;
  /** Stable reason when the additive result uses a full-scan fallback. */
  fallbackReason?: UpdateFallbackReason;
  /** Structured fallback receipt for consumers adopting the Phase 1 contract. */
  fallback?: UpdateFallback;
  /** Number of source files actually received by the bounded scanner. */
  filesScanned: number;
  /** Changed files plus affected reverse importers and relationship owners. */
  affectedFileCount: number;
  /** Full mutation breakdown including FTS, documentation, and ownership rows. */
  mutations: ReconciliationMutationCounts;
  /** Explicit paths normalized before closure discovery. */
  changedFiles: string[];
  /** Files passed to the bounded scanner, including read-only context. */
  scannedFiles: string[];
  /** Changed files plus reverse relationship owners. */
  affectedFiles: string[];
  /** Deterministic benchmark receipt for architecture/performance verification. */
  benchmark: UpdateBenchmarkReceipt;
  /** Atomic publication and rollback guarantees for the completed update. */
  atomicity: {
    transactionallyPublished: true;
    rollbackOnFailure: true;
    preservesUnchangedRows: true;
    mutationCounts: ReconciliationMutationCounts;
  };
}

/** Deterministic work receipt emitted with every update result. */
export interface UpdateBenchmarkReceipt {
  repositoryFileCount: number;
  graphFileCount: number;
  changedFileCount: number;
  affectedFileCount: number;
  scannedFileCount: number;
  elapsedMs: number;
  peakRssBytes: number;
  rowCounts: { nodes: number; edges: number; files: number; ftsRows: number };
  fallback: boolean;
  batches: number;
  maxActiveProjects: number;
  memoryLimitMiB: number | null;
}

/**
 * Refresh the graph from the supplied project and report changes for requested files.
 *
 * @param db Open graph database to replace.
 * @param project Project whose source files are scanned.
 * @param filePaths Files used for change accounting and project inclusion.
 * @param options Persistence metadata and custom-edge options.
 * @returns Counts of affected files, nodes, and edges.
 */
export function updateFiles(db: Database, project: Project, filePaths: string[], options: Pick<RunUpdateOptions, "packageMap" | "projectRoot" | "commitSha" | "customEdgeDefs"> = {}): {
  filesUpdated: number;
  nodesDeleted: number;
  nodesInserted: number;
  edgesDeleted: number;
  edgesInserted: number;
  filesDeleted: number;
} {
  addRequestedSourceFiles(project, filePaths);
  // Contract nodes are rebuilt by every full snapshot; restoring them would
  // resurrect contracts whose providers or consumers were removed.
  const externalNodes = db
    .prepare("SELECT id, type, name, file_path, line_start, line_end, summary, documentation, tags, complexity, language_notes, layer_id, package_id FROM nodes WHERE file_path = '' AND type != 'contract'")
    .all() as Array<Record<string, unknown>>;
  const requested = filePaths.map((filePath) => resolve(filePath));
  const oldNodeCount = (path: string) => (db.prepare("SELECT COUNT(*) AS c FROM nodes WHERE file_path = ?").get(path) as { c: number } | undefined)?.c ?? 0;
  const oldEdgeCount = (path: string) => (db.prepare(`
    SELECT COUNT(*) AS c FROM edges
    WHERE source IN (SELECT id FROM nodes WHERE file_path = ?)
       OR target IN (SELECT id FROM nodes WHERE file_path = ?)
  `).get(path, path) as { c: number } | undefined)?.c ?? 0;
  const previousNodes = new Map(requested.map((path) => [path, oldNodeCount(path)]));
  const previousEdges = new Map(requested.map((path) => [path, oldEdgeCount(path)]));
  const snapshot = scanProject(project, options.packageMap, undefined, options.projectRoot ?? getMetadataRoot(db));
  snapshot.edges.push(...appendCustomEdges(snapshot, options.customEdgeDefs));
  persistGraph(db, snapshot, project, { projectRoot: options.projectRoot ?? getMetadataRoot(db), packageMap: options.packageMap, commitSha: options.commitSha });
  restoreExternalNodes(db, externalNodes, new Set(snapshot.nodes.map((node) => node.id)));

  const changedSet = new Set(requested);
  const insertedNodes = snapshot.nodes.filter((node) => changedSet.has(node.filePath)).length;
  const insertedEdges = snapshot.edges.filter((edge) => {
    const source = snapshot.nodes.find((node) => node.id === edge.source)?.filePath;
    const target = snapshot.nodes.find((node) => node.id === edge.target)?.filePath;
    return (source && changedSet.has(source)) || (target && changedSet.has(target));
  }).length;
  return {
    filesUpdated: requested.filter((path) => existsSync(path)).length,
    filesDeleted: requested.filter((path) => !existsSync(path)).length,
    nodesDeleted: Array.from(previousNodes.values()).reduce((sum, count) => sum + count, 0),
    nodesInserted: insertedNodes,
    edgesDeleted: Array.from(previousEdges.values()).reduce((sum, count) => sum + count, 0),
    edgesInserted: insertedEdges,
  };
}

function restoreExternalNodes(db: Database, rows: Array<Record<string, unknown>>, currentIds: Set<string>): void {
  if (rows.length === 0) return;
  const insert = db.prepare(`
    INSERT OR IGNORE INTO nodes
      (id, type, name, file_path, line_start, line_end, summary, documentation, tags, complexity, language_notes, layer_id, package_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const row of rows) {
    const id = String(row.id);
    if (currentIds.has(id)) continue;
    insert.run(
      id,
      String(row.type),
      String(row.name),
      "",
      (row.line_start as number | null | undefined) ?? null,
      (row.line_end as number | null | undefined) ?? null,
      (row.summary as string | null | undefined) ?? null,
      (row.documentation as string | null | undefined) ?? null,
      (row.tags as string | null | undefined) ?? null,
      (row.complexity as string | null | undefined) ?? null,
      (row.language_notes as string | null | undefined) ?? null,
      (row.layer_id as string | null | undefined) ?? null,
      (row.package_id as string | null | undefined) ?? null,
    );
    const node = db.prepare("SELECT rowid, id, name, file_path, summary, documentation, tags FROM nodes WHERE id = ?").get(id) as {
      rowid: number; id: string; name: string; file_path: string; summary?: string; documentation?: string; tags?: string;
    } | undefined;
    if (node) syncNodeFts(db, { ...node, filePath: node.file_path });
  }
}

function getMetadataRoot(db: Database): string | undefined {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'project_root'").get() as { value: string } | undefined;
    return row?.value;
  } catch {
    return undefined;
  }
}

// ── runUpdate — incremental update entry point with conflict resolution ──────

/**
 * Run an incremental or full-rescan update, depending on input and
 * existing graph state. Accepts either an open `Database` handle or a
 * filesystem path. When a path is provided, this function manages the
 * DB lifecycle (open, close) and may unlink + recreate the file on
 * schema-version conflict.
 *
 * Returns a `RunUpdateResult` describing what was done.
 *
 * @param dbOrPath Open graph database or destination path.
 * @param project Project whose source files are scanned.
 * @param files Changed files used for update accounting.
 * @param options Conflict, package, metadata, and custom-edge options.
 * @returns Update mode and row-count summary.
 */
export function runUpdate(
  dbOrPath: Database | string,
  project: Project,
  files: string[],
  options: RunUpdateOptions = {}
): RunUpdateResult {
  const startedAt = performance.now();
  const memoryLimitMiB = options.memoryLimitMiB === undefined
    ? parseMemoryLimit(process.env.REPO_GRAPH_MAX_RSS_MB)
    : options.memoryLimitMiB;
  options = { ...options, memoryLimitMiB };
  checkMemoryBudget(
    "update-load",
    options.memory ?? { limitBytes: bytesForMemoryLimit(memoryLimitMiB) },
  );
  const currentVersion = options.currentVersion ?? SCHEMA_VERSION;
  const isPath = typeof dbOrPath === "string";
  const dbPath = isPath ? String(dbOrPath) : undefined;
  let conflict = false;
  let fallbackReason: UpdateFallbackReason | undefined;
  let existingStats: ReturnType<typeof inspectUpdateStats> = { nodes: 0, edges: 0 };
  let projectRoot = options.projectRoot;
  let graphFileCount = 0;
  const repositoryFileCount = Math.max(project.getSourceFiles().length, 0);

  if (isPath && dbPath && existsSync(dbPath)) {
    const existing = new Database(dbPath);
    try {
      const detection = detectMetadataState(existing);
      conflict = !detection.metaTableExists || (!!detection.metadata && detection.metadata.schemaVersion !== currentVersion);
      if (files.length === 0) fallbackReason = "empty-input";
      else if (!detection.metaTableExists || !detection.metadata) fallbackReason = "missing-required-metadata";
      else if (conflict) fallbackReason = "incompatible-schema";
      else if (options.fullScan) fallbackReason = "unsafe-resolution";
      projectRoot ??= getMetadataRoot(existing);
      existingStats = inspectUpdateStats(existing, files);
      graphFileCount = getGraphFileCount(existing);
    } finally {
      existing.close();
    }
  } else if (isPath && dbPath) {
    // A path without an indexed graph has no persisted closure from which a
    // bounded update could safely recover. Treat it as missing metadata so a
    // first explicit update still receives the full-scan fallback contract.
    if (files.length === 0) fallbackReason = "empty-input";
    else fallbackReason = "missing-required-metadata";
  } else if (!isPath) {
    const existing = dbOrPath as Database;
    const detection = detectMetadataState(existing);
    conflict = !detection.metaTableExists || (!!detection.metadata && detection.metadata.schemaVersion !== currentVersion);
    if (files.length === 0) fallbackReason = "empty-input";
    else if (!detection.metaTableExists || !detection.metadata) fallbackReason = "missing-required-metadata";
    else if (conflict) fallbackReason = "incompatible-schema";
    else if (options.fullScan) fallbackReason = "unsafe-resolution";
    projectRoot ??= getMetadataRoot(existing);
    existingStats = inspectUpdateStats(existing, files);
    graphFileCount = getGraphFileCount(existing);
  }
  if (!projectRoot) projectRoot = getMetadataRootFromProject(project);
  if (!projectRoot) projectRoot = resolve(".");

  if (conflict) {
    console.warn("Graph state diverged — falling back to full scan");
  }

  const changesDb = isPath && dbPath ? new Database(dbPath) : dbOrPath as Database;
  let changes: import("./contract").NormalizedChangedFile[];
  try {
    changes = normalizeChangedFiles(changesDb, files);
  } finally {
    if (isPath && dbPath) changesDb.close();
  }
  let closure: IncrementalClosure | undefined;
  if (!fallbackReason) {
    emitDiagnostic(options, {
      stage: "closure_discovery",
      status: "started",
      channel: "stderr",
      message: "discovering bounded update closure",
    });
    const db = isPath && dbPath ? new Database(dbPath) : dbOrPath as Database;
    let unresolvableDeletedTarget = false;
    try {
      closure = discoverIncrementalClosure(
        db,
        changes,
        updateClosureBudget(options.closureBudget),
        projectRoot,
      );
      if (closure.withinBudget) {
        unresolvableDeletedTarget = closureCannotRescanDeletedTargets(db, changes, closure);
      }
    } finally {
      if (isPath && dbPath) db.close();
    }
    if (!closure.withinBudget) {
      fallbackReason = closure.unsafeReason ? "unsafe-resolution" : "affected-closure-too-large";
      emitDiagnostic(options, {
        stage: "fallback",
        status: "fallback",
        channel: "stderr",
        affectedFileCount: closure.affectedFiles.length,
        message: closure.unsafeReason ?? "affected closure exceeded safety budget",
      });
    } else if (unresolvableDeletedTarget) {
      fallbackReason = "unsafe-resolution";
      emitDiagnostic(options, {
        stage: "fallback",
        status: "fallback",
        channel: "stderr",
        affectedFileCount: closure.affectedFiles.length,
        message: "a deleted file keeps edges from files outside the scanned closure",
      });
    } else {
      emitDiagnostic(options, {
        stage: "closure_discovery",
        status: "completed",
        channel: "stderr",
        affectedFileCount: closure.affectedFiles.length,
        filesScanned: closure.scannedFiles.length,
      });
    }
  }

  if (fallbackReason === "affected-closure-too-large" && closure && isPath && dbPath) {
    const fileCeiling = updateFileCeiling();
    const expandedLimit = fileCeiling + 1;
    const db = new Database(dbPath);
    try {
      closure = discoverIncrementalClosure(
        db,
        changes,
        {
          ...(options.closureBudget ?? DEFAULT_RECONCILIATION_CLOSURE_BUDGET),
          maxFiles: expandedLimit,
          maxRelationshipOwners: expandedLimit,
        },
        projectRoot,
      );
    } finally {
      db.close();
    }
  }

  let fallbackSourceFiles = closure?.scannedFiles ?? files;
  let fallbackAffectedFiles = closure?.affectedFiles.map((entry) => entry.path) ?? files;
  if (fallbackReason === "unsafe-resolution" && closure?.withinBudget) {
    const db = isPath && dbPath ? new Database(dbPath) : dbOrPath as Database;
    try {
      const indexedPaths = readIndexedSourcePaths(db);
      fallbackSourceFiles = indexedPaths.filter((path) => existsSync(path));
      fallbackAffectedFiles = indexedPaths;
    } finally {
      if (isPath && dbPath) db.close();
    }
  }

  if (fallbackReason) {
    return runFullScanUpdate(
      dbOrPath,
      project,
      files,
      changes,
      options,
      currentVersion,
      projectRoot,
      existingStats,
      graphFileCount,
      repositoryFileCount,
      conflict,
      fallbackReason,
      fallbackSourceFiles,
      fallbackAffectedFiles,
      startedAt,
    );
  }

  if (!closure) {
    throw new Error("Incremental update closure was not discovered");
  }
  return runBoundedUpdate(
    dbOrPath,
    project,
    changes,
    closure,
    options,
    currentVersion,
    projectRoot,
    existingStats,
    graphFileCount,
    repositoryFileCount,
    conflict,
    startedAt,
  );
}

function readIndexedSourcePaths(db: Database): string[] {
  try {
    return (db.prepare("SELECT path FROM files ORDER BY path").all() as Array<{ path: string }>)
      .map((row) => resolve(row.path));
  } catch {
    return [];
  }
}

function runBoundedUpdate(
  dbOrPath: Database | string,
  project: Project,
  changes: readonly import("./contract").NormalizedChangedFile[],
  closure: IncrementalClosure,
  options: RunUpdateOptions,
  currentVersion: string,
  projectRoot: string,
  previous: UpdateCounts,
  graphFileCount: number,
  repositoryFileCount: number,
  conflict: boolean,
  startedAt: number,
): RunUpdateResult {
  const scanPaths = closure.scannedFiles.filter((filePath) => existsSync(filePath));
  const reconcilePaths = closure.affectedFiles.map((entry) => entry.path);
  prepareBoundedProject(project, scanPaths);
  const ownership = mergeOwnership(
    readOwnership(dbOrPath),
    options.packageMap,
  );
  const packageMap = packageMapForPaths(projectRoot, scanPaths, ownership);
  const scanStartedAt = performance.now();
  emitDiagnostic(options, {
    stage: "bounded_scan",
    status: "started",
    channel: "stderr",
    filesScanned: scanPaths.length,
  });
  const snapshot = scanProject(project, packageMap, () => undefined, projectRoot) as GraphSnapshot;
  checkMemoryBudget(
    "update-scan",
    options.memory ?? { limitBytes: bytesForMemoryLimit(options.memoryLimitMiB) },
  );
  // The configured custom edges are rebuilt from the current nodes of the whole
  // project. The stored rows of their types follow this set.
  const customEdges = appendCustomEdges(
    snapshot,
    options.customEdgeDefs,
    dbOrPath,
    new Set(reconcilePaths),
  );
  const configuredEdgeTypes = [...new Set((options.customEdgeDefs ?? []).map((def) => def.type))]
    .filter((type) => !SCANNER_EDGE_TYPES.includes(type as EdgeType));
  emitDiagnostic(options, {
    stage: "bounded_scan",
    status: "completed",
    channel: "stderr",
    elapsedMs: Math.round(performance.now() - scanStartedAt),
    filesScanned: scanPaths.length,
    affectedFileCount: reconcilePaths.length,
  });

  const changedPaths = changes.map((change) => change.path);
  const deletedPaths = changes.filter((change) => !existsSync(change.path)).map((change) => change.path);
  const persistOptions = {
    projectRoot,
    packageMap,
    commitSha: options.commitSha,
    schemaVersion: currentVersion,
    reconcileFilePaths: reconcilePaths,
    changedFilePaths: changedPaths,
    deletedFilePaths: deletedPaths,
    ...(configuredEdgeTypes.length > 0
      ? { configuredEdges: { types: configuredEdgeTypes, edges: customEdges } }
      : {}),
  };
  checkMemoryBudget("reach-rebuild", {
    limitBytes: bytesForMemoryLimit(options.memoryLimitMiB),
  });
  const persistenceStartedAt = performance.now();
  emitDiagnostic(options, {
    stage: "persistence",
    status: "started",
    channel: "stderr",
    filesScanned: scanPaths.length,
  });
  const counts = typeof dbOrPath === "string"
    ? persistPartialSnapshotAtomically(dbOrPath, snapshot, persistOptions)
    : persistPartialGraph(dbOrPath, snapshot, persistOptions);
  emitDiagnostic(options, {
    stage: "persistence",
    status: "completed",
    channel: "stderr",
    elapsedMs: Math.round(performance.now() - persistenceStartedAt),
    filesScanned: scanPaths.length,
    affectedFileCount: reconcilePaths.length,
  });
  const result = makeUpdateResult({
    changes,
    changedFiles: changes.map((change) => change.path),
    scannedFiles: scanPaths,
    affectedFiles: reconcilePaths,
    previous,
    conflict,
    fallbackReason: undefined,
    counts,
    graphFileCount,
    repositoryFileCount: Math.max(repositoryFileCount, graphFileCount),
    startedAt,
    dbOrPath,
    batches: 1,
    memoryLimitMiB: options.memoryLimitMiB ?? null,
  });
  emitDiagnostic(options, {
    stage: "complete",
    status: "completed",
    channel: "stderr",
    elapsedMs: result.benchmark.elapsedMs,
    filesScanned: result.filesScanned,
    affectedFileCount: result.affectedFileCount,
  });
  return result;
}

function runFullScanUpdate(
  dbOrPath: Database | string,
  project: Project,
  files: readonly string[],
  changes: readonly import("./contract").NormalizedChangedFile[],
  options: RunUpdateOptions,
  currentVersion: string,
  projectRoot: string,
  previous: UpdateCounts,
  graphFileCount: number,
  repositoryFileCount: number,
  conflict: boolean,
  fallbackReason: UpdateFallbackReason,
  candidateFiles: readonly string[],
  candidateAffectedFiles: readonly string[],
  startedAt: number,
): RunUpdateResult {
  const requestedPaths = candidateFiles.length > 0
    ? candidateFiles
    : [...project.getSourceFiles().map((sourceFile) => sourceFile.getFilePath()), ...files];
  const sourceFiles = [...new Set(requestedPaths.map((filePath) => resolve(filePath)))]
    .filter((filePath) => existsSync(filePath))
    .sort();
  const ceiling = updateFileCeiling();
  if (sourceFiles.length > ceiling) {
    throw new Error(
      `update closure exceeds REPO_GRAPH_UPDATE_MAX_FILES=${ceiling}; run repo-graph scan`,
    );
  }
  const reconcilePaths = [...new Set([
    ...candidateAffectedFiles,
    ...changes.map((change) => change.path),
  ].map((filePath) => resolve(filePath)))];
  const ownership = mergeOwnership(readOwnership(dbOrPath), options.packageMap);
  const packageMap = packageMapForPaths(projectRoot, sourceFiles, ownership);
  emitDiagnostic(options, {
    stage: "fallback",
    status: "fallback",
    channel: "stderr",
    message: `full-scan fallback: ${fallbackReason}`,
  });
  const scan = scanSourceFilesInBatches(sourceFiles, projectRoot, packageMap);
  checkMemoryBudget(
    "update-scan",
    options.memory ?? { limitBytes: bytesForMemoryLimit(options.memoryLimitMiB) },
  );
  const snapshot = scan.snapshot;
  const customEdges = appendCustomEdges(
    snapshot,
    options.customEdgeDefs,
    dbOrPath,
    new Set(reconcilePaths),
  );
  const configuredEdgeTypes = [...new Set((options.customEdgeDefs ?? []).map((def) => def.type))]
    .filter((type) => !SCANNER_EDGE_TYPES.includes(type as EdgeType));
  if (configuredEdgeTypes.length > 0) snapshot.edges.push(...customEdges);
  const persistOptions = {
    projectRoot,
    packageMap,
    commitSha: options.commitSha,
    schemaVersion: currentVersion,
    reconcileFilePaths: reconcilePaths,
    changedFilePaths: changes.map((change) => change.path),
    deletedFilePaths: changes.filter((change) => !existsSync(change.path)).map((change) => change.path),
    ...(configuredEdgeTypes.length > 0
      ? { configuredEdges: { types: configuredEdgeTypes, edges: customEdges } }
      : {}),
  };
  checkMemoryBudget("reach-rebuild", {
    limitBytes: bytesForMemoryLimit(options.memoryLimitMiB),
  });
  const counts = typeof dbOrPath === "string"
    ? persistPartialSnapshotAtomically(dbOrPath, snapshot, persistOptions)
    : persistPartialGraph(dbOrPath, snapshot, persistOptions);
  const result = makeUpdateResult({
    changes,
    changedFiles: changes.map((change) => change.path),
    scannedFiles: sourceFiles,
    affectedFiles: reconcilePaths,
    previous,
    conflict,
    fallbackReason,
    counts,
    graphFileCount,
    repositoryFileCount: Math.max(repositoryFileCount, graphFileCount, sourceFiles.length),
    startedAt,
    dbOrPath,
    batches: scan.batches,
    memoryLimitMiB: options.memoryLimitMiB ?? null,
  });
  emitDiagnostic(options, {
    stage: "complete",
    status: "completed",
    channel: "stderr",
    elapsedMs: result.benchmark.elapsedMs,
    filesScanned: result.filesScanned,
    affectedFileCount: result.affectedFileCount,
  });
  return result;
}

function addRequestedSourceFiles(project: Project, files: string[]): void {
  for (const file of files) {
    const absolute = resolve(file);
    if (!existsSync(absolute) || !/\.(?:[cm]?[jt]sx?)$/.test(absolute)) continue;
    if (project.getSourceFile(absolute)) continue;
    try {
      project.addSourceFileAtPath(absolute);
    } catch {
      // The subsequent full scan will still publish the existing project state.
    }
  }
}

function prepareBoundedProject(project: Project, filePaths: readonly string[]): void {
  const wanted = new Set(filePaths.map((filePath) => resolve(filePath)));
  for (const sourceFile of [...project.getSourceFiles()]) {
    project.removeSourceFile(sourceFile);
  }
  for (const filePath of [...wanted].sort()) {
    if (!existsSync(filePath)) continue;
    try {
      project.addSourceFileAtPath(filePath);
    } catch {
      // The scanner will report any genuinely unreadable source in its own path.
    }
  }
}

function ensureFullProject(project: Project, projectRoot: string): Project {
  if (project.getSourceFiles().length > 0) return project;
  const tsConfigPath = resolve(projectRoot, "tsconfig.json");
  if (existsSync(tsConfigPath)) return new Project({ tsConfigFilePath: tsConfigPath });
  const fallback = new Project();
  fallback.addSourceFilesAtPaths(resolve(projectRoot, "**/*.ts"));
  fallback.addSourceFilesAtPaths(resolve(projectRoot, "**/*.tsx"));
  return fallback;
}

/**
 * Return whether a deleted file keeps edges from files the closure cannot rescan.
 *
 * A bounded update replaces the edges of the files it scans. The edges of a
 * file that the closure did not admit keep their stored rows, so the import
 * classification of a deleted target stays stale and the result differs from
 * a clean scan. The full-scan fallback publishes the clean result instead.
 *
 * @param db Persisted graph that holds the rows before the update.
 * @param changes Normalized explicit file changes.
 * @param closure Bounded closure discovered for the update.
 * @returns Whether the closure cannot reproduce the result of a clean scan.
 */
function closureCannotRescanDeletedTargets(
  db: Database,
  changes: readonly import("./contract").NormalizedChangedFile[],
  closure: IncrementalClosure,
): boolean {
  const deletedPaths = changes
    .filter((change) => change.kind === "deleted")
    .map((change) => change.path);
  if (deletedPaths.length === 0) return false;
  const scannedPaths = new Set(closure.scannedFiles.map((filePath) => resolve(filePath)));
  for (const path of deletedPaths) {
    const nodeIds = (db.prepare("SELECT id FROM nodes WHERE file_path = ?").all(path) as Array<{ id: string }>)
      .map((row) => row.id);
    if (nodeIds.length === 0) continue;
    const sources = db.prepare(
      `SELECT DISTINCT source FROM edges WHERE target IN (${nodeIds.map(() => "?").join(",")})`,
    ).all(...nodeIds) as Array<{ source: string }>;
    for (const row of sources) {
      const sourceRow = db.prepare("SELECT file_path FROM nodes WHERE id = ?").get(row.source) as
        { file_path: string } | undefined;
      const sourcePath = sourceRow?.file_path ?? "";
      if (sourcePath === "" || !scannedPaths.has(resolve(sourcePath))) return true;
    }
  }
  return false;
}

function readOwnership(dbOrPath: Database | string): Map<string, string | null> {
  if (typeof dbOrPath === "string") {
    if (!existsSync(dbOrPath)) return new Map();
    const db = new Database(dbOrPath);
    try {
      return readStoredOwnership(db);
    } finally {
      db.close();
    }
  }
  try {
    return readStoredOwnership(dbOrPath);
  } catch {
    return new Map();
  }
}

function mergeOwnership(
  persisted: ReadonlyMap<string, string | null | undefined>,
  provided?: ReadonlyMap<string, string | null | undefined>,
): Map<string, string | null | undefined> {
  const result = new Map(persisted);
  for (const [filePath, packageId] of provided ?? []) result.set(resolve(filePath), packageId);
  return result;
}

function emitDiagnostic(options: RunUpdateOptions, event: UpdateDiagnosticEvent): void {
  options.onDiagnostic?.(event);
}

function getGraphFileCount(db: Database): number {
  try {
    const row = db.prepare("SELECT COUNT(*) AS c FROM files").get() as { c: number } | undefined;
    if (row && row.c > 0) return row.c;
    const fallback = db.prepare("SELECT COUNT(DISTINCT file_path) AS c FROM nodes WHERE file_path <> ''").get() as { c: number } | undefined;
    return fallback?.c ?? 0;
  } catch {
    return 0;
  }
}

function getRowCounts(dbOrPath: Database | string): { nodes: number; edges: number; files: number; ftsRows: number } {
  const db = typeof dbOrPath === "string" ? new Database(dbOrPath) : dbOrPath;
  try {
    const count = (sql: string): number => {
      try {
        return Number((db.prepare(sql).get() as { c: number } | undefined)?.c ?? 0);
      } catch {
        return 0;
      }
    };
    return {
      nodes: count("SELECT COUNT(*) AS c FROM nodes"),
      edges: count("SELECT COUNT(*) AS c FROM edges"),
      files: count("SELECT COUNT(*) AS c FROM files"),
      ftsRows: count("SELECT COUNT(*) AS c FROM nodes_fts"),
    };
  } finally {
    if (typeof dbOrPath === "string") db.close();
  }
}

function fullMutationCounts(
  snapshot: GraphSnapshot,
  sourceFiles: readonly string[],
  changes: readonly import("./contract").NormalizedChangedFile[],
): ReconciliationMutationCounts {
  return {
    nodesDeleted: 0,
    nodesInserted: snapshot.nodes.length,
    edgesDeleted: 0,
    edgesInserted: snapshot.edges.length,
    filesUpdated: sourceFiles.filter((filePath) => existsSync(filePath)).length,
    filesDeleted: changes.filter((change) => !existsSync(change.path)).length,
    ftsRowsUpdated: snapshot.nodes.length,
    documentationRowsUpdated: snapshot.nodes.filter((node) => !!node.documentation).length,
    placeholdersReconciled: snapshot.nodes.filter((node) => node.filePath === "").length,
    packageOwnershipUpdated: snapshot.nodes.filter((node) => !!node.packageId).length,
  };
}

function updateClosureBudget(
  supplied?: ReconciliationClosureBudget,
): ReconciliationClosureBudget {
  const base = supplied ?? DEFAULT_RECONCILIATION_CLOSURE_BUDGET;
  const raw = process.env.REPO_GRAPH_MAX_RELATIONSHIP_OWNERS;
  if (raw === undefined || raw.trim() === "") return base;
  const maxRelationshipOwners = Number(raw);
  if (!Number.isSafeInteger(maxRelationshipOwners) || maxRelationshipOwners < 0) {
    throw new Error("Usage: REPO_GRAPH_MAX_RELATIONSHIP_OWNERS must be a non-negative integer");
  }
  return { ...base, maxRelationshipOwners };
}

function updateFileCeiling(): number {
  const raw = process.env.REPO_GRAPH_UPDATE_MAX_FILES;
  if (raw === undefined || raw.trim() === "") return 10_000;
  const ceiling = Number(raw);
  if (!Number.isSafeInteger(ceiling) || ceiling < 1) {
    throw new Error("Usage: REPO_GRAPH_UPDATE_MAX_FILES must be a positive integer");
  }
  return ceiling;
}

function makeUpdateResult(input: {
  changes: readonly import("./contract").NormalizedChangedFile[];
  changedFiles: readonly string[];
  scannedFiles: readonly string[];
  affectedFiles: readonly string[];
  previous: { nodes: number; edges: number };
  conflict: boolean;
  fallbackReason?: UpdateFallbackReason;
  counts: PartialPersistResult | ReconciliationMutationCounts;
  graphFileCount: number;
  repositoryFileCount: number;
  startedAt: number;
  dbOrPath: Database | string;
  batches: number;
  memoryLimitMiB: number | null;
}): RunUpdateResult {
  const counts = input.counts;
  const fallback = input.fallbackReason
    ? { reason: input.fallbackReason, message: `full-scan fallback: ${input.fallbackReason}` }
    : undefined;
  const mutations: ReconciliationMutationCounts = {
    nodesDeleted: counts.nodesDeleted,
    nodesInserted: counts.nodesInserted,
    edgesDeleted: counts.edgesDeleted,
    edgesInserted: counts.edgesInserted,
    filesUpdated: counts.filesUpdated,
    filesDeleted: counts.filesDeleted,
    ftsRowsUpdated: counts.ftsRowsUpdated,
    documentationRowsUpdated: counts.documentationRowsUpdated,
    placeholdersReconciled: counts.placeholdersReconciled,
    packageOwnershipUpdated: counts.packageOwnershipUpdated,
  };
  const rowCounts = getRowCounts(input.dbOrPath);
  const changedFiles = [...input.changedFiles].sort();
  const scannedFiles = [...input.scannedFiles].sort();
  const affectedFiles = [...input.affectedFiles].sort();
  const elapsedMs = Math.max(0, Math.round(performance.now() - input.startedAt));
  const result: RunUpdateResult = {
    mode: input.fallbackReason ? "full-rescan" : "incremental",
    conflict: input.conflict,
    fallbackToFullScan: !!input.fallbackReason,
    metadataWritten: true,
    filesUpdated: mutations.filesUpdated,
    filesDeleted: input.changes.filter((change) => !existsSync(change.path)).length,
    nodesDeleted: mutations.nodesDeleted || input.previous.nodes,
    nodesInserted: mutations.nodesInserted,
    edgesDeleted: mutations.edgesDeleted || input.previous.edges,
    edgesInserted: mutations.edgesInserted,
    filesScanned: scannedFiles.length,
    affectedFileCount: affectedFiles.length,
    mutations,
    changedFiles,
    scannedFiles,
    affectedFiles,
    benchmark: {
      repositoryFileCount: Math.max(input.repositoryFileCount, input.graphFileCount),
      graphFileCount: input.graphFileCount,
      changedFileCount: changedFiles.length,
      affectedFileCount: affectedFiles.length,
      scannedFileCount: scannedFiles.length,
      elapsedMs,
      peakRssBytes: process.memoryUsage().rss,
      rowCounts,
      fallback: !!input.fallbackReason,
      batches: input.batches,
      maxActiveProjects: 1,
      memoryLimitMiB: input.memoryLimitMiB,
    },
    atomicity: {
      transactionallyPublished: true,
      rollbackOnFailure: true,
      preservesUnchangedRows: true,
      mutationCounts: mutations,
    },
  };
  if (fallback) {
    result.fallback = fallback;
    result.fallbackReason = fallback.reason;
  }
  return result;
}

function bytesForMemoryLimit(limitMiB: number | null | undefined): number | null {
  if (limitMiB === undefined || limitMiB === null) return limitMiB ?? null;
  return limitMiB * 1024 * 1024;
}

function inspectUpdateStats(db: Database, files: string[]): { nodes: number; edges: number } {
  let nodes = 0;
  let edges = 0;
  for (const file of files.map((path) => resolve(path))) {
    nodes += ((db.prepare("SELECT COUNT(*) AS c FROM nodes WHERE file_path = ?").get(file) as { c: number } | undefined)?.c ?? 0);
    edges += ((db.prepare(`SELECT COUNT(*) AS c FROM edges WHERE source IN (SELECT id FROM nodes WHERE file_path = ?) OR target IN (SELECT id FROM nodes WHERE file_path = ?)`).get(file, file) as { c: number } | undefined)?.c ?? 0);
  }
  return { nodes, edges };
}

function getMetadataRootFromProject(project: Project): string | undefined {
  const first = project.getSourceFiles()[0]?.getFilePath();
  return first ? resolve(first, "..", "..") : undefined;
}

function appendCustomEdges(
  snapshot: { nodes: GraphNode[]; edges: GraphEdge[] },
  defs: CustomEdgeDef[] | undefined,
  dbOrPath?: Database | string,
  reconcilePaths?: ReadonlySet<string>,
): GraphEdge[] {
  if (!defs || defs.length === 0) return [];
  const existingNodes = dbOrPath ? readGraphNodes(dbOrPath, defs) : [];
  const existingEdges = dbOrPath ? readGraphEdges(dbOrPath) : [];
  // The reconciled files contribute their current nodes through the snapshot.
  // Their stored nodes are stale and would add edges to symbols that no
  // longer exist.
  const keptNodes = reconcilePaths
    ? existingNodes.filter((node) => !reconcilePaths.has(node.filePath))
    : existingNodes;
  const allNodes = mergeGraphNodes(snapshot.nodes, keptNodes);
  const allEdges = [...existingEdges, ...snapshot.edges.filter((edge) => edge.type === "imports")];
  return applyCustomEdges(allNodes, defs, allEdges);
}

function readGraphNodes(dbOrPath: Database | string, defs: readonly CustomEdgeDef[]): GraphNode[] {
  const db = typeof dbOrPath === "string" ? new Database(dbOrPath) : dbOrPath;
  try {
    const types = [...new Set(defs.flatMap((def) => [def.sourceType, def.targetType]))];
    if (types.length === 0) return [];
    const rows = db.prepare(`
      SELECT id, type, name, file_path, line_start, line_end, summary, documentation,
             tags, complexity, language_notes, layer_id, package_id
      FROM nodes WHERE type IN (${types.map(() => "?").join(",")})
    `).all(...types) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      type: String(row.type) as GraphNode["type"],
      name: String(row.name),
      filePath: String(row.file_path),
      lineStart: (row.line_start as number | null | undefined) ?? undefined,
      lineEnd: (row.line_end as number | null | undefined) ?? undefined,
      summary: (row.summary as string | null | undefined) ?? undefined,
      documentation: parseJsonObject(row.documentation),
      tags: parseJsonArray(row.tags),
      complexity: (row.complexity as GraphNode["complexity"] | null | undefined) ?? undefined,
      languageNotes: (row.language_notes as string | null | undefined) ?? undefined,
      layerId: (row.layer_id as string | null | undefined) ?? undefined,
      packageId: (row.package_id as string | null | undefined) ?? undefined,
    }));
  } finally {
    if (typeof dbOrPath === "string") db.close();
  }
}

function readGraphEdges(dbOrPath: Database | string): GraphEdge[] {
  const db = typeof dbOrPath === "string" ? new Database(dbOrPath) : dbOrPath;
  try {
    return db.prepare(
      "SELECT source, target, type, direction, weight, metadata FROM edges WHERE type = 'imports'",
    ).all() as GraphEdge[];
  } finally {
    if (typeof dbOrPath === "string") db.close();
  }
}

function mergeGraphNodes(scanned: GraphNode[], persisted: GraphNode[]): GraphNode[] {
  const byId = new Map(persisted.map((node) => [node.id, node]));
  for (const node of scanned) byId.set(node.id, node);
  return [...byId.values()];
}

function parseJsonArray(value: unknown): string[] | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : undefined;
  } catch {
    return undefined;
  }
}

function parseJsonObject(value: unknown): GraphNode["documentation"] {
  if (typeof value !== "string") return undefined;
  try {
    return JSON.parse(value) as GraphNode["documentation"];
  } catch {
    return undefined;
  }
}

/** Read metadata defensively — returns undefined if the meta table is missing. */
function safeGetMetadata(db: Database): ReturnType<typeof getMetadata> {
  try {
    return getMetadata(db);
  } catch {
    return undefined;
  }
}

interface MetadataState {
  /** Whether the `meta` table itself exists. */
  metaTableExists: boolean;
  /** Decoded metadata row, or `undefined` if no row exists. */
  metadata: ReturnType<typeof getMetadata>;
}

/**
 * Inspect the DB for metadata. Distinguishes three states:
 *  - meta table does not exist (broken schema)
 *  - meta table exists but no graph metadata row (fresh DB)
 *  - graph metadata row present (with possible schema-version mismatch)
 */
function detectMetadataState(db: Database): MetadataState {
  let metaTableExists = true;
  try {
    db.prepare("SELECT 1 FROM meta LIMIT 1").get();
  } catch (err) {
    if (err instanceof Error && err.message.includes("no such table")) {
      metaTableExists = false;
    } else {
      throw err;
    }
  }
  if (!metaTableExists) {
    return { metaTableExists: false, metadata: undefined };
  }
  const metadata = safeGetMetadata(db);
  return { metaTableExists: true, metadata };
}
