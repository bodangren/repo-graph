//! Minimum-depth dependency reach (`reach.ts`).

use crate::db;
use crate::meta;
use crate::model::{IMPACT_TRAVERSAL_EDGE_TYPES, Result};
use crate::schema;
use rusqlite::{Connection, params, params_from_iter};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::Value;
use std::borrow::Borrow;
use std::collections::BTreeMap;
use std::hash::Hash;

/// Maximum dependency depth stored in the reach table.
pub const MAX_DEPTH: i64 = 3;
/// Separator between middle node ids inside one stored derivation.
pub const MID_SEPARATOR: char = '\u{1f}';
/// Meta key holding the validity marker.
pub const STATE_KEY: &str = "reach_state";
const FORMAT: &str = "2";

/// The traversal edge types as an SQL list; the names hold no quotes.
pub fn traversal_types_sql() -> String {
    IMPACT_TRAVERSAL_EDGE_TYPES.map(|kind| format!("'{kind}'")).join(",")
}

/// Clear the validity marker before a graph mutation.
pub fn invalidate(db: &Connection) {
    // A database without a meta table has no marker to clear.
    let _ = db.execute("DELETE FROM meta WHERE key = ?", [STATE_KEY]);
}

fn checksum(db: &Connection) -> Result<(i64, i64)> {
    Ok(db::first(db, "SELECT COUNT(*), COALESCE(SUM(depth), 0) FROM reach", [], |row| Ok((row.get(0)?, row.get(1)?)))?.unwrap_or((0, 0)))
}

fn node_count(db: &Connection) -> Result<i64> {
    db::count(db, "SELECT COUNT(*) FROM nodes", [])
}

/// Whether a traversal self-loop on a file node makes the table unusable.
pub fn has_unsafe_shape(db: &Connection) -> Result<bool> {
    let sql = format!(
        "SELECT 1 FROM edges e JOIN nodes n ON n.id = e.source
         WHERE e.source = e.target AND e.type IN ({}) AND n.type = 'file' LIMIT 1",
        traversal_types_sql()
    );
    Ok(db::first(db, &sql, [], |_| Ok(()))?.is_some())
}

fn write_state(db: &Connection, rows: i64, depth_sum: i64, nodes: i64, is_unsafe: bool) -> Result<()> {
    let state = format!("{{\"format\":\"{FORMAT}\",\"reachRows\":{rows},\"depthSum\":{depth_sum},\"nodes\":{nodes},\"unsafe\":{is_unsafe}}}");
    meta::set(db, STATE_KEY, &state)
}

/// Record that the table is complete for the current graph.
pub fn finalize(db: &Connection) -> Result<()> {
    let is_unsafe = has_unsafe_shape(db)?;
    if is_unsafe {
        db.execute("DELETE FROM reach", [])?;
    }
    let (rows, depth_sum) = checksum(db)?;
    write_state(db, rows, depth_sum, node_count(db)?, is_unsafe)
}

fn has_extra_column(db: &Connection) -> Result<bool> {
    Ok(db::rows(db, "PRAGMA table_info(reach)", [], |row| db::required(row, 1))?.iter().any(|name| name == "extra_paths"))
}

