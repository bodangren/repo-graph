//! Node and edge selection for an export (`export-filter.ts`).

use crate::cli::ExportArgs;
use crate::db;
use crate::js;
use crate::meta;
use crate::model::Result;
use crate::reach;
use crate::resolve::{NodeRef, Resolved, resolve_node};
use rusqlite::Connection;
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::Value;

/// One exported node; `file_path` is relative to the project root when that is known.
pub struct Node {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub file_path: String,
    pub package: Option<String>,
}

/// One exported edge as indexes into [`Graph::nodes`] and [`Graph::edge_types`].
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Edge {
    pub source: u32,
    pub target: u32,
    pub kind: u32,
}

/// A selected graph with nodes, edges, and edge types in byte order.
pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub edge_types: Vec<String>,
}

/// Outcome of a selection.
pub enum Selection {
    /// The graph and the notes to print before the document.
    Graph { graph: Graph, notes: Vec<String> },
    /// The start node does not exist.
    None,
    /// Several nodes match the start node.
    Ambiguous(Vec<NodeRef>),
}

/// Every stored node and distinct edge. Edge ends past the node list are ids without a node.
struct Stored {
    nodes: Vec<Node>,
    placeholder: Vec<bool>,
    edges: Vec<Edge>,
    edge_types: Vec<String>,
}

fn is_placeholder(tags: Option<&str>) -> bool {
    // An escaped spelling needs a backslash, so most tags need no parsing.
    tags.filter(|tags| tags.contains("unresolved") || tags.contains('\\'))
        .and_then(|tags| js::parse_json(tags).ok())
        .is_some_and(|tags: Value| tags.as_array().is_some_and(|tags| tags.iter().any(|tag| tag == "unresolved")))
}

fn load(db: &Connection) -> Result<Stored> {
    let mut placeholder = Vec::new();
    let nodes = db::rows(db, "SELECT id, type, name, file_path, package_id, tags FROM nodes", [], |row| {
        placeholder.push(is_placeholder(db::text(row, 5)?.as_deref()));
        Ok(Node {
            id: db::required(row, 0)?,
            kind: db::required(row, 1)?,
            name: db::required(row, 2)?,
            file_path: db::required(row, 3)?,
            package: db::text(row, 4)?,
        })
    })?;
    let mut ids: FxHashMap<String, u32> = nodes.iter().zip(0..).map(|(node, index)| (node.id.clone(), index)).collect();
    let mut types: FxHashMap<String, u32> = FxHashMap::default();
    let mut seen = FxHashSet::default();
    let intern = |table: &mut FxHashMap<String, u32>, text: String| {
        let next = table.len() as u32;
        *table.entry(text).or_insert(next)
    };
    let mut edges = db::rows(db, "SELECT source, target, type FROM edges", [], |row| {
        Ok(Edge {
            source: intern(&mut ids, db::required(row, 0)?),
            target: intern(&mut ids, db::required(row, 1)?),
            kind: intern(&mut types, db::required(row, 2)?),
        })
    })?;
    edges.retain(|edge| seen.insert((edge.source, edge.target, edge.kind)));
    let mut edge_types = vec![String::new(); types.len()];
    for (kind, index) in types {
        edge_types[index as usize] = kind;
    }
    Ok(Stored { nodes, placeholder, edges, edge_types })
}

impl Stored {
    /// Nodes within `depth` edges of `root` in either direction.
    fn closure(&self, root: usize, depth: f64, include_placeholders: bool) -> Vec<bool> {
        let mut pool = vec![false; self.nodes.len()];
        let mut frontier = pool.clone();
        (pool[root], frontier[root]) = (true, true);
        let mut hop = 0.0;
        while hop < depth {
            let mut next = vec![false; self.nodes.len()];
            for edge in &self.edges {
                let (source, target) = (edge.source as usize, edge.target as usize);
                let candidate = if frontier.get(source) == Some(&true) {
                    target
                } else if frontier.get(target) == Some(&true) {
                    source
                } else {
                    continue;
                };
                if candidate < pool.len() && !pool[candidate] && (include_placeholders || !self.placeholder[candidate]) {
                    next[candidate] = true;
                }
            }
            if !next.contains(&true) {
                break;
            }
            for (known, added) in pool.iter_mut().zip(&next) {
                *known |= added;
            }
            frontier = next;
            for (on_path, node) in frontier.iter_mut().zip(&self.nodes) {
                *on_path &= !reach::is_external(&node.id);
            }
            hop += 1.0;
        }
        pool
    }
}

