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
pub struct CustomEdge {
    pub kind: String,
    pub source_type: String,
    pub target_type: String,
    pub target_name: Option<String>,
    /// How JavaScript shows a `pattern` that is not there; using the edge then fails.
    missing_pattern: Option<&'static str>,
    pub scope: Option<String>,
}

/// Validated project configuration.
#[derive(Default)]
pub struct Config {
    pub custom_edges: Vec<CustomEdge>,
    /// Contract ids that are never reported as dead routes.
    pub allowed_contracts: Vec<String>,
}

/// Load the configuration; `None` when the file is absent.
pub fn load(project_dir: &str, config_path: Option<&str>) -> Result<Option<Config>> {
    let path = config_path.map_or_else(|| js::join(project_dir, "build-graph.config.json"), str::to_string);
    if !files::exists(&path) {
        return Ok(None);
    }
    // The errors and warnings of a configuration quote its text.
    if files::is_env_file(&path) {
        return fail(format!("Config file {path} cannot be a .env file"));
    }
    let Ok(bytes) = std::fs::read(&path) else { return Ok(None) };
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
        scope: text("scope").map(str::to_string),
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
        Self { id: node.id.clone(), kind: node.kind.clone(), name: node.name.clone(), file_path: node.file_path.clone() }
    }
}

/// Build the custom edges that the definitions generate for the given nodes.
///
/// `imports` holds the `(source, target)` ids of import edges in row order.
pub fn apply(nodes: &[Candidate], definitions: &[CustomEdge], imports: &[(Arc<str>, Arc<str>)]) -> Result<Vec<Edge>> {
    let mut imported: FxHashMap<&str, Vec<&str>> = FxHashMap::default();
    for (source, target) in imports {
        let source = source.strip_prefix("file:").unwrap_or(source);
        let target = target.strip_prefix("file:").unwrap_or(target);
        let targets = imported.entry(source).or_default();
        if !targets.contains(&target) {
            targets.push(target);
        }
    }
    let mut edges = Vec::new();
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
                edges.push(Edge {
                    source: source.id.clone(),
                    target: target.id.clone(),
                    kind: Cow::Owned(definition.kind.clone()),
                    metadata: None,
                });
            }
        }
    }
    Ok(edges)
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
