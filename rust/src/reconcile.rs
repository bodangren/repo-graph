//! Transactional replacement of the rows that a bounded scan owns (`persistPartialGraph`).

use crate::config::Candidate;
use crate::contracts;
use crate::db;
use crate::files;
use crate::js;
use crate::memory;
use crate::meta;
use crate::model::{Edge, IMPACT_TRAVERSAL_EDGE_TYPES, Node, Result, Snapshot};
use crate::persist;
use crate::reach;
use crate::schema;
use rusqlite::{Connection, params};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::Value;
use std::sync::Arc;

/// Largest number of sources one reach refresh may touch before the table is rebuilt.
const REFRESH_LIMIT: usize = 4096;
/// Reverse hops from a changed edge to the farthest changed reach row.
const ANCESTOR_HOPS: usize = reach::MAX_DEPTH as usize - 1;

/// Row counts of one reconciliation.
#[derive(Debug, Default, Clone)]
pub struct Mutations {
    pub nodes_deleted: usize,
    pub nodes_inserted: usize,
    pub edges_deleted: usize,
    pub edges_inserted: usize,
    pub files_updated: usize,
    pub files_deleted: usize,
    pub search_rows_updated: usize,
    pub documentation_rows_updated: usize,
    pub placeholders_reconciled: usize,
    pub package_ownership_updated: usize,
}

/// Which stored rows a snapshot replaces.
pub struct Scope<'a> {
    pub root: &'a str,
    /// Files whose nodes and outgoing edges are replaced.
    pub reconciled: &'a [String],
    /// Files that the user named, in binary order.
    pub changed: &'a [String],
    /// Custom edge types that the configuration owns, and all their current edges.
    pub configured: Option<(&'a [String], &'a [Edge])>,
}

struct OldNode {
    rowid: i64,
    id: String,
    is_file: bool,
}

/// Replace the rows of the reconciled files in one transaction.
///
/// The snapshot is freed before the reach table is brought up to date, which needs memory of its own.
pub fn apply(db: &mut Connection, snapshot: Snapshot, scope: &Scope) -> Result<Mutations> {
    let can_refresh = reach::can_use(db, reach::MAX_DEPTH as f64)?;
    schema::create_schema(db)?;
    schema::create_indexes(db)?;
    let transaction = db.transaction()?;
    let Replaced { mut counts, refreshed, paths } = Reconciliation {
        db: &transaction,
        snapshot: &snapshot,
        scope,
        reconciled: scope.reconciled.iter().map(String::as_str).collect(),
        paths: snapshot.nodes.iter().map(|node| (&*node.id, &node.file_path)).collect(),
        counts: Mutations::default(),
    }
    .run(can_refresh)?;
    drop(snapshot);
    memory::release_freed();
    match refreshed {
        Some(sources) => {
            reach::refresh(&transaction, &sources)?;
            reach::finalize(&transaction)?;
        }
        None => reach::rebuild(&transaction)?,
    }
    counts.files_updated = record_files(&transaction, scope.changed, &paths)?;
    meta::set_metadata(&transaction, schema::SCHEMA_VERSION, None, js::now_ms())?;
    meta::set(&transaction, "project_root", scope.root)?;
    transaction.commit()?;
    Ok(counts)
}

/// What remains to do after the rows are replaced.
struct Replaced {
    counts: Mutations,
    /// Sources whose reach rows changed, or `None` when the whole table must be rebuilt.
    refreshed: Option<Vec<String>>,
    /// Snapshot files outside the reconciled ones, in snapshot order.
    paths: Vec<Arc<str>>,
}

struct Reconciliation<'a> {
    db: &'a Connection,
    snapshot: &'a Snapshot,
    scope: &'a Scope<'a>,
    reconciled: FxHashSet<&'a str>,
    /// File path of every node in the snapshot.
    paths: FxHashMap<&'a str, &'a Arc<str>>,
    counts: Mutations,
}

