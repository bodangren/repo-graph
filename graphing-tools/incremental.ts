import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "fs";
import { basename, dirname, relative, resolve } from "path";
import type {
  ChangedFileKind,
  NormalizedChangedFile,
  ReconciliationClosureBudget,
  ReconciliationFileRole,
} from "./contract";

/** One file in the bounded update scan and the reason it was included. */
export interface IncrementalFileEntry {
  path: string;
  roles: ReconciliationFileRole[];
  causes: string[];
}

/** Bounded source sets used by incremental scanning and persistence. */
export interface IncrementalClosure {
  changes: NormalizedChangedFile[];
  changedFiles: string[];
  /** Files whose graph-owned rows and outgoing relationships are reconciled. */
  affectedFiles: IncrementalFileEntry[];
  /** Affected files plus read-only import dependencies needed for resolution. */
  scannedFiles: string[];
  /** Files scanned only as symbol/import context and therefore not rewritten. */
  dependencyFiles: string[];
  budget: ReconciliationClosureBudget;
  withinBudget: boolean;
  unsafeReason?: string;
}

const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/i;

interface StoredNode {
  id: string;
  file_path: string;
  package_id: string | null;
}

/**
 * Normalize explicit update paths and classify their current graph state.
 *
 * @param db Persisted graph used to distinguish additions from edits/deletes.
 * @param files User-supplied paths, possibly relative or duplicated.
 * @returns Deterministically ordered changed-file records.
 */
export function normalizeChangedFiles(db: Database, files: readonly string[]): NormalizedChangedFile[] {
  const unique = new Set(files.map((filePath) => resolve(filePath)));
  const result: NormalizedChangedFile[] = [];
  for (const path of [...unique].sort()) {
    const persisted = hasPersistedFile(db, path);
    const kind: ChangedFileKind = existsSync(path)
      ? (persisted ? "edited" : "added")
      : (persisted ? "deleted" : "deleted");
    result.push({ path, kind });
  }
  return result;
}

/**
 * Discover the bounded reconciliation and scan closure from persisted edges.
 *
 * Reverse traversal admits every source file whose graph relationships target
 * a changed file. Forward traversal admits import targets as read-only symbol
 * context so calls and custom relationships can be reconstructed without
 * scanning unrelated source files.
 *
 * @param db Persisted graph containing nodes and relationships.
 * @param changes Normalized explicit file changes.
 * @param budget Maximum closure size and traversal depth.
 * @param projectRoot Optional root used to reject unsafe path escapes.
 * @returns A deterministic bounded closure and safety status.
 */
