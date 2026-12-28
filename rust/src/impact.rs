//! Bidirectional blast radius (`impact.ts`).

use crate::affected::{is_component_file, is_route_file};
use crate::cli::Flags;
use crate::explore::{Freshness, Snippet, push_snippets};
use crate::model::{IMPACT_TRAVERSAL_EDGE_TYPES, Output, Result, exit};
use crate::resolve::{NodeRef, Resolved, relative, resolve_node};
use crate::{db, js, memory, meta, reach};
use rusqlite::{Connection, Row, ToSql};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Value, json};

const DEFAULT_DEPTH: f64 = 3.0;

const MAX_RELATIONSHIPS: usize = 50;

const MAX_SNIPPETS: usize = 10;

/// Longest distance, in edges, of the tests that are listed.
const MAX_TEST_HOPS: usize = 6;

/// Nodes that the search for tests looks up one by one before it reads all edges instead.
const MAX_QUERIED_NODES: usize = 1000;

/// Text that marks a test file anywhere in its path.
const TEST_MARKERS: [&str; 5] = [".test.ts", ".spec.ts", "__tests__/", "e2e/", "playwright/"];

/// Run the `impact` command.
pub fn run(db: &Connection, target: &str, edge_type: Option<&str>, include_source: bool, flags: &Flags) -> Result<Output> {
    let root = meta::project_root(db)?.filter(|root| !root.is_empty());
    let root = root.as_deref();
    let node = match resolve_root(db, target, root)? {
        Resolved::Single(node) => node,
        Resolved::Ambiguous(matches) => {
            eprintln!("Ambiguous name — multiple nodes match:");
            for node in matches {
                eprintln!("  {}:{}  {}", node.kind, node.name, node.file_path);
            }
            let text = if flags.json { js::stringify(&json!({ "root": target, "ambiguous": true })) } else { String::new() };
            return Ok(Output::new(text, exit::AMBIGUOUS));
        }
        Resolved::None => {
            let text = if flags.json { js::stringify(&json!({ "root": target, "found": false })) } else { "(no matches)".into() };
            return Ok(Output::new(text, exit::NOT_FOUND));
        }
    };

    let symbols = contained_symbols(db, &node.id)?;
    let (mut relationships, truncated) = walk(db, &node.id, &symbols, edge_type, flags)?;
    let flows = param_flows(&relationships);
    relationships.sort_by(|a, b| {
        a.depth
            .cmp(&b.depth)
            .then_with(|| js::locale_compare(&a.edge_type, &b.edge_type))
            .then_with(|| js::locale_compare(&a.source, &b.source))
            .then_with(|| js::locale_compare(&a.target, &b.target))
    });
    let tests: Vec<String> = affected_tests(db, &node.id, symbols)?.iter().map(|path| relative(path, root)).collect();
    let freshness = Freshness::read(db, root, checked_at(db)?);
    let snippets = if include_source { snippets(db, &node.id, &relationships, root)? } else { Vec::new() };

    let title = if node.kind == "file" { relative(&node.file_path, root) } else { format!("{}:{}", node.kind, node.name) };
    let bucket = |accepts: fn(&Relationship) -> bool| {
        let mut labels: Vec<String> = relationships.iter().filter(|edge| accepts(edge)).map(Relationship::label).collect();
        labels.sort_by(|a, b| js::utf16_compare(a, b));
        labels.dedup();
        labels.iter().map(|label| relative_label(label, root)).collect::<Vec<String>>()
    };
    let routes = bucket(|edge| is_route_file(&edge.file_path, &["page", "layout", "route"]));
    let components = bucket(|edge| is_component_file(&edge.file_path));
    let hooks = bucket(|edge| edge.kind == "function" && is_hook_name(&edge.name));
    let schemas = bucket(|edge| edge.kind == "schema");
    let fields = bucket(|edge| edge.kind == "field");

    if flags.json {
        let edges = |forward: Option<bool>| -> Vec<Value> {
            relationships.iter().filter(|edge| forward.is_none_or(|forward| edge.is_forward == forward)).map(|edge| edge.to_json(root)).collect()
        };
        let mut payload = json!({
            "root": title,
            "relationships": edges(None),
            "upstream": edges(Some(false)),
            "downstream": edges(Some(true)),
            "routes": routes,
            "components": components,
            "hooks": hooks,
            "schemas": schemas,
            "fields": fields,
            "paramFlow": flows.iter().map(|(source, target)| json!({ "source": source, "target": target, "tainted": true })).collect::<Vec<_>>(),
            "affectedTests": tests,
            "freshness": freshness.into_json(),
            "truncated": truncated,
        });
        if include_source {
            payload["sourceSnippets"] = snippets.into_iter().map(Snippet::into_json).collect();
        }
        return Ok(Output::success(js::stringify(&payload)));
    }

    let mut lines = vec![format!("Impact: {title}"), String::new()];
    if relationships.is_empty() {
        lines.push("(no relationships)".into());
    } else {
        lines.push(format!("Relationships ({}):", relationships.len()));
        lines.extend(relationships.iter().map(|edge| format!("  {} → {}  {}", edge.edge_type, edge.name, relative(&edge.file_path, root))));
    }
    let flows = flows.iter().map(|(source, target)| format!("{} → {}", flow_end(source, root), flow_end(target, root))).collect();
    for (heading, items) in [
        ("Routes:", routes),
        ("Components:", components),
        ("Hooks:", hooks),
        ("Schemas:", schemas),
        ("Fields:", fields),
        ("Param flow:", flows),
        ("Affected tests:", tests),
    ] {
        if !items.is_empty() {
            lines.extend([String::new(), heading.into()]);
            lines.extend(items.iter().map(|item| format!("  {item}")));
        }
    }
    push_snippets(&mut lines, &snippets);
    freshness.push_lines(&mut lines);
    Ok(Output::success(lines.join("\n")))
}

