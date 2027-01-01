//! `build-graph.config.json` and custom edges (`config.ts`).

use crate::contracts::try_js_regex;
use crate::db;
use crate::files;
use crate::js;
use crate::model::{Edge, Node, Result, SCANNER_EDGE_TYPES, fail};
use regex::Regex;
use rusqlite::{Connection, params_from_iter};
use rustc_hash::FxHashMap;
use serde_json::Value;
use std::borrow::Cow;
use std::sync::Arc;

const NODE_TYPES: [&str; 12] =
    ["file", "function", "class", "interface", "type_alias", "variable", "import", "export", "schema", "field", "route", "param"];

/// Definition of one custom edge type.
#[derive(Clone)]
pub struct CustomEdge {
    pub kind: String,
    pub source_type: String,
    pub target_type: String,
    pub target_name: Option<String>,
    /// How JavaScript shows a `pattern` that is not there; using the edge then fails.
    missing_pattern: Option<&'static str>,
    pub scope: Option<String>,
}

/// Which targets a custom edge can have, the first one by default.
const SCOPES: [&str; 3] = ["same-file", "imported", "all"];

/// Validated project configuration.
#[derive(Default)]
pub struct Config {
    pub custom_edges: Vec<CustomEdge>,
    /// Contract ids that are never reported as dead routes.
    pub allowed_contracts: Vec<String>,
}

/// The configuration file of a scan: the named one, or the default one of the root.
pub fn file_path(project_dir: &str, config_path: Option<&str>) -> String {
    config_path.map_or_else(|| js::join(project_dir, "build-graph.config.json"), str::to_string)
}

/// The hash of the content of the configuration file; `None` when the file is absent.
pub fn content_hash(project_dir: &str, config_path: Option<&str>) -> Option<String> {
    files::read(file_path(project_dir, config_path)).ok().map(|bytes| files::hash_bytes(&bytes))
}

/// Load the configuration; `None` when the file is absent.
pub fn load(project_dir: &str, config_path: Option<&str>) -> Result<Option<Config>> {
    let path = file_path(project_dir, config_path);
    if !files::exists(&path) {
        return Ok(None);
    }
    // The errors and warnings of a configuration quote its text.
    if files::is_env_file(&path) {
        return fail(format!("Config file {path} cannot be a .env file"));
    }
    let Ok(bytes) = files::read(&path) else { return Ok(None) };
    let raw = String::from_utf8_lossy(&bytes);
    let parsed: Value = match js::parse_json(&raw) {
        Ok(parsed) => parsed,
        Err(_) => return fail(format!("Malformed config file {path}: {}", js::json_parse_error(&raw))),
    };
    if !parsed.is_object() && !parsed.is_array() {
        return fail(format!("Config file {path} must be a JSON object"));
    }
    let mut config = Config::default();
    for entry in parsed.get("customEdges").and_then(Value::as_array).into_iter().flatten() {
        config.custom_edges.extend(custom_edge(entry));
    }
    if let Some(allow) = parsed.get("contracts").and_then(|contracts| contracts.get("allow")).and_then(Value::as_array) {
        config.allowed_contracts = allow.iter().filter_map(Value::as_str).map(str::to_string).collect();
    }
    Ok(Some(config))
}

fn custom_edge(entry: &Value) -> Option<CustomEdge> {
    let text = |key: &str| entry.get(key).and_then(Value::as_str);
    let Some(kind) = text("type").filter(|kind| !kind.is_empty()) else {
        eprintln!("Warning: skipping custom edge with missing 'type': {}", js::stringify(entry));
        return None;
    };
    for key in ["sourceType", "targetType"] {
        if !text(key).is_some_and(|name| NODE_TYPES.contains(&name)) {
            let shown = entry.get(key).map_or_else(|| "undefined".to_string(), |value| value.as_str().map_or_else(|| js::stringify(value), str::to_string));
            eprintln!("Warning: skipping custom edge '{kind}' with invalid {key} '{shown}'");
            return None;
        }
    }
    // Without this check an unknown scope would link every source to every target.
    let scope = entry.get("scope").filter(|value| !value.is_null());
    if let Some(value) = scope.filter(|value| !value.as_str().is_some_and(|scope| SCOPES.contains(&scope))) {
        let shown = value.as_str().map_or_else(|| js::stringify(value), str::to_string);
        eprintln!("Warning: skipping custom edge '{kind}' with invalid scope '{shown}' (use same-file, imported, or all)");
        return None;
    }
    Some(CustomEdge {
        kind: kind.to_string(),
        source_type: text("sourceType")?.to_string(),
        target_type: text("targetType")?.to_string(),
        missing_pattern: match entry.get("pattern") {
            None => Some("undefined"),
            Some(Value::Null) => Some("null"),
            Some(_) => None,
        },
        target_name: entry.get("pattern").and_then(|pattern| pattern.get("targetName")).and_then(Value::as_str).filter(|name| !name.is_empty()).map(str::to_string),
        scope: scope.and_then(Value::as_str).map(str::to_string),
    })
}

/// The part of a node that custom edges match on.
#[derive(Clone)]
pub struct Candidate {
    pub id: Arc<str>,
    pub kind: Cow<'static, str>,
    pub name: String,
    pub file_path: Arc<str>,
}

impl From<&Node> for Candidate {
    fn from(node: &Node) -> Self {
        Self { id: node.id.clone(), kind: node.kind.clone(), name: node.name.to_string(), file_path: node.file_path.clone() }
    }
}

