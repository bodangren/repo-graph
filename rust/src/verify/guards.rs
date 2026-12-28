//! Guard rules: files that must change together and edges that a change must not have.

use crate::db;
use crate::files;
use crate::js;
use crate::model::{IMPACT_TRAVERSAL_EDGE_TYPES, Result};
use rusqlite::{Connection, params_from_iter};
use rustc_hash::FxHashSet;
use serde_json::Value;

/// Default file name of the guard rules, placed beside the graph database.
const GUARDS_FILE: &str = "verify-guards.json";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    CoChange,
    Boundary,
}

/// One guard rule with its file patterns.
pub struct Rule {
    id: String,
    kind: Kind,
    when: Vec<Glob>,
    targets: Vec<Glob>,
}

/// Outcome of one rule.
pub struct Guard {
    pub id: String,
    pub kind: &'static str,
    pub pass: bool,
    pub detail: &'static str,
}

/// Path of the default guard file for a database path, as `path.join` spells it.
pub fn default_path(db_path: &str) -> String {
    let directory = js::dirname(db_path);
    let mut parts: Vec<&str> = Vec::new();
    for part in directory.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|last| *last != "..") => {
                parts.pop();
            }
            ".." if directory.starts_with('/') => {}
            _ => parts.push(part),
        }
    }
    parts.push(GUARDS_FILE);
    format!("{}{}", if directory.starts_with('/') { "/" } else { "" }, parts.join("/"))
}

/// Read the rules of a guard file; `Err` holds the message to print. A missing file is an
/// error only when it is required.
pub fn load(path: &str, is_required: bool) -> Result<Vec<Rule>, String> {
    if !files::exists(path) {
        return if is_required { Err(format!("Guard file not found: {path}.")) } else { Ok(Vec::new()) };
    }
    let parsed: Option<Value> = std::fs::read(path).ok().and_then(|bytes| js::parse_json(&String::from_utf8_lossy(&bytes)).ok());
    let Some(parsed) = parsed else { return Err(format!("Guard file is not valid JSON: {path}.")) };
    let Some(list) = parsed.get("rules").and_then(Value::as_array) else {
        return Err(format!("Guard file needs a rules array: {path}."));
    };
    list.iter().map(parse_rule).collect()
}

fn parse_rule(entry: &Value) -> Result<Rule, String> {
    let id = entry.get("id").and_then(Value::as_str).filter(|id| !id.is_empty());
    let (Some(id), Some(when)) = (id, patterns(entry.get("when"))) else {
        return Err("Each guard rule needs a text id and a when pattern.".into());
    };
    let (kind, key) = match entry.get("kind").and_then(Value::as_str) {
        Some("co-change") => (Kind::CoChange, "require"),
        Some("boundary") => (Kind::Boundary, "deny"),
        _ => return Err(format!("Guard rule {id} has an unknown kind.")),
    };
    let Some(targets) = patterns(entry.get(key)) else { return Err(format!("Guard rule {id} needs a {key} pattern.")) };
    Ok(Rule { id: id.to_string(), kind, when, targets })
}

/// One pattern or a non-empty list of patterns.
fn patterns(value: Option<&Value>) -> Option<Vec<Glob>> {
    match value? {
        Value::String(pattern) => Some(vec![Glob::new(pattern)]),
        Value::Array(items) if !items.is_empty() => items.iter().map(|item| item.as_str().map(Glob::new)).collect(),
        _ => None,
    }
}

/// One step of a file pattern. JavaScript matches UTF-16 code units.
#[derive(Clone, Copy)]
enum Step {
    /// `**`: any characters except line terminators.
    Any,
    /// `*`: any characters except a slash.
    Segment,
    /// `?`: one character except a slash.
    One,
    Unit(u16),
}

const SLASH: u16 = b'/' as u16;

impl Step {
    fn accepts(self, unit: u16) -> bool {
        match self {
            Step::Any => !matches!(unit, 0x0a | 0x0d | 0x2028 | 0x2029),
            Step::Segment | Step::One => unit != SLASH,
            Step::Unit(expected) => unit == expected,
        }
    }
}

/// A file pattern of a guard rule.
struct Glob(Vec<Step>);

impl Glob {
    fn new(pattern: &str) -> Self {
        let mut steps = Vec::new();
        let mut units = pattern.strip_prefix("./").unwrap_or(pattern).encode_utf16().peekable();
        while let Some(unit) = units.next() {
            steps.push(match char::from_u32(unit.into()) {
                Some('*') if units.next_if_eq(&u16::from(b'*')).is_some() => Step::Any,
                Some('*') => Step::Segment,
                Some('?') => Step::One,
                _ => Step::Unit(unit),
            });
        }
        Self(steps)
    }

