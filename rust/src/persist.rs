//! Full-snapshot persistence (`persistSnapshotFromFilesAtomically`).

use crate::contracts;
use crate::db;
use crate::extract::FileGraph;
use crate::files;
use crate::js;
use crate::memory;
use crate::meta;
use crate::model::{Edge, IMPACT_TRAVERSAL_EDGE_TYPES, Node, Result, Snapshot, Unresolved};
use crate::reach;
use crate::schema;
use crate::watch;
use rusqlite::{Connection, params};
use std::borrow::Cow;
use std::fs::File;
use std::io::{BufRead as _, BufReader, BufWriter, Seek as _, Write as _};
use std::sync::Arc;

/// A scanned file: the hash of the bytes that were scanned, and the size and time from before they were read.
pub struct ScannedFile {
    pub path: Arc<str>,
    pub has_tables: bool,
    pub content_hash: String,
    pub stat: Option<(i64, i64)>,
}

impl ScannedFile {
    pub fn of(graph: &FileGraph) -> Self {
        let has_tables = !graph.tables.is_empty() || graph.references.iter().any(|r| r.source.starts_with("field:"));
        Self { path: graph.path.clone(), content_hash: graph.content_hash.clone(), stat: graph.stat, has_tables }
    }
}

/// The unresolved rows of a full scan, in a file until the database takes them. The file has no name.
pub struct Spill {
    file: BufWriter<File>,
}

/// A row as [`Spill`] writes it, one JSON array on each line.
type SpillRow<'a> = (Cow<'a, str>, Cow<'a, str>, Cow<'a, str>, Option<u32>, Option<Cow<'a, str>>);

impl Spill {
    /// Start an empty file next to the database that the rows are for.
    pub fn create(db_path: &str) -> Result<Self> {
        let path = format!("{}.rows.{}.{}", js::resolve(db_path), std::process::id(), js::now_ms());
        let file = File::options().read(true).write(true).create_new(true).open(&path)?;
        // The open file stays usable without a name, and a killed scan leaves nothing behind.
        std::fs::remove_file(&path)?;
        Ok(Self { file: BufWriter::new(file) })
    }

    /// Add the rows and empty the list.
    pub fn write(&mut self, rows: &mut Vec<Unresolved>) -> Result<()> {
        for row in rows.drain(..) {
            let values: SpillRow = (
                Cow::Borrowed(&row.source),
                row.kind,
                Cow::Borrowed(&row.expression),
                row.line,
                row.metadata.as_deref().map(Cow::Borrowed),
            );
            serde_json::to_writer(&mut self.file, &values).map_err(std::io::Error::from)?;
            self.file.write_all(b"\n")?;
        }
        Ok(())
    }

    fn insert(self, db: &Connection) -> Result<()> {
        let mut file = self.file.into_inner().map_err(std::io::IntoInnerError::into_error)?;
        file.rewind()?;
        let mut insert = db.prepare(INSERT_UNRESOLVED)?;
        for line in BufReader::new(file).lines() {
            let (source, kind, expression, line, metadata): SpillRow = serde_json::from_str(&line?).map_err(std::io::Error::from)?;
            insert.execute(params![source, kind, expression, line, metadata])?;
        }
        Ok(())
    }
}

/// What a scan watches: the rows of its walk, and the configurations that others extend.
pub type Watched = (watch::Scanned, Vec<(String, watch::Stamp)>);

