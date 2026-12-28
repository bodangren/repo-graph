//! Raw SQL queries (`query.ts`).
//!
//! Bun returns every row as an object, so its rules for object keys decide which columns appear and in which order.

use crate::model::{Result, fail};
use crate::{js, table};
use rusqlite::fallible_iterator::FallibleIterator as _;
use rusqlite::types::ValueRef;
use rusqlite::{Batch, Connection};
use serde_json::Value;
use std::borrow::Cow;

/// Bun builds a row on another path when it has more columns than a JavaScriptCore object stores inline.
const INLINE_COLUMNS: usize = 62;

/// Bun decodes text of this many bytes or more with a decoder that repairs invalid UTF-8.
const LONG_TEXT: usize = 64;

/// Run the first statement of a SQL text and format its rows as a table or as a JSON array of objects.
pub fn run(db: &Connection, sql: &str, json: bool) -> Result<String> {
    if sql.is_empty() {
        return fail("Invalid SQL statement");
    }
    let Some(mut statement) = Batch::new(db, sql).next()? else { return fail("Statement has finalized") };
    let names: Vec<String> = statement.column_names().into_iter().map(str::to_string).collect();
    let columns = visible_columns(&names);
    let keys = if json { json_keys(&names, &columns) } else { Vec::new() };
    let mut table_rows = Vec::new();
    let mut json_rows = String::new();
    let mut is_empty = true;
    // Parameters stay unbound and read as NULL.
    let mut rows = statement.raw_query();
    while let Some(row) = rows.next()? {
        is_empty = false;
        if json {
            json_rows.push_str(if json_rows.is_empty() { "  {" } else { ",\n  {" });
            for (position, (key, column)) in keys.iter().enumerate() {
                json_rows.push_str(if position > 0 { ",\n    " } else { "\n    " });
                json_rows.push_str(key);
                push_json(&mut json_rows, row.get_ref(*column)?);
            }
            json_rows.push_str(if keys.is_empty() { "}" } else { "\n  }" });
        } else {
            table_rows.push(columns.iter().map(|column| Ok(cell(row.get_ref(*column)?))).collect::<Result<Vec<String>>>()?);
        }
    }
    if is_empty {
        return Ok(if json { "[]" } else { "(no results)" }.into());
    }
    if columns.is_empty() {
        return fail("undefined is not an object (evaluating 'Object.keys(result[0])')");
    }
    if json {
        return Ok(format!("[\n{json_rows}\n]"));
    }
    let headings: Vec<&str> = columns.iter().map(|column| names[*column].as_str()).collect();
    Ok(table::format(&headings, &table_rows))
}

/// Indexes of the columns that a Bun row object keeps, in the order of its keys.
///
/// Bun reads the names from last to first and stops at an empty name, so a repeated name keeps its last position.
/// It then restores the column order, except for a statement with many columns or an empty name whose object still
/// fits inline: those keys stay reversed.
fn visible_columns(names: &[String]) -> Vec<usize> {
    let mut seen = rustc_hash::FxHashSet::default();
    let mut columns: Vec<usize> = (0..names.len()).rev().take_while(|index| !names[*index].is_empty()).collect();
    let has_empty_name = columns.len() < names.len();
    columns.retain(|index| seen.insert(names[*index].as_str()));
    if (names.len() <= INLINE_COLUMNS && !has_empty_name) || columns.len() > INLINE_COLUMNS {
        columns.reverse();
    }
    columns
}

/// Serialized keys with their column index, in the property order of a plain object.
fn json_keys(names: &[String], columns: &[usize]) -> Vec<(String, usize)> {
    let entries = columns.iter().map(|column| (names[*column].clone(), Value::from(*column)));
    js::object_from_entries(entries)
        .into_iter()
        // An assignment to `__proto__` sets the prototype instead of a property.
        .filter(|(name, _)| name != "__proto__")
        .filter_map(|(name, column)| Some((format!("{}: ", js::json_string(&name)), column.as_u64()? as usize)))
        .collect()
}

/// Decode a text value like Bun: short invalid UTF-8 reads as empty text.
fn decode(bytes: &[u8]) -> Cow<'_, str> {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.into(),
        Err(_) if bytes.len() < LONG_TEXT => "".into(),
        Err(_) => String::from_utf8_lossy(bytes),
    }
}

/// `String(value)`; a blob is a `Uint8Array`, which joins its bytes with commas.
fn cell(value: ValueRef) -> String {
    match value {
        ValueRef::Null => "NULL".into(),
        ValueRef::Integer(number) => js::number_to_string(number as f64),
        ValueRef::Real(number) => js::number_to_string(number),
        ValueRef::Text(bytes) => decode(bytes).into_owned(),
        ValueRef::Blob(bytes) => bytes.iter().map(u8::to_string).collect::<Vec<_>>().join(","),
    }
}

/// Append a value as `JSON.stringify` writes it at the depth of a row property.
fn push_json(out: &mut String, value: ValueRef) {
    match value {
        ValueRef::Null => out.push_str("null"),
        ValueRef::Real(number) if !number.is_finite() => out.push_str("null"),
        ValueRef::Integer(_) | ValueRef::Real(_) => out.push_str(&cell(value)),
        ValueRef::Text(bytes) => js::push_json_string(out, &decode(bytes)),
        ValueRef::Blob([]) => out.push_str("{}"),
        ValueRef::Blob(bytes) => {
            for (index, byte) in bytes.iter().enumerate() {
                out.push_str(if index == 0 { "{" } else { "," });
                out.push_str(&format!("\n      \"{index}\": {byte}"));
            }
            out.push_str("\n    }");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn visible(names: &[&str]) -> String {
        let names: Vec<String> = names.iter().map(|name| name.to_string()).collect();
        visible_columns(&names).iter().map(usize::to_string).collect::<Vec<_>>().join(" ")
    }

    // Every expectation is an observation of Bun 1.3.14.
    #[test]
    fn row_keys_match_bun() {
        assert_eq!(visible(&["a", "b", "a", "c", "b", "d"]), "2 3 4 5");
        assert_eq!(visible(&["2", "1", "x"]), "0 1 2");
        assert_eq!(visible(&["x", "", "y"]), "2");
        assert_eq!(visible(&["", "p", "q"]), "2 1");
        assert_eq!(visible(&["x", ""]), "");
    }

    #[test]
    fn wide_rows_reverse_until_the_object_is_large() {
        let names = |count: usize| (0..count).map(|index| format!("c{index}")).collect::<Vec<_>>();
        let mut repeated = names(62);
        repeated.push("c0".into());
        assert_eq!(visible_columns(&names(62))[0], 0);
        assert_eq!(visible_columns(&repeated)[..2], [62, 61]);
        assert_eq!(visible_columns(&names(63))[0], 0);
    }

    #[test]
    fn values_match_javascript() {
        let db = Connection::open_in_memory().expect("an in-memory database opens");
        let sql = "SELECT 9007199254740993 AS big, 9e999 AS inf, x'0102' AS b, x'' AS e, CAST(x'41ff' AS TEXT) AS t, ? AS p; SELECT 2";
        let text = run(&db, sql, false).expect("the query runs");
        assert_eq!(text.lines().last(), Some("9007199254740992 | Infinity | 1,2 |   |   | NULL"));
        let json = run(&db, "SELECT 1 AS x, x'07' AS '3', 9e999 AS '1', 5 AS '__proto__'", true).expect("the query runs");
        assert_eq!(json, "[\n  {\n    \"1\": null,\n    \"3\": {\n      \"0\": 7\n    },\n    \"x\": 1\n  }\n]");
    }
}
