//! Dependency, caller, path, statistics, file, and inspection queries (`commands.ts`).

use crate::cli::Flags;
use crate::model::{Output, Result, exit, fail};
use crate::refresh::Report;
use crate::resolve::{self, NodeRef, Resolved, relative};
use crate::search::parse_documentation;
use crate::{db, js, meta, table};
use rusqlite::{Connection, Row, params};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Map, Value, json};

/// Separator of node ids in a path.
const ARROW: &str = " → ";

/// Longest path, in edges, that `path` reports.
const MAX_HOPS: usize = 20;

const DOWNSTREAM: &str = "
    SELECT n.type, n.name, n.file_path, e.type AS edge_type, 1 AS depth
    FROM edges e
    JOIN nodes n ON n.id = e.target
    JOIN nodes ns ON ns.id = e.source
    WHERE e.source = ?
      AND (?2 IS NULL OR ns.package_id = ?2)
      AND (?3 IS NULL OR n.package_id = ?3)

    UNION ALL

    -- A module of a package has no node, also when its declarations are in `node_modules`. It is in no package of the
    -- repository.
    SELECT 'external', json_extract(e.metadata, '$.specifier'), '', e.type, 1
    FROM edges e
    JOIN nodes ns ON ns.id = e.source
    WHERE e.source = ?1
      AND (e.target GLOB 'external-module:*' OR e.target GLOB 'file:*/node_modules/*')
      AND (?2 IS NULL OR ns.package_id = ?2)
      AND ?3 IS NULL
    ORDER BY 1, 2";

const DOWNSTREAM_DEEP: &str = "
    WITH RECURSIVE traverse(id, type, name, file_path, edge_type, hops, path) AS (
      SELECT n.id, n.type, n.name, n.file_path, e.type AS edge_type, 1,
             e.source || ' → ' || e.target
      FROM edges e
      JOIN nodes n ON n.id = e.target
      JOIN nodes ns ON ns.id = e.source
      WHERE e.source = ?1
        AND (?2 IS NULL OR ns.package_id = ?2)
        AND (?3 IS NULL OR n.package_id = ?3)

      UNION ALL

      SELECT e.target, 'external', json_extract(e.metadata, '$.specifier'), '', e.type, 1, e.source || ' → ' || e.target
      FROM edges e
      JOIN nodes ns ON ns.id = e.source
      WHERE e.source = ?1
        AND (e.target GLOB 'external-module:*' OR e.target GLOB 'file:*/node_modules/*')
        AND (?2 IS NULL OR ns.package_id = ?2)
        AND ?3 IS NULL

      UNION ALL

      SELECT n.id, n.type, n.name, n.file_path, e.type AS edge_type, t.hops + 1,
             t.path || ' → ' || e.target
      FROM edges e
      JOIN nodes n ON n.id = e.target
      JOIN nodes ns ON ns.id = e.source
      JOIN traverse t ON e.source = t.id
      WHERE t.hops < ?4
        AND (?2 IS NULL OR ns.package_id = ?2)
        AND (?3 IS NULL OR n.package_id = ?3)
        AND INSTR(' → ' || t.path || ' → ', ' → ' || e.target || ' → ') = 0

      UNION ALL

      SELECT e.target, 'external', json_extract(e.metadata, '$.specifier'), '', e.type, t.hops + 1, t.path || ' → ' || e.target
      FROM edges e
      JOIN nodes ns ON ns.id = e.source
      JOIN traverse t ON e.source = t.id
      WHERE t.hops < ?4
        AND (e.target GLOB 'external-module:*' OR e.target GLOB 'file:*/node_modules/*')
        AND (?2 IS NULL OR ns.package_id = ?2)
        AND ?3 IS NULL
    )
    SELECT type, name, file_path, edge_type, hops AS depth, id
    FROM traverse
    ORDER BY hops, name";

const UPSTREAM: &str = "
    SELECT n.type, n.name, n.file_path, e.type AS edge_type, 1 AS depth
    FROM edges e
    JOIN nodes n ON n.id = e.source
    JOIN nodes nt ON nt.id = e.target
    WHERE e.target = ?
      AND (?2 IS NULL OR n.package_id = ?2)
      AND (?3 IS NULL OR nt.package_id = ?3)
    ORDER BY n.type, n.name";