/// Return whether the database contains the reach table.
pub fn table_exists(db: &Connection) -> Result<bool> {
    Ok(db::first(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'reach'", [], |_| Ok(()))?.is_some())
}

/// Whether the reach table is proven complete and can answer a traversal of `depth`.
pub fn can_use(db: &Connection, depth: f64) -> Result<bool> {
    if !(1.0..=MAX_DEPTH as f64).contains(&depth) || !table_exists(db)? {
        return Ok(false);
    }
    let Some(raw) = meta::get(db, STATE_KEY)? else { return Ok(false) };
    let Ok(state) = crate::js::parse_json::<Value>(&raw) else { return Ok(false) };
    let number = |key: &str| state.get(key).and_then(Value::as_f64);
    let (Some(rows), Some(depth_sum), Some(nodes), Some(is_unsafe)) =
        (number("reachRows"), number("depthSum"), number("nodes"), state.get("unsafe").and_then(Value::as_bool))
    else {
        return Ok(false);
    };
    if state.get("format").and_then(Value::as_str) != Some(FORMAT) || is_unsafe || !has_extra_column(db)? {
        return Ok(false);
    }
    if node_count(db)? as f64 != nodes {
        return Ok(false);
    }
    let (actual_rows, actual_sum) = checksum(db)?;
    Ok(actual_rows as f64 == rows && actual_sum as f64 == depth_sum)
}

/// Traversal edges with node ids interned in binary order.
struct Graph<N> {
    names: Vec<N>,
    /// `(type rank, target)` of every edge, grouped by source.
    steps: Vec<(u8, u32)>,
    /// Where the steps of each source start; one more entry marks the end.
    starts: Vec<u32>,
}

/// Collects edges in row order and keeps each node id once.
struct Interner<N> {
    ids: FxHashMap<N, u32>,
    edges: Vec<(u32, u32, u8)>,
    ranks: FxHashMap<&'static str, u8>,
}

impl<N: Borrow<str> + Hash + Ord> Interner<N> {
    fn new() -> Self {
        Self { ids: FxHashMap::default(), edges: Vec::new(), ranks: type_ranks() }
    }

    fn id(&mut self, name: impl Into<N> + AsRef<str>) -> u32 {
        if let Some(id) = self.ids.get(name.as_ref()) {
            return *id;
        }
        let id = self.ids.len() as u32;
        self.ids.insert(name.into(), id);
        id
    }

    /// Add an edge unless traversals ignore its type.
    fn add<T: Into<N> + AsRef<str>>(&mut self, source: T, target: T, kind: &str) {
        if let Some(rank) = self.ranks.get(kind).copied() {
            let edge = (self.id(source), self.id(target), rank);
            self.edges.push(edge);
        }
    }

    fn finish(self) -> Graph<N> {
        let mut named: Vec<(N, u32)> = self.ids.into_iter().collect();
        named.sort_unstable();
        let mut position = vec![0u32; named.len()];
        for (index, (_, id)) in named.iter().enumerate() {
            position[*id as usize] = index as u32;
        }
        let mut edges = self.edges;
        for (source, target, _) in &mut edges {
            (*source, *target) = (position[*source as usize], position[*target as usize]);
        }
        // The sort is stable, so edges of one type keep their row order.
        edges.sort_by_key(|(source, _, rank)| (*source, *rank));
        let mut starts = Vec::with_capacity(named.len() + 1);
        let mut next = 0;
        for source in 0..=named.len() as u32 {
            next += edges[next..].iter().take_while(|edge| edge.0 < source).count();
            starts.push(next as u32);
        }
        Graph { names: named.into_iter().map(|(name, _)| name).collect(), steps: edges.into_iter().map(|(_, target, rank)| (rank, target)).collect(), starts }
    }
}

fn type_ranks() -> FxHashMap<&'static str, u8> {
    // SQLite walks the type index, so types are visited in binary order.
    let mut types = IMPACT_TRAVERSAL_EDGE_TYPES;
    types.sort_unstable();
    types.iter().enumerate().map(|(rank, kind)| (*kind, rank as u8)).collect()
}

impl<N: Borrow<str>> Graph<N> {
    fn name(&self, id: u32) -> &str {
        self.names[id as usize].borrow()
    }

    fn steps_of(&self, source: u32) -> &[(u8, u32)] {
        &self.steps[self.starts[source as usize] as usize..self.starts[source as usize + 1] as usize]
    }

    /// Visit the reach rows of one source in target order.
    fn rows_of(&self, source: u32, walks: &mut Vec<Walk>, emit: &mut impl FnMut(u32, u8, Option<String>) -> Result<()>) -> Result<()> {
        walks.clear();
        walks.extend(self.steps_of(source).iter().filter(|(_, target)| *target != source).map(|(_, target)| Walk {
            target: *target,
            depth: 1,
            mids: [NONE; 2],
        }));
        let mut index = 0;
        while index < walks.len() {
            let walk = walks[index];
            index += 1;
            if walk.depth == MAX_DEPTH as u8 {
                break;
            }
            let mut mids = walk.mids;
            mids[walk.depth as usize - 1] = walk.target;
            walks.extend(self.steps_of(walk.target).iter().map(|(_, target)| Walk { target: *target, depth: walk.depth + 1, mids }));
        }
        walks.retain(|walk| walk.target != source);
        // The sort is stable, so derivations of a pair keep their discovery order.
        walks.sort_by_key(|walk| walk.target);
        for group in walks.chunk_by(|left, right| left.target == right.target) {
            let extra = (group.len() > 1).then(|| self.derivations(group));
            emit(group[0].target, group[0].depth, extra)?;
        }
        Ok(())
    }

    /// `json_group_array` of the middle nodes of every derivation.
    fn derivations(&self, group: &[Walk]) -> String {
        let mut out = String::from("[");
        let mut text = String::new();
        for (index, walk) in group.iter().enumerate() {
            if index > 0 {
                out.push(',');
            }
            text.clear();
            for mid in walk.mids.iter().filter(|mid| **mid != NONE) {
                if !text.is_empty() {
                    text.push(MID_SEPARATOR);
                }
                text.push_str(self.name(*mid));
            }
            crate::js::push_json_string(&mut out, &text);
        }
        out.push(']');
        out
    }
}

const NONE: u32 = u32::MAX;

#[derive(Clone, Copy)]
struct Walk {
    target: u32,
    depth: u8,
    mids: [u32; 2],
}

const INSERT: &str = "INSERT INTO reach (source, target, depth, extra_paths) VALUES (?, ?, ?, ?)";

/// Fill an empty reach table from the edges of a full scan, given in row order.
///
/// Returns the row count and depth sum. An unsafe shape stores nothing.
pub fn build_from_edges<'a>(db: &Connection, edges: impl Iterator<Item = (&'a str, &'a str, &'a str)> + Clone, node_total: usize) -> Result<()> {
    let ranks = type_ranks();
    let is_unsafe = edges.clone().any(|(source, target, kind)| source == target && source.starts_with("file:") && ranks.contains_key(kind));
    if is_unsafe {
        return write_state(db, 0, 0, node_total as i64, true);
    }
    let mut interner: Interner<&str> = Interner::new();
    for (source, target, kind) in edges {
        interner.add(source, target, kind);
    }
    let graph = interner.finish();
    let (rows, depth_sum) = insert_all(db, &graph)?;
    write_state(db, rows, depth_sum, node_total as i64, false)
}

