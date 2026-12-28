//! Full-snapshot persistence (`persistSnapshotFromFilesAtomically`).

use crate::contracts;
use crate::db;
use crate::files;
use crate::js;
use crate::memory;
use crate::meta;
use crate::model::{Edge, Node, Result, Snapshot};
use crate::reach;
use crate::schema;
use rusqlite::{Connection, params};
use rustc_hash::FxHashMap;
use std::sync::Arc;

/// A scanned file and the hash of the bytes that were scanned.
pub struct ScannedFile {
    pub path: Arc<str>,
    pub content_hash: String,
}

/// Replace the graph at `db_path` with a snapshot, through a temporary file.
pub fn write_atomically(db_path: &str, snapshot: Snapshot, scanned: Vec<ScannedFile>, extra: &[String], root: &str) -> Result<()> {
    let target = js::resolve(db_path);
    let temporary = format!("{target}.tmp.{}.{}", std::process::id(), js::now_ms());
    let result = write_new(&temporary, snapshot, scanned, extra, root).and_then(|()| Ok(std::fs::rename(&temporary, &target)?));
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

fn write_new(path: &str, snapshot: Snapshot, scanned: Vec<ScannedFile>, extra: &[String], root: &str) -> Result<()> {
    memory::release_freed();
    let db = db::open(path)?;
    // The file is private until the rename, so a rollback journal has no use.
    db.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA locking_mode = EXCLUSIVE; PRAGMA cache_size = -2048;")?;
    db.execute_batch("BEGIN")?;
    write_rows(&db, snapshot, scanned, extra, root)?;
    db.execute_batch("COMMIT")?;
    drop(db);
    // Publish only data that is on disk, as Bun's synchronous commit does.
    std::fs::File::open(path)?.sync_data()?;
    Ok(())
}

/// Insert everything before the indexes exist; each index is then built from sorted rows.
fn write_rows(db: &Connection, snapshot: Snapshot, scanned: Vec<ScannedFile>, extra: &[String], root: &str) -> Result<()> {
    schema::create_tables(db)?;
    let Snapshot { nodes, edges, contract_unresolved } = snapshot;
    let mut counts: FxHashMap<Arc<str>, i64> = FxHashMap::default();
    let mut insert = db.prepare(INSERT_NODE)?;
    for node in &nodes {
        insert_node(&mut insert, node)?;
        *counts.entry(node.file_path.clone()).or_default() += 1;
    }
    drop(insert);
    let node_total = nodes.len();
    drop(nodes);
    memory::release_freed();
    let mut insert = db.prepare(INSERT_EDGE)?;
    for edge in &edges {
        insert_edge(&mut insert, edge)?;
    }
    drop(insert);
    db.execute_batch(schema::EDGE_INDEXES)?;
    db.execute_batch(schema::REACH_TABLE)?;
    reach::build_from_edges(db, &edges, node_total)?;
    drop(edges);
    memory::release_freed();
    db.execute_batch(schema::REACH_INDEXES)?;
    schema::create_search(db)?;
    db.execute("INSERT INTO nodes_fts(nodes_fts) VALUES('rebuild')", [])?;
    schema::create_indexes(db)?;
    for file in scanned {
        record_file(db, &file.path, Some(file.content_hash), counts.get(&file.path).copied().unwrap_or(0))?;
    }
    for path in extra {
        record_file(db, path, None, counts.get(path.as_str()).copied().unwrap_or(0))?;
    }
    meta::set_metadata(db, schema::SCHEMA_VERSION, None, js::now_ms())?;
    write_contract_unresolved(db, contract_unresolved)?;
    meta::set(db, contracts::LAYER_META_KEY, "1")?;
    // The Bun version writes the root twice, which moves its row to the end.
    meta::set(db, "project_root", root)?;
    meta::set(db, "project_root", root)
}

/// Insert statement for one node, in [`insert_node`]'s parameter order.
pub const INSERT_NODE: &str = "INSERT INTO nodes
  (id, type, name, file_path, line_start, line_end, summary, documentation, tags, complexity, language_notes, layer_id, package_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)";

/// Insert statement for one edge, in [`insert_edge`]'s parameter order.
pub const INSERT_EDGE: &str = "INSERT INTO edges (source, target, type, direction, weight, metadata) VALUES (?, ?, ?, 'forward', 1.0, ?)";

/// Insert one node with a statement prepared from [`INSERT_NODE`].
pub fn insert_node(insert: &mut rusqlite::Statement, node: &Node) -> Result<()> {
    insert.execute(params![
        &*node.id,
        &*node.kind,
        node.name,
        &*node.file_path,
        node.line_start,
        node.line_end,
        node.summary,
        node.documentation,
        node.tags,
        node.complexity,
        node.package_id.as_deref(),
    ])?;
    Ok(())
}

/// Insert one edge with a statement prepared from [`INSERT_EDGE`].
pub fn insert_edge(insert: &mut rusqlite::Statement, edge: &Edge) -> Result<()> {
    insert.execute(params![&*edge.source, &*edge.target, &*edge.kind, edge.metadata])?;
    Ok(())
}

/// Store the freshness record of one file; a file that is gone is skipped.
///
/// `content_hash` is computed from disk when it is not known.
pub fn record_file(db: &Connection, path: &str, content_hash: Option<String>, node_count: i64) -> Result<bool> {
    let Some((size, modified_at)) = files::stat(path) else { return Ok(false) };
    let hash = content_hash
        .unwrap_or_else(|| std::fs::read(path).map_or_else(|_| "sha256:unreadable".to_string(), |bytes| files::hash_bytes(&bytes)));
    db.prepare_cached(
        "INSERT OR REPLACE INTO files (path, content_hash, size, modified_at, indexed_at, node_count, errors) VALUES (?, ?, ?, ?, ?, ?, NULL)",
    )?
    .execute(params![path, hash, size, modified_at, js::now_ms(), node_count])?;
    Ok(true)
}

/// Store the unresolved fetch counts per file; entries without a count are dropped.
pub fn write_contract_unresolved(db: &Connection, mut unresolved: Vec<(String, u64)>) -> Result<()> {
    db.execute("DELETE FROM meta WHERE key = ?", [contracts::UNRESOLVED_META_KEY])?;
    unresolved.retain(|(_, count)| *count > 0);
    if unresolved.is_empty() {
        return Ok(());
    }
    unresolved.sort_by(|left, right| js::locale_compare(&left.0, &right.0));
    let mut out = String::from("{");
    for (index, (path, count)) in unresolved.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        js::push_json_string(&mut out, path);
        out.push_str(&format!(":{count}"));
    }
    out.push('}');
    meta::set(db, contracts::UNRESOLVED_META_KEY, &out)
}