export function discoverIncrementalClosure(
  db: Database,
  changes: readonly NormalizedChangedFile[],
  budget: ReconciliationClosureBudget,
  projectRoot?: string,
): IncrementalClosure {
  const changedFiles = changes.map((change) => change.path).sort();
  const affected = new Map<string, IncrementalFileEntry>();
  const dependencies = new Map<string, IncrementalFileEntry>();
  const unsafeReason = validateChangedPaths(changedFiles, projectRoot, budget);

  for (const change of changes) {
    addEntry(affected, change.path, ["changed"], [change.kind]);
  }

  const relationshipQueue = changedFiles.map((path) => ({ path, depth: 0 }));
  const seenRelationshipPaths = new Set(changedFiles);
  const seenRelationshipOwners = new Set<string>();
  let relationshipOwnerCount = 0;
  while (relationshipQueue.length > 0) {
    const current = relationshipQueue.shift()!;
    if (current.depth >= budget.maxDepth) continue;
    const targetNodeIds = nodeIdsForPath(db, current.path);
    if (targetNodeIds.length === 0) continue;
    const owners = relationshipOwners(db, targetNodeIds);
    for (const owner of owners) {
      if (!owner.filePath || owner.filePath === current.path) continue;
      const ownerIdentity = `${owner.filePath}\u0000${owner.source}`;
      if (seenRelationshipOwners.has(ownerIdentity)) continue;
      seenRelationshipOwners.add(ownerIdentity);
      relationshipOwnerCount++;
      if (relationshipOwnerCount > budget.maxRelationshipOwners) break;
      addEntry(affected, owner.filePath, [owner.type === "imports" ? "reverse-importer" : "relationship-owner"], [owner.source]);
      if (seenRelationshipPaths.has(owner.filePath)) continue;
      seenRelationshipPaths.add(owner.filePath);
      relationshipQueue.push({ path: owner.filePath, depth: current.depth + 1 });
    }
    if (relationshipOwnerCount > budget.maxRelationshipOwners) break;
  }

  // Relationship owners are rescanned as part of the owned closure. Their
  // persisted imports are also required as read-only context so symbol and
  // cross-boundary relationship repair has the same inputs as a clean scan.
  const dependencyQueue = [...affected.keys()].map((path) => ({ path, depth: 0 }));
  const seenDependencyPaths = new Set<string>();
  while (dependencyQueue.length > 0) {
    const current = dependencyQueue.shift()!;
    if (current.depth >= budget.maxDepth) continue;
    const sourceNodeIds = nodeIdsForPath(db, current.path);
    if (sourceNodeIds.length === 0) continue;
    for (const dependency of importDependencies(db, sourceNodeIds)) {
      if (!dependency.filePath || !existsSync(dependency.filePath)) continue;
      if (affected.has(dependency.filePath)) {
        if (!seenDependencyPaths.has(dependency.filePath)) {
          seenDependencyPaths.add(dependency.filePath);
          dependencyQueue.push({ path: dependency.filePath, depth: current.depth + 1 });
        }
        continue;
      }
      addEntry(dependencies, dependency.filePath, ["relationship-owner"], [dependency.source]);
      if (seenDependencyPaths.has(dependency.filePath)) continue;
      seenDependencyPaths.add(dependency.filePath);
      dependencyQueue.push({ path: dependency.filePath, depth: current.depth + 1 });
    }
  }

  // The persisted graph cannot describe imports introduced by an edited or
  // added file until that file has been scanned. Resolve those live imports
  // syntactically and admit only their bounded targets as read-only context.
  const liveQueue = changedFiles.map((path) => ({ path, depth: 0 }));
  const seenLivePaths = new Set<string>();
  while (liveQueue.length > 0) {
    const current = liveQueue.shift()!;
    if (current.depth >= budget.maxDepth || seenLivePaths.has(current.path)) continue;
    seenLivePaths.add(current.path);
    for (const dependency of liveImportDependencies(current.path)) {
      if (affected.has(dependency)) {
        if (!seenLivePaths.has(dependency)) liveQueue.push({ path: dependency, depth: current.depth + 1 });
        continue;
      }
      addEntry(dependencies, dependency, ["relationship-owner"], [current.path]);
      if (!seenLivePaths.has(dependency)) liveQueue.push({ path: dependency, depth: current.depth + 1 });
    }
  }

  const affectedFiles = [...affected.values()].sort((left, right) => left.path.localeCompare(right.path));
  const dependencyFiles = [...dependencies.keys()].sort();
  const scannedFiles = [...new Set([...affectedFiles.map((entry) => entry.path), ...dependencyFiles])].sort();
  const withinBudget = !unsafeReason
    && relationshipOwnerCount <= budget.maxRelationshipOwners
    && affectedFiles.length <= budget.maxFiles
    && scannedFiles.length <= budget.maxFiles;

  return {
    changes: [...changes].sort((left, right) => left.path.localeCompare(right.path)),
    changedFiles,
    affectedFiles,
    scannedFiles,
    dependencyFiles,
    budget,
    withinBudget,
    ...(unsafeReason ? { unsafeReason } : {}),
  };
}

/**
 * Build package ownership for only the paths participating in a scan.
 *
 * @param projectRoot Project root containing optional nested tsconfigs.
 * @param filePaths Paths requiring ownership labels.
 * @param existing Optional ownership values from the persisted graph.
 * @returns A path-to-package map with deepest-tsconfig precedence.
 */
export function packageMapForPaths(
  projectRoot: string | undefined,
  filePaths: readonly string[],
  existing?: ReadonlyMap<string, string | null | undefined>,
): Map<string, string> {
  const root = projectRoot ? resolve(projectRoot) : undefined;
  return new Map([...new Set(filePaths.map((filePath) => resolve(filePath)))].sort().map((filePath) => {
    const persisted = existing?.get(filePath);
    return [filePath, persisted || deepestPackageForFile(filePath, root) || "root"] as const;
  }));
}

/**
 * Read persisted node rows for a set of paths.
 *
 * @param dbOrPath Persisted graph database or its filesystem path.
 * @param filePaths Paths whose node rows are requested.
 * @returns Node rows in stable ID order.
 */
export function readStoredNodesForPaths(dbOrPath: Database | string, filePaths: readonly string[]): StoredNode[] {
  const paths = [...new Set(filePaths.map((filePath) => resolve(filePath)))];
  if (paths.length === 0) return [];
  const db = typeof dbOrPath === "string" ? new Database(dbOrPath) : dbOrPath;
  try {
    const placeholders = paths.map(() => "?").join(",");
    return db.prepare(
      `SELECT id, file_path, package_id FROM nodes WHERE file_path IN (${placeholders}) ORDER BY id`,
    ).all(...paths) as StoredNode[];
  } finally {
    if (typeof dbOrPath === "string") db.close();
  }
}

/**
 * Read all persisted node ownership labels without loading source files.
 *
 * @param db Persisted graph database.
 * @returns File-to-package ownership entries.
 */
export function readStoredOwnership(db: Database): Map<string, string | null> {
  const rows = db.prepare(
    "SELECT file_path, package_id FROM nodes WHERE file_path <> '' ORDER BY file_path",
  ).all() as Array<{ file_path: string; package_id: string | null }>;
  const result = new Map<string, string | null>();
  for (const row of rows) {
    if (!result.has(row.file_path)) result.set(row.file_path, row.package_id);
  }
  return result;
}