/// Whether a node is a function of a package. Its users are unrelated, so no path goes through it: a walk in both
/// directions may end there, and goes on from it only when it is where the walk started.
pub fn is_external(id: &str) -> bool {
    id.starts_with("external:")
}

/// The key of each name of a graph, with whether its node has a file. A name without a node has the key 0.
///
/// Only a node with a file gets reach rows as a target: an external function or a missing import has no edges of its
/// own, so no path goes through it.
fn node_keys<N: Borrow<str>>(db: &Connection, graph: &Graph<N>) -> Result<Vec<(i64, bool)>> {
    let mut found = vec![(0, false); graph.names.len()];
    let mut statement = db.prepare("SELECT id, rowid, file_path <> '' FROM nodes")?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let id = String::from_utf8_lossy(row.get_ref(0)?.as_bytes().unwrap_or_default());
        if let Ok(index) = graph.names.binary_search_by(|name| name.borrow().cmp(&*id)) {
            found[index] = (row.get(1)?, row.get(2)?);
        }
    }
    Ok(found)
}

fn insert_all<N: Borrow<str>>(db: &Connection, graph: &Graph<N>) -> Result<(i64, i64)> {
    let keys = node_keys(db, graph)?;
    let mut insert = db.prepare_cached(INSERT)?;
    let mut walks = Vec::new();
    let (mut rows, mut depth_sum) = (0, 0);
    for source in 0..graph.names.len() as u32 {
        graph.rows_of(source, &mut walks, &mut |target, depth, extra| {
            let ((from, _), (to, has_file)) = (keys[source as usize], keys[target as usize]);
            if from == 0 || !has_file {
                return Ok(());
            }
            insert.execute(params![from, to, depth, extra])?;
            rows += 1;
            depth_sum += i64::from(depth);
            Ok(())
        })?;
    }
    Ok((rows, depth_sum))
}

