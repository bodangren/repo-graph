//! Transactional replacement of the rows that a bounded scan owns (`persistPartialGraph`).

use crate::config::{Candidate, Generator};
use crate::contracts;
use crate::db;
use crate::files;
use crate::js;
use crate::memory;
use crate::meta;
use crate::model::{IMPACT_TRAVERSAL_EDGE_TYPES, Node, Result, Snapshot};
use crate::persist::{self, ScannedFile};
use crate::reach;
use crate::scan;
use crate::schema;
use crate::watch;
use rusqlite::{Connection, params};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::Value;
use std::collections::BTreeMap;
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
    /// Every read file is rewritten.
    pub is_everything: bool,
    /// Files that the scan read.
    pub read: &'a [Arc<str>],
    /// Files that a full scan no longer reads.
    pub dropped: &'a [String],
    pub root: &'a str,
    /// Files whose nodes and outgoing edges are replaced.
    pub reconciled: &'a [String],
    /// Files that the user named, in binary order.
    pub changed: &'a [String],
    /// Custom edge types that the configuration owns, and what generates their current edges.
    pub configured: Option<(&'a [String], &'a Generator)>,
    /// The files that are only `--include` file nodes.
    pub bare: &'a [String],
    /// The new record of the imports that reach unlisted files; `None` keeps the stored one.
    pub imports: Option<Option<&'a str>>,
    /// The `watched` rows that change with the graph rows.
    pub watched: watch::Update,
}

struct OldNode {
    rowid: i64,
    id: String,
    is_file: bool,
}

