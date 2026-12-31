//! HTTP and environment-variable contracts (`contracts.ts`).

use crate::js;
use crate::model::{Edge, Node};
use crate::nextconfig;
use crate::tree;
use oxc_ast::ast::*;
use regex::Regex;
use rustc_hash::FxHashMap;
use serde_json::Value;
use std::borrow::Cow;
use std::sync::{Arc, LazyLock};

/// Meta key holding the per-file unresolved fetch-target counts.
pub const UNRESOLVED_META_KEY: &str = "contract_unresolved";
/// Meta key marking a graph as fully scanned with contract tracking.
pub const LAYER_META_KEY: &str = "contract_layer_initialized";

static SUBSTITUTION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\$\{[^}]*\}").unwrap());
static BRACKET: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[(?:\.\.\.)?[^\]]+\]").unwrap());
static COLON: LazyLock<Regex> = LazyLock::new(|| Regex::new(r":[^/{}]+").unwrap());

/// Normalize a route or fetch path: every dynamic segment becomes `{}`.
pub fn normalize_path(path: &str) -> String {
    let path = SUBSTITUTION.replace_all(path, "{}");
    let path = BRACKET.replace_all(&path, "{}");
    COLON.replace_all(&path, "{}").into_owned()
}

/// Canonical `http:<METHOD> <path>` contract id.
pub fn http_id(method: &str, path: &str) -> String {
    format!("http:{} {}", method.to_uppercase(), normalize_path(path))
}

/// True for a name that can be an environment variable contract.
pub fn is_env_name(name: &str) -> bool {
    !name.starts_with(|ch: char| ch.is_ascii_digit()) && !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// Add a contract node and one `provides` or `consumes` edge.
pub fn add_contract(nodes: &mut Vec<Node>, edges: &mut Vec<Edge>, source: &Arc<str>, contract: &str, kind: &'static str, file: &str, line: u32) {
    let id: Arc<str> = contract.into();
    nodes.push(Node { id: id.clone(), kind: Cow::Borrowed("contract"), name: contract.to_string().into(), ..Node::default() });
    let metadata = format!("{{\"file\":{},\"line\":{line}}}", js::json_string(file));
    edges.push(Edge { source: source.clone(), target: id, kind: Cow::Borrowed(kind), metadata: Some(metadata.into()) });
}

/// Reduce a URL literal to a path without query, fragment, scheme, or authority.
fn path_from_literal(raw: &str) -> Option<String> {
    let trimmed = js::trim(raw);
    let text = &trimmed[..trimmed.find(['?', '#']).unwrap_or(trimmed.len())];
    let scheme = text.get(..8).unwrap_or(text).to_ascii_lowercase();
    if scheme.starts_with("http://") || scheme.starts_with("https://") {
        return url::Url::parse(text).ok().map(|url| url.path().to_string()).filter(|path| !path.is_empty());
    }
    (!text.is_empty()).then(|| text.to_string())
}

fn cooked<'a>(element: &TemplateElement<'a>) -> &'a str {
    element.value.cooked.as_ref().unwrap_or(&element.value.raw).as_str()
}

/// Static method and path of a `fetch` call, or `None` when either is dynamic.
pub fn fetch_target(call: &CallExpression) -> Option<(String, String)> {
    let path = match call.arguments.first()? {
        Argument::StringLiteral(literal) => path_from_literal(&literal.value)?,
        Argument::TemplateLiteral(template) => {
            let mut path = cooked(template.quasis.first()?).to_string();
            if !template.expressions.is_empty() {
                if path.is_empty() {
                    return None;
                }
                for quasi in template.quasis.iter().skip(1) {
                    path.push_str("{}");
                    path.push_str(cooked(quasi));
                }
            }
            path_from_literal(&path)?
        }
        _ => return None,
    };
    Some((fetch_method(call)?, path))
}