/// Read the stored traversal edges in row order.
fn stored_graph(db: &Connection) -> Result<Graph<Box<str>>> {
    let sql = format!("SELECT source, target, type FROM edges WHERE type IN ({}) ORDER BY id", traversal_types_sql());
    let mut statement = db.prepare(&sql)?;
    let mut rows = statement.query([])?;
    let mut interner = Interner::new();
    while let Some(row) = rows.next()? {
        let [source, target, kind] = [0, 1, 2].map(|column| row.get_ref(column).map(|value| String::from_utf8_lossy(value.as_bytes().unwrap_or_default())));
        interner.add(source?, target?, &kind?);
    }
    Ok(interner.finish())
}

/// Rebuild every reach row from the stored edges inside the current transaction.
pub fn rebuild(db: &Connection) -> Result<()> {
    db.execute_batch(schema::REACH_TABLE)?;
    db.execute_batch(schema::REACH_INDEXES)?;
    ensure_extra_column(db)?;
    invalidate(db);
    db.execute("DELETE FROM reach", [])?;
    if has_unsafe_shape(db)? {
        return finalize(db);
    }
    let graph = stored_graph(db)?;
    let (rows, depth_sum) = insert_all(db, &graph)?;
    write_state(db, rows, depth_sum, node_count(db)?, false)
}

fn ensure_extra_column(db: &Connection) -> Result<()> {
    if !has_extra_column(db)? {
        db.execute_batch("ALTER TABLE reach ADD COLUMN extra_paths TEXT")?;
    }
    Ok(())
}

/// Refresh the reach rows of the given sources; the caller finalizes the state.
pub fn refresh(db: &Connection, sources: &[String]) -> Result<()> {
    db.execute_batch(schema::REACH_TABLE)?;
    db.execute_batch(schema::REACH_INDEXES)?;
    ensure_extra_column(db)?;
    let mut sources: Vec<&str> = sources.iter().map(String::as_str).collect();
    sources.sort_unstable();
    sources.dedup();
    // The rows of a source without a node are gone already: an update removes them with the node.
    let mut remove = db.prepare_cached("DELETE FROM reach WHERE source = (SELECT rowid FROM nodes WHERE id = ?)")?;
    for source in &sources {
        remove.execute([source])?;
    }
    let sql = format!("SELECT target, type FROM edges WHERE source = ? AND type IN ({}) ORDER BY id", traversal_types_sql());
    // Load only the edges within reach of the given sources.
    let mut interner: Interner<Box<str>> = Interner::new();
    let mut seen: FxHashSet<String> = sources.iter().map(ToString::to_string).collect();
    let mut frontier: Vec<String> = sources.iter().map(ToString::to_string).collect();
    for _ in 0..MAX_DEPTH {
        let mut next = Vec::new();
        for source in std::mem::take(&mut frontier) {
            for (target, kind) in db::rows(db, &sql, [&source], |row| Ok((db::required(row, 0)?, db::required(row, 1)?)))? {
                if seen.insert(target.clone()) {
                    next.push(target.clone());
                }
                interner.add(source.as_str(), target.as_str(), &kind);
            }
        }
        frontier = next;
    }
    let graph = interner.finish();
    let mut insert = db.prepare_cached(
        "INSERT INTO reach (source, target, depth, extra_paths)
         SELECT s.rowid, t.rowid, ?3, ?4 FROM nodes s JOIN nodes t WHERE s.id = ?1 AND t.id = ?2 AND t.file_path <> ''",
    )?;
    let mut walks = Vec::new();
    for source in sources {
        let Ok(index) = graph.names.binary_search_by(|name| (**name).cmp(source)) else { continue };
        for (target, depth, extra) in refreshed_rows(&graph, index as u32, &mut walks)? {
            insert.execute(params![source, graph.name(target), depth, extra])?;
        }
    }
    Ok(())
}