impl<'a> Reconciliation<'a> {
    fn run(mut self, can_refresh: bool) -> Result<Replaced> {
        let db = self.db;
        // The marker returns when this transaction finishes the reach refresh.
        reach::invalidate(db);
        let old = self.old_nodes()?;
        // Rows that route through a removed edge go stale, so find them while the edges exist.
        let mut stale_sources = if can_refresh { self.stale_reach_sources(&old)? } else { None };
        let placeholders = self.referenced_placeholders(&old)?;
        self.delete_old_rows(&old)?;
        for path in self.scope.changed.iter().filter(|path| !files::exists(path)) {
            self.counts.files_deleted += db.execute("DELETE FROM files WHERE path = ?", [path])?;
        }
        let inserted = self.insert_nodes(&old, &placeholders)?;
        let mut traversal_sources = self.insert_edges(&inserted, stale_sources.is_some())?;
        self.sync_configured_edges(&mut stale_sources, &mut traversal_sources)?;
        self.delete_dangling_edges(&old)?;
        self.delete_unused_globals(&placeholders)?;
        self.merge_unresolved()?;

        let refreshed = match stale_sources {
            Some(stale) => reach::ancestors(db, inserted.into_iter().map(str::to_string).chain(traversal_sources), ANCESTOR_HOPS, REFRESH_LIMIT)?.map(|new| {
                let mut sources = stale;
                sources.extend(new);
                sources.extend(old.into_iter().map(|node| node.id));
                sources.extend(placeholders);
                sources
            }),
            None => None,
        };
        let refreshed = refreshed.filter(|sources| sources.len() <= REFRESH_LIMIT).map(|sources| sources.into_iter().collect());
        let mut seen: FxHashSet<&str> = FxHashSet::default();
        let paths = self.snapshot.nodes.iter().map(|node| &node.file_path);
        let paths = paths.filter(|path| !path.is_empty() && !self.reconciled.contains(&***path) && seen.insert(path)).cloned().collect();
        Ok(Replaced { counts: self.counts, refreshed, paths })
    }

    fn old_nodes(&self) -> Result<Vec<OldNode>> {
        let mut nodes = Vec::new();
        for path in self.scope.reconciled {
            nodes.extend(db::rows(self.db, "SELECT rowid, id, type FROM nodes WHERE file_path = ?", [path], |row| {
                Ok(OldNode { rowid: row.get(0)?, id: db::required(row, 1)?, is_file: db::required(row, 2)? == "file" })
            })?);
        }
        Ok(nodes)
    }

    fn stale_reach_sources(&self, old: &[OldNode]) -> Result<Option<FxHashSet<String>>> {
        let sql = format!("SELECT DISTINCT source FROM edges WHERE target = ? AND type IN ({})", reach::traversal_types_sql());
        let mut seeds: Vec<String> = old.iter().map(|node| node.id.clone()).collect();
        for node in old {
            seeds.extend(db::rows(self.db, &sql, [&node.id], |row| db::required(row, 0))?);
        }
        reach::ancestors(self.db, seeds, ANCESTOR_HOPS, REFRESH_LIMIT)
    }

    /// Nodes without a file that the replaced edges point to.
    fn referenced_placeholders(&self, old: &[OldNode]) -> Result<FxHashSet<String>> {
        let sql = "SELECT edges.target FROM edges JOIN nodes ON nodes.id = edges.target WHERE edges.source = ? AND nodes.file_path = ''";
        let mut placeholders = FxHashSet::default();
        for node in old {
            placeholders.extend(db::rows(self.db, sql, [&node.id], |row| db::required(row, 0))?);
        }
        Ok(placeholders)
    }