// The path gets the target of each edge, which is the row it grows from. A node with an edge to itself therefore repeats once.
const UPSTREAM_DEEP: &str = "
    WITH RECURSIVE traverse(id, type, name, file_path, edge_type, hops, path) AS (
      SELECT n.id, n.type, n.name, n.file_path, e.type AS edge_type, 1,
             e.source || ' → ' || e.target
      FROM edges e
      JOIN nodes n ON n.id = e.source
      JOIN nodes nt ON nt.id = e.target
      WHERE e.target = ?
        AND (?2 IS NULL OR n.package_id = ?2)
        AND (?3 IS NULL OR nt.package_id = ?3)

      UNION ALL

      SELECT n.id, n.type, n.name, n.file_path, e.type AS edge_type, t.hops + 1,
             t.path || ' → ' || e.target
      FROM edges e
      JOIN nodes n ON n.id = e.source
      JOIN nodes nt ON nt.id = e.target
      JOIN traverse t ON e.target = t.id
      WHERE t.hops < ?
        AND (?2 IS NULL OR n.package_id = ?2)
        AND (?3 IS NULL OR nt.package_id = ?3)
        AND INSTR(' → ' || t.path || ' → ', ' → ' || e.source || ' → ') = 0
    )
    SELECT type, name, file_path, edge_type, hops AS depth, id
    FROM traverse
    ORDER BY hops, name";

const CALLERS: &str = "
    SELECT n.type, n.name, n.file_path, e.type AS edge_type, 1 AS depth
    FROM edges e
    JOIN nodes n ON n.id = e.source
    JOIN nodes nt ON nt.id = e.target
    WHERE e.target = ? AND (n.type = 'function' OR n.type = 'file' OR e.type IN ('uses_type', 'extends', 'implements'))
      AND e.type IN ('calls', 'imports', 'depends_on', 'references', 'renders', 'uses_type', 'extends', 'implements')
      AND (?2 IS NULL OR n.package_id = ?2)
      AND (?3 IS NULL OR nt.package_id = ?3)
    ORDER BY n.type, n.name";

// The Bun version lets SQLite read every edge of the three types for each row. `CROSS JOIN` starts from the row instead;
// both plans visit edges by type and then by row id, so the order of equal names stays the same.
const CALLERS_DEEP: &str = "
    WITH RECURSIVE traverse(id, type, name, file_path, edge_type, hops, path) AS (
      SELECT n.id, n.type, n.name, n.file_path, e.type AS edge_type, 1,
             e.source || ' → ' || e.target
      FROM edges e
      JOIN nodes n ON n.id = e.source
      JOIN nodes nt ON nt.id = e.target
      WHERE e.target = ? AND (n.type = 'function' OR n.type = 'file' OR e.type IN ('uses_type', 'extends', 'implements'))
        AND e.type IN ('calls', 'imports', 'depends_on', 'references', 'renders', 'uses_type', 'extends', 'implements')
        AND (?2 IS NULL OR n.package_id = ?2)
        AND (?3 IS NULL OR nt.package_id = ?3)

      UNION ALL

      SELECT n.id, n.type, n.name, n.file_path, e.type AS edge_type, t.hops + 1,
             t.path || ' → ' || e.source
      FROM traverse t
      CROSS JOIN edges e ON e.target = t.id
      JOIN nodes n ON n.id = e.source
      JOIN nodes nt ON nt.id = e.target
      WHERE t.hops < ?
        AND INSTR(' → ' || t.path || ' → ', ' → ' || e.source || ' → ') = 0
        AND e.type IN ('calls', 'imports', 'depends_on', 'references', 'renders', 'uses_type', 'extends', 'implements')
        AND (?2 IS NULL OR n.package_id = ?2)
        AND (?3 IS NULL OR nt.package_id = ?3)
    )
    SELECT type, name, file_path, edge_type, hops AS depth, id
    FROM traverse
    ORDER BY hops, name";

/// Run the `deps` command: outgoing edges when `downstream` is set, incoming edges otherwise.
pub fn deps(db: &Connection, found: Resolved, downstream: bool, flags: &Flags) -> Result<Output> {
    let (direct, deep) = if downstream { (DOWNSTREAM, DOWNSTREAM_DEEP) } else { (UPSTREAM, UPSTREAM_DEEP) };
    relations(db, found, flags, direct, deep)
}

