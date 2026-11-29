import { Database } from "bun:sqlite";
import { IMPACT_TRAVERSAL_EDGE_TYPES } from "./contract";
import { getMeta, setMeta } from "./meta";
import { REACH_INDEX_SQL, REACH_TABLE_SQL } from "./schema";

/** Maximum dependency depth stored in the reach table. */
export const REACH_MAX_DEPTH = 3;

/**
 * Name of the column carrying the extra derivations of multi-route pairs.
 * Older graph databases may lack it; readers treat a missing column as
 * "no extras stored" and builders add it without touching existing rows.
 */
export const REACH_EXTRA_PATHS_COLUMN = "extra_paths";

/**
 * Separator joining middle node ids inside one stored derivation.
 * Node ids never contain this control character.
 */
export const REACH_MID_SEPARATOR = "\u001f";

/**
 * Return whether the database contains the additive reach table.
 *
 * @returns Whether the reach table exists.
 */
export function reachTableExists(db: Database): boolean {
  const row = db
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'reach'")
    .get() as { present: number } | undefined;
  return !!row;
}

/** Meta key holding the reach validity marker. */
export const REACH_STATE_KEY = "reach_state";

/** Format revision written into the validity marker. */
export const REACH_FORMAT = "2";

/**
 * Validity marker stored in the `meta` table.
 *
 * Writers set it only inside the transaction that finishes a complete
 * build or refresh, and clear it before any graph mutation. A reader
 * trusts the reach table only when the marker is present and matches.
 */
export interface ReachState {
  format: string;
  /** Reach row count at the end of the build or refresh. */
  reachRows: number;
  /** Sum of the reach depths at the end of the build or refresh. */
  depthSum: number;
  /** Node count at the end of the build or refresh. */
  nodes: number;
  /** True when the graph has a shape the table cannot reproduce. */
  unsafe: boolean;
}

/**
 * Read the reach validity marker.
 *
 * @param db Graph database to inspect.
 * @returns The parsed marker, or `undefined` when absent or malformed.
 */
export function readReachState(db: Database): ReachState | undefined {
  const raw = getMeta(db, REACH_STATE_KEY);
  if (raw === undefined) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<ReachState> | null;
    if (
      parsed && typeof parsed === "object"
      && typeof parsed.format === "string"
      && typeof parsed.reachRows === "number"
      && typeof parsed.depthSum === "number"
      && typeof parsed.nodes === "number"
      && typeof parsed.unsafe === "boolean"
    ) {
      return parsed as ReachState;
    }
  } catch {
    // A malformed marker is treated as absent.
  }
  return undefined;
}

/**
 * Clear the reach validity marker. Call this before any graph mutation
 * that does not refresh the reach table in the same transaction.
 *
 * @param db Graph database to update.
 * @returns Nothing.
 */
export function invalidateReachState(db: Database): void {
  try {
    db.prepare("DELETE FROM meta WHERE key = ?").run(REACH_STATE_KEY);
  } catch {
    // Databases without a meta table have no marker to clear.
  }
}