/// Select nodes and edges by the package, type, and closure filters of an export.
pub fn select(db: &Connection, args: &ExportArgs) -> Result<Selection> {
    let mut stored = load(db)?;
    let project_root = meta::project_root(db)?;
    let relative = |path: String| match &project_root {
        Some(root) if !path.is_empty() => js::to_relative_path(&path, root),
        _ => path,
    };
    let include_placeholders = args.node_types.iter().any(|kind| kind == "unresolved");
    let real_types: Vec<&String> = args.node_types.iter().filter(|kind| *kind != "unresolved").collect();
    let mut notes = Vec::new();
    let mut root = None;
    let mut pool = vec![true; stored.nodes.len()];

    if let Some(from) = &args.from {
        let node = match resolve_node(db, from)? {
            Resolved::Single(node) => node,
            Resolved::None => return Ok(Selection::None),
            Resolved::Ambiguous(matches) => {
                return Ok(Selection::Ambiguous(
                    matches.into_iter().map(|node| NodeRef { file_path: relative(node.file_path), ..node }).collect(),
                ));
            }
        };
        let Some(start) = stored.nodes.iter().position(|candidate| candidate.id == node.id) else { return Ok(Selection::None) };
        if stored.placeholder[start] && !include_placeholders {
            return Ok(Selection::None);
        }
        let depth = args.depth.unwrap_or(1.0);
        if depth > 10.0 {
            notes.push(format!("Note: depth {} clamped to 10", js::number_to_string(depth)));
        }
        pool = stored.closure(start, depth.min(10.0), include_placeholders);
        root = Some(start);
    }

    let mut selected: Vec<bool> = stored
        .nodes
        .iter()
        .enumerate()
        .map(|(index, node)| {
            if Some(index) == root {
                return true;
            }
            let in_package = args.packages.is_empty() || node.package.as_ref().is_some_and(|package| args.packages.contains(package));
            let has_type = match (real_types.is_empty(), stored.placeholder[index]) {
                (true, placeholder) => placeholder == include_placeholders,
                (false, true) => include_placeholders,
                (false, false) => real_types.contains(&&node.kind),
            };
            pool[index] && in_package && has_type
        })
        .collect();

    let by_edge = !args.edge_types.is_empty();
    let wanted: Vec<bool> = stored.edge_types.iter().map(|kind| !by_edge || args.edge_types.contains(kind)).collect();
    let (mut dangling, mut filtered) = (0, 0);
    let is_selected = |index: u32| selected.get(index as usize) == Some(&true);
    stored.edges.retain(|edge| {
        if !wanted[edge.kind as usize] {
            return false;
        }
        let other = match (is_selected(edge.source), is_selected(edge.target)) {
            (true, true) => return true,
            (false, false) => return false,
            (true, false) => edge.target,
            (false, true) => edge.source,
        };
        *(if other as usize >= stored.nodes.len() { &mut dangling } else { &mut filtered }) += 1;
        false
    });
    if dangling + filtered > 0 {
        notes.push(format!("Dropped edges: dangling={dangling}, filtered={filtered}"));
    }
    if by_edge {
        // An edge filter also drops the nodes that no kept edge touches.
        selected.fill(false);
        for index in stored.edges.iter().flat_map(|edge| [edge.source, edge.target]) {
            selected[index as usize] = true;
        }
        if let Some(root) = root {
            selected[root] = true;
        }
    }
    let graph = finish(stored, &selected, relative);
    if graph.nodes.is_empty() {
        notes.push("Note: the selection is empty; the document holds no nodes and no edges".into());
    }
    Ok(Selection::Graph { graph, notes })
}

/// Old index to new position of the kept items after sorting them by `key`.
fn positions<T, K: Ord + ?Sized>(items: &[T], keep: &[bool], key: impl Fn(&T) -> &K) -> (Vec<u32>, Vec<u32>) {
    let mut order: Vec<u32> = (0..items.len() as u32).filter(|index| keep[*index as usize]).collect();
    order.sort_unstable_by(|left, right| key(&items[*left as usize]).cmp(key(&items[*right as usize])));
    let mut position = vec![0; items.len()];
    for (new, old) in order.iter().enumerate() {
        position[*old as usize] = new as u32;
    }
    (order, position)
}

fn take<T>(items: Vec<T>, order: &[u32]) -> Vec<T> {
    let mut items: Vec<Option<T>> = items.into_iter().map(Some).collect();
    order.iter().filter_map(|index| items[*index as usize].take()).collect()
}

/// Sort the selected parts and renumber the edges.
fn finish(stored: Stored, selected: &[bool], relative: impl Fn(String) -> String) -> Graph {
    let mut used = vec![false; stored.edge_types.len()];
    for edge in &stored.edges {
        used[edge.kind as usize] = true;
    }
    let (node_order, node_position) = positions(&stored.nodes, selected, |node| node.id.as_str());
    let (type_order, type_position) = positions(&stored.edge_types, &used, String::as_str);
    let mut edges: Vec<Edge> = stored
        .edges
        .iter()
        .map(|edge| Edge {
            source: node_position[edge.source as usize],
            target: node_position[edge.target as usize],
            kind: type_position[edge.kind as usize],
        })
        .collect();
    edges.sort_unstable();
    let mut nodes = take(stored.nodes, &node_order);
    for node in &mut nodes {
        node.file_path = relative(std::mem::take(&mut node.file_path));
    }
    Graph { nodes, edges, edge_types: take(stored.edge_types, &type_order) }
}