fn node_ref(row: &Row) -> rusqlite::Result<NodeRef> {
    Ok(NodeRef { id: db::required(row, 0)?, kind: db::required(row, 1)?, name: db::required(row, 2)?, file_path: db::required(row, 3)? })
}

/// Resolve the target as a file, then as `type:name`, then as any node name.
fn resolve_root(db: &Connection, target: &str, root: Option<&str>) -> Result<Resolved> {
    let path = match root {
        Some(root) if !target.starts_with('/') => {
            let joined = js::resolve_from(root, target);
            // `path.join` keeps a slash at the end, so a file name with one does not match.
            if target.ends_with('/') && joined != "/" { joined + "/" } else { joined }
        }
        _ => target.to_string(),
    };
    for (sql, key) in [
        ("SELECT id, type, name, file_path FROM nodes WHERE id = ? AND type = 'file'", &format!("file:{path}")),
        ("SELECT id, type, name, file_path FROM nodes WHERE file_path = ? AND type = 'file'", &path),
    ] {
        if let Some(node) = db::first(db, sql, [key], node_ref)? {
            return Ok(Resolved::Single(node));
        }
    }
    if let Some(name) = file_name(&path) {
        // A file that the graph does not know still gives a result, without relationships.
        return Ok(Resolved::Single(NodeRef { id: format!("file:{path}"), kind: "file".into(), name: name.into(), file_path: path.clone() }));
    }
    if let Some((kind, name)) = target.split_once(':') {
        let mut matches = db::rows(db, "SELECT id, type, name, file_path FROM nodes WHERE type = ? AND name = ?", [kind, name], node_ref)?;
        match matches.len() {
            0 => {}
            1 => return Ok(Resolved::Single(matches.remove(0))),
            _ => return Ok(Resolved::Ambiguous(matches)),
        }
    }
    resolve_node(db, target)
}

/// Last segment of a path that names a source, JSON, or SQL file in a directory.
fn file_name(path: &str) -> Option<&str> {
    let (_, name) = path.rsplit_once('/')?;
    let (stem, extension) = name.rsplit_once('.')?;
    (!stem.is_empty() && matches!(extension, "ts" | "tsx" | "js" | "jsx" | "json" | "sql")).then_some(name)
}

