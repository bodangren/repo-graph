import { Database } from "bun:sqlite";
import { IMPACT_TRAVERSAL_EDGE_TYPES } from "./contract";
import { REACH_INDEX_SQL, REACH_TABLE_SQL } from "./schema";

/** Maximum dependency depth stored in the reach table. */
export const REACH_MAX_DEPTH = 3;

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
 * Rebuild every reach row from the current traversal edges.
 *
 * @param db Graph database to rebuild.
 * @returns Number of stored source-target pairs.
 */
export function buildReachTable(db: Database): number {
  db.exec(REACH_TABLE_SQL);
  db.exec(REACH_INDEX_SQL);
  const rebuild = (): number => {
    db.exec("DELETE FROM reach");
    const edgeTypes = [...IMPACT_TRAVERSAL_EDGE_TYPES];
    const placeholders = edgeTypes.map(() => "?").join(",");
    const result = db
      .prepare(`
        WITH RECURSIVE walk(source, target, depth) AS (
          SELECT source, target, 1
          FROM edges
          WHERE type IN (${placeholders}) AND source <> target
          UNION ALL
          SELECT walk.source, edge.target, walk.depth + 1
          FROM walk
          JOIN edges edge ON edge.source = walk.target
          WHERE walk.depth < ? AND edge.type IN (${placeholders})
        )
        INSERT INTO reach (source, target, depth)
        SELECT source, target, MIN(depth)
        FROM walk
        WHERE source <> target
        GROUP BY source, target
      `)
      .run(...edgeTypes, REACH_MAX_DEPTH, ...edgeTypes);
    return result.changes;
  };
  return db.inTransaction ? rebuild() : db.transaction(rebuild)();
}

/**
 * Refresh reach rows only for the supplied source nodes.
 *
 * @param db Graph database to refresh.
 * @param sourceIds Source nodes in the reconciled closure.
 * @returns Number of stored rows for the supplied sources.
 */
export function refreshReachTable(db: Database, sourceIds: readonly string[]): number {
  db.exec(REACH_TABLE_SQL);
  db.exec(REACH_INDEX_SQL);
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
    return count;
  };
  return db.inTransaction ? refresh() : db.transaction(refresh)();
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
