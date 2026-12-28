//! Graph and documentation audit (`audit.ts`).

mod docs;
mod live;
mod types;

use crate::cli::Flags;
use crate::config;
use crate::contract_orphans;
use crate::db;
use crate::files;
use crate::js;
use crate::meta;
use crate::model::{Output, Result, exit};
use crate::table;
use docs::Issue;
use live::{Live, Unsupported};
use oxc_allocator::Allocator;
use rusqlite::{Connection, Row};
use rustc_hash::FxHashMap;
use serde_json::{Map, Value, json};

/// The stored columns of a node that the audit reports.
struct Stored {
    id: String,
    kind: String,
    name: String,
    file_path: String,
    line_start: Option<i64>,
}

/// An edge whose source or target node does not exist.
struct OrphanEdge {
    source: String,
    target: String,
    kind: String,
    missing_side: String,
    /// Import classification of the edge when it has one.
    resolution: Option<Value>,
}

/// Nodes that share a type, a scope, and a name.
struct Duplicate {
    kind: String,
    name: String,
    file_path: String,
    ids: Vec<String>,
}

/// A stored node or a source form that the audit cannot check.
struct Unaudited {
    id: String,
    kind: String,
    name: String,
    file_path: String,
    reason: String,
}

/// Comparison of the stored symbols with the current sources.
#[derive(Default)]
struct Symbols {
    stale: Vec<Stored>,
    unaudited: Vec<Unaudited>,
    /// Field and route nodes with their JSON form, by node id.
    current: Vec<(String, Value)>,
    stale_derived: Vec<(String, Value)>,
    unsupported: Vec<(String, Unsupported)>,
}

fn stored(row: &Row) -> rusqlite::Result<Stored> {
    Ok(Stored {
        id: db::required(row, 0)?,
        kind: db::required(row, 1)?,
        name: db::required(row, 2)?,
        file_path: db::required(row, 3)?,
        line_start: row.get(4)?,
    })
}

/// A symbol name without the `@<line>` suffix of a repeated name.
fn base_name(name: &str) -> &str {
    match name.rsplit_once('@') {
        Some((base, line)) if !line.is_empty() && line.bytes().all(|byte| byte.is_ascii_digit()) => base,
        _ => name,
    }
}

fn missing_files(db: &Connection) -> Result<Vec<Stored>> {
    let mut files = db::rows(db, "SELECT id, type, name, file_path, NULL FROM nodes WHERE type = 'file'", [], stored)?;
    files.retain(|file| !files::exists(&file.file_path));
    Ok(files)
}

impl Symbols {
    fn stale_node(&mut self, node: Stored) {
        if matches!(node.kind.as_str(), "field" | "route") {
            let mut identity = json!({ "id": node.id, "type": node.kind, "name": node.name, "filePath": node.file_path });
            if let (Some(line), Some(identity)) = (node.line_start, identity.as_object_mut()) {
                identity.insert("lineStart".into(), line.into());
            }
            self.stale_derived.push((node.id.clone(), identity));
        }
        self.stale.push(node);
    }

    /// Compare the stored nodes of one file with its current declarations.
    fn check(&mut self, path: &str, nodes: Vec<Stored>, live: Live) {
        for entry in live.unsupported {
            let (kind, form) = (entry.kind, entry.form.as_deref());
            let name = entry.name.as_deref().or(form);
            self.unaudited.push(Unaudited {
                id: format!("unsupported-derived:{path}:{}:{}", kind.unwrap_or("unknown"), name.unwrap_or("form")),
                kind: kind.unwrap_or("derived").into(),
                name: name.unwrap_or("unsupported").into(),
                file_path: path.into(),
                reason: entry.reason.into(),
            });
            self.unsupported.push((live.path.clone(), entry));
        }
        for node in nodes {
            let exists = match node.kind.as_str() {
                "field" | "route" => match live.derived.get(&node.id) {
                    Some(identity) => {
                        self.current.push((node.id, identity.clone()));
                        continue;
                    }
                    None => false,
                },
                "param" => {
                    let mut parts = node.id.rsplit(':');
                    match (parts.next(), parts.next(), parts.next()) {
                        (Some(param), Some(function), Some(_)) => {
                            !function.is_empty() && live.params.get(function).is_some_and(|params| params.contains(param))
                        }
                        _ => false,
                    }
                }
                kind => match live.names.get(kind) {
                    Some(names) => names.contains(base_name(&node.name)),
                    None => {
                        let reason = format!("Standalone audit does not support {kind} nodes yet");
                        self.unaudited.push(Unaudited { id: node.id, kind: node.kind, name: node.name, file_path: node.file_path, reason });
                        continue;
                    }
                },
            };
            if !exists {
                self.stale_node(node);
            }
        }
    }

