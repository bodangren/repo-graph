import { Database } from "bun:sqlite";

/**
 * Schema version constant used for conflict detection.
 * Increment this when the database schema changes in a backward-incompatible way.
 */
export const SCHEMA_VERSION = "2.0.0";

/**
 * Key used in the `meta` table to store structured graph metadata
 * (schema version, commit SHA, last indexed timestamp).
 */
export const GRAPH_META_KEY = "graph";

/**
 * FTS5 virtual table DDL for node search.
 *
 * This SQL is executed defensively: if the local SQLite build does not include
 * FTS5 support, `createSchema` catches the error and continues without it.
 * All search queries must fall back to `LIKE` when `nodes_fts` is absent.
 *
 * Note: triggers that automatically mirror INSERT/UPDATE/DELETE on `nodes`
 * into `nodes_fts` are intentionally NOT created here. The Phase 3
 * implementation of A1 must synchronize the FTS index from application
 * code paths (full scan + incremental update) so that callers can rely on
 * `DELETE FROM nodes ... .changes` reporting only the row count on `nodes`
 * and not the FTS5 shadow-table writes. See `search.ts` for the sync helper.
 */
export const FTS5_CREATE_SQL = `
  CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
    id,
    name,
    file_path,
    summary,
    documentation,
    tags,
    content='nodes',
    content_rowid='rowid'
  );
`;

/**
 * Statements used by the Phase 3 application-level FTS sync helper
 * (`syncNodeFts` in `search.ts`). Kept here as a contract so `schema.ts`
 * remains the single source of truth for FTS5 DDL.
 */
export const FTS5_INSERT_NODE_SQL = `
  INSERT INTO nodes_fts(rowid, id, name, file_path, summary, documentation, tags)
  VALUES (?rowid, ?id, ?name, ?file_path, ?summary, ?documentation, ?tags);
`;

export const FTS5_DELETE_NODE_SQL = `
  INSERT INTO nodes_fts('delete', rowid, id, name, file_path, summary, documentation, tags)
  VALUES (?rowid, ?id, ?name, ?file_path, ?summary, ?documentation, ?tags);
`;

/**
 * File metadata DDL. Stores per-file scan metadata for freshness tracking.
 *
 * Compatibility: created with `CREATE TABLE IF NOT EXISTS` so existing `graph.db`
 * files gain the table on first `createSchema` call without data loss.
 */
export const FILES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY,
    content_hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    modified_at INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL,
    node_count INTEGER NOT NULL DEFAULT 0,
    errors TEXT
  );
`;

/**
 * Index DDL for the `files` table.
 */
export const FILES_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_files_path ON files(path);
  CREATE INDEX IF NOT EXISTS idx_files_modified_at ON files(modified_at);
`;

/**
 * Additional index DDL for edge traversal patterns used by affected/impact.
 */
export const EDGE_TRAVERSAL_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_edges_source_type ON edges(source, type);
  CREATE INDEX IF NOT EXISTS idx_edges_target_type ON edges(target, type);
  CREATE INDEX IF NOT EXISTS idx_edges_type ON edges(type);
`;

/**
 * Additive DDL for minimum-depth dependency reach rows.
 *
 * Existing graph databases gain this derived table without a schema-version
 * conflict. Application code rebuilds the rows after graph mutations.
 *
 * `extra_paths` carries the remaining derivations for pairs reachable by
 * more than one route: a JSON array with one entry per extra derivation.
 * Each entry lists the middle node ids of that derivation joined by
 * `REACH_MID_SEPARATOR` (the empty string marks a direct-edge derivation).
 * Single-route pairs store NULL. The column exists so the affected read
 * path reproduces every BFS provenance path without touching `edges`
 * (the Red C1 proof deletes `edges` and still requires the same output).
 */
export const REACH_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS reach (
    source TEXT NOT NULL,
    target TEXT NOT NULL,
    depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 3),
    extra_paths TEXT,
    PRIMARY KEY (source, target)
  );
`;

/** Index DDL for forward and reverse reach lookups. */
export const REACH_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_reach_source_depth ON reach(source, depth);
  CREATE INDEX IF NOT EXISTS idx_reach_target_depth ON reach(target, depth);
`;

/**
 * Create or migrate the graph database schema.
 *
 * @param db Graph database to initialize.
 * @returns Nothing.
 */
export function createSchema(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      line_start INTEGER,
      line_end INTEGER,
      summary TEXT,
      documentation TEXT,
      tags TEXT,
      complexity TEXT,
      language_notes TEXT,
      layer_id TEXT,
      package_id TEXT
    );
    CREATE TABLE IF NOT EXISTS edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      target TEXT NOT NULL,
      type TEXT NOT NULL,
      direction TEXT NOT NULL,
      weight REAL DEFAULT 0.5,
      metadata TEXT
    );
    CREATE TABLE IF NOT EXISTS layers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      node_ids TEXT
    );
    CREATE TABLE IF NOT EXISTS tour_steps (
      order_index INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      node_ids TEXT
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  // File metadata table (additive — safe for existing graph.db files)
  db.exec(FILES_TABLE_SQL);
  db.exec(FILES_INDEX_SQL);

  // Add the structured documentation column to databases created by v1.
  try {
    db.exec(`ALTER TABLE nodes ADD COLUMN documentation TEXT`);
  } catch {
    // Column already exists.
  }

  // Edge and reach traversal indexes (additive)
  db.exec(EDGE_TRAVERSAL_INDEX_SQL);
  db.exec(REACH_TABLE_SQL);
  db.exec(REACH_INDEX_SQL);

  // Backward-compat: add extra_paths to a reach table created before it existed.
  // The added column starts NULL; the validity marker keeps such a table unread
  // until a complete rebuild records it.
  try {
    db.exec(`ALTER TABLE reach ADD COLUMN extra_paths TEXT`);
  } catch {
    // Column already exists — ignore
  }

  // FTS5 virtual table — defensive: catch and continue if FTS5 is unavailable.
  // Triggers that auto-mirror nodes -> nodes_fts are intentionally omitted:
  // they would inflate `DELETE FROM nodes ... .changes` with FTS5 shadow
  // writes and break update-path row counts. Phase 3 keeps `nodes_fts` in
  // sync via `syncNodeFts` from application code.
  try {
    const ftsColumns = db.prepare("PRAGMA table_info(nodes_fts)").all() as Array<{ name: string }>;
    if (ftsColumns.length > 0 && !ftsColumns.some((column) => column.name === "documentation")) {
      // FTS is derived state, so rebuilding it is safe and makes the schema
      // migration deterministic for existing databases.
      db.exec("DROP TABLE nodes_fts");
    }
    db.exec(FTS5_CREATE_SQL);
  } catch {
    // FTS5 not available in this SQLite build — search will fall back to LIKE
  }

  // Backward-compat: add metadata column to pre-existing edges tables
  try {
    db.exec(`ALTER TABLE edges ADD COLUMN metadata TEXT`);
  } catch {
    // Column already exists — ignore
  }

  // Backward-compat: add schema_version and commit_sha columns to meta table
  try {
    db.exec(`ALTER TABLE meta ADD COLUMN schema_version TEXT`);
  } catch {
    // Column already exists — ignore
  }
  try {
    db.exec(`ALTER TABLE meta ADD COLUMN commit_sha TEXT`);
  } catch {
    // Column already exists — ignore
  }
}