/// Static text of a plain property name.
fn static_name<'a>(property: &ObjectProperty<'a>) -> Option<&'a str> {
    if property.computed {
        return None;
    }
    match &property.key {
        PropertyKey::StaticIdentifier(identifier) => Some(identifier.name.as_str()),
        PropertyKey::StringLiteral(literal) => Some(literal.value.as_str()),
        _ => None,
    }
}

/// HTTP method of a fetch call, or `None` when it is not static.
fn fetch_method(call: &CallExpression) -> Option<String> {
    let options = match call.arguments.get(1) {
        None => return Some("GET".into()),
        Some(Argument::ObjectExpression(options)) => options,
        Some(_) => return None,
    };
    let mut method = None;
    let mut ambiguous = false;
    for property in &options.properties {
        let ObjectPropertyKind::ObjectProperty(property) = property else { return None };
        if property.shorthand {
            ambiguous |= static_name(property) == Some("method");
            continue;
        }
        if property.kind != PropertyKind::Init {
            ambiguous |= static_name(property).is_none_or(|name| name == "method");
            continue;
        }
        if property.method {
            continue;
        }
        if static_name(property)? != "method" {
            continue;
        }
        if method.is_some() {
            ambiguous = true;
            continue;
        }
        match tree::string_value(&property.value).or_else(|| tree::plain_template_value(&property.value)) {
            Some(value) => method = Some(value.to_uppercase()),
            None => ambiguous = true,
        }
    }
    if ambiguous { None } else { Some(method.unwrap_or_else(|| "GET".into())) }
}

/// Collects the environment writes of plain project files.
struct EnvFiles {
    nodes: Vec<Node>,
    edges: Vec<Edge>,
}

fn read_text(path: &str) -> Option<String> {
    crate::files::read(path).ok().map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

static DOT_ENV: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*="));
static ENVIRONMENT: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^(\s*)environment:\s*$"));
static LIST_ENTRY: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^\s*-\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:=.*)?$"));
static MAP_ENTRY: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:"));

/// Compile a pattern with JavaScript's `\s` and `.` classes.
pub fn js_regex(pattern: &str) -> Regex {
    try_js_regex(pattern).expect("static pattern")
}

/// Compile a pattern from user input with JavaScript's `\s` and `.` classes.
pub fn try_js_regex(pattern: &str) -> Result<Regex, regex::Error> {
    let space = r"[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";
    Regex::new(&pattern.replace(r"\s", space).replace(".*", r"[^\n\r\x{2028}\x{2029}]*"))
}

impl EnvFiles {
    fn file(&mut self, path: &str, line_end: usize) -> Arc<str> {
        let id: Arc<str> = format!("file:{path}").into();
        self.nodes.push(Node {
            id: id.clone(),
            kind: Cow::Borrowed("file"),
            name: js::basename(path).to_string().into(),
            file_path: path.into(),
            line_start: Some(1),
            line_end: Some(line_end as u32),
            ..Node::default()
        });
        id
    }

    fn provide(&mut self, file: &Arc<str>, name: &str, path: &str, line: u32) {
        add_contract(&mut self.nodes, &mut self.edges, file, &format!("env:{name}"), "provides", path, line);
    }

    fn dot_env(&mut self, path: &str) {
        let Some(text) = read_text(path) else { return };
        let file = self.file(path, text.split('\n').count());
        for (index, line) in text.split('\n').enumerate() {
            if let Some(found) = DOT_ENV.captures(line) {
                self.provide(&file, &found[1], path, index as u32 + 1);
            }
        }
    }