/// Rows of one source in the order `reachRowsForSource` inserts them: breadth
/// first, each node's targets in binary order.
fn refreshed_rows<N: Borrow<str>>(graph: &Graph<N>, source: u32, walks: &mut Vec<Walk>) -> Result<Vec<(u32, u8, Option<String>)>> {
    let mut found: FxHashMap<u32, (u8, Option<String>)> = FxHashMap::default();
    graph.rows_of(source, walks, &mut |target, depth, extra| {
        found.insert(target, (depth, extra));
        Ok(())
    })?;
    let mut rows = Vec::with_capacity(found.len());
    let mut frontier = vec![source];
    while !frontier.is_empty() && !found.is_empty() {
        let mut next = Vec::new();
        for current in frontier {
            let mut targets: Vec<u32> = graph.steps_of(current).iter().map(|(_, target)| *target).collect();
            targets.sort_unstable();
            targets.dedup();
            for target in targets {
                if let Some((depth, extra)) = found.remove(&target) {
                    rows.push((target, depth, extra));
                    next.push(target);
                }
            }
        }
        frontier = next;
    }
    Ok(rows)
}

/// The seeds plus every node that reaches one within `hops` reverse edges, or
/// `None` when the closure exceeds `cap`.
pub fn ancestors(db: &Connection, seeds: impl IntoIterator<Item = String>, hops: usize, cap: usize) -> Result<Option<FxHashSet<String>>> {
    let mut result: FxHashSet<String> = seeds.into_iter().collect();
    if result.len() > cap {
        return Ok(None);
    }
    let sql = format!("SELECT DISTINCT source FROM edges WHERE target = ? AND type IN ({})", traversal_types_sql());
    let mut frontier: Vec<String> = result.iter().cloned().collect();
    for _ in 0..hops {
        let mut next = Vec::new();
        for target in frontier {
            for source in db::rows(db, &sql, [&target], |row| db::required(row, 0))? {
                if result.insert(source.clone()) {
                    if result.len() > cap {
                        return Ok(None);
                    }
                    next.push(source);
                }
            }
        }
        frontier = next;
    }
    Ok(Some(result))
}

/// One reach row with its stored extra derivations.
#[derive(Clone, Debug)]
pub struct Derivation {
    pub source: String,
    pub target: String,
    pub depth: i64,
    pub extra_mids: Option<Vec<String>>,
}

/// Which column of the reach table a lookup is keyed by.
#[derive(Clone, Copy)]
pub enum Side {
    Source,
    Target,
}

/// Read the reach rows whose source or target is one of `ids`, ordered by depth, source, and target.
///
/// The table holds no rows for a target without a file, so they are built from the edges and the rows of its users.
pub fn read(db: &Connection, side: Side, ids: &[String], max_depth: f64) -> Result<Vec<Derivation>> {
    let rows = read_stored(db, side, ids, max_depth)?;
    let Side::Target = side else { return Ok(rows) };
    let mut has_file = db.prepare("SELECT 1 FROM nodes WHERE id = ? AND file_path <> ''")?;
    let mut built = Vec::new();
    for id in ids {
        if !has_file.exists([id])? {
            built.extend(users_of(db, id, max_depth)?);
        }
    }
    if built.is_empty() {
        return Ok(rows);
    }
    built.extend(rows);
    built.sort_by(|left, right| (left.depth, &left.source, &left.target).cmp(&(right.depth, &right.source, &right.target)));
    Ok(built)
}

