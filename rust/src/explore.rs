//! High-signal graph query (`explore.ts`).

use crate::cli::Flags;
use crate::model::{IMPACT_TRAVERSAL_EDGE_TYPES, Output, Result, TYPE_EDGE_TYPES};
use crate::refresh::Report;
use crate::resolve::relative;
use crate::{db, files, js, meta, search};
use rusqlite::{Connection, params_from_iter};
use serde_json::{Map, Value, json};

const DEFAULT_LIMIT: f64 = 20.0;

/// Most relationships that one match shows in each direction.
const FANOUT: usize = 50;

const MAX_SNIPPET_LINES: i64 = 10;

/// Larger files give no snippet, which keeps bundles out of memory.
const MAX_SNIPPET_FILE_BYTES: u64 = 10 * 1024 * 1024;

/// Run the `explore` command.
pub fn run(db: &Connection, checked: &Report, query: &str, include_source: bool, flags: &Flags) -> Result<Output> {
    let root = meta::project_root(db)?.filter(|root| !root.is_empty());
    let root = root.as_deref();
    let limit = flags.limit.unwrap_or(DEFAULT_LIMIT);
    let mut matches = search::nodes(db, query, flags.kind.as_deref())?;
    let truncated = matches.len() as f64 > limit;
    matches.truncate(slice_end(matches.len(), limit));

    let (mut relationships, mut snippets) = (Vec::new(), Vec::new());
    for hit in &matches {
        // The depth only switches relationships off.
        if !flags.depth.is_some_and(|depth| depth < 1.0) {
            push_relationships(db, &hit.id, &mut relationships)?;
        }
        if include_source {
            snippets.extend(Snippet::read(db, &hit.id, &hit.file_path, root)?);
        }
    }
    let freshness = Freshness::new(checked, root, meta::checked_at(db)?);

    if flags.json {
        let matches: Vec<Value> = matches
            .into_iter()
            .map(|hit| {
                let mut object = Map::new();
                object.insert("id".into(), hit.id.into());
                object.insert("type".into(), hit.kind.into());
                object.insert("name".into(), hit.name.into());
                object.insert("filePath".into(), relative(&hit.file_path, root).into());
                object.extend(hit.summary.map(|summary| ("summary".into(), summary.into())));
                object.extend(hit.documentation.map(|documentation| ("documentation".into(), documentation)));
                object.into()
            })
            .collect();
        let payload = json!({
            "query": query,
            "matches": matches,
            "relationships": relationships.into_iter().map(Relationship::into_json).collect::<Vec<_>>(),
            "sourceSnippets": snippets.into_iter().map(Snippet::into_json).collect::<Vec<_>>(),
            "freshness": freshness.into_json(),
            "truncated": truncated,
        });
        return Ok(Output::success(js::stringify(&payload)));
    }

    let mut lines = vec![format!("Explore: {query}"), String::new()];
    if matches.is_empty() {
        lines.push("(no matches)".into());
    } else {
        lines.push(format!("Matches ({}{}):", matches.len(), if truncated { ", truncated" } else { "" }));
        for hit in &matches {
            lines.push(format!("  {}:{}  {}", hit.kind, hit.name, relative(&hit.file_path, root)));
            lines.extend(hit.summary.as_ref().filter(|summary| !summary.is_empty()).map(|summary| format!("    {summary}")));
        }
        if !relationships.is_empty() {
            lines.extend([String::new(), format!("Relationships ({}):", relationships.len())]);
            lines.extend(relationships.iter().map(|edge| format!("  {} → {}  {}", edge.edge_type, edge.name, edge.file_path)));
        }
        push_snippets(&mut lines, &snippets);
    }
    freshness.push_lines(&mut lines);
    Ok(Output::success(lines.join("\n")))
}

/// End index of JavaScript's `slice(0, end)` for `len` items: fractions round toward zero and negative ends count from the back.
fn slice_end(len: usize, end: f64) -> usize {
    // The cast maps NaN to 0 and saturates.
    if end < 0.0 { len.saturating_sub(-end as usize) } else { len.min(end as usize) }
}

/// An edge between a match and the node at its other end.
struct Relationship {
    source: String,
    target: String,
    edge_type: String,
    is_forward: bool,
    name: String,
    file_path: String,
    kind: String,
}

impl Relationship {
    fn into_json(self) -> Value {
        json!({
            "sourceId": self.source,
            "targetId": self.target,
            "edgeType": self.edge_type,
            "direction": if self.is_forward { "forward" } else { "backward" },
            "targetName": self.name,
            "targetFilePath": self.file_path,
            "targetType": self.kind,
        })
    }
}