function countNodes(db: Database): number {
  return (db.prepare("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c;
}

function reachChecksum(db: Database): { rows: number; depthSum: number } {
  const row = db
    .prepare("SELECT COUNT(*) AS rows, COALESCE(SUM(depth), 0) AS depthSum FROM reach")
    .get() as { rows: number; depthSum: number };
  return row;
}

/**
 * Return whether the traversal edges hold a shape the table cannot
 * reproduce exactly. A traversal self-loop on a file node adds walks
 * that start or end at the changed file itself; the table stores no
 * rows for them, so such graphs answer from the BFS.
 *
 * @param db Graph database to inspect.
 * @returns Whether reach reads must be refused.
 */
export function hasUnsafeReachShape(db: Database): boolean {
  const placeholders = IMPACT_TRAVERSAL_EDGE_TYPES.map(() => "?").join(",");
  const row = db
    .prepare(
      `SELECT 1 AS present FROM edges e JOIN nodes n ON n.id = e.source
       WHERE e.source = e.target AND e.type IN (${placeholders}) AND n.type = 'file' LIMIT 1`
    )
    .get(...IMPACT_TRAVERSAL_EDGE_TYPES) as { present: number } | undefined;
  return !!row;
}

/**
 * Record that the reach table is complete for the current graph.
 * When the graph has an unsafe shape the table is emptied and the
 * marker states it, so readers answer from the BFS.
 *
 * Call this only inside the transaction that finished the build or
 * refresh.
 *
 * @param db Graph database to update.
 * @returns Nothing.
 */
export function finalizeReachState(db: Database): void {
  const unsafe = hasUnsafeReachShape(db);
  if (unsafe) db.exec("DELETE FROM reach");
  const checksum = reachChecksum(db);
  const state: ReachState = {
    format: REACH_FORMAT,
    reachRows: checksum.rows,
    depthSum: checksum.depthSum,
    nodes: countNodes(db),
    unsafe,
  };
  setMeta(db, REACH_STATE_KEY, JSON.stringify(state));
}

function hasExtraPathsColumn(db: Database): boolean {
  const columns = db.prepare("PRAGMA table_info(reach)").all() as Array<{ name: string }>;
  return columns.some((column) => column.name === REACH_EXTRA_PATHS_COLUMN);
}

/**
 * Return whether the reach table is proven complete and can answer a
 * bounded traversal. The table must carry the current-format validity
 * marker, must not be marked unsafe, must hold the `extra_paths`
 * column, and must match the recorded row count, depth sum, and node
 * count. A deleted or truncated table fails the check. A swap that keeps
 * every total stays invisible here; the read path then answers from the
 * BFS whenever a stored route cannot be rebuilt.
 *
 * @param db Graph database to inspect.
 * @param depth Requested traversal depth.
 * @returns Whether the table can answer the request.
 */
export function canUseReachTable(db: Database, depth: number): boolean {
  if (depth < 1 || depth > REACH_MAX_DEPTH || !reachTableExists(db)) return false;
  const state = readReachState(db);
  if (!state || state.format !== REACH_FORMAT || state.unsafe) return false;
  if (!hasExtraPathsColumn(db)) return false;
  if (countNodes(db) !== state.nodes) return false;
  const checksum = reachChecksum(db);
  return checksum.rows === state.reachRows && checksum.depthSum === state.depthSum;
}

/**
 * Add the `extra_paths` column to a reach table created before it existed.
 * Existing rows keep their values; the column starts NULL everywhere.
 *
 * @param db Graph database to migrate.
 * @returns Nothing.
 */
export function ensureReachExtraColumn(db: Database): void {
  const table = db
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'reach'")
    .get() as { present: number } | undefined;
  if (!table) return;
  const columns = db.prepare("PRAGMA table_info(reach)").all() as Array<{ name: string }>;
  if (columns.some((column) => column.name === REACH_EXTRA_PATHS_COLUMN)) return;
  db.exec(`ALTER TABLE reach ADD COLUMN ${REACH_EXTRA_PATHS_COLUMN} TEXT`);
}

/**
 * Rebuild every reach row from the current traversal edges.
 *
 * Pairs reachable by more than one route additionally store every
 * derivation's middle nodes in `extra_paths` so readers can reproduce
 * each BFS provenance path without touching `edges`.
 *
 * The validity marker is written last, inside the same transaction.
 * Graphs with an unsafe shape store no rows and are marked unsafe.
 *
 * @param db Graph database to rebuild.
 * @returns Number of stored source-target pairs.
 */
export function buildReachTable(db: Database): number {
  db.exec(REACH_TABLE_SQL);
  db.exec(REACH_INDEX_SQL);
  ensureReachExtraColumn(db);
  const rebuild = (): number => {
    invalidateReachState(db);
    db.exec("DELETE FROM reach");
    if (hasUnsafeReachShape(db)) {
      finalizeReachState(db);
      return 0;
    }
    const edgeTypes = [...IMPACT_TRAVERSAL_EDGE_TYPES];
    const placeholders = edgeTypes.map(() => "?").join(",");
    db.exec("CREATE TEMP TABLE deriv2(source TEXT, target TEXT, depth INTEGER, mid TEXT)");
    try {
      db.prepare(
        `INSERT INTO deriv2(source, target, depth, mid)
         SELECT source, target, 1, '' FROM edges
         WHERE type IN (${placeholders}) AND source <> target`
      ).run(...edgeTypes);
      db.prepare(
        `INSERT INTO deriv2(source, target, depth, mid)
         WITH RECURSIVE walk(source, target, depth, mid) AS (
           SELECT source, target, 1, ''
           FROM edges
           WHERE type IN (${placeholders}) AND source <> target
           UNION ALL
           SELECT walk.source, edge.target, walk.depth + 1,
             CASE WHEN walk.mid = '' THEN walk.target
               ELSE walk.mid || char(31) || walk.target END
           FROM walk
           JOIN edges edge ON edge.source = walk.target
           WHERE walk.depth < ? AND edge.type IN (${placeholders})
         )
         SELECT source, target, depth, mid FROM walk
         WHERE source <> target AND depth > 1`
      ).run(...edgeTypes, REACH_MAX_DEPTH, ...edgeTypes);
      db.exec("CREATE INDEX tmp_deriv2_st ON deriv2(source, target)");
      const inserted = db
        .prepare(
          `INSERT INTO reach (source, target, depth)
           SELECT source, target, MIN(depth) FROM deriv2 GROUP BY source, target`
        )
        .run();
      db.prepare(
        `UPDATE reach SET ${REACH_EXTRA_PATHS_COLUMN} = agg.j
         FROM (SELECT source, target, json_group_array(mid) AS j
               FROM deriv2 GROUP BY source, target HAVING COUNT(*) > 1) agg
         WHERE reach.source = agg.source AND reach.target = agg.target`
      ).run();
      finalizeReachState(db);
      return Number(inserted.changes);
    } finally {
      db.exec("DROP TABLE IF EXISTS deriv2");
      db.exec("DROP INDEX IF EXISTS tmp_deriv2_st");
    }
  };
  return db.inTransaction ? rebuild() : db.transaction(rebuild)();
}

/**
 * Refresh reach rows only for the supplied source nodes.
 *
 * Pair rows keep the existing minimum-depth semantics; `extra_paths`
 * is recomputed from the current edges for the same sources. This
 * function never writes the validity marker: the caller must supply
 * every source whose rows can change and then call
 * `finalizeReachState` inside the same transaction.
 *
 * @param db Graph database to refresh.
 * @param sourceIds Source nodes in the reconciled closure.
 * @returns Number of stored rows for the supplied sources.
 */
export function refreshReachTable(db: Database, sourceIds: readonly string[]): number {
  db.exec(REACH_TABLE_SQL);
  db.exec(REACH_INDEX_SQL);
  ensureReachExtraColumn(db);
  const uniqueSourceIds = [...new Set(sourceIds)].sort();
  if (uniqueSourceIds.length === 0) return 0;
  const refresh = (): number => {
    const remove = db.prepare("DELETE FROM reach WHERE source = ?");
    for (const source of uniqueSourceIds) remove.run(source);
    const insert = db.prepare("INSERT INTO reach (source, target, depth) VALUES (?, ?, ?)");
    let count = 0;
    for (const source of uniqueSourceIds) {
      for (const row of reachRowsForSource(db, source)) {
        insert.run(row.source, row.target, row.depth);
        count++;
      }
    }
    refreshExtraPaths(db, uniqueSourceIds);
    return count;
  };
  return db.inTransaction ? refresh() : db.transaction(refresh)();
}

/**
 * Recompute `extra_paths` for the supplied sources from current edges.
 *
 * Sources with a single derivation per pair keep NULL; pairs with more
 * than one derivation store every derivation's middle nodes.
 *
 * @param db Graph database to refresh.
 * @param sourceIds Source nodes whose extras are recomputed.
 * @returns Nothing.
 */
export function refreshExtraPaths(db: Database, sourceIds: readonly string[]): void {
  const uniqueSourceIds = [...new Set(sourceIds)].sort();
  if (uniqueSourceIds.length === 0) return;
  ensureReachExtraColumn(db);
  const CHUNK = 500;
  for (let offset = 0; offset < uniqueSourceIds.length; offset += CHUNK) {
    refreshExtraPathsChunk(db, uniqueSourceIds.slice(offset, offset + CHUNK));
  }
}

function refreshExtraPathsChunk(db: Database, uniqueSourceIds: string[]): void {
  const edgeTypes = [...IMPACT_TRAVERSAL_EDGE_TYPES];
  const placeholders = edgeTypes.map(() => "?").join(",");
  const sourceList = uniqueSourceIds.map(() => "?").join(",");
  db.exec("CREATE TEMP TABLE rderiv(source TEXT, target TEXT, mid TEXT)");
  try {
    db.prepare(
      `INSERT INTO rderiv(source, target, mid)
       SELECT source, target, '' FROM edges
       WHERE type IN (${placeholders}) AND source <> target AND source IN (${sourceList})`
    ).run(...edgeTypes, ...uniqueSourceIds);
    db.prepare(
      `INSERT INTO rderiv(source, target, mid)
       WITH RECURSIVE walk(source, target, depth, mid) AS (
         SELECT source, target, 1, ''
         FROM edges
         WHERE type IN (${placeholders}) AND source <> target AND source IN (${sourceList})
         UNION ALL
         SELECT walk.source, edge.target, walk.depth + 1,
           CASE WHEN walk.mid = '' THEN walk.target
             ELSE walk.mid || char(31) || walk.target END
         FROM walk
         JOIN edges edge ON edge.source = walk.target
         WHERE walk.depth < ? AND edge.type IN (${placeholders})
       )
       SELECT source, target, mid FROM walk
       WHERE source <> target AND depth > 1`
    ).run(...edgeTypes, ...uniqueSourceIds, REACH_MAX_DEPTH, ...edgeTypes);
    db.exec("CREATE INDEX tmp_rderiv_st ON rderiv(source, target)");
    const clear = db.prepare(
      `UPDATE reach SET ${REACH_EXTRA_PATHS_COLUMN} = NULL WHERE source IN (${sourceList})`
    );
    clear.run(...uniqueSourceIds);
    db.prepare(
      `UPDATE reach SET ${REACH_EXTRA_PATHS_COLUMN} = agg.j
       FROM (SELECT source, target, json_group_array(mid) AS j
             FROM rderiv GROUP BY source, target HAVING COUNT(*) > 1) agg
       WHERE reach.source IN (${sourceList})
         AND reach.source = agg.source AND reach.target = agg.target`
    ).run(...uniqueSourceIds);
  } finally {
    db.exec("DROP TABLE IF EXISTS rderiv");
    db.exec("DROP INDEX IF EXISTS tmp_rderiv_st");
  }
}

/**
 * Collect the seeds plus every node that reaches a seed within `hops`
 * traversal edges, following edges in reverse.
 *
 * A reach row of depth 3 changes only when one of its edges changes, so
 * the sources of every changed edge plus their ancestors within 2 hops
 * cover every row that can differ.
 *
 * @param db Graph database to inspect.
 * @param seeds Starting node ids.
 * @param hops Maximum reverse hops to follow.
 * @param cap Largest result size; a larger closure returns undefined.
 * @returns The closure, or `undefined` when it exceeds the cap.
 */
export function reachAncestors(
  db: Database,
  seeds: Iterable<string>,
  hops: number,
  cap: number
): Set<string> | undefined {
  const result = new Set<string>(seeds);
  if (result.size > cap) return undefined;
  const typePlaceholders = IMPACT_TRAVERSAL_EDGE_TYPES.map(() => "?").join(",");
  const CHUNK = 500;
  let frontier = [...result];
  for (let hop = 0; hop < hops && frontier.length > 0; hop++) {
    const next: string[] = [];
    for (let offset = 0; offset < frontier.length; offset += CHUNK) {
      const chunk = frontier.slice(offset, offset + CHUNK);
      const rows = db
        .prepare(
          `SELECT DISTINCT source FROM edges
           WHERE target IN (${chunk.map(() => "?").join(",")}) AND type IN (${typePlaceholders})`
        )
        .all(...chunk, ...IMPACT_TRAVERSAL_EDGE_TYPES) as Array<{ source: string }>;
      for (const row of rows) {
        if (result.has(row.source)) continue;
        result.add(row.source);
        if (result.size > cap) return undefined;
        next.push(row.source);
      }
    }
    frontier = next;
  }
  return result;
}

/** One reach row with its stored extra derivations. */
export interface ReachDerivation {
  source: string;
  target: string;
  depth: number;
  extraMids: string[] | null;
}

function readReachRows(
  db: Database,
  column: "source" | "target",
  ids: readonly string[],
  maxDepth: number
): ReachDerivation[] {
  if (ids.length === 0) return [];
  const extraSelect = hasExtraPathsColumn(db) ? REACH_EXTRA_PATHS_COLUMN : "NULL";
  const rows = db
    .prepare(
      `SELECT source, target, depth, ${extraSelect} AS extras
       FROM reach
       WHERE ${column} IN (${ids.map(() => "?").join(",")}) AND depth <= ?
       ORDER BY depth, source, target`
    )
    .all(...ids, maxDepth) as Array<{
    source: string;
    target: string;
    depth: number;
    extras: string | null;
  }>;
  return rows.map((row) => ({
    source: row.source,
    target: row.target,
    depth: row.depth,
    extraMids: row.extras === null ? null : (JSON.parse(row.extras) as string[]),
  }));
}

/**
 * Read reach rows for the supplied targets in one set-based query.
 * Databases whose reach table predates `extra_paths` report NULL extras.
 *
 * @param db Graph database to inspect.
 * @param targets Target node ids limiting the lookup.
 * @param maxDepth Maximum stored depth to return.
 * @returns Reach rows with parsed extra derivations.
 */
export function readReachDerivations(
  db: Database,
  targets: readonly string[],
  maxDepth: number
): ReachDerivation[] {
  return readReachRows(db, "target", targets, maxDepth);
}

/**
 * Read reach rows for the supplied sources in one set-based query.
 * Databases whose reach table predates `extra_paths` report NULL extras.
 *
 * @param db Graph database to inspect.
 * @param sources Source node ids limiting the lookup.
 * @param maxDepth Maximum stored depth to return.
 * @returns Reach rows with parsed extra derivations.
 */
export function readReachSources(
  db: Database,
  sources: readonly string[],
  maxDepth: number
): ReachDerivation[] {
  return readReachRows(db, "source", sources, maxDepth);
}

/**
 * Expand every real source-to-target route of one reach pair.
 *
 * The result is the greedy shortest route (when the stored rows are
 * consistent) plus every stored extra derivation, with duplicate
 * sequences removed. Routes longer than `maxDepth` edges are dropped,
 * because the stored derivations reach depth 3 regardless of the depth
 * a caller requested. It never invents a route: an empty result means
 * the stored rows are inconsistent and the caller must use the BFS.
 *
 * @param db Graph database to inspect.
 * @param source Source node that depends on the target.
 * @param target Target node.
 * @param depth Minimum dependency depth.
 * @param extraMids Stored extra middle-node derivations, if any.
 * @param maxDepth Longest route, in edges, the caller accepts.
 * @returns Every real source-to-target node path of at most `maxDepth` edges.
 */
export function reachRoutes(
  db: Database,
  source: string,
  target: string,
  depth: number,
  extraMids: string[] | null,
  maxDepth: number = REACH_MAX_DEPTH
): string[][] {
  const routes: string[][] = [];
  const greedy = reachPath(db, source, target, depth);
  if (greedy) routes.push(greedy);
  if (extraMids) {
    for (const mid of extraMids) {
      routes.push(
        mid === "" ? [source, target] : [source, ...mid.split(REACH_MID_SEPARATOR), target]
      );
    }
  }
  const seen = new Set<string>();
  return routes.filter((route) => {
    if (route.length - 1 > maxDepth) return false;
    const key = route.join(REACH_MID_SEPARATOR);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Reconstruct one deterministic shortest dependency path from reach rows.
 *
 * @param db Graph database to inspect.
 * @param source Source node that depends on the target.
 * @param target Target node.
 * @param depth Minimum dependency depth.
 * @returns Source-to-target node path, or undefined for inconsistent rows.
 */
export function reachPath(
  db: Database,
  source: string,
  target: string,
  depth: number,
): string[] | undefined {
  if (depth < 1 || depth > REACH_MAX_DEPTH) return undefined;
  const exact = db
    .prepare("SELECT 1 AS present FROM reach WHERE source = ? AND target = ? AND depth = ?")
    .get(source, target, depth) as { present: number } | undefined;
  if (!exact) return undefined;

  const path = [source];
  const visited = new Set(path);
  let current = source;
  for (let remaining = depth; remaining > 1; remaining--) {
    const candidates = db
      .prepare("SELECT target FROM reach WHERE source = ? AND depth = 1 ORDER BY target")
      .all(current) as Array<{ target: string }>;
    let next: string | undefined;
    for (const candidate of candidates) {
      if (visited.has(candidate.target)) continue;
      const connected = db
        .prepare("SELECT 1 AS present FROM reach WHERE source = ? AND target = ? AND depth = ?")
        .get(candidate.target, target, remaining - 1) as { present: number } | undefined;
      if (connected) {
        next = candidate.target;
        break;
      }
    }
    if (!next) return undefined;
    path.push(next);
    visited.add(next);
    current = next;
  }
  path.push(target);
  return path;
}

interface ReachRow {
  source: string;
  target: string;
  depth: number;
}

function reachRowsForSource(db: Database, source: string): ReachRow[] {
  const edgeTypes = [...IMPACT_TRAVERSAL_EDGE_TYPES];
  const placeholders = edgeTypes.map(() => "?").join(",");
  const adjacency = db.prepare(
    `SELECT DISTINCT target FROM edges WHERE source = ? AND type IN (${placeholders}) ORDER BY target`,
  );
  const visited = new Set<string>([source]);
  const rows: ReachRow[] = [];
  let frontier = [source];
  for (let depth = 1; depth <= REACH_MAX_DEPTH && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const current of frontier) {
      for (const edge of adjacency.all(current, ...edgeTypes) as Array<{ target: string }>) {
        if (visited.has(edge.target)) continue;
        visited.add(edge.target);
        next.push(edge.target);
        rows.push({ source, target: edge.target, depth });
      }
    }
    frontier = next;
  }
  return rows;
}
