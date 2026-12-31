//! The check of a query: which files differ from the graph, and the bounded refresh of them.

use crate::db;
use crate::files;
use crate::js;
use crate::meta;
use crate::model::Result;
use crate::scan::ScanOptions;
use crate::update;
use crate::watch::{self, Rules, Stamp};
use rusqlite::{Connection, MAIN_DB, params};
use rustc_hash::{FxHashMap, FxHashSet};
use std::fs::{File, TryLockError};
use std::io::ErrorKind;
use std::time::Instant;

/// Most changed, new, and deleted files that a query refreshes.
const LIMIT: usize = 50;

/// What the check found, for the `freshness` block of a command. Paths are absolute.
#[derive(Default)]
pub struct Report {
    /// Every path that differs from the graph.
    pub stale: Vec<String>,
    /// The deleted ones.
    pub missing: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Changed,
    New,
    Deleted,
}

struct Difference {
    path: String,
    state: State,
    is_config: bool,
}

/// A record that no longer tells the truth about an unchanged graph.
enum Repair {
    /// The same content with another size or time.
    Record { table: &'static str, path: String, content_hash: String, size: i64, modified_at: i64 },
    /// A skipped file that is gone.
    Skipped(String),
}

#[derive(Default)]
struct Found {
    differences: Vec<Difference>,
    repairs: Vec<Repair>,
    /// Why the check is not complete.
    failure: Option<String>,
}

impl Found {
    fn report(&self) -> Report {
        let paths = |only_deleted: bool| {
            let kept = self.differences.iter().filter(|difference| !only_deleted || difference.state == State::Deleted);
            kept.map(|difference| difference.path.clone()).collect()
        };
        Report { stale: paths(false), missing: paths(true) }
    }

    fn count(&self, state: State) -> usize {
        self.differences.iter().filter(|difference| !difference.is_config && difference.state == state).count()
    }

    fn counts(&self) -> String {
        format!("{} changed, {} new, {} deleted", self.count(State::Changed), self.count(State::New), self.count(State::Deleted))
    }

    /// Why these differences need a full scan.
    fn needs_scan(&self) -> Option<&'static str> {
        if self.differences.iter().any(|difference| difference.is_config) {
            Some("A configuration change needs a full scan.")
        } else {
            (self.differences.len() > LIMIT).then_some("More than 50 files differ.")
        }
    }

    fn what(&self, root: &str) -> String {
        let mut configs: Vec<&str> =
            self.differences.iter().filter(|difference| difference.is_config).map(|difference| difference.path.as_str()).collect();
        configs.sort_unstable();
        let Some((first, rest)) = configs.split_first() else { return self.counts() };
        let more = if rest.is_empty() { String::new() } else { format!(", and {} more", rest.len()) };
        format!("configuration changed: {}{more}", js::relative(root, first))
    }
}

/// How one stored record compares with the disk.
enum Verdict {
    Current,
    Touched { size: i64, modified_at: i64 },
    Differs(State),
}

/// Size and time of a file; `None` when no file is there: the path is gone, is something else, or is a link that leads
/// to no file. Any other error leaves the file unknown.
fn stat(path: &str) -> std::result::Result<Option<(i64, i64)>, String> {
    match std::fs::metadata(path) {
        Ok(metadata) => Ok(metadata.is_file().then(|| files::size_and_time(&metadata))),
        Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => Ok(None),
        // A loop of links, for example.
        Err(error) if error.kind() != ErrorKind::PermissionDenied && std::fs::symlink_metadata(path).is_ok_and(|link| link.is_symlink()) => Ok(None),
        Err(error) => Err(format!("cannot read {path}: {error}")),
    }
}