function addEntry(
  entries: Map<string, IncrementalFileEntry>,
  path: string,
  roles: ReconciliationFileRole[],
  causes: string[],
): void {
  const existing = entries.get(path);
  if (existing) {
    existing.roles = [...new Set([...existing.roles, ...roles])].sort() as ReconciliationFileRole[];
    existing.causes = [...new Set([...existing.causes, ...causes])].sort();
    return;
  }
  entries.set(path, {
    path,
    roles: [...new Set(roles)].sort() as ReconciliationFileRole[],
    causes: [...new Set(causes)].sort(),
  });
}

function hasPersistedFile(db: Database, filePath: string): boolean {
  try {
    const node = db.prepare("SELECT 1 AS present FROM nodes WHERE file_path = ? LIMIT 1").get(filePath) as { present: number } | undefined;
    if (node) return true;
    const file = db.prepare("SELECT 1 AS present FROM files WHERE path = ? LIMIT 1").get(filePath) as { present: number } | undefined;
    return !!file;
  } catch {
    return false;
  }
}

function nodeIdsForPath(db: Database, filePath: string): string[] {
  try {
    return (db.prepare("SELECT id FROM nodes WHERE file_path = ? ORDER BY id").all(filePath) as Array<{ id: string }>).map((row) => row.id);
  } catch {
    return [];
  }
}

function relationshipOwners(db: Database, targetIds: readonly string[]): Array<{ filePath: string; source: string; type: string }> {
  if (targetIds.length === 0) return [];
  const placeholders = targetIds.map(() => "?").join(",");
  const rows = db.prepare(`
    SELECT sourceNode.file_path AS filePath, edges.source AS source, edges.type AS type
    FROM edges
    JOIN nodes AS sourceNode ON sourceNode.id = edges.source
    WHERE edges.target IN (${placeholders}) AND sourceNode.file_path <> ''
    ORDER BY filePath, source, type
  `).all(...targetIds) as Array<{ filePath: string; source: string; type: string }>;
  return rows;
}

function importDependencies(db: Database, sourceIds: readonly string[]): Array<{ filePath: string; source: string }> {
  if (sourceIds.length === 0) return [];
  const placeholders = sourceIds.map(() => "?").join(",");
  const rows = db.prepare(`
    SELECT targetNode.file_path AS filePath, edges.source AS source
    FROM edges
    JOIN nodes AS targetNode ON targetNode.id = edges.target
    WHERE edges.source IN (${placeholders})
      AND edges.type = 'imports'
      AND targetNode.file_path <> ''
    ORDER BY filePath, source
  `).all(...sourceIds) as Array<{ filePath: string; source: string }>;
  return rows;
}

function validateChangedPaths(
  paths: readonly string[],
  projectRoot: string | undefined,
  budget: ReconciliationClosureBudget,
): string | undefined {
  if (!Number.isInteger(budget.maxFiles) || budget.maxFiles <= 0) return "invalid maxFiles budget";
  if (!Number.isInteger(budget.maxDepth) || budget.maxDepth < 0) return "invalid maxDepth budget";
  if (!Number.isInteger(budget.maxRelationshipOwners) || budget.maxRelationshipOwners < 0) return "invalid relationship-owner budget";
  if (!projectRoot) return undefined;
  const root = resolve(projectRoot);
  for (const path of paths) {
    const rel = relative(root, path);
    if (rel === "" || rel.startsWith("..") || rel.startsWith("../") || rel.startsWith("..\\")) {
      return `path outside project root: ${path}`;
    }
    if (!SOURCE_EXTENSIONS.test(path)) {
      return `unsupported source path: ${path}`;
    }
  }
  return undefined;
}

function deepestPackageForFile(filePath: string, projectRoot: string | undefined): string | undefined {
  const root = projectRoot ? resolve(projectRoot) : undefined;
  let directory = dirname(filePath);
  let best: string | undefined;
  while (true) {
    const configPath = resolve(directory, "tsconfig.json");
    if (existsSync(configPath)) {
      best = root && directory === root ? "root" : basename(directory);
      break;
    }
    if (root && directory === root) break;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return best;
}

function liveImportDependencies(filePath: string): string[] {
  let source: string;
  try {
    source = readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const specifiers = new Set<string>();
  const patterns = [
    /\bimport\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+(?:[^;]*?\s+from\s+)["']([^"']+)["']/g,
    /\b(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (match[1]?.startsWith(".")) specifiers.add(match[1]);
    }
  }
  const result = new Set<string>();
  for (const specifier of specifiers) {
    const base = resolve(dirname(filePath), specifier);
    for (const suffix of ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".d.ts", "/index.ts", "/index.tsx", "/index.mts", "/index.cts"]) {
      const candidate = base + suffix;
      if (SOURCE_EXTENSIONS.test(candidate) && existsSync(candidate)) {
        result.add(candidate);
        break;
      }
    }
  }
  return [...result].sort();
}
