//! Node lookup by id, exact name, or unique partial name (`resolve.ts`).

use crate::db;
use crate::model::Result;
use crate::table;
use rusqlite::{Connection, Row};

/// Identity of a resolved node.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NodeRef {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub file_path: String,
}

impl NodeRef {
    /// Where the node is: its file, or for an external function, which has none, the id that tells it apart.
    pub fn place(&self) -> &str {
        if self.kind == "external" { &self.id } else { &self.file_path }
    }
}

/// Outcome of a node lookup.
pub enum Resolved {
    Single(NodeRef),
    Ambiguous(Vec<NodeRef>),
    None,
}

fn node_ref(row: &Row) -> rusqlite::Result<NodeRef> {
    Ok(NodeRef { id: db::required(row, 0)?, kind: db::required(row, 1)?, name: db::required(row, 2)?, file_path: db::required(row, 3)? })
}

/// Resolve a node by id, then exact name, then unique partial name. An external function matches a name only when no
/// node of the repository matches it.
pub fn resolve_node(db: &Connection, name: &str) -> Result<Resolved> {
    if let Some(node) = db::first(db, "SELECT id, type, name, file_path FROM nodes WHERE id = ?", [name], node_ref)? {
        return Ok(Resolved::Single(node));
    }
    let like = format!("%{}%", name.to_lowercase().replace('%', "\\%").replace('_', "\\_"));
    for (sql, key) in [
        ("SELECT id, type, name, file_path FROM nodes WHERE name = ? COLLATE NOCASE", name),
        ("SELECT id, type, name, file_path FROM nodes WHERE LOWER(name) LIKE ? ESCAPE '\\'", like.as_str()),
    ] {
        let mut matches = db::rows(db, sql, [key], node_ref)?;
        if matches.iter().any(|node| node.kind != "external") {
            matches.retain(|node| node.kind != "external");
        }
        match matches.len() {
            0 => {}
            1 => return Ok(Resolved::Single(matches.remove(0))),
            _ => return Ok(Resolved::Ambiguous(matches)),
        }
    }
    Ok(Resolved::None)
}

/// Print the candidates of an ambiguous name to stderr.
pub fn print_disambiguation(matches: &[NodeRef], root: Option<&str>) {
    eprintln!("Ambiguous name — multiple nodes match:");
    let rows: Vec<Vec<String>> =
        matches.iter().map(|node| vec![node.kind.clone(), node.name.clone(), relative(node.place(), root)]).collect();
    eprintln!("{}", table::format(&["type", "name", "file_path"], &rows));
}

/// Shorten a path relative to the project root when the root is known.
pub fn relative(path: &str, root: Option<&str>) -> String {
    root.filter(|root| !root.is_empty()).map_or_else(|| path.to_string(), |root| crate::js::to_relative_path(path, root))
}