/// Only a file with another size or time is read.
fn compare(path: &str, stored: &Stamp) -> std::result::Result<Verdict, String> {
    let Some((size, modified_at)) = stat(path)? else {
        // A row without a hash records that the file is not there.
        return Ok(if stored.content_hash.is_some() { Verdict::Differs(State::Deleted) } else { Verdict::Current });
    };
    if stored.size == Some(size) && stored.modified_at == Some(modified_at) {
        return Ok(Verdict::Current);
    }
    Ok(match Stamp::take(path) {
        Stamp { content_hash: Some(hash), size: Some(size), modified_at: Some(modified_at) } if stored.content_hash.as_ref() == Some(&hash) => {
            Verdict::Touched { size, modified_at }
        }
        // A file that cannot be read would be a change at every query. Its rows stay as they are.
        Stamp { content_hash: None, .. } => Verdict::Current,
        _ => Verdict::Differs(State::Changed),
    })
}

/// Add one record to what the check found.
fn record(found: &mut Found, table: &'static str, path: String, stored: &Stamp) -> std::result::Result<(), String> {
    match compare(&path, stored)? {
        Verdict::Current => {}
        Verdict::Touched { size, modified_at } => {
            let content_hash = stored.content_hash.clone().unwrap_or_default();
            found.repairs.push(Repair::Record { table, path, content_hash, size, modified_at });
        }
        Verdict::Differs(state) => found.differences.push(Difference { path, state, is_config: table == "watched" }),
    }
    Ok(())
}

/// Compare the records and a walk of the root with the disk. No source file is parsed.
fn compare_all(db: &Connection, db_path: &str, root: &str, options: &ScanOptions, found: &mut Found) -> std::result::Result<(), String> {
    let cause = |error: crate::model::Error| error.to_string();
    let files = watch::rows(db, "SELECT path, '', content_hash, size, modified_at FROM files").map_err(cause)?;
    let watched = watch::rows(db, "SELECT path, kind, content_hash, size, modified_at FROM watched").map_err(cause)?;
    // A pattern can match the database, which each refresh changes.
    let database = js::resolve(js::trim(db_path));
    let is_database = |path: &str| path.strip_prefix(&database).is_some_and(|rest| rest.is_empty() || rest.starts_with('-'));

    for (path, _, stored) in watched.iter().filter(|(_, kind, _)| kind == "config") {
        record(found, "watched", path.clone(), stored)?;
    }
    let configs: FxHashSet<String> = found.differences.iter().map(|difference| difference.path.clone()).collect();
    let config_differences = std::mem::take(&mut found.differences);
    for (path, _, stored) in files.iter().filter(|(path, ..)| !configs.contains(path) && !is_database(path)) {
        record(found, "files", path.clone(), stored)?;
    }
    if !std::fs::metadata(root).is_ok_and(|metadata| metadata.is_dir()) {
        found.differences.extend(config_differences);
        return Err(format!("the project root {root} is missing"));
    }
    std::fs::read_dir(root).map_err(|error| format!("cannot read {root}: {error}"))?;

    let kinds: FxHashMap<&str, &str> = watched.iter().map(|(path, kind, _)| (path.as_str(), kind.as_str())).collect();
    let mut stored: Vec<&str> = files.iter().map(|(path, ..)| path.as_str()).collect();
    stored.sort_unstable();
    let mut enters = |directory: &str| {
        let prefix = format!("{directory}/");
        stored.get(stored.partition_point(|path| *path < prefix.as_str())).is_some_and(|path| path.starts_with(&prefix))
    };
    let mut seen: FxHashSet<&str> = FxHashSet::default();
    let (mut new, mut new_configs) = (Vec::new(), Vec::new());
    Rules::new(root, &options.include, options.config.as_deref()).walk(&mut enters, &mut |file| {
        if file.is_config {
            if kinds.get(file.path.as_str()) != Some(&"config") {
                new_configs.push(file.path);
            }
        } else if let Some((path, _)) = kinds.get_key_value(file.path.as_str()) {
            seen.insert(path);
        } else if stored.binary_search(&file.path.as_str()).is_err() && !is_database(&file.path) {
            new.push(file.path);
        }
    });
    new.sort_unstable();
    new_configs.sort_unstable();
    for (path, _, _) in watched.iter().filter(|(path, kind, _)| kind == "skipped" && !seen.contains(path.as_str())) {
        if stat(path)?.is_none() {
            found.repairs.push(Repair::Skipped(path.clone()));
        }
    }
    found.differences.extend(new.into_iter().map(|path| Difference { path, state: State::New, is_config: false }));
    found.differences.extend(config_differences);
    found.differences.extend(new_configs.into_iter().map(|path| Difference { path, state: State::New, is_config: true }));
    Ok(())
}