/// Replace the graph at `db_path` with a snapshot, through a temporary file.
#[allow(clippy::too_many_arguments)]
pub fn write_atomically(
    db_path: &str,
    snapshot: Snapshot,
    spill: Option<Spill>,
    scanned: Vec<ScannedFile>,
    extra: &[String],
    root: &str,
    records: &[(&str, String)],
    watched: Watched,
) -> Result<usize> {
    let target = js::resolve(db_path);
    let temporary = format!("{target}.tmp.{}.{}", std::process::id(), js::now_ms());
    let result = write_new(&temporary, snapshot, spill, scanned, extra, root, records, watched)
        .and_then(|added| Ok(std::fs::rename(&temporary, &target).map(|()| added)?));
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

#[allow(clippy::too_many_arguments)]
fn write_new(
    path: &str,
    snapshot: Snapshot,
    spill: Option<Spill>,
    scanned: Vec<ScannedFile>,
    extra: &[String],
    root: &str,
    records: &[(&str, String)],
    (walked, extended): Watched,
) -> Result<usize> {
    memory::release_freed();
    let db = db::open(path)?;
    // The file is private until the rename, so a rollback journal has no use.
    db.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA locking_mode = EXCLUSIVE; PRAGMA cache_size = -2048;")?;
    db.execute_batch("BEGIN")?;
    let added = write_rows(&db, snapshot, spill, scanned, extra, root)?;
    walked.write(&db, extended)?;
    for (key, value) in records {
        meta::set(&db, key, value)?;
    }
    db.execute_batch("COMMIT")?;
    drop(db);
    // Publish only data that is on disk, as Bun's synchronous commit does.
    std::fs::File::open(path)?.sync_data()?;
    Ok(added)
}

/// Insert everything before the indexes exist; each index is then built from sorted rows.
fn write_rows(
    db: &Connection,
    snapshot: Snapshot,
    spill: Option<Spill>,
    scanned: Vec<ScannedFile>,
    extra: &[String],
    root: &str,
) -> Result<usize> {
    schema::create_tables(db)?;
    let Snapshot { nodes, edges, unresolved, contract_unresolved, interfaces, uses, closures: _, records: _, configured } = snapshot;
    let mut insert = db.prepare(INSERT_NODE)?;
    for node in &nodes {
        insert_node(&mut insert, node, None)?;
    }
    drop(insert);
    let node_total = nodes.len();
    drop(nodes);
    memory::release_freed();
    let mut insert = db.prepare(INSERT_EDGE)?;
    for edge in &edges {
        insert_edge(&mut insert, edge)?;
    }
    // The configured edges follow the scanned ones. Only those that a traversal follows stay in memory, for `reach`.
    drop(insert);
    if configured.shares_scanner_type() {
        db.execute_batch("ALTER TABLE edges ADD COLUMN configured INTEGER NOT NULL DEFAULT 0")?;
    }
    let mut insert = db.prepare(configured_insert(&configured))?;
    let mut followed = Vec::new();
    let mut added = 0;
    configured.each(&mut |source, target, kind| {
        insert.execute(params![&**source, &**target, kind, None::<&str>])?;
        added += 1;
        if IMPACT_TRAVERSAL_EDGE_TYPES.contains(&kind) {
            followed.push((&**source, &**target, kind));
        }
        Ok(())
    })?;
    if added > 0 {
        eprintln!("Applied {added} custom edge(s) from config");
    }
    drop(insert);
    db.execute_batch(schema::EDGE_INDEXES)?;
    db.execute_batch(schema::REACH_TABLE)?;
    let scanned_edges = edges.iter().map(|edge| (&*edge.source, &*edge.target, &*edge.kind));
    reach::build_from_edges(db, scanned_edges.chain(followed.iter().copied()), node_total)?;
    drop(followed);
    drop(edges);
    memory::release_freed();
    db.execute_batch(schema::REACH_INDEXES)?;
    let mut insert = db.prepare(INSERT_UNRESOLVED)?;
    for row in &unresolved {
        insert_unresolved(&mut insert, row)?;
    }
    drop(insert);
    drop(unresolved);
    if let Some(spill) = spill {
        spill.insert(db)?;
    }
    schema::create_search(db)?;
    db.execute("INSERT INTO nodes_fts(nodes_fts) VALUES('rebuild')", [])?;
    schema::create_indexes(db)?;
    for file in &scanned {
        if file.has_tables {
            meta::set(db, &format!("convex:{}", file.path), "1")?;
        }
        record_file(db, &file.path, Some(file))?;
    }
    for path in extra {
        record_file(db, path, None)?;
    }
    for (path, interface) in &interfaces {
        meta::set(db, &interface_key(path), interface)?;
    }
    for (path, found) in &uses {
        meta::set(db, &uses_key(path), found)?;
    }
    meta::set_metadata(db, schema::SCHEMA_VERSION, None, js::now_ms())?;
    write_contract_unresolved(db, contract_unresolved)?;
    meta::set(db, contracts::LAYER_META_KEY, "1")?;
    // The Bun version writes the root twice, which moves its row to the end.
    meta::set(db, "project_root", root)?;
    meta::set(db, "project_root", root)?;
    Ok(added)
}

/// Meta key of the [options](crate::scan::ScanOptions) of the scan.
pub const OPTIONS_KEY: &str = "scan_options";

/// Meta key of the content hash of the configuration file that the graph follows.
pub const CONFIG_HASH_KEY: &str = "config_hash";

/// Meta key of the [imports](crate::closure::Imports) that make a scan read unlisted files.
pub const CLOSURE_KEY: &str = "import_closure";

/// Meta key of the `--include` matches that are only file nodes, as a JSON array.
pub const INCLUDED_KEY: &str = "included_files";

/// Meta key of the [interface](crate::link::interface) of one file.
pub fn interface_key(path: &str) -> String {
    format!("interface:{path}")
}

/// Meta key of the [uses](crate::uses::Uses) of one file.
pub fn uses_key(path: &str) -> String {
    format!("uses:{path}")
}

/// Insert statement for one node, in [`insert_node`]'s parameter order.
pub const INSERT_NODE: &str = "INSERT INTO nodes
  (id, type, name, file_path, line_start, line_end, summary, documentation, tags, complexity, package_id, rowid)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

/// Insert statement for one edge, in [`insert_edge`]'s parameter order.
pub const INSERT_EDGE: &str = "INSERT INTO edges (source, target, type, metadata) VALUES (?, ?, ?, ?)";

pub fn configured_insert(generator: &crate::config::Generator) -> &'static str {
    if generator.shares_scanner_type() {
        "INSERT INTO edges (source, target, type, metadata, configured) VALUES (?, ?, ?, ?, 1)"
    } else {
        INSERT_EDGE
    }
}