/// Add the first edges out of a node, and then the first edges into it.
fn push_relationships(db: &Connection, id: &str, relationships: &mut Vec<Relationship>) -> Result<()> {
    for (own, other) in [("source", "target"), ("target", "source")] {
        let sql = format!(
            "SELECT e.source, e.target, e.type, n.name, n.file_path, n.type
       FROM edges e
       JOIN nodes n ON n.id = e.{other}
       WHERE e.{own} = ?
         AND e.type IN ({})
       ORDER BY e.type, n.name
       LIMIT {FANOUT}",
            db::placeholders(IMPACT_TRAVERSAL_EDGE_TYPES.len() + TYPE_EDGE_TYPES.len())
        );
        let params = [id].into_iter().chain(IMPACT_TRAVERSAL_EDGE_TYPES).chain(TYPE_EDGE_TYPES);
        relationships.extend(db::rows(db, &sql, params_from_iter(params), |row| {
            Ok(Relationship {
                source: db::required(row, 0)?,
                target: db::required(row, 1)?,
                edge_type: db::required(row, 2)?,
                is_forward: own == "source",
                name: db::required(row, 3)?,
                file_path: db::required(row, 4)?,
                kind: db::required(row, 5)?,
            })
        })?);
    }
    Ok(())
}

/// The first lines of a node's source.
pub struct Snippet {
    node_id: String,
    file_path: String,
    line_start: i64,
    line_end: i64,
    content: String,
    truncated: bool,
}

impl Snippet {
    /// Read the source of a node, or `None` when its file is missing, unreadable, or too large.
    pub fn read(db: &Connection, id: &str, file_path: &str, root: Option<&str>) -> Result<Option<Self>> {
        let path = match root {
            Some(root) if !file_path.starts_with(root) => format!("{root}/{}", file_path.strip_prefix("./").unwrap_or(file_path)),
            _ => file_path.to_string(),
        };
        if !std::fs::metadata(&path).is_ok_and(|metadata| metadata.len() <= MAX_SNIPPET_FILE_BYTES) {
            return Ok(None);
        }
        let Ok(bytes) = crate::files::read(&path) else { return Ok(None) };
        let source = String::from_utf8_lossy(&bytes);
        let range = db::first(db, "SELECT line_start, line_end FROM nodes WHERE id = ?", [id], |row| Ok((row.get(0)?, row.get(1)?)))?;
        let (line_start, line_end): (Option<i64>, Option<i64>) = range.unwrap_or_default();
        let start = line_start.unwrap_or(1);
        let length = line_end.unwrap_or(start + MAX_SNIPPET_LINES - 1) - start + 1;
        // A stored range can be reversed or lie behind the end of a file that has shrunk.
        let skipped = (start - 1).max(0);
        let total = source.split('\n').count();
        let end = (skipped + length.min(MAX_SNIPPET_LINES)).min(total as i64);
        let shown = slice_end(total, end as f64).saturating_sub(skipped as usize);
        let lines: Vec<&str> = source.split('\n').skip(skipped as usize).take(shown).collect();
        Ok(Some(Self {
            node_id: id.to_string(),
            file_path: relative(&path, root),
            line_start: skipped + 1,
            line_end: end,
            content: if files::is_env_file(&path) { files::ENV_TEXT.into() } else { lines.join("\n") },
            truncated: end - skipped < length,
        }))
    }

    /// The JSON form of a snippet.
    pub fn into_json(self) -> Value {
        json!({
            "nodeId": self.node_id,
            "filePath": self.file_path,
            "lineStart": self.line_start,
            "lineEnd": self.line_end,
            "content": self.content,
            "truncated": self.truncated,
        })
    }
}

/// Add the text section of the snippets, if there are any.
pub fn push_snippets(lines: &mut Vec<String>, snippets: &[Snippet]) {
    if snippets.is_empty() {
        return;
    }
    lines.extend([String::new(), "Source snippets:".into()]);
    for snippet in snippets {
        lines.push(format!("  {}:{}-{}", snippet.file_path, snippet.line_start, snippet.line_end));
        lines.extend(snippet.content.split('\n').map(|line| format!("    {line}")));
    }
}

/// Files that changed since the scan, as sorted display paths.
pub struct Freshness {
    stale: Vec<String>,
    missing: Vec<String>,
    checked_at: Value,
}

impl Freshness {
    /// The result of the check, as display paths.
    pub fn new(checked: &Report, root: Option<&str>, checked_at: Value) -> Self {
        let sorted = |files: &[String]| {
            let mut paths: Vec<String> = files.iter().map(|path| relative(path, root)).collect();
            paths.sort_by(|a, b| js::utf16_compare(a, b));
            paths
        };
        Self { stale: sorted(&checked.stale), missing: sorted(&checked.missing), checked_at }
    }

    /// The `freshness` block of JSON output.
    pub fn into_json(self) -> Value {
        json!({ "stale": self.stale, "missing": self.missing, "checkedAt": self.checked_at })
    }

    /// Add the text section of the stale files, if there are any.
    pub fn push_lines(&self, lines: &mut Vec<String>) {
        if !self.stale.is_empty() {
            lines.extend([String::new(), "Stale files (re-scan recommended):".into()]);
            lines.extend(self.stale.iter().map(|path| format!("  {path}")));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slice_ends_follow_javascript() {
        for (end, expected) in
            [(2.0, 2), (2.9, 2), (9.0, 5), (f64::INFINITY, 5), (f64::NAN, 0), (0.0, 0), (-0.5, 5), (-2.0, 3), (-9.0, 0), (f64::NEG_INFINITY, 0)]
        {
            assert_eq!(slice_end(5, end), expected, "{end}");
        }
    }
}