/// The rows of a target without a file: its direct users at depth 1, and the sources that reach them one deeper.
fn users_of(db: &Connection, target: &str, max_depth: f64) -> Result<Vec<Derivation>> {
    let max_depth = max_depth.min(MAX_DEPTH as f64);
    if max_depth < 1.0 {
        return Ok(Vec::new());
    }
    let sql = format!("SELECT DISTINCT source FROM edges WHERE target = ? AND type IN ({})", traversal_types_sql());
    let users: Vec<String> = db::rows(db, &sql, [target], |row| db::required(row, 0))?;
    // The smallest depth and the middle nodes of every route, by source.
    let mut found: BTreeMap<String, (i64, Vec<String>)> = BTreeMap::new();
    let mut add = |source: &str, depth: i64, mids: String| {
        let entry = found.entry(source.to_string()).or_insert((depth, Vec::new()));
        entry.0 = entry.0.min(depth);
        entry.1.push(mids);
    };
    for user in users.iter().filter(|user| *user != target) {
        add(user, 1, String::new());
    }
    for user_rows in users.chunks(500) {
        for row in read_stored(db, Side::Target, user_rows, max_depth - 1.0)? {
            for route in routes(db, &row, max_depth - 1.0)? {
                add(&row.source, row.depth + 1, route[1..].join(&MID_SEPARATOR.to_string()));
            }
        }
    }
    let row = |(source, (depth, mids))| Derivation { source, target: target.to_string(), depth, extra_mids: Some(mids) };
    Ok(found.into_iter().map(row).collect())
}