/// The custom edges of a graph, which are generated while they are stored or compared so that no list of them exists.
#[derive(Default)]
pub struct Generator {
    definitions: Vec<CustomEdge>,
    candidates: Vec<Candidate>,
    imports: Vec<(Arc<str>, Arc<str>)>,
}

/// What takes a generated edge: its source, its target, and its type.
pub type Sink<'sink, 'a> = dyn FnMut(&'a Arc<str>, &'a Arc<str>, &'a str) -> Result<()> + 'sink;

impl Generator {
    /// Keep the part of a scan that the definitions read.
    pub fn new(definitions: Vec<CustomEdge>, nodes: &[Node], edges: &[Edge]) -> Self {
        let is_used = |node: &&Node| definitions.iter().any(|definition| node.kind == *definition.source_type || node.kind == *definition.target_type);
        let candidates = nodes.iter().filter(is_used).map(Candidate::from).collect();
        let imports = edges.iter().filter(|edge| edge.kind == "imports").map(|edge| (edge.source.clone(), edge.target.clone())).collect();
        Self::of_candidates(definitions, candidates, imports)
    }

    /// `imports` holds the `(source, target)` ids of import edges in row order.
    pub fn of_candidates(definitions: Vec<CustomEdge>, candidates: Vec<Candidate>, imports: Vec<(Arc<str>, Arc<str>)>) -> Self {
        Self { definitions, candidates, imports }
    }

    pub fn shares_scanner_type(&self) -> bool {
        self.definitions.iter().any(|rule| SCANNER_EDGE_TYPES.contains(&rule.kind.as_str()))
    }

    /// The ids of the nodes that an edge can have.
    pub fn ids(&self) -> impl Iterator<Item = &str> {
        self.candidates.iter().map(|node| &*node.id)
    }

    /// Give each edge to `sink`, in the order of the definitions.
    pub fn each<'a>(&'a self, sink: &mut Sink<'_, 'a>) -> Result<()> {
        each_edge(&self.candidates, &self.definitions, &self.imports, sink)
    }
}

fn each_edge<'a>(nodes: &'a [Candidate], definitions: &'a [CustomEdge], imports: &[(Arc<str>, Arc<str>)], sink: &mut Sink<'_, 'a>) -> Result<()> {
    let mut imported: FxHashMap<&str, Vec<&str>> = FxHashMap::default();
    for (source, target) in imports {
        let source = source.strip_prefix("file:").unwrap_or(source);
        let target = target.strip_prefix("file:").unwrap_or(target);
        let targets = imported.entry(source).or_default();
        if !targets.contains(&target) {
            targets.push(target);
        }
    }
    for definition in definitions {
        let mut name_pattern: Option<Regex> = None;
        let targets: Vec<&Candidate> = nodes.iter().filter(|node| *node.kind == *definition.target_type).collect();
        let mut by_file: FxHashMap<&str, Vec<&Candidate>> = FxHashMap::default();
        for target in &targets {
            by_file.entry(&target.file_path).or_default().push(target);
        }
        let in_file = |path: &str| by_file.get(path).map(Vec::as_slice).unwrap_or_default();
        for source in nodes.iter().filter(|node| *node.kind == *definition.source_type) {
            let candidates: Vec<&Candidate> = match definition.scope.as_deref().unwrap_or("same-file") {
                "same-file" => in_file(&source.file_path).to_vec(),
                "imported" => {
                    let mut candidates = in_file(&source.file_path).to_vec();
                    for path in imported.get(&*source.file_path).into_iter().flatten() {
                        candidates.extend(in_file(path));
                    }
                    candidates
                }
                _ => targets.clone(),
            };
            if !candidates.is_empty() && name_pattern.is_none() {
                if let Some(missing) = definition.missing_pattern {
                    return fail(format!("{missing} is not an object (evaluating 'def.pattern.targetName')"));
                }
                name_pattern = definition.target_name.as_deref().map(name_regex).transpose()?;
            }
            for target in candidates {
                if name_pattern.as_ref().is_some_and(|pattern| !pattern.is_match(&target.name)) {
                    continue;
                }
                sink(&source.id, &target.id, &definition.kind)?;
            }
        }
    }
    Ok(())
}

fn name_regex(pattern: &str) -> Result<Regex> {
    let source = format!("^{}$", pattern.replace('*', ".*").replace('?', "."));
    try_js_regex(&source).or_else(|_| fail(format!("Invalid regular expression: /{source}/: the pattern is not valid")))
}

/// Types of the definitions that no scanner pass produces, in first-seen order.
pub fn configured_types(definitions: &[CustomEdge]) -> Vec<String> {
    let mut types: Vec<String> = Vec::new();
    for definition in definitions {
        if !SCANNER_EDGE_TYPES.contains(&definition.kind.as_str()) && !types.contains(&definition.kind) {
            types.push(definition.kind.clone());
        }
    }
    types
}

/// Read the stored nodes whose types the definitions use.
pub fn stored_candidates(db: &Connection, definitions: &[CustomEdge]) -> Result<Vec<Candidate>> {
    let mut types: Vec<&str> = Vec::new();
    for kind in definitions.iter().flat_map(|definition| [definition.source_type.as_str(), definition.target_type.as_str()]) {
        if !types.contains(&kind) {
            types.push(kind);
        }
    }
    if types.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!("SELECT id, type, name, file_path FROM nodes WHERE type IN ({})", db::placeholders(types.len()));
    db::rows(db, &sql, params_from_iter(types), |row| {
        Ok(Candidate {
            id: db::required(row, 0)?.into(),
            kind: Cow::Owned(db::required(row, 1)?),
            name: db::required(row, 2)?,
            file_path: db::required(row, 3)?.into(),
        })
    })
}