    fn derived_json(&self) -> Value {
        let values = |list: &[(String, Value)]| list.iter().map(|(_, identity)| identity.clone()).collect::<Value>();
        let unsupported = self.unsupported.iter().map(|(path, entry)| {
            let mut out = Map::new();
            out.insert("filePath".into(), path.as_str().into());
            for (key, value) in [("type", entry.kind), ("name", entry.name.as_deref()), ("declarationForm", entry.form.as_deref())] {
                if let Some(value) = value {
                    out.insert(key.into(), value.into());
                }
            }
            out.insert("reason".into(), entry.reason.into());
            Value::Object(out)
        });
        json!({ "current": values(&self.current), "stale": values(&self.stale_derived), "unsupported": unsupported.collect::<Value>() })
    }
}

/// Parse every file with stored symbols and compare them.
fn compare_symbols(db: &Connection) -> Result<Symbols> {
    let sql = "SELECT id, type, name, file_path, line_start FROM nodes WHERE type != 'file' AND file_path != ''";
    let mut files: Vec<(String, Vec<Stored>)> = Vec::new();
    let mut positions: FxHashMap<String, usize> = FxHashMap::default();
    for node in db::rows(db, sql, [], stored)? {
        let position = *positions.entry(node.file_path.clone()).or_insert_with(|| {
            files.push((node.file_path.clone(), Vec::new()));
            files.len() - 1
        });
        files[position].1.push(node);
    }
    let mut symbols = Symbols::default();
    let mut allocator = Allocator::default();
    for (path, nodes) in files {
        if !files::exists(&path) {
            for node in nodes {
                symbols.stale_node(node);
            }
            continue;
        }
        // The nodes of an unreadable file are neither current nor stale.
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let content = String::from_utf8_lossy(&bytes);
        let live = Live::parse(&allocator, &path, &content);
        symbols.check(&path, nodes, live);
        allocator.reset();
    }
    let by_id = |left: &(String, Value), right: &(String, Value)| js::locale_compare(&left.0, &right.0);
    symbols.current.sort_by(by_id);
    symbols.stale_derived.sort_by(by_id);
    symbols.unsupported.sort_by(|(left_path, left), (right_path, right)| {
        let name = |entry: &Unsupported| entry.name.clone().unwrap_or_default();
        js::locale_compare(left_path, right_path).then_with(|| js::locale_compare(&name(left), &name(right)))
    });
    Ok(symbols)
}

fn orphan_edges(db: &Connection) -> Result<Vec<OrphanEdge>> {
    let sql = "
    SELECT e.source, e.target, e.type, e.metadata,
           CASE WHEN ns.id IS NULL AND nt.id IS NULL THEN 'both'
                WHEN ns.id IS NULL THEN 'source'
                ELSE 'target' END AS missingSide
    FROM edges e
    LEFT JOIN nodes ns ON ns.id = e.source
    LEFT JOIN nodes nt ON nt.id = e.target
    WHERE ns.id IS NULL OR nt.id IS NULL
  ";
    let mut edges = db::rows(db, sql, [], |row| {
        let resolution = db::text(row, 3)?.and_then(|metadata| js::parse_json(&metadata).ok());
        Ok(OrphanEdge {
            source: db::required(row, 0)?,
            target: db::required(row, 1)?,
            kind: db::required(row, 2)?,
            missing_side: db::required(row, 4)?,
            resolution: resolution.filter(is_truthy).map(in_js_order),
        })
    })?;
    edges.retain(|edge| {
        let recorded = |key: &str| edge.resolution.as_ref().and_then(|resolution| resolution.get(key)).and_then(Value::as_str);
        if edge.missing_side != "target" {
            return true;
        }
        if edge.target.contains(":*:") || edge.target.starts_with("unresolved-call:") {
            return false;
        }
        if edge.kind == "imports" {
            return recorded("actionability") != Some("non-actionable");
        }
        let is_dependency = edge.target.starts_with("file:") && edge.target.contains("/node_modules/");
        !is_dependency && !matches!(recorded("resolution"), Some("external" | "unresolved"))
    });
    Ok(edges)
}