    fn delete_old_rows(&mut self, old: &[OldNode]) -> Result<()> {
        let db = self.db;
        for node in old {
            delete_search_row(db, node.rowid);
        }
        let mut delete_owned = db.prepare("DELETE FROM edges WHERE source = ?")?;
        for node in old {
            self.counts.edges_deleted += delete_owned.execute([&node.id])?;
        }
        // The snapshot is complete for a scanned source file. An edge from any other file stays, because its source was not read.
        let mut delete_edge = db.prepare("DELETE FROM edges WHERE id = ?")?;
        for node in old {
            for (edge, source) in db::rows(db, "SELECT id, source FROM edges WHERE target = ?", [&node.id], |row| {
                Ok((row.get::<_, i64>(0)?, db::required(row, 1)?))
            })? {
                if self.paths.contains_key(source.as_str()) {
                    self.counts.edges_deleted += delete_edge.execute([edge])?;
                }
            }
        }
        let mut delete_nodes = db.prepare("DELETE FROM nodes WHERE file_path = ?")?;
        for path in self.scope.reconciled {
            self.counts.nodes_deleted += delete_nodes.execute([path])?;
        }
        Ok(())
    }

    fn exists(&self, id: &str) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM nodes WHERE id = ?")?.exists([id])?)
    }

    /// Insert the nodes of reconciled and newly found files, and the global nodes that their edges need.
    fn insert_nodes(&mut self, old: &[OldNode], placeholders: &FxHashSet<String>) -> Result<Vec<&'a str>> {
        let db = self.db;
        let mut owned_paths = self.reconciled.clone();
        let mut known = db.prepare("SELECT 1 FROM nodes WHERE file_path = ? LIMIT 1")?;
        let mut checked: FxHashSet<&str> = FxHashSet::default();
        for node in &self.snapshot.nodes {
            let path: &str = &node.file_path;
            if !path.is_empty() && !owned_paths.contains(path) && checked.insert(path) && !known.exists([path])? {
                owned_paths.insert(path);
            }
        }
        let is_owned = |id: &str| self.paths.get(id).is_some_and(|path| !path.is_empty() && owned_paths.contains(&***path));
        let admitted: FxHashSet<&str> = self
            .snapshot
            .edges
            .iter()
            .filter(|edge| self.paths.get(&*edge.target).is_some_and(|path| path.is_empty()) && is_owned(&edge.source))
            .map(|edge| &*edge.target)
            .collect();
        let old_ids: FxHashSet<&str> = old.iter().map(|node| node.id.as_str()).collect();
        let mut insert = db.prepare(persist::INSERT_NODE)?;
        let mut index = db.prepare("INSERT INTO nodes_fts(rowid, id, name, file_path, summary, documentation, tags) VALUES (?, ?, ?, ?, ?, ?, ?)")?;
        let mut inserted = Vec::new();
        for node in &self.snapshot.nodes {
            let is_global = node.file_path.is_empty();
            let is_wanted = if is_global { admitted.contains(&*node.id) } else { owned_paths.contains(&*node.file_path) };
            if !is_wanted || self.exists(&node.id)? {
                continue;
            }
            persist::insert_node(&mut insert, node)?;
            // The Bun version ignores a failed index write.
            let _ = index.execute(params![
                db.last_insert_rowid(),
                &*node.id,
                node.name,
                &*node.file_path,
                node.summary,
                node.documentation,
                node.tags
            ]);
            self.counts.search_rows_updated += 1;
            self.counts.nodes_inserted += 1;
            self.counts.documentation_rows_updated += usize::from(node.documentation.is_some());
            self.counts.package_ownership_updated += usize::from(node.package_id.as_deref().is_some_and(|package| !package.is_empty()));
            if is_global && (placeholders.contains(&*node.id) || !old_ids.contains(&*node.id)) {
                self.counts.placeholders_reconciled += 1;
            }
            inserted.push(&*node.id);
        }
        Ok(inserted)
    }

    /// Insert the edges that the scan owns and return the sources of new traversal edges.
    fn insert_edges(&mut self, inserted: &[&str], needs_sources: bool) -> Result<Vec<String>> {
        let inserted: FxHashSet<&str> = inserted.iter().copied().collect();
        let mut stored_path = self.db.prepare("SELECT file_path FROM nodes WHERE id = ?")?;
        let mut is_reconciled = |id: &str| -> Result<bool> {
            if let Some(path) = self.paths.get(id) {
                return Ok(self.reconciled.contains(&***path));
            }
            let mut rows = stored_path.query([id])?;
            Ok(match rows.next()? {
                Some(row) => self.reconciled.contains(db::required(row, 0)?.as_str()),
                None => false,
            })
        };
        let mut insert = self.db.prepare(persist::INSERT_EDGE)?;
        let mut seen = FxHashSet::default();
        let mut sources = Vec::new();
        for edge in &self.snapshot.edges {
            // An edge of a file outside the scan keeps its stored row, so inserting it here would repeat it.
            let is_owned = inserted.contains(&*edge.source)
                || is_reconciled(&edge.source)?
                || (self.paths.contains_key(&*edge.source) && (inserted.contains(&*edge.target) || is_reconciled(&edge.target)?));
            // Only configured edges can repeat an edge of the scan.
            if !is_owned || (self.scope.configured.is_some() && !seen.insert(key(edge))) {
                continue;
            }
            persist::insert_edge(&mut insert, edge)?;
            self.counts.edges_inserted += 1;
            if needs_sources && IMPACT_TRAVERSAL_EDGE_TYPES.contains(&&*edge.kind) && sources.last().is_none_or(|last: &String| **last != *edge.source) {
                sources.push(edge.source.to_string());
            }
        }
        Ok(sources)
    }

    /// Make the stored edges of configured types equal to the ones the configuration generates.
    fn sync_configured_edges(&mut self, stale: &mut Option<FxHashSet<String>>, added: &mut Vec<String>) -> Result<()> {
        let Some((types, edges)) = self.scope.configured else { return Ok(()) };
        let mut positions: FxHashMap<(&str, &str, &str, &str), usize> = FxHashMap::default();
        let mut wanted: Vec<Option<&Edge>> = Vec::new();
        for edge in edges.iter().filter(|edge| types.iter().any(|kind| *kind == edge.kind)) {
            if !positions.contains_key(&key(edge)) && self.exists(&edge.source)? && self.exists(&edge.target)? {
                positions.insert(key(edge), wanted.len());
                wanted.push(Some(edge));
            }
        }
        let sql = format!(
            "SELECT id, source, target, type, metadata, direction = 'forward' AND weight = 1 FROM edges WHERE type IN ({})",
            db::placeholders(types.len())
        );
        let stored = db::rows(self.db, &sql, rusqlite::params_from_iter(types), |row| {
            Ok((row.get::<_, i64>(0)?, [db::required(row, 1)?, db::required(row, 2)?, db::required(row, 3)?, db::required(row, 4)?], row.get(5)?))
        })?;
        for (id, [source, target, kind, metadata], is_plain) in stored {
            let position = if is_plain { positions.get(&(source.as_str(), target.as_str(), kind.as_str(), metadata.as_str())) } else { None };
            if position.is_some_and(|position| wanted[*position].take().is_some()) {
                continue;
            }
            self.counts.edges_deleted += self.db.execute("DELETE FROM edges WHERE id = ?", [id])?;
            if let Some(stale) = stale {
                stale.insert(source);
            }
        }
        let mut insert = self.db.prepare(persist::INSERT_EDGE)?;
        for edge in wanted.into_iter().flatten() {
            persist::insert_edge(&mut insert, edge)?;
            self.counts.edges_inserted += 1;
            if IMPACT_TRAVERSAL_EDGE_TYPES.contains(&&*edge.kind) {
                added.push(edge.source.to_string());
            }
        }
        Ok(())
    }

    /// Remove the edges into symbols that no longer exist. Edges into a removed
    /// file stay: they are the unresolved imports that a clean scan records.
    fn delete_dangling_edges(&mut self, old: &[OldNode]) -> Result<()> {
        for node in old.iter().filter(|node| !node.is_file) {
            if !self.exists(&node.id)? {
                self.counts.edges_deleted += self.db.prepare_cached("DELETE FROM edges WHERE target = ?")?.execute([&node.id])?;
            }
        }
        Ok(())
    }

    /// Remove placeholders and contracts that no edge uses any more.
    fn delete_unused_globals(&mut self, placeholders: &FxHashSet<String>) -> Result<()> {
        const UNUSED: &str = "NOT EXISTS (SELECT 1 FROM edges WHERE edges.source = nodes.id)
          AND NOT EXISTS (SELECT 1 FROM edges WHERE edges.target = nodes.id)";
        let mut rows = Vec::new();
        for id in placeholders {
            let sql = format!("SELECT rowid FROM nodes WHERE id = ? AND file_path = '' AND {UNUSED}");
            rows.extend(db::rows(self.db, &sql, [id], |row| row.get::<_, i64>(0))?);
        }
        let sql = format!("SELECT rowid FROM nodes WHERE type = 'contract' AND {UNUSED}");
        let contracts = db::rows(self.db, &sql, [], |row| row.get::<_, i64>(0))?;
        rows.extend(contracts.into_iter().filter(|rowid| !rows.contains(rowid)).collect::<Vec<_>>());
        for rowid in rows {
            delete_search_row(self.db, rowid);
            let deleted = self.db.prepare_cached("DELETE FROM nodes WHERE rowid = ?")?.execute([rowid])?;
            self.counts.nodes_deleted += deleted;
            self.counts.placeholders_reconciled += deleted;
        }
        Ok(())
    }

    /// Replace the unresolved fetch counts of the scanned files and keep the others.
    fn merge_unresolved(&self) -> Result<()> {
        let stored = meta::get(self.db, contracts::UNRESOLVED_META_KEY)?.and_then(|raw| js::parse_json::<Value>(&raw).ok());
        let mut merged: Vec<(String, u64)> = stored
            .as_ref()
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter_map(|(path, count)| Some((path.clone(), count.as_u64()?)))
            .filter(|(path, _)| !self.reconciled.contains(path.as_str()))
            .collect();
        for (path, count) in &self.snapshot.contract_unresolved {
            merged.retain(|(known, _)| known != path);
            merged.push((path.clone(), *count));
        }
        persist::write_contract_unresolved(self.db, merged)
    }
}