fn check(db: &Connection, db_path: &str, root: &str, options: &ScanOptions) -> Found {
    let mut found = Found::default();
    found.failure = compare_all(db, db_path, root, options, &mut found).err();
    found
}

/// Write the repairs. A repair that fails stays for the next command.
fn repair(db: &Connection, repairs: &[Repair]) {
    if repairs.is_empty() {
        return;
    }
    let write = || -> Result<()> {
        let transaction = db.unchecked_transaction()?;
        for repair in repairs {
            match repair {
                Repair::Record { table, path, content_hash, size, modified_at } => {
                    let sql = format!("UPDATE {table} SET size = ?, modified_at = ? WHERE path = ? AND content_hash = ?");
                    transaction.prepare_cached(&sql)?.execute(params![size, modified_at, path, content_hash])?;
                }
                Repair::Skipped(path) => {
                    transaction.prepare_cached("DELETE FROM watched WHERE path = ? AND kind = 'skipped'")?.execute([path])?;
                }
            }
        }
        transaction.commit()?;
        Ok(())
    };
    let _ = write();
}

/// An advisory lock on the directory that holds a database, which ends when the value is dropped. Without support for
/// locks it holds nothing.
pub struct Lock {
    _directory: Option<File>,
}

impl Lock {
    fn directory(db_path: &str) -> Option<File> {
        File::open(js::dirname(&js::resolve(js::trim(db_path)))).ok()
    }

    /// Wait for the other writers.
    pub fn wait(db_path: &str) -> Self {
        Self { _directory: Self::directory(db_path).filter(|directory| directory.lock().is_ok()) }
    }

    /// `None` when another process holds the lock.
    fn try_take(db_path: &str) -> Option<Self> {
        match Self::directory(db_path) {
            Some(directory) => {
                let taken = directory.try_lock();
                Self::taken(directory, taken)
            }
            None => Some(Self { _directory: None }),
        }
    }

    fn taken(directory: File, result: std::result::Result<(), TryLockError>) -> Option<Self> {
        match result {
            Ok(()) => Some(Self { _directory: Some(directory) }),
            Err(TryLockError::WouldBlock) => None,
            Err(TryLockError::Error(_)) => Some(Self { _directory: None }),
        }
    }
}

/// An argument as a shell reads it.
fn quote(argument: &str) -> String {
    if !argument.is_empty() && argument.chars().all(|ch| ch.is_alphanumeric() || "_./-".contains(ch)) {
        argument.to_string()
    } else {
        format!("'{}'", argument.replace('\'', "'\\''"))
    }
}

/// ` Run: <the scan command of this graph>`.
fn scan_command(db_path: &str, root: &str, options: &ScanOptions) -> String {
    let mut command = format!(" Run: repo-graph scan {} {}", quote(root), quote(db_path));
    if let Some(config) = &options.config {
        command.push_str(&format!(" --config {}", quote(config)));
    }
    for pattern in &options.include {
        command.push_str(&format!(" --include {}", quote(pattern)));
    }
    command
}

fn warn_unknown(cause: &str) {
    eprintln!("Graph freshness is unknown: {cause}. This answer uses the stored graph.");
}