/// A parsed JSON value with the key order that JavaScript gives its objects.
fn in_js_order(value: Value) -> Value {
    match value {
        Value::Object(entries) => Value::Object(js::object_from_entries(entries.into_iter().map(|(key, value)| (key, in_js_order(value))))),
        Value::Array(items) => items.into_iter().map(in_js_order).collect(),
        other => other,
    }
}

/// JavaScript truthiness of a parsed JSON value.
fn is_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64() != Some(0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn duplicate_nodes(db: &Connection) -> Result<Vec<Duplicate>> {
    let sql = "SELECT id, name, type, file_path FROM nodes WHERE file_path != '' ORDER BY id";
    let mut groups: Vec<Duplicate> = Vec::new();
    let mut positions: FxHashMap<(String, String, String), usize> = FxHashMap::default();
    db::rows(db, sql, [], |row| {
        let (id, name, kind, file_path) = (db::required(row, 0)?, db::required(row, 1)?, db::required(row, 2)?, db::required(row, 3)?);
        // Parameters repeat across the functions of a file, so their scope is the owning function.
        let scope = if kind == "param" { id.rsplit_once(':').map_or("", |(scope, _)| scope) } else { &file_path };
        let position = *positions.entry((kind.clone(), scope.to_string(), name.clone())).or_insert(groups.len());
        match groups.get_mut(position) {
            Some(group) => group.ids.push(id),
            None => groups.push(Duplicate { kind, name, file_path, ids: vec![id] }),
        }
        Ok(())
    })?;
    groups.retain(|group| group.ids.len() > 1);
    Ok(groups)
}

/// Contract ids that the project configuration allows; any configuration problem gives none.
fn allowed_contracts(db: &Connection) -> Vec<String> {
    let root = meta::project_root(db).ok().flatten().filter(|root| !root.is_empty());
    root.and_then(|root| config::load(&root, None).ok().flatten()).map(|config| config.allowed_contracts).unwrap_or_default()
}

/// Everything one audit found.
struct Audit {
    missing: Vec<Stored>,
    symbols: Symbols,
    orphans: Vec<OrphanEdge>,
    duplicates: Vec<Duplicate>,
    contracts: contract_orphans::Report,
    /// Present only when the documentation is audited.
    docs: Option<Vec<Issue>>,
}

impl Audit {
    fn has_issues(&self) -> bool {
        !(self.missing.is_empty()
            && self.symbols.stale.is_empty()
            && self.orphans.is_empty()
            && self.duplicates.is_empty()
            && self.symbols.unaudited.is_empty()
            && self.contracts.orphans().next().is_none()
            && self.docs.as_ref().is_none_or(Vec::is_empty))
    }

    fn to_json(&self) -> Value {
        let mut out = Map::new();
        let mut list = |key: &str, items: Vec<Value>| out.insert(key.into(), Value::Array(items));
        list(
            "missingFiles",
            self.missing.iter().map(|file| json!({ "id": file.id, "type": file.kind, "name": file.name, "file_path": file.file_path })).collect(),
        );
        let stale = self.symbols.stale.iter().map(|node| {
            json!({ "id": node.id, "type": node.kind, "name": node.name, "file_path": node.file_path, "line_start": node.line_start })
        });
        list("staleSymbols", stale.collect());
        let orphans = self.orphans.iter().map(|edge| {
            let mut out = json!({ "source": edge.source, "target": edge.target, "type": edge.kind, "missingSide": edge.missing_side });
            if let (Some(resolution), Some(out)) = (&edge.resolution, out.as_object_mut()) {
                out.insert("resolution".into(), resolution.clone());
            }
            out
        });
        list("orphanEdges", orphans.collect());
        let duplicates = self.duplicates.iter().map(|group| {
            json!({ "name": group.name, "type": group.kind, "file_path": group.file_path, "ids": group.ids, "count": group.ids.len() })
        });
        list("duplicateNodes", duplicates.collect());
        let unaudited = self.symbols.unaudited.iter().map(|entry| {
            json!({ "id": entry.id, "type": entry.kind, "name": entry.name, "file_path": entry.file_path, "reason": entry.reason })
        });
        list("unauditedSymbols", unaudited.collect());
        out.insert("contractOrphans".into(), self.contracts.to_json());
        out.insert("derivedNodes".into(), self.symbols.derived_json());
        if let Some(issues) = &self.docs {
            out.insert("documentationIssues".into(), issues.iter().map(Issue::to_json).collect());
        }
        Value::Object(out)
    }

    fn to_text(&self) -> String {
        if !self.has_issues() {
            let mut out = String::from("Audit complete. No issues found.");
            if !self.contracts.initialized {
                out.push_str(&format!("\n\ncontract_orphans: {}", contract_orphans::NOT_INITIALIZED));
            }
            return out;
        }
        let mut out = String::from("Audit Results\n=============\n\n");
        let mut section = |title: &str, columns: &[&str], rows: Vec<Vec<String>>| {
            if !rows.is_empty() {
                out.push_str(&format!("{title} ({}):\n{}\n\n", rows.len(), table::format(columns, &rows)));
            }
        };
        let row = |cells: &[&str]| cells.iter().map(|cell| cell.to_string()).collect::<Vec<String>>();
        section(
            "missing_files",
            &["type", "name", "file_path"],
            self.missing.iter().map(|file| row(&[&file.kind, &file.name, &file.file_path])).collect(),
        );
        section(
            "orphan_edges",
            &["type", "missing_side", "source", "target"],
            self.orphans.iter().map(|edge| row(&[&edge.kind, &edge.missing_side, &edge.source, &edge.target])).collect(),
        );
        let line = |line: Option<i64>| line.map(|line| line.to_string()).unwrap_or_default();
        section(
            "stale_symbols",
            &["type", "name", "file_path", "line_start"],
            self.symbols.stale.iter().map(|node| row(&[&node.kind, &node.name, &node.file_path, &line(node.line_start)])).collect(),
        );
        let duplicates = self.duplicates.iter().map(|group| {
            row(&[&group.kind, &group.name, &group.file_path, &group.ids.len().to_string(), &group.ids.join(", ")])
        });
        section("duplicate_nodes", &["type", "name", "file_path", "count", "ids"], duplicates.collect());
        section(
            "unaudited_symbols",
            &["type", "name", "file_path", "reason"],
            self.symbols.unaudited.iter().map(|entry| row(&[&entry.kind, &entry.name, &entry.file_path, &entry.reason])).collect(),
        );
        let issues = self.docs.iter().flatten();
        section(
            "documentation_issues",
            &["category", "type", "name", "file_path", "message"],
            issues.map(|issue| row(&[issue.category, &issue.kind, &issue.name, &issue.file_path, &issue.message])).collect(),
        );
        let orphans = self.contracts.orphans();
        section(
            "contract_orphans",
            &["kind", "contract_id", "file", "line"],
            orphans.map(|orphan| row(&[orphan.kind, &orphan.contract, &orphan.file, &js::number_to_string(orphan.line)])).collect(),
        );
        if !self.contracts.initialized {
            out.push_str(&format!("contract_orphans: {}\n\n", contract_orphans::NOT_INITIALIZED));
        }
        out.pop();
        out
    }
}

/// Run the `audit` command.
pub fn run(db: &Connection, flags: &Flags) -> Result<Output> {
    let symbols = compare_symbols(db)?;
    let audit = Audit {
        missing: missing_files(db)?,
        symbols,
        orphans: orphan_edges(db)?,
        duplicates: duplicate_nodes(db)?,
        contracts: contract_orphans::compute(db, &allowed_contracts(db))?,
        docs: flags.docs.then(|| docs::issues(db, flags.include_internal)).transpose()?,
    };
    let text = if flags.json { js::stringify(&audit.to_json()) } else { audit.to_text() };
    Ok(Output::new(text, if audit.has_issues() { exit::NOT_FOUND } else { exit::SUCCESS }))
}

#[cfg(test)]
mod tests {
    use super::base_name;

    #[test]
    fn strips_only_a_line_suffix() {
        assert_eq!(base_name("NextResponse.json@12"), "NextResponse.json");
        assert_eq!(base_name("a@"), "a@");
        assert_eq!(base_name("a@b"), "a@b");
        assert_eq!(base_name("a@1@2"), "a@1");
    }
}
