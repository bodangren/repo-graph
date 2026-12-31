//! SQLite access shared by the commands.

use crate::files;
use crate::js;
use crate::model::{Error, Result, fail};
use rusqlite::fallible_iterator::FallibleIterator;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags, Params, Row};

/// How long a connection waits for a lock of the database.
const BUSY_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(5000);

/// Open a graph database for reading and writing, creating it when it is missing.
pub fn open(path: &str) -> Result<Connection> {
    open_with(path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE)
}

/// Open an existing graph database without write access.
pub fn open_readonly(path: &str) -> Result<Connection> {
    open_with(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

fn open_with(path: &str, flags: OpenFlags) -> Result<Connection> {
    // Bun's `Database` trims the file name, so the command and the SQLite file can differ.
    let path = js::trim(path);
    if matches!(path, "" | ":memory:") && flags.contains(OpenFlags::SQLITE_OPEN_READ_ONLY) {
        return fail("Cannot open an anonymous database in read-only mode.");
    }
    // Bun never reads the name as a URI, which the bundled SQLite would do.
    let path = &if path.starts_with("file:") { format!("./{path}") } else { path.to_string() };
    // SQLite waits without limit for a pipe at the database, or at a file beside it. It puts those files beside the
    // target of a link.
    if !matches!(path.as_str(), "" | ":memory:") {
        // The target keeps the bytes of its name, which may not be UTF-8.
        let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.into());
        for suffix in ["", "-journal", "-wal", "-shm"] {
            let mut file = target.clone().into_os_string();
            file.push(suffix);
            files::check(file.as_ref()).map_err(|error| Error::Message(error.to_string()))?;
        }
    }
    let connection = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|error| match error {
        // Bun reports the SQLite message without the path that rusqlite appends.
        rusqlite::Error::SqliteFailure(code, Some(message)) => {
            Error::Message(message.strip_suffix(&format!(": {path}")).map(str::to_string).unwrap_or_else(|| {
                rusqlite::ffi::code_to_str(code.extended_code).to_string()
            }))
        }
        other => other.into(),
    })?;
    // A reader waits for the commit of another process.
    connection.busy_timeout(BUSY_TIMEOUT)?;
    connection.set_prepared_statement_cache_capacity(64);
    Ok(connection)
}

/// Run schema statements like Bun's `db.exec` runs a script that ends in white space: it continues after a statement
/// that fails to run, and reports only a statement that does not compile.
pub fn run_script(db: &Connection, sql: &str) -> Result<()> {
    let mut batch = rusqlite::Batch::new(db, sql);
    while let Some(mut statement) = batch.next()? {
        let _ = statement.raw_execute();
    }
    Ok(())
}

/// Run a query and collect one mapped value per row.
pub fn rows<T, P: Params>(db: &Connection, sql: &str, params: P, map: impl FnMut(&Row) -> rusqlite::Result<T>) -> Result<Vec<T>> {
    let mut statement = db.prepare_cached(sql)?;
    let mapped = statement.query_map(params, map)?;
    Ok(mapped.collect::<rusqlite::Result<Vec<T>>>()?)
}

/// Run a query and map its first row, like Bun's `.get()`.
pub fn first<T, P: Params>(db: &Connection, sql: &str, params: P, map: impl FnOnce(&Row) -> rusqlite::Result<T>) -> Result<Option<T>> {
    let mut statement = db.prepare_cached(sql)?;
    let mut rows = statement.query(params)?;
    match rows.next()? {
        Some(row) => Ok(Some(map(row)?)),
        None => Ok(None),
    }
}

/// Run a query that returns one integer, such as a count.
pub fn count<P: Params>(db: &Connection, sql: &str, params: P) -> Result<i64> {
    Ok(first(db, sql, params, |row| row.get(0))?.unwrap_or(0))
}

/// `?,?,?` for an `IN` list.
pub fn placeholders(count: usize) -> String {
    let mut out = "?,".repeat(count);
    out.pop();
    out
}

/// Read a text column; SQL `NULL` gives `None`, and invalid UTF-8 is replaced.
pub fn text(row: &Row, index: usize) -> rusqlite::Result<Option<String>> {
    Ok(match row.get_ref(index)? {
        ValueRef::Null => None,
        ValueRef::Text(bytes) | ValueRef::Blob(bytes) => Some(String::from_utf8_lossy(bytes).into_owned()),
        ValueRef::Integer(value) => Some(value.to_string()),
        ValueRef::Real(value) => Some(js::number_to_string(value)),
    })
}

/// Read a text column whose schema forbids `NULL`; a stray `NULL` becomes empty.
pub fn required(row: &Row, index: usize) -> rusqlite::Result<String> {
    Ok(text(row, index)?.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    #[test]
    fn every_connection_waits_five_seconds_for_a_lock() {
        let db = super::open(":memory:").unwrap();
        assert_eq!(super::count(&db, "PRAGMA busy_timeout", []).unwrap(), 5000);
    }
}
