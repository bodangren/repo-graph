import { Database } from "bun:sqlite";
import { IMPACT_TRAVERSAL_EDGE_TYPES } from "./contract";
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

/**
 * Return whether a populated reach table can answer a bounded traversal.
 *
 * @param db Graph database to inspect.
 * @param depth Requested traversal depth.
 * @returns Whether the table can answer the request.
 */
export function canUseReachTable(db: Database, depth: number): boolean {
  if (depth < 1 || depth > REACH_MAX_DEPTH || !reachTableExists(db)) return false;
  return !!db.prepare("SELECT 1 AS present FROM reach LIMIT 1").get();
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
 * @param db Graph database to rebuild.
 * @returns Number of stored source-target pairs.
 */
export function buildReachTable(db: Database): number {
  db.exec(REACH_TABLE_SQL);
  db.exec(REACH_INDEX_SQL);
  ensureReachExtraColumn(db);
  const rebuild = (): number => {
    db.exec("DELETE FROM reach");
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
 * is recomputed from the current edges for the same sources.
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
  const columns = db.prepare("PRAGMA table_info(reach)").all() as Array<{ name: string }>;
  const hasExtras = columns.some((entry) => entry.name === REACH_EXTRA_PATHS_COLUMN);
  const extraSelect = hasExtras ? REACH_EXTRA_PATHS_COLUMN : "NULL";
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
 * sequences removed. It never invents the direct `[source, target]`
 * hop: callers add that fallback only when no real route exists.
 *
 * @param db Graph database to inspect.
 * @param source Source node that depends on the target.
 * @param target Target node.
 * @param depth Minimum dependency depth.
 * @param extraMids Stored extra middle-node derivations, if any.
 * @returns Every real source-to-target node path.
 */
export function reachRoutes(
  db: Database,
  source: string,
  target: string,
  depth: number,
  extraMids: string[] | null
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