/// Replace the rows of the reconciled files in one transaction.
///
/// The snapshot is freed before the reach table is brought up to date, which needs memory of its own.
pub fn apply(db: &mut Connection, mut snapshot: Snapshot, scope: Scope) -> Result<Mutations> {
    let interfaces = std::mem::take(&mut snapshot.interfaces);
    let uses = std::mem::take(&mut snapshot.uses);
    let records = std::mem::take(&mut snapshot.records);
    let can_refresh = reach::can_use(db, reach::MAX_DEPTH as f64)?;
    schema::create_schema(db)?;
    schema::create_indexes(db)?;
    let transaction = db.transaction()?;
    let Replaced { mut counts, refreshed } = Reconciliation {
        db: &transaction,
        snapshot: &snapshot,
        scope: &scope,
        reconciled: scope.reconciled.iter().map(String::as_str).collect(),
        read: scope.read.iter().map(|path| &**path).collect(),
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
    // Before the freshness records, which tell whether the content of a file changed.
    record_interfaces(&transaction, &scope, &interfaces)?;
    record_uses(&transaction, &scope, &uses)?;
    for path in scope.reconciled.iter().chain(scope.changed).chain(scope.dropped) {
        transaction.execute("DELETE FROM meta WHERE key = ?", [format!("convex:{path}")])?;
    }
    for file in records.iter().filter(|file| file.has_tables && scope.read.contains(&file.path)) {
        meta::set(&transaction, &format!("convex:{}", file.path), "1")?;
    }
    counts.files_updated = record_files(&transaction, scope.changed, scope.read, &records)?;
    let touched = scope.changed.iter().chain(scope.dropped).map(String::as_str).chain(scope.read.iter().map(|path| &**path));
    let aliases: Vec<_> = scope.changed.iter().filter_map(|path| {
        let parent = crate::js::dirname(path);
        let real = crate::files::real_path(parent);
        (real != parent && std::path::Path::new(&real).starts_with(scope.root))
            .then(|| crate::js::join(&real, crate::js::basename(path)))
    }).collect();
    scope.watched.write(&transaction, scope.root, touched.chain(aliases.iter().map(String::as_str)))?;
    record_included(&transaction, scope.bare)?;
    match scope.imports {
        Some(Some(value)) => meta::set(&transaction, persist::CLOSURE_KEY, value)?,
        Some(None) => {
            transaction.execute("DELETE FROM meta WHERE key = ?", [persist::CLOSURE_KEY])?;
        }
        None => {}
    }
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
}

struct Reconciliation<'a> {
    db: &'a Connection,
    snapshot: &'a Snapshot,
    scope: &'a Scope<'a>,
    reconciled: FxHashSet<&'a str>,
    /// Source files that the scan parsed.
    read: FxHashSet<&'a str>,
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
        // New nodes get keys above this one, so no new node takes the key of a removed node.
        let last_key = db::count(db, "SELECT COALESCE(MAX(rowid), 0) FROM nodes", [])?;
        // Rows that route through a removed edge go stale, so find them while the edges exist.
        let stale_sources = if can_refresh { self.stale_reach_sources(&old)? } else { None };
        // No node goes when the snapshot holds every old id. `reach` then stays right if its edges stay, too, and no new node
        // is an end of one.
        let followed = match can_refresh && old.iter().all(|node| self.paths.contains_key(node.id.as_str())) {
            true => Some(self.followed_edges(old.iter().map(|node| node.id.as_str()))?),
            false => None,
        };
        let globals = self.referenced_globals(&old)?;
        let mut kept = self.unchanged_nodes(&old)?;
        self.delete_old_rows(&old, &kept)?;
        for path in self.scope.changed.iter().filter(|path| !files::is_file(path)).chain(self.scope.dropped) {
            self.counts.files_deleted += db.execute("DELETE FROM files WHERE path = ?", [path])?;
        }
        let inserted = self.insert_nodes(&old, &mut kept, &globals, last_key)?;
        self.delete_reach_of_removed(&old)?;
        let traversal_sources = self.insert_edges(&inserted, stale_sources.is_some())?;
        let custom_changed = self.sync_configured_edges()?;
        self.delete_dangling_edges(&old)?;
        self.delete_unused_globals(&globals)?;
        self.insert_unresolved(&inserted)?;
        self.merge_unresolved_fetches()?;

        let is_followed_same = match followed {
            Some(followed) => {
                let old_ids: FxHashSet<&str> = old.iter().map(|node| node.id.as_str()).collect();
                let added: FxHashSet<&str> = inserted.iter().copied().filter(|id| !old_ids.contains(id)).collect();
                let now = self.followed_edges(old_ids.iter().copied().chain(added.iter().copied()))?;
                // An edge can name a node before the node exists, and `reach` has rows only for the nodes that do.
                followed == now && !now.iter().any(|(source, target, _)| added.contains(source.as_str()) || added.contains(target.as_str()))
            }
            None => false,
        };
        let refreshed = match stale_sources {
            _ if custom_changed => None,
            _ if is_followed_same => Some(FxHashSet::default()),
            Some(stale) => reach::ancestors(db, inserted.into_iter().map(str::to_string).chain(traversal_sources), ANCESTOR_HOPS, REFRESH_LIMIT)?.map(|new| {
                let mut sources = stale;
                sources.extend(new);
                sources.extend(old.into_iter().map(|node| node.id));
                sources.extend(globals);
                sources
            }),
            None => None,
        };
        let refreshed = refreshed.filter(|sources| sources.len() <= REFRESH_LIMIT).map(|sources| sources.into_iter().collect());
        Ok(Replaced { counts: self.counts, refreshed })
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

    /// The edges from and to `ids` that `reach` follows, as `(source, target, type)`, those of each source in row order.
    /// The rows of `reach` depend on nothing else of an edge.
    fn followed_edges<'i>(&self, ids: impl Iterator<Item = &'i str>) -> Result<Vec<(String, String, String)>> {
        let types = reach::traversal_types_sql();
        let sql = format!(
            "SELECT id, source, target, type FROM edges WHERE source = ?1 AND type IN ({types})
             UNION ALL SELECT id, source, target, type FROM edges WHERE target = ?1 AND type IN ({types})"
        );
        let mut select = self.db.prepare(&sql)?;
        let mut found = BTreeMap::new();
        for id in ids {
            let mut rows = select.query([id])?;
            while let Some(row) = rows.next()? {
                found.insert((db::required(row, 1)?, row.get::<_, i64>(0)?), (db::required(row, 2)?, db::required(row, 3)?));
            }
        }
        Ok(found.into_iter().map(|((source, _), (target, kind))| (source, target, kind)).collect())
    }

    /// Nodes without a file that the replaced edges point to: external functions and contracts.
    fn referenced_globals(&self, old: &[OldNode]) -> Result<FxHashSet<String>> {
        let sql = "SELECT edges.target FROM edges JOIN nodes ON nodes.id = edges.target WHERE edges.source = ? AND nodes.file_path = ''";
        let mut globals = FxHashSet::default();
        for node in old {
            globals.extend(db::rows(self.db, sql, [&node.id], |row| db::required(row, 0))?);
        }
        Ok(globals)
    }

    /// The ids of the old nodes whose rows the snapshot holds unchanged. Their rows and search rows stay, since writing
    /// them again is most of the cost of a file that only imports from a changed one.
    fn unchanged_nodes(&self, old: &[OldNode]) -> Result<FxHashSet<&'a str>> {
        let mut keys: FxHashMap<&str, i64> = old.iter().map(|node| (node.id.as_str(), node.rowid)).collect();
        let mut select = self.db.prepare(persist::SAME_NODE)?;
        let mut kept = FxHashSet::default();
        for node in &self.snapshot.nodes {
            // Only the first node of an id is stored.
            if let Some(rowid) = keys.remove(&*node.id) && persist::is_same_node(&mut select, node, rowid)? {
                kept.insert(&*node.id);
            }
        }
        Ok(kept)
    }

    fn delete_old_rows(&mut self, old: &[OldNode], kept: &FxHashSet<&str>) -> Result<()> {
        let db = self.db;
        let replaced = || old.iter().filter(|node| !kept.contains(node.id.as_str()));
        for node in replaced() {
            delete_search_row(db, node.rowid);
        }
        let mut delete_owned = db.prepare("DELETE FROM edges WHERE source = ?")?;
        let mut delete_unresolved = db.prepare("DELETE FROM unresolved WHERE source = ?")?;
        for node in old {
            self.counts.edges_deleted += delete_owned.execute([&node.id])?;
            delete_unresolved.execute([&node.id])?;
        }
        // An edge belongs to its source file. A file that is only read has no complete snapshot, so its edges stay, like
        // the edges of a file that was not read. The other rows of the snapshot, as of environment files, are complete.
        let mut delete_edge = db.prepare("DELETE FROM edges WHERE id = ?")?;
        for node in old {
            for (edge, source) in db::rows(db, "SELECT id, source FROM edges WHERE target = ?", [&node.id], |row| {
                Ok((row.get::<_, i64>(0)?, db::required(row, 1)?))
            })? {
                if self.paths.get(source.as_str()).is_some_and(|path| !self.read.contains(&***path)) {
                    self.counts.edges_deleted += delete_edge.execute([edge])?;
                }
            }
        }
        let mut delete_node = db.prepare("DELETE FROM nodes WHERE rowid = ?")?;
        for node in replaced() {
            delete_node.execute([node.rowid])?;
        }
        // The counts are of the rows that the update replaces, also of those that it finds unchanged.
        self.counts.nodes_deleted += old.len();
        Ok(())
    }

    fn exists(&self, id: &str) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM nodes WHERE id = ?")?.exists([id])?)
    }

    /// Insert the nodes of reconciled and newly found files, and the global nodes that their edges need.
    ///
    /// A node that stays keeps its `rowid`, which `reach` names it by. A node of `kept` has its rows already.
    fn insert_nodes(
        &mut self,
        old: &[OldNode],
        kept: &mut FxHashSet<&str>,
        globals: &FxHashSet<String>,
        mut last_key: i64,
    ) -> Result<Vec<&'a str>> {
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
        let old_keys: FxHashMap<&str, i64> = old.iter().map(|node| (node.id.as_str(), node.rowid)).collect();
        let mut insert = db.prepare(persist::INSERT_NODE)?;
        let mut index = db.prepare("INSERT INTO nodes_fts(rowid, id, name, file_path, summary, documentation, tags) VALUES (?, ?, ?, ?, ?, ?, ?)")?;
        let mut inserted = Vec::new();
        for node in &self.snapshot.nodes {
            let is_global = node.file_path.is_empty();
            let is_wanted = if is_global { admitted.contains(&*node.id) } else { owned_paths.contains(&*node.file_path) };
            if !is_wanted {
                continue;
            }
            if !kept.remove(&*node.id) {
                if self.exists(&node.id)? {
                    continue;
                }
                let key = old_keys.get(&*node.id).copied().unwrap_or_else(|| {
                    last_key += 1;
                    last_key
                });
                persist::insert_node(&mut insert, node, Some(key))?;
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
            }
            self.counts.search_rows_updated += 1;
            self.counts.nodes_inserted += 1;
            self.counts.documentation_rows_updated += usize::from(node.documentation.is_some());
            self.counts.package_ownership_updated += usize::from(node.package_id.as_deref().is_some_and(|package| !package.is_empty()));
            if is_global && (globals.contains(&*node.id) || !old_keys.contains_key(&*node.id)) {
                self.counts.placeholders_reconciled += 1;
            }
            inserted.push(&*node.id);
        }
        Ok(inserted)
    }

    fn delete_reach_of_removed(&self, old: &[OldNode]) -> Result<()> {
        for node in old {
            if !self.exists(&node.id)? {
                delete_reach(self.db, node.rowid)?;
            }
        }
        Ok(())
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
        let mut sources = Vec::new();
        for edge in &self.snapshot.edges {
            // An edge of another file keeps its stored row, so inserting it here would repeat it.
            let is_owned = inserted.contains(&*edge.source)
                || is_reconciled(&edge.source)?
                || (self.paths.get(&*edge.source).is_some_and(|path| !self.read.contains(&***path))
                    && (inserted.contains(&*edge.target) || is_reconciled(&edge.target)?));
            if !is_owned {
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
    fn sync_configured_edges(&mut self) -> Result<bool> {
        let Some((types, generator)) = self.scope.configured else { return Ok(false) };
        let mut traversal_changed = false;
        let db = self.db;
        let mut numbers: FxHashMap<&str, u32> = FxHashMap::default();
        for (number, id) in generator.ids().enumerate() {
            if self.exists(id)? {
                numbers.insert(id, number as u32);
            }
        }
        // `None` for a type that the configuration does not own, or a node that does not exist.
        let pair = |source: &str, target: &str, kind: &str| -> Option<Pair> {
            let kind = types.iter().position(|known| known == kind)?;
            Some((kind as u32, *numbers.get(source)?, *numbers.get(target)?))
        };
        let mut wanted = Pairs::default();
        generator.each(&mut |source, target, kind| {
            if let Some(pair) = pair(source, target, kind) {
                wanted.insert(pair);
            }
            Ok(())
        })?;
        let mut kept = Pairs::default();
        let mut removed = Vec::new();
        let filter = if generator.shares_scanner_type() { "configured = 1 AND " } else { "" };
        let sql = format!("SELECT id, source, target, type, metadata FROM edges WHERE {filter}type IN ({})", db::placeholders(types.len()));
        let mut statement = db.prepare(&sql)?;
        let mut rows = statement.query(rusqlite::params_from_iter(types))?;
        while let Some(row) = rows.next()? {
            // Borrowed, because there can be a million rows. A `NULL` reads as empty.
            let text = |index| -> rusqlite::Result<&str> { Ok(row.get_ref(index)?.as_str().unwrap_or_default()) };
            let source = text(1)?;
            let found = pair(source, text(2)?, text(3)?);
            if matches!(row.get_ref(4)?, rusqlite::types::ValueRef::Null) && let Some(pair) = found && wanted.take(pair) {
                kept.insert(pair);
                continue;
            }
            removed.push(row.get::<_, i64>(0)?);
            traversal_changed |= IMPACT_TRAVERSAL_EDGE_TYPES.contains(&text(3)?);
        }
        drop(rows);
        let mut delete = db.prepare("DELETE FROM edges WHERE id = ?")?;
        for id in removed {
            self.counts.edges_deleted += delete.execute([id])?;
        }
        let mut insert = db.prepare(persist::configured_insert(generator))?;
        generator.each(&mut |source, target, kind| {
            if pair(source, target, kind).is_some_and(|pair| !kept.take(pair)) {
                traversal_changed |= IMPACT_TRAVERSAL_EDGE_TYPES.contains(&kind);
                insert.execute(params![&**source, &**target, kind, None::<&str>])?;
                self.counts.edges_inserted += 1;
            }
            Ok(())
        })?;
        Ok(traversal_changed)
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

    /// Remove external functions and contracts that no edge uses any more.
    fn delete_unused_globals(&mut self, globals: &FxHashSet<String>) -> Result<()> {
        const UNUSED: &str = "NOT EXISTS (SELECT 1 FROM edges WHERE edges.source = nodes.id)
          AND NOT EXISTS (SELECT 1 FROM edges WHERE edges.target = nodes.id)";
        let mut rows = Vec::new();
        for id in globals {
            let sql = format!("SELECT rowid FROM nodes WHERE id = ? AND file_path = '' AND {UNUSED}");
            rows.extend(db::rows(self.db, &sql, [id], |row| row.get::<_, i64>(0))?);
        }
        let sql = format!("SELECT rowid FROM nodes WHERE type = 'contract' AND {UNUSED}");
        let contracts = db::rows(self.db, &sql, [], |row| row.get::<_, i64>(0))?;
        rows.extend(contracts.into_iter().filter(|rowid| !rows.contains(rowid)).collect::<Vec<_>>());
        for rowid in rows {
            delete_search_row(self.db, rowid);
            delete_reach(self.db, rowid)?;
            let deleted = self.db.prepare_cached("DELETE FROM nodes WHERE rowid = ?")?.execute([rowid])?;
            self.counts.nodes_deleted += deleted;
            self.counts.placeholders_reconciled += deleted;
        }
        Ok(())
    }

    /// Insert the unresolved rows of the files whose rows were deleted or that the graph did not hold.
    fn insert_unresolved(&self, inserted: &[&str]) -> Result<()> {
        let inserted: FxHashSet<&str> = inserted.iter().copied().collect();
        let mut insert = self.db.prepare(persist::INSERT_UNRESOLVED)?;
        for row in &self.snapshot.unresolved {
            let is_reconciled = self.paths.get(&*row.source).is_some_and(|path| self.reconciled.contains(&***path));
            if is_reconciled || inserted.contains(&*row.source) {
                persist::insert_unresolved(&mut insert, row)?;
            }
        }
        Ok(())
    }

    /// Replace the unresolved fetch counts of the scanned files and keep the others.
    fn merge_unresolved_fetches(&self) -> Result<()> {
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

/// The type of an edge and its two nodes, as numbers.
type Pair = (u32, u32, u32);

#[derive(Default)]
struct Pairs(Vec<FxHashMap<Pair, u64>>);

impl Pairs {
    fn insert(&mut self, (kind, source, target): Pair) {
        let key = (kind, source, target / 64);
        let mask = 1 << (target % 64);
        for layer in &mut self.0 {
            let bits = layer.entry(key).or_default();
            if *bits & mask == 0 {
                *bits |= mask;
                return;
            }
        }
        let mut layer = FxHashMap::default();
        layer.insert(key, mask);
        self.0.push(layer);
    }

    fn take(&mut self, (kind, source, target): Pair) -> bool {
        let mask = 1 << (target % 64);
        for layer in &mut self.0 {
            if let Some(bits) = layer.get_mut(&(kind, source, target / 64)) && *bits & mask != 0 {
                *bits &= !mask;
                return true;
            }
        }
        false
    }
}

/// Store the interfaces of the files whose changes this update has followed.
///
/// A file with a change that the user has not named loses its interface, so the update that names it follows
/// every re-export of it.
fn record_interfaces(db: &Connection, scope: &Scope, interfaces: &[(Arc<str>, String)]) -> Result<()> {
    let mut delete = db.prepare("DELETE FROM meta WHERE key = ?")?;
    for path in scope.changed.iter().chain(scope.dropped) {
        delete.execute([persist::interface_key(path)])?;
    }
    let mut recorded = db.prepare("SELECT content_hash FROM files WHERE path = ?")?;
    let changed: FxHashSet<&str> = scope.changed.iter().map(String::as_str).collect();
    for (path, interface) in interfaces {
        let is_followed = scope.is_everything || changed.contains(&**path) || {
            let mut rows = recorded.query([&**path])?;
            match rows.next()? {
                Some(row) => interface.split_once(' ').is_some_and(|(hash, _)| db::required(row, 0).is_ok_and(|known| known == hash)),
                // The graph did not hold the file, so all its rows are written from this content.
                None => true,
            }
        };
        if is_followed {
            meta::set(db, &persist::interface_key(path), interface)?;
        } else {
            delete.execute([persist::interface_key(path)])?;
        }
    }
    Ok(())
}

/// Replace the uses of the rewritten files and of read files that the graph did not know, as their rows are.
fn record_uses(db: &Connection, scope: &Scope, uses: &[(Arc<str>, String)]) -> Result<()> {
    let rewritten: FxHashSet<&str> = scope.reconciled.iter().chain(scope.changed).chain(scope.dropped).map(String::as_str).collect();
    let mut delete = db.prepare("DELETE FROM meta WHERE key = ?")?;
    for path in &rewritten {
        delete.execute([persist::uses_key(path)])?;
    }
    let mut recorded = db.prepare("SELECT 1 FROM files WHERE path = ?")?;
    for (path, found) in uses {
        if rewritten.contains(&**path) || !recorded.exists([&**path])? {
            meta::set(db, &persist::uses_key(path), found)?;
        }
    }
    Ok(())
}

/// Store the `--include` files of the graph. A file node has no interface, also when the file was a source before.
fn record_included(db: &Connection, bare: &[String]) -> Result<()> {
    let mut delete = db.prepare("DELETE FROM meta WHERE key = ?")?;
    for path in bare {
        delete.execute([persist::interface_key(path)])?;
    }
    let Some(value) = scan::included_meta(bare.iter().filter(|path| files::is_file(path)).cloned().collect()) else {
        delete.execute([persist::INCLUDED_KEY])?;
        return Ok(());
    };
    meta::set(db, persist::INCLUDED_KEY, &value)
}

/// Store the freshness records of the changed files and of read files that the graph did not know.
///
/// A full scan records only the files that it reads. A file with a record keeps one, as `--include` gives.
fn record_files(db: &Connection, changed: &[String], read: &[Arc<str>], records: &[ScannedFile]) -> Result<usize> {
    let records: FxHashMap<&str, &ScannedFile> = records.iter().map(|file| (&*file.path, file)).collect();
    let is_read: FxHashSet<&str> = read.iter().map(|path| &**path).collect();
    let is_recorded = |path: &str| -> Result<bool> { Ok(db.prepare_cached("SELECT 1 FROM files WHERE path = ?")?.exists([path])?) };
    let mut updated = 0;
    for path in changed.iter().filter(|path| files::is_file(path)) {
        if !is_read.contains(path.as_str()) && !is_recorded(path)? {
            continue;
        }
        persist::record_file(db, path, records.get(path.as_str()).copied())?;
        updated += 1;
    }
    for path in read {
        if !is_recorded(path)? {
            persist::record_file(db, path, records.get(&**path).copied())?;
        }
    }
    Ok(updated)
}

/// Remove the reach rows that name a node, so that its key can name another one.
fn delete_reach(db: &Connection, rowid: i64) -> Result<()> {
    if reach::table_exists(db)? {
        db.prepare_cached("DELETE FROM reach WHERE source = ?")?.execute([rowid])?;
        db.prepare_cached("DELETE FROM reach WHERE target = ?")?.execute([rowid])?;
    }
    Ok(())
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