/// Run the `callers` command: functions and files that call, import, render, pass on, or depend on a node, and
/// declarations that use it as a type, extend it, or implement it.
pub fn callers(db: &Connection, found: Resolved, flags: &Flags) -> Result<Output> {
    relations(db, found, flags, CALLERS, CALLERS_DEEP)
}

/// The resolved node, or the output of a lookup that did not find exactly one node.
fn single(resolved: Resolved, root: Option<&str>, missing: &str) -> std::result::Result<NodeRef, Output> {
    match resolved {
        Resolved::Single(node) => Ok(node),
        Resolved::Ambiguous(matches) => {
            resolve::print_disambiguation(&matches, root);
            Err(Output::new("", exit::AMBIGUOUS))
        }
        Resolved::None => Err(Output::new(missing, exit::NOT_FOUND)),
    }
}

struct Relation {
    kind: String,
    name: String,
    file_path: String,
    edge_type: String,
    depth: i64,
}

fn relations(db: &Connection, found: Resolved, flags: &Flags, direct: &str, deep: &str) -> Result<Output> {
    let root = meta::project_root(db)?;
    let root = root.as_deref();
    let missing = |text: &'static str| if flags.json { "{\"results\":[]}" } else { text };
    let node = match single(found, root, missing("(no matches)")) {
        Ok(node) => node,
        Err(output) => return Ok(output),
    };
    let relation = |row: &Row| -> Result<Relation> {
        Ok(Relation {
            kind: db::required(row, 0)?,
            name: db::required(row, 1)?,
            file_path: relative(&db::required(row, 2)?, root),
            edge_type: db::required(row, 3)?,
            depth: row.get(4)?,
        })
    };
    let (from, to) = (flags.from_package.as_deref(), flags.to_package.as_deref());
    let deep_limit = flags.depth.filter(|depth| *depth > 1.0);
    let limit = flags.limit.filter(|limit| *limit > 0.0);
    // A deep traversal can list far more rows than the limit shows, so the others are only counted.
    let kept = limit.map_or(usize::MAX, |limit| limit as usize);
    let (mut rows, mut total) = (Vec::new(), 0);
    // A traversal reaches a node once for each route to it, and each route would print the same row.
    let mut seen: FxHashSet<(String, String, i64)> = FxHashSet::default();
    let mut statement = db.prepare(if deep_limit.is_some() { deep } else { direct })?;
    let mut found = match deep_limit {
        Some(depth) => statement.query(params![node.id, from, to, depth])?,
        None => statement.query(params![node.id, from, to])?,
    };
    while let Some(row) = found.next()? {
        if deep_limit.is_some() && !seen.insert((db::required(row, 5)?, db::required(row, 3)?, row.get(4)?)) {
            continue;
        }
        total += 1;
        if total <= kept {
            rows.push(relation(row)?);
        }
    }
    if total == 0 {
        return Ok(Output::new(missing("(no results)"), exit::NOT_FOUND));
    }
    let cap = limit.filter(|limit| total as f64 > *limit);
    if flags.json {
        let results: Vec<Value> = rows
            .into_iter()
            .map(|row| json!({"type": row.kind, "name": row.name, "file_path": row.file_path, "edge_type": row.edge_type, "depth": row.depth}))
            .collect();
        let mut payload = Map::new();
        payload.insert("node".into(), json!({"id": node.id, "type": node.kind, "name": node.name, "file_path": node.file_path}));
        payload.insert("results".into(), results.into());
        if cap.is_some() {
            payload.insert("truncated".into(), true.into());
            payload.insert("total".into(), total.into());
        }
        return Ok(Output::success(js::stringify(&payload.into())));
    }
    let mut columns = vec!["type", "name", "file_path", "edge_type"];
    columns.extend(deep_limit.map(|_| "depth"));
    let cells: Vec<Vec<String>> = rows
        .into_iter()
        .map(|row| {
            let mut cells = vec![row.kind, row.name, row.file_path, row.edge_type];
            cells.extend(deep_limit.map(|_| row.depth.to_string()));
            cells
        })
        .collect();
    let mut text = table::format(&columns, &cells);
    push_more(&mut text, total, cap);
    Ok(Output::success(text))
}

