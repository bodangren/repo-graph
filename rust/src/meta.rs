//! Graph metadata and file freshness (`meta.ts`).

use crate::db;
use crate::files;
use crate::js;
use crate::model::Result;
use crate::refresh::Report;
use rusqlite::{Connection, params};
use serde_json::{Map, Value};

/// Meta key of the structured graph metadata.
pub const GRAPH_META_KEY: &str = "graph";

/// Store a scalar metadata value.
pub fn set(db: &Connection, key: &str, value: &str) -> Result<()> {
    db.prepare_cached("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)")?.execute(params![key, value])?;
    Ok(())
}

/// Read a scalar metadata value; a missing `meta` table reads as absent.
pub fn get(db: &Connection, key: &str) -> Result<Option<String>> {
    match db::first(db, "SELECT value FROM meta WHERE key = ?", [key], |row| db::text(row, 0)) {
        Ok(value) => Ok(value.flatten()),
        Err(error) if error.to_string().contains("no such table") => Ok(None),
        Err(error) => Err(error),
    }
}

/// Read the structured graph metadata, or `None` when it is absent or malformed.
pub fn metadata(db: &Connection) -> Result<Option<Map<String, Value>>> {
    let Some(raw) = get(db, GRAPH_META_KEY)? else { return Ok(None) };
    Ok(match js::parse_json(&raw) {
        Ok(Value::Object(map)) => Some(map),
        _ => None,
    })
}

/// Write the structured graph metadata, keeping a stored commit when none is given.
pub fn set_metadata(db: &Connection, schema_version: &str, commit_sha: Option<&str>, last_indexed_at: i64) -> Result<()> {
    let mut out = String::from("{\"schemaVersion\":");
    js::push_json_string(&mut out, schema_version);
    out.push_str(",\"commitSha\":");
    match commit_sha {
        Some(sha) => js::push_json_string(&mut out, sha),
        None => out.push_str("null"),
    }
    out.push_str(&format!(",\"lastIndexedAt\":{last_indexed_at}}}"));
    set(db, GRAPH_META_KEY, &out)
}

/// Read the absolute project root of a graph.
pub fn project_root(db: &Connection) -> Result<Option<String>> {
    get(db, "project_root")
}

/// Why a stored file is stale.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum StaleReason {
    Modified,
    Deleted,
    Unknown,
}

/// A stored file whose disk state differs from its record.
pub struct StaleFile {
    pub path: String,
    pub reason: StaleReason,
}

struct FileRow {
    path: String,
    modified_at: i64,
    size: i64,
    content_hash: String,
}

fn disk_state(row: &FileRow) -> Option<bool> {
    let (size, modified) = files::stat(&row.path)?;
    if size != row.size || modified != row.modified_at {
        // The contents do not matter then, but an unreadable file is not "modified".
        files::check(row.path.as_ref()).ok()?;
        return std::fs::File::open(&row.path).ok().map(|_| false);
    }
    Some(files::hash_bytes(&files::read(&row.path).ok()?) == row.content_hash)
}

/// All stored files whose disk state differs from their record, in database order.
pub fn stale_files(db: &Connection) -> Vec<StaleFile> {
    let rows = db::rows(db, "SELECT path, modified_at, size, content_hash FROM files", [], |row| {
        Ok(FileRow { path: db::required(row, 0)?, modified_at: row.get(1)?, size: row.get(2)?, content_hash: db::required(row, 3)? })
    });
    let mut stale = Vec::new();
    for row in rows.unwrap_or_default() {
        let reason = if !files::is_file(&row.path) {
            StaleReason::Deleted
        } else {
            match disk_state(&row) {
                Some(true) => continue,
                Some(false) => StaleReason::Modified,
                None => StaleReason::Unknown,
            }
        };
        stale.push(StaleFile { path: row.path, reason });
    }
    stale
}

/// Freshness of one file relative to its record.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Freshness {
    Current,
    Stale,
    Missing,
}

/// Compare one file with its stored record.
pub fn file_freshness(db: &Connection, path: &str) -> Freshness {
    let row = db::first(db, "SELECT path, modified_at, size, content_hash FROM files WHERE path = ?", [path], |row| {
        Ok(FileRow { path: db::required(row, 0)?, modified_at: row.get(1)?, size: row.get(2)?, content_hash: db::required(row, 3)? })
    });
    let Ok(Some(row)) = row else { return Freshness::Missing };
    if !files::is_file(path) {
        return Freshness::Missing;
    }
    match disk_state(&row) {
        Some(true) => Freshness::Current,
        Some(false) => Freshness::Stale,
        None => Freshness::Missing,
    }
}

/// `lastIndexedAt` of the stored metadata, or 0.
pub fn checked_at(db: &Connection) -> Result<Value> {
    Ok(metadata(db)?.and_then(|map| map.get("lastIndexedAt").cloned()).filter(|value| !value.is_null()).unwrap_or_else(|| Value::from(0)))
}

/// The `freshness` block of JSON output from the result of the check, limited to `watch` when it is not empty.
pub fn freshness_block(db: &Connection, checked: &Report, watch: &[String]) -> Result<Value> {
    let paths = |files: &[String]| -> Value {
        let watched = files.iter().filter(|path| watch.is_empty() || watch.contains(path));
        watched.map(|path| Value::String(path.clone())).collect()
    };
    let mut block = Map::new();
    block.insert("stale".into(), paths(&checked.stale));
    block.insert("missing".into(), paths(&checked.missing));
    block.insert("checkedAt".into(), checked_at(db)?);
    Ok(Value::Object(block))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One command checks the files once: the block takes the paths of the check, also of files that are not on disk.
    #[test]
    fn the_freshness_block_reports_the_result_of_the_check() {
        let db = db::open(":memory:").unwrap();
        crate::schema::create_schema(&db).unwrap();
        let checked = Report { stale: vec!["/no/a.ts".into(), "/no/b.ts".into()], missing: vec!["/no/b.ts".into()] };
        let block = freshness_block(&db, &checked, &[]).unwrap();
        assert_eq!(block["stale"], serde_json::json!(["/no/a.ts", "/no/b.ts"]));
        assert_eq!(block["missing"], serde_json::json!(["/no/b.ts"]));
        let block = freshness_block(&db, &checked, &["/no/a.ts".to_string()]).unwrap();
        assert_eq!((&block["stale"], &block["missing"]), (&serde_json::json!(["/no/a.ts"]), &serde_json::json!([])));
    }
}