/// Check the graph at `db_path` against the files, and refresh it when that is bounded work. With `is_off` nothing is
/// written. Every message goes to stderr, and no problem here stops the command.
pub fn run(db_path: &str, is_off: bool) -> Report {
    let started = Instant::now();
    // The command reports a database that cannot be read, and a database without a root has nothing to compare.
    let Ok(db) = db::open(db_path) else { return Report::default() };
    let Ok(Some(root)) = meta::project_root(&db) else { return Report::default() };
    let options = ScanOptions::stored(&db);
    let found = check(&db, db_path, &root, &options);
    if let Some(cause) = &found.failure {
        warn_unknown(cause);
        return found.report();
    }
    let is_read_only = db.is_readonly(MAIN_DB).unwrap_or(false);
    let warn = |found: &Found, reason: &str, command: &str| {
        eprintln!("Graph is out of date ({}). {reason} This answer uses the stored graph.{command}", found.what(&root));
        found.report()
    };
    // Without differences, or when a full scan is needed, only the records can be written.
    let needs_scan = found.needs_scan();
    if found.differences.is_empty() || is_off || needs_scan.is_some() {
        if !is_off
            && !is_read_only
            && !found.repairs.is_empty()
            && let Some(_lock) = Lock::try_take(db_path)
        {
            repair(&db, &found.repairs);
        }
        if found.differences.is_empty() {
            return Report::default();
        }
        if is_off {
            return warn(&found, "Refresh is off.", "");
        }
    }
    if let Some(reason) = needs_scan {
        return warn(&found, reason, &scan_command(db_path, &root, &options));
    }
    if is_read_only {
        return warn(&found, "The database is read-only.", "");
    }
    let Some(_lock) = Lock::try_take(db_path) else { return warn(&found, "Another process writes the database.", "") };
    // Another process can have changed the graph, or replaced the database, since the check.
    drop(db);
    let Ok(db) = db::open(db_path) else { return Report::default() };
    let found = check(&db, db_path, &root, &options);
    if let Some(cause) = &found.failure {
        warn_unknown(cause);
        return found.report();
    }
    repair(&db, &found.repairs);
    drop(db);
    if found.differences.is_empty() {
        return Report::default();
    }
    if let Some(reason) = found.needs_scan() {
        return warn(&found, reason, &scan_command(db_path, &root, &options));
    }
    let paths: Vec<String> = found.differences.iter().map(|difference| difference.path.clone()).collect();
    match update::refresh(db_path, &paths) {
        Ok(()) => {
            eprintln!("Graph refreshed: {} in {}ms.", found.counts(), started.elapsed().as_millis());
            Report::default()
        }
        Err(error) => {
            let error = error.to_string().replace('\n', " ");
            let reason = format!("Refresh failed: {}.", error.trim_end_matches('.'));
            warn(&found, &reason, &scan_command(db_path, &root, &options))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_busy_lock_stops_a_refresh() {
        let directory = || File::open(std::env::temp_dir()).unwrap();
        assert!(Lock::taken(directory(), Ok(())).is_some());
        assert!(Lock::taken(directory(), Err(TryLockError::WouldBlock)).is_none());
        let unsupported = TryLockError::Error(ErrorKind::Unsupported.into());
        assert!(Lock::taken(directory(), Err(unsupported)).is_some_and(|lock| lock._directory.is_none()));
    }

    #[test]
    fn a_file_that_cannot_be_read_again_is_not_a_change() {
        use std::os::unix::fs::PermissionsExt as _;
        let path = std::env::temp_dir().join(format!("repo-graph-unreadable-{}", std::process::id()));
        std::fs::write(&path, "x").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        let stored = Stamp { content_hash: Some(files::UNREADABLE.into()), size: Some(0), modified_at: Some(0) };
        // The root user reads every file, so the rule cannot be shown there.
        if std::fs::read(&path).is_err() {
            assert!(matches!(compare(path.to_str().unwrap(), &stored), Ok(Verdict::Current)));
        }
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn arguments_with_other_characters_are_quoted() {
        assert_eq!(quote("src/a_b-1.db"), "src/a_b-1.db");
        assert_eq!(quote("supabase/**/*.json"), "'supabase/**/*.json'");
        assert_eq!(quote("a b's"), "'a b'\\''s'");
    }
}