/// Note the number of rows that a limit left out.
fn push_more(text: &mut String, total: usize, cap: Option<f64>) {
    if let Some(limit) = cap {
        let more = js::number_to_string(total as f64 - limit);
        text.push_str(&format!("\n… and {more} more (use --limit to raise cap, default 100)"));
    }
}

/// Run the `path` command.
pub fn path(db: &Connection, from: &str, to: &str, json: bool) -> Result<Output> {
    let root = meta::project_root(db)?;
    let root = root.as_deref();
    let ends = [resolve::resolve_node(db, from)?, resolve::resolve_node(db, to)?];
    for (resolved, end, name) in [(&ends[0], "source", from), (&ends[1], "target", to)] {
        if let Resolved::Ambiguous(matches) = resolved {
            eprintln!("Ambiguous {end} '{name}':");
            resolve::print_disambiguation(matches, root);
            return Ok(Output::new("", exit::AMBIGUOUS));
        }
    }
    let missing = |text: &str| Ok(Output::new(if json { "{\"found\":false}" } else { text }, exit::NOT_FOUND));
    let [Resolved::Single(from), Resolved::Single(to)] = ends else { return missing("(no matches)") };
    let Some(ids) = shortest_path(db, &from.id, &to.id)? else { return missing("(no path found)") };
    let hops = ids.len() - 1;
    // The Bun version joins the ids and splits the text again, which also splits an id that holds the separator.
    let ids: Vec<String> = ids.iter().flat_map(|id| id.split(ARROW)).map(str::to_string).collect();

    let sql = "SELECT id, type, name, file_path FROM nodes WHERE id = ?";
    if json {
        let mut nodes = Vec::with_capacity(ids.len());
        for id in &ids {
            let node = db::first(db, sql, [id], |row| {
                let file_path = relative(&db::required(row, 3)?, root);
                Ok(json!({"id": id, "type": db::required(row, 1)?, "name": db::required(row, 2)?, "file_path": file_path}))
            })?;
            nodes.push(node.unwrap_or_else(|| json!({"id": id, "type": "unknown", "name": id, "file_path": ""})));
        }
        return Ok(Output::success(js::stringify(&json!({"found": true, "hops": hops, "path": nodes}))));
    }
    let mut names = Vec::with_capacity(ids.len());
    for id in ids {
        let name = db::first(db, sql, [&id], |row| Ok(format!("{}:{}", db::required(row, 1)?, db::required(row, 2)?)))?;
        names.push(name.unwrap_or(id));
    }
    Ok(Output::success(names.join(ARROW)))
}

