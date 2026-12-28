//! Database schema (`schema.ts` and `indexes.ts`).
//!
//! The statement text is kept identical to the Bun version, because SQLite stores
//! it in `sqlite_master`.

use crate::db;
use crate::model::Result;
use rusqlite::Connection;

/// Schema version recorded in new graphs and used for conflict detection.
pub const SCHEMA_VERSION: &str = "2.0.0";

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
  ";

const FILES: &str = "
  CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY,
    content_hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    modified_at INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL,
    node_count INTEGER NOT NULL DEFAULT 0,
    errors TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_files_path ON files(path);
  CREATE INDEX IF NOT EXISTS idx_files_modified_at ON files(modified_at);
";

/// Indexes for edge traversal.
pub const EDGE_INDEXES: &str = "
  CREATE INDEX IF NOT EXISTS idx_edges_source_type ON edges(source, type);
  CREATE INDEX IF NOT EXISTS idx_edges_target_type ON edges(target, type);
  CREATE INDEX IF NOT EXISTS idx_edges_type ON edges(type);
";

/// Minimum-depth dependency rows.
pub const REACH_TABLE: &str = "
  CREATE TABLE IF NOT EXISTS reach (
    source TEXT NOT NULL,
    target TEXT NOT NULL,
    depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 3),
    extra_paths TEXT,
    PRIMARY KEY (source, target)
  );
";

/// Indexes for forward and reverse reach lookups.
pub const REACH_INDEXES: &str = "
  CREATE INDEX IF NOT EXISTS idx_reach_source_depth ON reach(source, depth);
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
    CREATE INDEX IF NOT EXISTS idx_nodes_layer_id      ON nodes(layer_id);
    CREATE INDEX IF NOT EXISTS idx_edges_source        ON edges(source);
    CREATE INDEX IF NOT EXISTS idx_edges_source_target ON edges(source, target);
    CREATE INDEX IF NOT EXISTS idx_edges_target        ON edges(target);
    CREATE INDEX IF NOT EXISTS idx_edges_type          ON edges(type);
  ";

/// Create the base tables and the `files` table with its indexes.
pub fn create_tables(db: &Connection) -> Result<()> {
    db::run_script(db, TABLES)?;
    db::run_script(db, FILES)?;
    // Databases created by version 1 lack the column.
    add_column(db, "nodes", "documentation");
    Ok(())
}

/// Create the full-text index and the columns that older databases lack.
pub fn create_search(db: &Connection) -> Result<()> {
    add_column(db, "reach", "extra_paths");
    let columns = db::rows(db, "PRAGMA table_info(nodes_fts)", [], |row| db::required(row, 1)).unwrap_or_default();
    if !columns.is_empty() && !columns.iter().any(|name| name == "documentation") {
        db.execute_batch("DROP TABLE nodes_fts")?;
    }
    db::run_script(db, FTS)?;
    add_column(db, "edges", "metadata");
    add_column(db, "meta", "schema_version");
    add_column(db, "meta", "commit_sha");
    Ok(())
}

fn add_column(db: &Connection, table: &str, column: &str) {
    // The statement fails when the column already exists.
    let _ = db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} TEXT"));
}

/// Create or migrate the graph schema.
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