/// Store the freshness records of the changed files and of files that the graph did not know.
fn record_files(db: &Connection, changed: &[String], paths: &[Arc<str>]) -> Result<usize> {
    let count = |path: &str| db::count(db, "SELECT COUNT(*) FROM nodes WHERE file_path = ?", [path]);
    let mut updated = 0;
    for path in changed.iter().filter(|path| files::exists(path)) {
        persist::record_file(db, path, None, count(path)?)?;
        updated += 1;
    }
    for path in paths {
        if !db.prepare_cached("SELECT 1 FROM files WHERE path = ?")?.exists([&**path])? {
            persist::record_file(db, path, None, count(path)?)?;
        }
    }
    Ok(updated)
}

fn key(edge: &Edge) -> (&str, &str, &str, &str) {
    (&edge.source, &edge.target, &edge.kind, edge.metadata.as_deref().unwrap_or(""))
}

fn delete_search_row(db: &Connection, rowid: i64) {
    // The Bun version ignores a failed index write.
    let _ = db.prepare_cached("DELETE FROM nodes_fts WHERE rowid = ?").and_then(|mut delete| delete.execute([rowid]));
}

/// Stored nodes of other files merged with the scanned nodes, which win.
pub fn merge_candidates(stored: Vec<Candidate>, scanned: &[Node], reconciled: &[String]) -> Vec<Candidate> {
    let reconciled: FxHashSet<&str> = reconciled.iter().map(String::as_str).collect();
    let mut merged: Vec<Candidate> = stored.into_iter().filter(|node| !reconciled.contains(&*node.file_path)).collect();
    let mut positions: FxHashMap<Arc<str>, usize> = merged.iter().enumerate().map(|(index, node)| (node.id.clone(), index)).collect();
    for node in scanned {
        match positions.get(&node.id) {
            Some(position) => merged[*position] = node.into(),
            None => {
                positions.insert(node.id.clone(), merged.len());
                merged.push(node.into());
            }
        }
    }
    merged
}