/// Ids on the shortest path of at most [`MAX_HOPS`] edges; the first in byte order of the joined ids wins a tie.
///
/// The Bun version lists every simple path in SQL and sorts them. This search visits each node once: it expands the
/// nodes of a level in the order of their joined paths, so the first path that reaches a node is also the smallest.
fn shortest_path(db: &Connection, from: &str, to: &str) -> Result<Option<Vec<String>>> {
    let mut statement = db.prepare_cached("SELECT target FROM edges WHERE source = ?")?;
    // Reached nodes with the index of their predecessor.
    let mut reached = vec![(from.to_string(), 0)];
    let mut seen: FxHashSet<String> = FxHashSet::default();
    let mut level = 0..1;
    // A node reaches itself only through an edge to itself.
    for _ in 0..if from == to { 1 } else { MAX_HOPS } {
        let next = reached.len();
        for parent in level {
            let mut targets =
                statement.query_map([&reached[parent].0], |row| db::required(row, 0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            targets.sort_by(|a, b| a.bytes().chain(ARROW.bytes()).cmp(b.bytes().chain(ARROW.bytes())));
            for target in targets {
                if target == to {
                    let mut ids = vec![target];
                    let mut index = parent;
                    while index > 0 {
                        ids.push(std::mem::take(&mut reached[index].0));
                        index = reached[index].1;
                    }
                    ids.push(from.to_string());
                    ids.reverse();
                    return Ok(Some(ids));
                }
                if target != from && !seen.contains(&target) {
                    seen.insert(target.clone());
                    reached.push((target, parent));
                }
            }
        }
        level = next..reached.len();
    }
    Ok(None)
}

/// Text of the `stats` command.
pub fn stats(db: &Connection, checked: &Report, json: bool) -> Result<String> {
    let root = meta::project_root(db)?.filter(|root| !root.is_empty());
    let root = root.as_deref();
    let nodes = db::count(db, "SELECT COUNT(*) AS c FROM nodes", [])?;
    let edges = db::count(db, "SELECT COUNT(*) AS c FROM edges", [])?;
    let files = db::count(db, "SELECT COUNT(*) AS c FROM nodes WHERE type = 'file'", [])?;
    let by_type: Vec<(String, i64)> =
        db::rows(db, "SELECT type, COUNT(*) AS c FROM nodes GROUP BY type ORDER BY c DESC", [], |row| Ok((db::required(row, 0)?, row.get(1)?)))?;
    let top_imported: Vec<(String, String, i64)> = db::rows(
        db,
        "SELECT n.name, n.type, COUNT(*) AS c
    FROM edges e
    JOIN nodes n ON n.id = e.target
    WHERE e.type = 'imports'
    GROUP BY e.target
    ORDER BY c DESC
    LIMIT 10",
        [],
        |row| Ok((db::required(row, 0)?, db::required(row, 1)?, row.get(2)?)),
    )?;
    let largest_files: Vec<(String, i64)> = db::rows(
        db,
        "SELECT file_path, COUNT(*) AS c
    FROM nodes
    WHERE type != 'file'
    GROUP BY file_path
    ORDER BY c DESC
    LIMIT 10",
        [],
        |row| Ok((relative(&db::required(row, 0)?, root), row.get(1)?)),
    )?;
    let mut packages = packages(db, root)?;

    if json {
        let mut payload = Map::new();
        payload.insert("totals".into(), json!({"nodes": nodes, "edges": edges, "files": files}));
        payload.insert("by_type".into(), by_type.iter().map(|(kind, c)| json!({"type": kind, "c": c})).collect());
        payload.insert("top_imported".into(), top_imported.iter().map(|(name, kind, c)| json!({"name": name, "type": kind, "c": c})).collect());
        payload.insert("largest_files".into(), largest_files.iter().map(|(path, c)| json!({"file_path": path, "entities": c})).collect());
        let packages = packages.into_iter().map(|(name, count)| (name, count.into()));
        payload.insert("packages".into(), js::object_from_entries(packages).into());
        if root.is_some() {
            payload.insert("freshness".into(), meta::freshness_block(db, checked, &[])?);
        }
        return Ok(js::stringify(&payload.into()));
    }

    let mut lines: Vec<String> = ["Graph Statistics", "================"].map(String::from).into();
    lines.extend([format!("Total nodes: {nodes}"), format!("Total edges: {edges}"), format!("Total files: {files}"), String::new()]);
    lines.push("Nodes by type:".into());
    let width = by_type.iter().map(|(kind, _)| js::utf16_len(kind)).max().unwrap_or(0).max(4);
    let largest = by_type.iter().map(|(_, count)| *count).max().unwrap_or(1).max(1);
    for (kind, count) in &by_type {
        let bar = (*count as f64 / largest as f64 * 40.0 + 0.5).floor() as usize;
        lines.push(format!("  {} {count:>4} {}", js::pad_end(kind, width), "█".repeat(bar)));
    }
    let mut section = |title: &str, rows: Vec<String>| {
        lines.extend([String::new(), title.into()]);
        if rows.is_empty() { lines.push("  (none)".into()) } else { lines.extend(rows) }
    };
    section("Top 10 most imported:", top_imported.iter().map(|(name, kind, c)| format!("  {kind}:{name} ({c} imports)")).collect());
    section("Top 10 largest files (by entity count):", largest_files.iter().map(|(path, c)| format!("  {path} ({c} entities)")).collect());
    lines.extend([String::new(), "Package breakdown:".into()]);
    packages.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
    lines.extend(packages.iter().map(|(name, count)| format!("  {name}: {count} files")));
    Ok(lines.join("\n"))
}

/// Number of files per package in database order; files without a package count under their first path segment.
fn packages(db: &Connection, root: Option<&str>) -> Result<Vec<(String, u64)>> {
    let mut counts: Vec<(String, u64)> = Vec::new();
    let mut positions: FxHashMap<String, usize> = FxHashMap::default();
    let names = db::rows(db, "SELECT file_path, package_id FROM nodes WHERE type = 'file'", [], |row| {
        if let Some(package) = db::text(row, 1)?.filter(|package| !package.is_empty()) {
            return Ok(package);
        }
        let path = relative(&db::required(row, 0)?, root);
        let path = path.strip_prefix("./").unwrap_or(&path);
        Ok(if path == "." { "root" } else { path.split('/').next().unwrap_or_default() }.to_string())
    })?;
    for name in names {
        let position = *positions.entry(name).or_insert_with_key(|name| {
            counts.push((name.clone(), 0));
            counts.len() - 1
        });
        counts[position].1 += 1;
    }
    Ok(counts)
}

/// Text of the `files` command.
pub fn files(db: &Connection, pattern: Option<&str>, flags: &Flags) -> Result<String> {
    let root = meta::project_root(db)?;
    let root = root.as_deref();
    let like = pattern
        .filter(|pattern| !pattern.is_empty())
        .map(|pattern| format!("%{}%", pattern.replace('%', "\\%").replace('_', "\\_")));
    let filter = if like.is_some() { "AND n.file_path LIKE ? ESCAPE '\\'" } else { "" };
    let limit = flags.limit.filter(|limit| *limit > 0.0);
    let limit_clause = limit.map(|limit| format!("LIMIT {}", js::number_to_string(limit + 1.0))).unwrap_or_default();
    let sql = format!(
        "SELECT n.name, n.file_path,
           SUM(CASE WHEN n2.type = 'function'   THEN 1 ELSE 0 END) AS functions,
           SUM(CASE WHEN n2.type = 'class'      THEN 1 ELSE 0 END) AS classes,
           SUM(CASE WHEN n2.type = 'interface'  THEN 1 ELSE 0 END) AS interfaces,
           SUM(CASE WHEN n2.type = 'type_alias' THEN 1 ELSE 0 END) AS type_aliases
    FROM nodes n
    LEFT JOIN nodes n2 ON n2.file_path = n.file_path AND n2.type != 'file'
    WHERE n.type = 'file'
    {filter}
    GROUP BY n.file_path
    ORDER BY n.file_path
    {limit_clause}"
    );
    let mut rows: Vec<(String, String, [i64; 4])> = db::rows(db, &sql, rusqlite::params_from_iter(like), |row| {
        let counts = [row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?];
        Ok((db::required(row, 0)?, relative(&db::required(row, 1)?, root), counts))
    })?;
    let total = rows.len();
    let cap = limit.filter(|limit| total as f64 > *limit);
    if let Some(limit) = cap {
        rows.truncate(limit as usize);
    }
    if flags.json {
        let results: Value = rows
            .into_iter()
            .map(|(name, path, [functions, classes, interfaces, type_aliases])| {
                json!({
                    "name": name, "path": path, "functions": functions, "classes": classes, "interfaces": interfaces, "type_aliases": type_aliases,
                })
            })
            .collect();
        return Ok(js::stringify(&if cap.is_some() { json!({"results": results, "truncated": true, "total": total}) } else { results }));
    }
    let cells: Vec<Vec<String>> =
        rows.into_iter().map(|(name, path, counts)| [name, path].into_iter().chain(counts.map(|count| count.to_string())).collect()).collect();
    let mut text = table::format(&["name", "path", "functions", "classes", "interfaces", "type_aliases"], &cells);
    push_more(&mut text, total, cap);
    Ok(text)
}

/// An edge of the inspected node with the node at its other end.
struct Link {
    kind: String,
    id: String,
    node_kind: String,
    node_name: String,
}

fn links(db: &Connection, sql: &str, id: &str) -> Result<Vec<Link>> {
    db::rows(db, sql, [id], |row| {
        Ok(Link {
            kind: db::required(row, 0)?,
            id: db::required(row, 1)?,
            node_kind: db::required(row, 2)?,
            node_name: db::required(row, 3)?,
        })
    })
}

/// A name that the node uses and that has no target.
struct Unknown {
    kind: String,
    expression: String,
    line: Option<i64>,
    metadata: Option<String>,
}

fn unknowns(db: &Connection, id: &str) -> Result<Vec<Unknown>> {
    let sql = "SELECT type, expression, line, metadata FROM unresolved WHERE source = ? ORDER BY type, expression, line, metadata";
    db::rows(db, sql, [id], |row| {
        Ok(Unknown { kind: db::required(row, 0)?, expression: db::required(row, 1)?, line: row.get(2)?, metadata: db::text(row, 3)? })
    })
}

/// Run the `inspect` command.
pub fn inspect(db: &Connection, checked: &Report, found: Resolved, json: bool) -> Result<Output> {
    let root = meta::project_root(db)?.filter(|root| !root.is_empty());
    let root = root.as_deref();
    let missing = if json { "{\"node\":null}" } else { "(no matches)" };
    let node = match single(found, root, missing) {
        Ok(node) => node,
        Err(output) => return Ok(output),
    };
    let sql = "SELECT line_start, line_end, summary, documentation, tags FROM nodes WHERE id = ?";
    let (line_start, line_end, summary, documentation, tags): (Option<i64>, Option<i64>, _, _, _) =
        db::first(db, sql, [&node.id], |row| Ok((row.get(0)?, row.get(1)?, db::text(row, 2)?, db::text(row, 3)?, db::text(row, 4)?)))?
            .unwrap_or_default();
    let documentation = documentation.as_deref().and_then(parse_documentation);
    let tags = tags.filter(|tags| !tags.is_empty());
    let outgoing = links(
        db,
        "SELECT e.type, e.target, n.type AS target_type, n.name AS target_name
    FROM edges e
    JOIN nodes n ON n.id = e.target
    WHERE e.source = ?
    ORDER BY e.type, n.name",
        &node.id,
    )?;
    let incoming = links(
        db,
        "SELECT e.type, e.source, n.type AS source_type, n.name AS source_name
    FROM edges e
    JOIN nodes n ON n.id = e.source
    WHERE e.target = ?
    ORDER BY e.type, n.name",
        &node.id,
    )?;
    let unresolved = unknowns(db, &node.id)?;
    let file_path = relative(&node.file_path, root);

    if json {
        let tags = match tags {
            Some(tags) => match js::parse_json::<Value>(&tags) {
                Ok(tags) => Some(tags),
                Err(_) => return fail(js::json_parse_error(&tags)),
            },
            None => None,
        };
        let optional = [
            ("line_start", line_start.map(Value::from)),
            ("line_end", line_end.map(Value::from)),
            ("summary", summary.map(Value::from)),
            ("documentation", documentation),
            ("tags", tags),
        ];
        let mut details = Map::new();
        details.insert("id".into(), node.id.into());
        details.insert("type".into(), node.kind.into());
        details.insert("name".into(), node.name.into());
        details.insert("file_path".into(), file_path.into());
        details.extend(optional.into_iter().filter_map(|(key, value)| Some((key.to_string(), value?))));
        let targets = |links: Vec<Link>| -> Value {
            let target = |link: Link| json!({"type": link.kind, "target_id": link.id, "target_name": link.node_name, "target_type": link.node_kind});
            links.into_iter().map(target).collect()
        };
        let source = |link: Link| json!({"type": link.kind, "source_id": link.id, "source_name": link.node_name, "source_type": link.node_kind});
        let mut payload = Map::new();
        payload.insert("node".into(), details.into());
        payload.insert("outgoing".into(), targets(outgoing));
        payload.insert("incoming".into(), incoming.into_iter().map(source).collect());
        let unknown = |row: Unknown| {
            let mut out = Map::new();
            out.insert("type".into(), row.kind.into());
            out.insert("expression".into(), row.expression.into());
            out.extend(row.line.map(|line| ("line".into(), line.into())));
            out.extend(row.metadata.and_then(|metadata| js::parse_json::<Value>(&metadata).ok()).map(|value| ("metadata".into(), value)));
            Value::Object(out)
        };
        payload.insert("unresolved".into(), unresolved.into_iter().map(unknown).collect());
        if root.is_some() {
            payload.insert("freshness".into(), meta::freshness_block(db, checked, &[node.file_path])?);
        }
        return Ok(Output::success(js::stringify(&payload.into())));
    }

    let end = line_end.filter(|line| *line != 0).map(|line| format!("–{line}")).unwrap_or_default();
    let location = line_start.filter(|line| *line != 0).map(|line| format!(" ({file_path}:{line}{end})")).unwrap_or_default();
    let mut lines = vec![format!("{}:{}{location}", node.kind, node.name)];
    lines.extend(tags.map(|tags| format!("Tags: {tags}")));
    lines.extend(summary.filter(|summary| !summary.is_empty()).map(|summary| format!("Summary: {summary}")));
    if let Some(documentation) = documentation {
        let text = |value: &Value| value.as_str().filter(|text| !text.is_empty()).map(str::to_string);
        lines.push(format!("Documentation: {}", text(&documentation["description"]).unwrap_or_else(|| "(no description)".into())));
        let Some(params) = documentation["params"].as_array() else {
            return fail("undefined is not an object (evaluating 'documentation.params.length')");
        };
        let names: Vec<&str> = params.iter().map(|param| param["name"].as_str().unwrap_or_default()).collect();
        if !names.is_empty() {
            lines.push(format!("Documented params: {}", names.join(", ")));
        }
        lines.extend(text(&documentation["returns"]).map(|returns| format!("Returns: {returns}")));
    }
    lines.push(String::new());
    let mut section = |title: &str, arrow: &str, links: &[Link]| {
        lines.push(format!("{title} edges ({}):", links.len()));
        lines.extend(links.iter().map(|link| format!("  {} {arrow} {}:{}", link.kind, link.node_kind, link.node_name)));
        if links.is_empty() {
            lines.push("  (none)".into());
        }
        lines.push(String::new());
    };
    section("Outgoing", "→", &outgoing);
    section("Incoming", "←", &incoming);
    if !unresolved.is_empty() {
        lines.push(format!("Unresolved edges ({}):", unresolved.len()));
        lines.extend(unresolved.iter().map(|row| {
            let line = row.line.map(|line| format!(" (line {line})")).unwrap_or_default();
            let metadata = row.metadata.as_ref().map(|metadata| format!(" {metadata}")).unwrap_or_default();
            format!("  {} → {}{line}{metadata}", row.kind, row.expression)
        }));
    }
    Ok(Output::success(lines.join("\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(edges: &[(&str, &str)], from: &str, to: &str) -> Option<String> {
        let db = Connection::open_in_memory().expect("an in-memory database opens");
        db.execute_batch("CREATE TABLE edges (source TEXT, target TEXT)").expect("the table is new");
        for edge in edges {
            db.execute("INSERT INTO edges VALUES (?, ?)", *edge).expect("the row is valid");
        }
        shortest_path(&db, from, to).expect("the search runs").map(|ids| ids.join(ARROW))
    }

    #[test]
    fn ties_follow_the_order_of_the_joined_path() {
        // The arrow starts with a space, so "a b" sorts before "a" and "a!" after it.
        let edges = [("s", "a!"), ("s", "a"), ("s", "a b"), ("a!", "t"), ("a", "t"), ("a b", "t"), ("s", "x"), ("x", "y"), ("y", "t")];
        assert_eq!(found(&edges, "s", "t").as_deref(), Some("s → a b → t"));
        assert_eq!(found(&edges[..2], "s", "t"), None);
    }

    #[test]
    fn only_a_self_edge_leads_back_to_the_start() {
        assert_eq!(found(&[("a", "b"), ("b", "a")], "a", "a"), None);
        assert_eq!(found(&[("a", "b"), ("a", "a")], "a", "a").as_deref(), Some("a → a"));
    }

    #[test]
    fn paths_stop_at_twenty_edges() {
        let names: Vec<String> = (0..=21).map(|index| format!("n{index}")).collect();
        let edges: Vec<(&str, &str)> = names.windows(2).map(|pair| (pair[0].as_str(), pair[1].as_str())).collect();
        assert!(found(&edges, "n0", "n20").is_some());
        assert_eq!(found(&edges, "n0", "n21"), None);
    }
}