    fn turbo(&mut self, path: &str) {
        let Some(text) = read_text(path) else { return };
        let Ok(parsed) = js::parse_json::<Value>(&text) else { return };
        if !parsed.is_object() && !parsed.is_array() {
            return;
        }
        let file = self.file(path, text.split('\n').count());
        let mut lists = vec![parsed.get("globalEnv"), parsed.get("env")];
        for tasks in [parsed.get("tasks"), parsed.get("pipeline")] {
            match tasks {
                Some(Value::Object(tasks)) => lists.extend(tasks.values().map(|task| task.get("env"))),
                Some(Value::Array(tasks)) => lists.extend(tasks.iter().map(|task| task.get("env"))),
                _ => {}
            }
        }
        let mut used: FxHashMap<&str, usize> = FxHashMap::default();
        for list in lists.into_iter().flatten().filter_map(Value::as_array) {
            for name in list.iter().filter_map(Value::as_str).filter(|name| is_env_name(name)) {
                let pattern = js_regex(&format!("(?:\\[|,)\\s*(\"{name}\")\\s*[,\\]]"));
                let mut lines = Vec::new();
                let mut from = 0;
                while let Some(found) = pattern.captures_at(&text, from).and_then(|found| found.get(1)) {
                    lines.push(text[..found.start()].matches('\n').count() as u32 + 1);
                    from = found.end();
                }
                let position = used.entry(name).or_default();
                let line = lines.get(*position).copied().unwrap_or(1);
                *position += 1;
                self.provide(&file, name, path, line);
            }
        }
    }

    fn compose(&mut self, path: &str) {
        let Some(text) = read_text(path) else { return };
        let file = self.file(path, text.split('\n').count());
        let mut environment: Option<usize> = None;
        for (index, line) in text.split('\n').enumerate() {
            if let Some(found) = ENVIRONMENT.captures(line) {
                environment = Some(js::utf16_len(&found[1]));
                continue;
            }
            let Some(outer) = environment else { continue };
            if js::trim(line).is_empty() {
                continue;
            }
            let indent = js::utf16_len(&line[..line.len() - line.trim_start_matches(js::is_js_space).len()]);
            if indent <= outer {
                environment = None;
                continue;
            }
            if let Some(found) = LIST_ENTRY.captures(line).or_else(|| MAP_ENTRY.captures(line)) {
                self.provide(&file, &found[1], path, index as u32 + 1);
            }
        }
    }

    fn next_config(&mut self, path: &str) {
        let Some(text) = read_text(path) else { return };
        let Some((keys, line_count)) = nextconfig::env_keys(&text, path) else { return };
        let file = self.file(path, line_count as usize);
        for (name, line) in keys {
            self.provide(&file, &name, path, line);
        }
    }
}

/// Extract environment-write contracts from the plain files of a project root.
pub fn env_file_contracts(root: &str) -> (Vec<Node>, Vec<Edge>) {
    let mut files = EnvFiles { nodes: Vec::new(), edges: Vec::new() };
    let path = |name: &str| js::join(root, name);
    files.dot_env(&path(".env"));
    files.dot_env(&path(".env.example"));
    files.dot_env(&path(".env.local"));
    files.turbo(&path("turbo.json"));
    files.compose(&path("docker-compose.yml"));
    files.compose(&path("docker-compose.yaml"));
    files.next_config(&path("next.config.js"));
    files.next_config(&path("next.config.mjs"));
    files.next_config(&path("next.config.ts"));
    (files.nodes, files.edges)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_dynamic_segments() {
        assert_eq!(normalize_path("/a/[id]/[...rest]/:slug/${x}"), "/a/{}/{}/{}/{}");
        assert_eq!(path_from_literal(" https://u:p@host/a/../b?q=1 ").as_deref(), Some("/b"));
        assert_eq!(path_from_literal("?q"), None);
    }

    #[test]
    fn reads_compose_and_dot_env_lines() {
        assert_eq!(&DOT_ENV.captures("  export KEY = 1").unwrap()[1], "KEY");
        assert_eq!(&LIST_ENTRY.captures("  - KEY=va lue").unwrap()[1], "KEY");
        assert!(LIST_ENTRY.captures("  - KEY extra").is_none());
    }
}