/// Symbols of a file node, or nothing for other nodes.
fn contained_symbols(db: &Connection, id: &str) -> Result<Vec<String>> {
    let file = db::first(db, "SELECT file_path FROM nodes WHERE id = ? AND type = 'file'", [id], |row| db::required(row, 0))?;
    let Some(file_path) = file else { return Ok(Vec::new()) };
    let contained = db::rows(db, "SELECT target FROM edges WHERE source = ? AND type = 'contains' ORDER BY target", [id], |row| db::required(row, 0))?;
    if !contained.is_empty() {
        return Ok(contained);
    }
    db::rows(db, "SELECT id FROM nodes WHERE file_path = ? AND type != 'file' ORDER BY type, name, id", [file_path], |row| db::required(row, 0))
}

/// An edge that the walk crossed, with the node it led to.
struct Relationship {
    source: String,
    target: String,
    edge_type: String,
    is_forward: bool,
    name: String,
    file_path: String,
    kind: String,
    /// Node ids from the root to the node that the edge led to.
    path: Vec<String>,
    depth: u32,
}

impl Relationship {
    fn label(&self) -> String {
        format!("{}:{}  {}", self.kind, self.name, self.file_path)
    }

    fn to_json(&self, root: Option<&str>) -> Value {
        json!({
            "sourceId": self.source,
            "targetId": self.target,
            "edgeType": self.edge_type,
            "direction": if self.is_forward { "forward" } else { "backward" },
            "targetName": self.name,
            "targetFilePath": relative(&self.file_path, root),
            "targetType": self.kind,
            "depth": self.depth,
            "path": self.path,
        })
    }
}

/// Follow edges in both directions, breadth first, from the root and the symbols it contains.
///
/// Stops at the depth of the flags or at the relationship limit, and tells whether the limit cut the walk short.
fn walk(db: &Connection, id: &str, symbols: &[String], edge_type: Option<&str>, flags: &Flags) -> Result<(Vec<Relationship>, bool)> {
    let max_depth = flags.depth.unwrap_or(DEFAULT_DEPTH);
    let edge_types: Vec<&str> = match edge_type.filter(|edge_type| !edge_type.is_empty()) {
        Some(edge_type) => vec![edge_type],
        None => IMPACT_TRAVERSAL_EDGE_TYPES.into_iter().chain(["has_field", "contains"]).collect(),
    };
    // Without statistics SQLite would read every edge of each type; the `+` makes it start from the node instead.
    let sql = format!(
        "SELECT e.id, e.source, e.target, e.type, ns.name, ns.type, ns.file_path, nt.name, nt.type, nt.file_path
       FROM edges e
       JOIN nodes ns ON ns.id = e.source
       JOIN nodes nt ON nt.id = e.target
       WHERE (e.source = ?1 OR e.target = ?1)
         AND (?2 IS NULL OR ns.package_id = ?2)
         AND (?3 IS NULL OR nt.package_id = ?3)
         AND +e.type IN ({})
       ORDER BY e.type, e.source, e.target, e.id",
        db::placeholders(edge_types.len())
    );
    let mut statement = db.prepare(&sql)?;
    let mut relationships: Vec<Relationship> = Vec::new();
    let mut crossed = FxHashSet::default();
    let mut frontier = vec![vec![id.to_string()]];
    frontier.extend(symbols.iter().map(|symbol| vec![id.to_string(), symbol.clone()]));
    let mut visited: FxHashSet<String> = symbols.iter().cloned().chain([id.to_string()]).collect();
    let mut depth = 1;
    while !frontier.is_empty() && f64::from(depth - 1) < max_depth {
        memory::check("impact-depth")?;
        let mut next = Vec::new();
        for route in frontier {
            let Some(current) = route.last() else { continue };
            let mut values: Vec<&dyn ToSql> = vec![current, &flags.from_package, &flags.to_package];
            values.extend(edge_types.iter().map(|kind| kind as &dyn ToSql));
            let mut rows = statement.query(values.as_slice())?;
            while let Some(row) = rows.next()? {
                let (source, target) = (db::required(row, 1)?, db::required(row, 2)?);
                let is_forward = source == *current;
                let neighbour = if is_forward { &target } else { &source };
                if neighbour == current || !crossed.insert((row.get::<_, i64>(0)?, is_forward)) {
                    continue;
                }
                if relationships.len() >= MAX_RELATIONSHIPS {
                    return Ok((relationships, true));
                }
                let mut path = route.clone();
                path.push(neighbour.clone());
                if visited.insert(neighbour.clone()) {
                    next.push(path.clone());
                }
                let offset = if is_forward { 7 } else { 4 };
                relationships.push(Relationship {
                    edge_type: db::required(row, 3)?,
                    is_forward,
                    name: db::required(row, offset)?,
                    kind: db::required(row, offset + 1)?,
                    file_path: db::required(row, offset + 2)?,
                    path,
                    depth,
                    source,
                    target,
                });
            }
        }
        frontier = next;
        depth += 1;
    }
    Ok((relationships, false))
}