/// The rows that the table holds for [`read`].
fn read_stored(db: &Connection, side: Side, ids: &[String], max_depth: f64) -> Result<Vec<Derivation>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    // The query starts from the named nodes; `CROSS JOIN` keeps that order.
    let (given, column, other, far) = match side {
        Side::Source => ("s", "source", "t", "target"),
        Side::Target => ("t", "target", "s", "source"),
    };
    let extras = if has_extra_column(db)? { "extra_paths" } else { "NULL" };
    let sql = format!(
        "SELECT s.id, t.id, r.depth, {extras} FROM nodes {given}
         CROSS JOIN reach r ON r.{column} = {given}.rowid
         CROSS JOIN nodes {other} ON {other}.rowid = r.{far}
         WHERE {given}.id IN ({}) AND r.depth <= {} ORDER BY r.depth, s.id, t.id",
        db::placeholders(ids.len()),
        max_depth.min(MAX_DEPTH as f64)
    );
    let mut statement = db.prepare(&sql)?;
    let rows = statement.query_map(params_from_iter(ids), |row| {
        let extra = db::text(row, 3)?.map(|raw| crate::js::parse_json(&raw).unwrap_or_default());
        Ok(Derivation { source: db::required(row, 0)?, target: db::required(row, 1)?, depth: row.get(2)?, extra_mids: extra })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Every stored route of one pair with at most `max_depth` edges; an empty result means the rows are inconsistent.
pub fn routes(db: &Connection, row: &Derivation, max_depth: f64) -> Result<Vec<Vec<String>>> {
    let mut found: Vec<Vec<String>> = Vec::new();
    found.extend(path(db, &row.source, &row.target, row.depth)?);
    for mid in row.extra_mids.iter().flatten() {
        let mut route = vec![row.source.clone()];
        if !mid.is_empty() {
            route.extend(mid.split(MID_SEPARATOR).map(str::to_string));
        }
        route.push(row.target.clone());
        found.push(route);
    }
    let mut unique: Vec<Vec<String>> = Vec::new();
    for route in found {
        if (route.len() - 1) as f64 <= max_depth && !unique.contains(&route) {
            unique.push(route);
        }
    }
    Ok(unique)
}

/// One deterministic shortest path of a pair, or `None` for inconsistent rows.
pub fn path(db: &Connection, source: &str, target: &str, depth: i64) -> Result<Option<Vec<String>>> {
    let connected = |from: &str, depth: i64| -> Result<bool> {
        let sql = "SELECT 1 FROM reach WHERE source = (SELECT rowid FROM nodes WHERE id = ?)
                   AND target = (SELECT rowid FROM nodes WHERE id = ?) AND depth = ?";
        Ok(db::first(db, sql, params![from, target, depth], |_| Ok(()))?.is_some())
    };
    if !(1..=MAX_DEPTH).contains(&depth) || !connected(source, depth)? {
        return Ok(None);
    }
    let mut route = vec![source.to_string()];
    for remaining in (2..=depth).rev() {
        let current = route.last().expect("the route starts with the source");
        let sql = "SELECT t.id FROM nodes s CROSS JOIN reach r ON r.source = s.rowid AND r.depth = 1
                   CROSS JOIN nodes t ON t.rowid = r.target WHERE s.id = ? ORDER BY t.id";
        let mut next = None;
        for candidate in db::rows(db, sql, [current], |row| db::required(row, 0))? {
            if !route.contains(&candidate) && connected(&candidate, remaining - 1)? {
                next = Some(candidate);
                break;
            }
        }
        match next {
            Some(node) => route.push(node),
            None => return Ok(None),
        }
    }
    route.push(target.to_string());
    Ok(Some(route))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// S3 stores no rows for a target without a file, so `read` builds them from the edges and the rows of the users
    /// No command reaches this path: `affected` and `verify` take only files and symbols.
    #[test]
    fn read_builds_the_rows_of_a_target_without_a_file() {
        const ROOT: &str = "external:kit:go";
        let db = Connection::open_in_memory().expect("an in-memory database opens");
        db.execute_batch(
            "CREATE TABLE nodes (id TEXT PRIMARY KEY, type TEXT, name TEXT, file_path TEXT);
             CREATE TABLE edges (id INTEGER PRIMARY KEY, source TEXT, target TEXT, type TEXT, metadata TEXT);
             CREATE TABLE reach (source INTEGER, target INTEGER, depth INTEGER, extra_paths TEXT, PRIMARY KEY (source, target));
             INSERT INTO nodes VALUES ('external:kit:go', 'external', 'go', ''), ('direct', 'function', 'direct', '/p/a.ts'),
               ('indirect', 'function', 'indirect', '/p/b.ts'), ('third', 'function', 'third', '/p/c.ts'),
               ('fourth', 'function', 'fourth', '/p/d.ts');
             INSERT INTO edges (source, target, type) VALUES ('direct', 'external:kit:go', 'calls'),
               ('indirect', 'direct', 'calls'), ('third', 'indirect', 'calls'), ('fourth', 'third', 'calls');
             INSERT INTO reach (source, target, depth) SELECT s.rowid, t.rowid, v.column3 FROM (VALUES ('indirect', 'direct', 1),
                ('third', 'indirect', 1), ('third', 'direct', 2), ('fourth', 'third', 1), ('fourth', 'indirect', 2),
                ('fourth', 'direct', 3)) v JOIN nodes s ON s.id = v.column1 JOIN nodes t ON t.id = v.column2;",
        )
        .expect("the graph is stored");
        let read_root = |depth: f64| read(&db, Side::Target, &[ROOT.to_string()], depth).expect("the rows are read");
        let pairs = |rows: &[Derivation]| -> Vec<(String, i64)> {
            assert!(rows.iter().all(|row| row.target == ROOT), "{rows:?}");
            rows.iter().map(|row| (row.source.clone(), row.depth)).collect()
        };
        let expected = |pairs: &[(&str, i64)]| -> Vec<(String, i64)> { pairs.iter().map(|(source, depth)| (source.to_string(), *depth)).collect() };

        let rows = read_root(3.0);
        assert_eq!(pairs(&rows), expected(&[("direct", 1), ("indirect", 2), ("third", 3)]));
        let indirect = routes(&db, &rows[1], 3.0).expect("the routes are read");
        assert_eq!(indirect, [["indirect", "direct", ROOT]]);
        assert_eq!(pairs(&read_root(1.0)), expected(&[("direct", 1)]));

        // A source that also reaches the target at a longer distance keeps the smallest depth.
        db.execute("INSERT INTO edges (source, target, type) VALUES ('indirect', ?, 'calls')", [ROOT]).expect("the edge is stored");
        assert_eq!(pairs(&read_root(3.0)), expected(&[("direct", 1), ("indirect", 1), ("third", 2), ("fourth", 3)]));
    }
}