/// Insert statement for one unresolved row, in [`insert_unresolved`]'s parameter order.
pub const INSERT_UNRESOLVED: &str = "INSERT INTO unresolved (source, type, expression, line, metadata) VALUES (?, ?, ?, ?, ?)";

/// Insert one row with a statement prepared from [`INSERT_UNRESOLVED`].
pub fn insert_unresolved(insert: &mut rusqlite::Statement, row: &Unresolved) -> Result<()> {
    insert.execute(params![&*row.source, &*row.kind, &*row.expression, row.line, row.metadata])?;
    Ok(())
}

/// Whether the row at one `rowid` holds exactly one node, in the parameter order of [`INSERT_NODE`].
pub const SAME_NODE: &str = "SELECT 1 FROM nodes WHERE rowid = ?12 AND
  (id, type, name, file_path, line_start, line_end, summary, documentation, tags, complexity, package_id)
  IS (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)";

/// Call `run` with the values of one node in the parameter order of [`INSERT_NODE`].
fn with_node<T>(node: &Node, rowid: Option<i64>, run: impl FnOnce(&[&dyn rusqlite::ToSql]) -> T) -> T {
    let (id, kind, file_path, package_id) = (&*node.id, &*node.kind, &*node.file_path, node.package_id.as_deref());
    run(params![
        id,
        kind,
        node.name,
        file_path,
        node.line_start,
        node.line_end,
        node.summary,
        node.documentation,
        node.tags,
        node.complexity,
        package_id,
        rowid,
    ])
}

/// Insert one node with a statement prepared from [`INSERT_NODE`]. Without a `rowid`, SQLite chooses the next one.
pub fn insert_node(insert: &mut rusqlite::Statement, node: &Node, rowid: Option<i64>) -> Result<()> {
    with_node(node, rowid, |values| insert.execute(values))?;
    Ok(())
}

/// Whether the row at `rowid` holds `node`, asked with a statement prepared from [`SAME_NODE`].
pub fn is_same_node(select: &mut rusqlite::Statement, node: &Node, rowid: i64) -> Result<bool> {
    Ok(with_node(node, Some(rowid), |values| select.exists(values))?)
}

/// Insert one edge with a statement prepared from [`INSERT_EDGE`].
pub fn insert_edge(insert: &mut rusqlite::Statement, edge: &Edge) -> Result<()> {
    insert.execute(params![&*edge.source, &*edge.target, &*edge.kind, edge.metadata])?;
    Ok(())
}

/// Store the freshness record of one file; a file without a size and time is skipped.
///
/// `scanned` is the file as the scan read it, so that a later edit stays visible. Without it, the record comes from disk.
pub fn record_file(db: &Connection, path: &str, scanned: Option<&ScannedFile>) -> Result<bool> {
    let Some((size, modified_at)) = scanned.map_or_else(|| files::stat(path), |file| file.stat) else { return Ok(false) };
    let hash = scanned.map_or_else(
        || files::read(path).map_or_else(|_| files::UNREADABLE.to_string(), |bytes| files::hash_bytes(&bytes)),
        |file| file.content_hash.clone(),
    );
    db.prepare_cached("INSERT OR REPLACE INTO files (path, content_hash, size, modified_at, indexed_at) VALUES (?, ?, ?, ?, ?)")?
        .execute(params![path, hash, size, modified_at, js::now_ms()])?;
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

#[cfg(test)]
mod tests {
    use super::*;

    /// A killed scan cannot run its clean-up, so the file must have no name while it is in use.
    #[test]
    fn the_spill_file_has_no_name_and_keeps_its_rows() {
        let directory = std::env::temp_dir().join(format!("repo-graph-spill-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let database = directory.join("graph.db");
        let mut spill = Spill::create(database.to_str().unwrap()).unwrap();
        let mut rows = vec![Unresolved { source: "a".into(), kind: "calls".into(), expression: "b".into(), line: Some(1), metadata: None }];
        spill.write(&mut rows).unwrap();
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 0);
        let db = Connection::open_in_memory().unwrap();
        schema::create_tables(&db).unwrap();
        spill.insert(&db).unwrap();
        assert_eq!(db.query_row("SELECT expression FROM unresolved", [], |row| row.get::<_, String>(0)).unwrap(), "b");
        std::fs::remove_dir_all(directory).unwrap();
    }
}