/// Distinct ends of the `param_flow` edges, by source and then by target.
fn param_flows(relationships: &[Relationship]) -> Vec<(String, String)> {
    let mut seen = FxHashSet::default();
    let mut flows: Vec<(String, String)> = relationships
        .iter()
        .filter(|edge| edge.edge_type == "param_flow" && seen.insert((&edge.source, &edge.target)))
        .map(|edge| (edge.source.clone(), edge.target.clone()))
        .collect();
    flows.sort_by(|a, b| if a.0 == b.0 { js::locale_compare(&a.1, &b.1) } else { js::locale_compare(&a.0, &b.0) });
    flows
}

/// Whether a function name holds `use` before an uppercase letter.
fn is_hook_name(name: &str) -> bool {
    name.match_indices("use").any(|(start, _)| name[start + 3..].starts_with(|ch: char| ch.is_ascii_uppercase()))
}

/// Shorten the path at the end of a `type:name  path` label.
fn relative_label(label: &str, root: Option<&str>) -> String {
    match label.rfind("  ") {
        Some(end) => format!("{}  {}", &label[..end], relative(&label[end + 2..], root)),
        None => label.to_string(),
    }
}

/// Show a `type:path:name` id as `type:name  path`.
fn flow_end(id: &str, root: Option<&str>) -> String {
    let Some((kind, rest)) = id.split_once(':') else { return id.to_string() };
    match rest.rsplit_once(':') {
        Some((path, name)) => format!("{kind}:{name}  {}", relative(path, root)),
        None => id.to_string(),
    }
}

/// Paths of the test files within [`MAX_TEST_HOPS`] traversal edges of the root or its symbols, in either direction.
fn affected_tests(db: &Connection, id: &str, symbols: Vec<String>) -> Result<Vec<String>> {
    let reached = neighbourhood(db, symbols.into_iter().chain([id.to_string()]).collect())?;
    let files = db::rows(db, "SELECT id, file_path FROM nodes WHERE type = 'file'", [], |row| Ok((db::required(row, 0)?, db::required(row, 1)?)))?;
    let mut tests: Vec<String> = files
        .into_iter()
        .filter(|(id, path)| TEST_MARKERS.iter().any(|marker| path.contains(marker)) && reached.contains(id))
        .map(|(_, path)| path)
        .collect();
    tests.sort_by(|a, b| js::utf16_compare(a, b));
    tests.dedup();
    Ok(tests)
}

/// The roots and every node within [`MAX_TEST_HOPS`] traversal edges of them.
fn neighbourhood(db: &Connection, roots: FxHashSet<String>) -> Result<FxHashSet<String>> {
    let types = reach::traversal_types_sql();
    // Few edges meet at one node, so checking their types is cheaper than one index search for each type.
    let sql = format!(
        "SELECT source FROM edges WHERE target = ?1 AND +type IN ({types})
             UNION ALL
             SELECT target FROM edges WHERE source = ?1 AND +type IN ({types})"
    );
    let mut reached = roots.clone();
    let mut frontier: Vec<String> = roots.iter().cloned().collect();
    for _ in 0..MAX_TEST_HOPS {
        let mut next = Vec::new();
        for current in frontier {
            if reached.len() > MAX_QUERIED_NODES {
                return scanned_neighbourhood(db, roots);
            }
            for other in db::rows(db, &sql, [current], |row| db::required(row, 0))? {
                if !reached.contains(&other) {
                    reached.insert(other.clone());
                    next.push(other);
                }
            }
        }
        frontier = next;
    }
    Ok(reached)
}

