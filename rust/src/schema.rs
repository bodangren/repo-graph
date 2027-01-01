//! Database schema (`schema.ts` and `indexes.ts`).
//!
//! The statement text is kept identical to the Bun version, because SQLite stores
//! it in `sqlite_master`.

use crate::db;
use crate::model::Result;
use rusqlite::Connection;

/// Schema version recorded in new graphs and used for conflict detection.
pub const SCHEMA_VERSION: &str = "6.0.0";

/// `user_version` of a database with the tables of this version.
const USER_VERSION: i64 = 7;

/// Base tables.
const TABLES: &str = "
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
      package_id TEXT
    );
    CREATE TABLE IF NOT EXISTS edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      target TEXT NOT NULL,
      type TEXT NOT NULL,
      metadata TEXT
    );
    CREATE TABLE IF NOT EXISTS unresolved (
      source TEXT NOT NULL,
      type TEXT NOT NULL,
      expression TEXT NOT NULL,
      line INTEGER,
      metadata TEXT
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  ";

const FILES: &str = "
  CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY,
    content_hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    modified_at INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL
  );
";

/// The configurations of a graph, and the files that its scan found and did not read.
const WATCHED: &str = "
  CREATE TABLE IF NOT EXISTS watched (
    path TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    content_hash TEXT,
    size INTEGER,
    modified_at INTEGER
  );
";

/// Indexes for edge traversal.
pub const EDGE_INDEXES: &str = "
  CREATE INDEX IF NOT EXISTS idx_edges_source_type ON edges(source, type);
  CREATE INDEX IF NOT EXISTS idx_edges_target_type ON edges(target, type);
  CREATE INDEX IF NOT EXISTS idx_edges_type ON edges(type);
";

/// Minimum-depth dependency rows. `source` and `target` are the `rowid` of a node, which takes much less space than
/// its id. An update must keep the `rowid` of each node that stays.
pub const REACH_TABLE: &str = "
  CREATE TABLE IF NOT EXISTS reach (
    source INTEGER NOT NULL,
    target INTEGER NOT NULL,
    depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 3),
    extra_paths TEXT,
    PRIMARY KEY (source, target)
  ) WITHOUT ROWID;
";

/// Index for reverse reach lookups; the primary key answers the forward ones.
pub const REACH_INDEXES: &str = "
  CREATE INDEX IF NOT EXISTS idx_reach_target_depth ON reach(target, depth);
";

const FTS: &str = "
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
";

/// Indexes that `createIndexes` adds after the schema.
pub const LOOKUP_INDEXES: &str = "
    CREATE INDEX IF NOT EXISTS idx_nodes_type          ON nodes(type);
    CREATE INDEX IF NOT EXISTS idx_nodes_name          ON nodes(name);
    CREATE INDEX IF NOT EXISTS idx_nodes_file_path     ON nodes(file_path);
    CREATE INDEX IF NOT EXISTS idx_unresolved_source   ON unresolved(source);
  ";

/// Whether the database holds a graph that another version of repo-graph built.
pub fn is_other_version(db: &Connection) -> Result<bool> {
    let has_graph = db::first(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'nodes'", [], |_| Ok(()))?.is_some();
    Ok(has_graph && db::count(db, "PRAGMA user_version", [])? != USER_VERSION)
}

/// Create the base tables, the `files` table, and the `watched` table.
pub fn create_tables(db: &Connection) -> Result<()> {
    db::run_script(db, TABLES)?;
    db::run_script(db, FILES)?;
    db::run_script(db, WATCHED)?;
    db.execute_batch(&format!("PRAGMA user_version = {USER_VERSION}"))?;
    Ok(())
}

/// Create the full-text index.
pub fn create_search(db: &Connection) -> Result<()> {
    db::run_script(db, FTS)?;
    Ok(())
}

/// Create the graph schema.
pub fn create_schema(db: &Connection) -> Result<()> {
    create_tables(db)?;
    db::run_script(db, EDGE_INDEXES)?;
    db::run_script(db, REACH_TABLE)?;
    db::run_script(db, REACH_INDEXES)?;
    create_search(db)
}

/// Create the lookup indexes.
pub fn create_indexes(db: &Connection) -> Result<()> {
    db::run_script(db, LOOKUP_INDEXES)?;
    Ok(())
}
