//! Keyword search (`search.ts`).

use crate::cli::Flags;
use crate::model::Result;
use crate::{db, js, table};
use rusqlite::{Connection, Row, params_from_iter};
use serde_json::{Map, Value};

const MAX_RESULTS: usize = 20;

/// A node that matches a search.
#[derive(Clone, Debug)]
pub struct Hit {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub file_path: String,
    pub summary: Option<String>,
    /// Parsed documentation; other versions than 1 are dropped.
    pub documentation: Option<Value>,
}

/// Run the `search` command.
pub fn run(db: &Connection, keyword: &str, flags: &Flags) -> Result<String> {
    let mut hits = nodes(db, keyword, flags.kind.as_deref())?;
    if let Some(limit) = flags.limit.filter(|limit| *limit > 0.0) {
        hits.truncate(limit as usize);
    }
    if flags.json {
        return Ok(js::stringify(&hits.into_iter().map(to_json).collect()));
    }
    if hits.is_empty() {
        return Ok("(no results)".into());
    }
    let rows: Vec<Vec<String>> =
        hits.into_iter().map(|hit| vec![hit.kind, hit.name, hit.file_path, hit.summary.unwrap_or_else(|| "NULL".into())]).collect();
    Ok(table::format(&["type", "name", "file_path", "summary"], &rows))
}

/// Up to 20 nodes that match a keyword, optionally of one node type.
///
/// The full-text index answers first, with exact names, then file paths, then summaries ahead of its own ranking.
/// A substring search answers when the index is missing, fails, or finds nothing.
pub fn nodes(db: &Connection, keyword: &str, kind: Option<&str>) -> Result<Vec<Hit>> {
    let kind = kind.filter(|kind| !kind.is_empty());
    match full_text(db, keyword, kind) {
        Ok(hits) if !hits.is_empty() => Ok(hits),
        _ => substring(db, keyword, kind),
    }
}

fn to_json(hit: Hit) -> Value {
    let mut object = Map::new();
    object.insert("id".into(), hit.id.into());
    object.insert("type".into(), hit.kind.into());
    object.insert("name".into(), hit.name.into());
    object.insert("filePath".into(), hit.file_path.into());
    object.extend(hit.summary.map(|summary| ("summary".into(), summary.into())));
    object.extend(hit.documentation.map(|documentation| ("documentation".into(), documentation)));
    Value::Object(object)
}

fn hit(row: &Row) -> rusqlite::Result<Hit> {
    Ok(Hit {
        id: db::required(row, 0)?,
        kind: db::required(row, 1)?,
        name: db::required(row, 2)?,
        file_path: db::required(row, 3)?,
        summary: db::text(row, 4)?,
        documentation: db::text(row, 5)?.as_deref().and_then(parse_documentation),
    })
}

/// Parse stored documentation; malformed text and other versions than 1 give `None`.
pub fn parse_documentation(raw: &str) -> Option<Value> {
    js::parse_json(raw).ok().filter(|value: &Value| value["version"].as_f64() == Some(1.0))
}

/// A quoted phrase whose last token matches as a prefix.
fn match_expression(keyword: &str) -> String {
    let escaped = keyword.replace('"', "\"\"");
    match js::trim(&escaped) {
        "" => "\"\"".into(),
        phrase => format!("\"{phrase}\"*"),
    }
}

fn full_text(db: &Connection, keyword: &str, kind: Option<&str>) -> Result<Vec<Hit>> {
    let filter = if kind.is_some() { "AND n.type = ?" } else { "" };
    let sql = format!(
        "SELECT n.id, n.type, n.name, n.file_path, n.summary, n.documentation, f.rank
    FROM nodes n
    JOIN nodes_fts f ON n.rowid = f.rowid
    WHERE nodes_fts MATCH ? {filter} ORDER BY f.rank LIMIT 50"
    );
    let expression = match_expression(keyword);
    let mut hits = db::rows(db, &sql, params_from_iter([expression.as_str()].into_iter().chain(kind)), hit)?;
    let lowered = keyword.to_lowercase();
    hits.sort_by_cached_key(|hit| {
        if hit.name.to_lowercase() == lowered {
            0
        } else if hit.file_path.to_lowercase().contains(&lowered) {
            1
        } else if hit.summary.as_deref().unwrap_or_default().to_lowercase().contains(&lowered) {
            2
        } else {
            3
        }
    });
    hits.truncate(MAX_RESULTS);
    Ok(hits)
}

fn substring(db: &Connection, keyword: &str, kind: Option<&str>) -> Result<Vec<Hit>> {
    let filter = if kind.is_some() { "AND type = ?" } else { "" };
    let sql = format!(
        "SELECT id, type, name, file_path, summary, documentation
    FROM nodes
    WHERE (LOWER(name) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(tags) LIKE ? OR LOWER(documentation) LIKE ?) {filter}
    ORDER BY type, name LIMIT {MAX_RESULTS}"
    );
    let like = format!("%{}%", keyword.to_lowercase());
    db::rows(db, &sql, params_from_iter([like.as_str(); 4].into_iter().chain(kind)), hit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keywords_become_phrase_prefixes() {
        assert_eq!(match_expression(" say \"hi\" "), "\"say \"\"hi\"\"\"*");
        assert_eq!(match_expression(" \u{feff}"), "\"\"");
    }

    #[test]
    fn only_version_one_documentation_is_kept() {
        assert!(parse_documentation("{\"version\":1.0}").is_some());
        for raw in ["", "null", "[1]", "{\"version\":2}", "{\"version\":\"1\"}", "{"] {
            assert!(parse_documentation(raw).is_none(), "{raw}");
        }
    }
}