/// The result of [`neighbourhood`] from one pass over the edges, which is faster when it covers much of the graph.
fn scanned_neighbourhood(db: &Connection, roots: FxHashSet<String>) -> Result<FxHashSet<String>> {
    let root_count = roots.len();
    let mut index: FxHashMap<String, usize> = roots.into_iter().zip(0..).collect();
    let mut intern = |id: String| {
        let next = index.len();
        *index.entry(id).or_insert(next)
    };
    let sql = format!("SELECT source, target FROM edges WHERE +type IN ({})", reach::traversal_types_sql());
    let edges = db::rows(db, &sql, [], |row| Ok((intern(db::required(row, 0)?), intern(db::required(row, 1)?))))?;
    let mut reached = vec![false; index.len()];
    reached[..root_count].fill(true);
    for _ in 0..MAX_TEST_HOPS {
        let before = reached.clone();
        for (source, target) in &edges {
            if before[*source] || before[*target] {
                reached[*source] = true;
                reached[*target] = true;
            }
        }
    }
    Ok(index.into_iter().filter(|(_, node)| reached[*node]).map(|(id, _)| id).collect())
}

/// Time of the last scan: the stored metadata, or else the newest file record.
fn checked_at(db: &Connection) -> Result<Value> {
    let newest = db::first(db, "SELECT MAX(indexed_at) FROM files", [], |row| row.get::<_, Option<i64>>(0))?.flatten();
    let stored = meta::metadata(db)?.and_then(|mut map| map.remove("lastIndexedAt")).filter(|value| !value.is_null());
    Ok(stored.unwrap_or_else(|| newest.unwrap_or(0).into()))
}

/// Sources of the root and of the first nodes that the relationships name.
fn snippets(db: &Connection, id: &str, relationships: &[Relationship], root: Option<&str>) -> Result<Vec<Snippet>> {
    let ids = std::iter::once(id).chain(relationships.iter().flat_map(|edge| [edge.source.as_str(), edge.target.as_str()]));
    let mut seen = FxHashSet::default();
    let mut snippets = Vec::new();
    for id in ids.filter(|id| seen.insert(*id)) {
        let file_path = db::first(db, "SELECT file_path FROM nodes WHERE id = ?", [id], |row| db::required(row, 0))?;
        let Some(file_path) = file_path else { continue };
        snippets.extend(Snippet::read(db, id, &file_path, root)?);
        if snippets.len() >= MAX_SNIPPETS {
            break;
        }
    }
    Ok(snippets)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_file_paths_give_an_unknown_file_root() {
        for (path, name) in [("/p/a.ts", Some("a.ts")), ("x/a.b.sql", Some("a.b.sql")), ("a.ts", None), ("/p/.ts", None), ("/p/a.ts/", None), ("/p/a.mts", None)] {
            assert_eq!(file_name(path), name, "{path}");
        }
    }

    #[test]
    fn hooks_need_an_uppercase_letter() {
        assert!(is_hook_name("useLesson") && is_hook_name("reuseuseX"));
        assert!(!is_hook_name("user") && !is_hook_name("use") && !is_hook_name("useÉ"));
    }

    #[test]
    fn labels_and_flow_ends_show_relative_paths() {
        let root = Some("/p");
        assert_eq!(relative_label("function:a  /p/a.ts", root), "function:a  ./a.ts");
        assert_eq!(relative_label("function:a  /p/a  b.ts", root), "function:a  /p/a  b.ts");
        assert_eq!(flow_end("function:/p/a.ts:f", root), "function:f  ./a.ts");
        assert_eq!(flow_end("file:/p/a.ts", root), "file:/p/a.ts");
        assert_eq!(flow_end("bare", root), "bare");
    }
}