    /// Match a whole path, or with `is_suffix` the part after any directory boundary.
    fn matches(&self, path: &str, is_suffix: bool) -> bool {
        let units: Vec<u16> = path.encode_utf16().collect();
        // `active[n]` tells that the first `n` steps can match the text so far.
        let mut active = vec![false; self.0.len() + 1];
        for index in 0..=units.len() {
            active[0] |= index == 0 || (is_suffix && units[index - 1] == SLASH);
            for (at, step) in self.0.iter().enumerate() {
                active[at + 1] |= active[at] && matches!(step, Step::Any | Step::Segment);
            }
            let Some(unit) = units.get(index) else { break };
            let mut next = vec![false; active.len()];
            for (at, step) in self.0.iter().enumerate().filter(|(at, step)| active[*at] && step.accepts(*unit)) {
                next[at + usize::from(matches!(step, Step::One | Step::Unit(_)))] = true;
            }
            active = next;
        }
        active[self.0.len()]
    }
}

/// Whether a file matches a pattern: relative to the root inside the project, at any directory
/// boundary outside it.
fn matches_file(globs: &[Glob], path: &str, root: Option<&str>) -> bool {
    match root.map(|root| js::relative(root, path)) {
        Some(inside) if !inside.starts_with("..") => globs.iter().any(|glob| glob.matches(&inside, false)),
        _ => globs.iter().any(|glob| glob.matches(path, true)),
    }
}

/// Evaluate every rule against the changed files.
pub fn evaluate(db: &Connection, rules: Vec<Rule>, changed: &[String], root: Option<&str>) -> Result<Vec<Guard>> {
    let evaluate_rule = |rule: Rule| {
        let when: Vec<&String> = changed.iter().filter(|file| matches_file(&rule.when, file, root)).collect();
        let targets: FxHashSet<&str> =
            changed.iter().filter(|file| matches_file(&rule.targets, file, root)).map(String::as_str).collect();
        let is_triggered = !when.is_empty();
        let (kind, pass, detail) = match rule.kind {
            Kind::CoChange if is_triggered && targets.is_empty() => ("co-change", false, "A required file did not change."),
            Kind::CoChange => ("co-change", true, "A required file changed or no file matched."),
            Kind::Boundary if is_triggered && !targets.is_empty() && has_edge(db, &when, &targets)? => {
                ("boundary", false, "A changed file has a denied edge.")
            }
            Kind::Boundary => ("boundary", true, "No denied edge exists."),
        };
        Ok(Guard { id: rule.id, kind, pass, detail })
    };
    rules.into_iter().map(evaluate_rule).collect()
}

/// Whether a traversal edge leads from one of the files to a target file.
fn has_edge(db: &Connection, from: &[&String], to: &FxHashSet<&str>) -> Result<bool> {
    for chunk in from.chunks(500) {
        let sql = format!(
            "SELECT DISTINCT nt.file_path AS filePath
         FROM edges e
         JOIN nodes ns ON ns.id = e.source
         JOIN nodes nt ON nt.id = e.target
         WHERE ns.file_path IN ({})
           AND nt.file_path <> ns.file_path
           AND e.type IN ({})",
            db::placeholders(chunk.len()),
            db::placeholders(IMPACT_TRAVERSAL_EDGE_TYPES.len())
        );
        let params = chunk.iter().map(|file| file.as_str()).chain(IMPACT_TRAVERSAL_EDGE_TYPES);
        if db::rows(db, &sql, params_from_iter(params), |row| db::required(row, 0))?.iter().any(|file| to.contains(file.as_str())) {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn globs_match_like_the_regular_expressions() {
        let is_match = |pattern: &str, path: &str| Glob::new(pattern).matches(path, false);
        assert!(is_match("src/**", "src/a/b.ts") && is_match("./src/*.ts", "src/a.ts") && is_match("src/?.ts", "src/a.ts"));
        assert!(!is_match("src/*.ts", "src/a/b.ts") && !is_match("src/a.ts", "src/axts") && !is_match("a.ts", "src/a.ts"));
        assert!(is_match("**/*.ts", "a/b.ts") && !is_match("**/*.ts", "b.ts"));
        // One `?` is one UTF-16 code unit.
        assert!(is_match("??.ts", "😀.ts") && !is_match("?.ts", "😀.ts"));
        let is_suffix = |pattern: &str, path: &str| Glob::new(pattern).matches(path, true);
        assert!(is_suffix("src/a.ts", "/x/src/a.ts") && is_suffix("a.ts", "a.ts") && !is_suffix("a.ts", "/x/ba.ts"));
        assert!(is_suffix("", "/x/") && !is_suffix("", "/x"));
    }

    #[test]
    fn default_path_joins_like_node() {
        assert_eq!(default_path("graph.db"), "verify-guards.json");
        assert_eq!(default_path("./a//b/../g.db"), "a/verify-guards.json");
        assert_eq!(default_path("../../g.db"), "../../verify-guards.json");
        assert_eq!(default_path("/../a/g.db"), "/a/verify-guards.json");
        assert_eq!(default_path("/g.db"), "/verify-guards.json");
    }
}
