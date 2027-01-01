//! Incremental graph update (`update.ts`).

use crate::closure;
use crate::config::{self, Config, Generator};
use crate::contracts;
use crate::db;
use crate::extract;
use crate::files;
use crate::include;
use crate::incremental::{self, Budget, Changes, Closure};
use crate::js;
use crate::link;
use crate::memory;
use crate::meta;
use crate::model::{Output, Result, Snapshot, fail};
use crate::persist;
use crate::reconcile::{self, Mutations, Scope};
use crate::scan::{self, ScanOptions};
use crate::schema;
use crate::uses::Uses;
use crate::watch;
use rusqlite::Connection;
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

const EMPTY_INPUT: &str = "empty-input";
const MISSING_METADATA: &str = "missing-required-metadata";
const INCOMPATIBLE_SCHEMA: &str = "incompatible-schema";
const UNSAFE_RESOLUTION: &str = "unsafe-resolution";
const CLOSURE_TOO_LARGE: &str = "affected-closure-too-large";
const CONFIG_CHANGED: &str = "config-file-changed";

/// Limits from the environment.
struct Limits {
    closure: Budget,
    ceiling: usize,
}

/// What to scan and rewrite, and why the bounded closure was not used.
struct Plan {
    fallback: Option<&'static str>,
    sources: Vec<String>,
    affected: Vec<String>,
    /// A configuration changed, which can change the target of any import.
    is_everything: bool,
    /// The update must replace the database with a project scan.
    project_scan: bool,
    /// The files that are only `--include` file nodes after this update.
    bare: Vec<String>,
    /// Files that a full scan no longer reads, because nothing imports them.
    unreached: Vec<String>,
    /// The new record of the imports that reach unlisted files; `None` keeps the stored one.
    imports: Option<Option<String>>,
}

/// What the `--include` patterns of the scan add to an update.
#[derive(Default)]
struct Included {
    /// Matches that are only file nodes: no configuration lists them and no scan has parsed them.
    bare: Vec<String>,
    /// Files whose rows are those of a bare file before or after the update.
    touched: Vec<String>,
    /// The matches that the graph holds as file nodes.
    was_bare: FxHashSet<String>,
    /// Files whose changes the update follows: the named ones, new and gone source files, and the importers of the
    /// bare files that appeared or vanished.
    followed: Vec<String>,
}

/// Graph state before the update.
struct Before {
    is_conflict: bool,
    nodes: i64,
    edges: i64,
    files: i64,
}

/// Set while a query refreshes the graph, which prints no progress and never scans in full.
static IS_REFRESH: AtomicBool = AtomicBool::new(false);

/// Whether the running update is the refresh of a query.
pub fn is_refresh() -> bool {
    IS_REFRESH.load(Ordering::Relaxed)
}

/// Print a progress line of an update, but not of a refresh.
macro_rules! progress {
    ($($argument:tt)*) => {
        if !is_refresh() {
            eprintln!($($argument)*);
        }
    };
}

/// Update the files that a query found to differ.
pub fn refresh(db_path: &str, paths: &[String]) -> Result<()> {
    IS_REFRESH.store(true, Ordering::Relaxed);
    let done = run(db_path, paths, false);
    IS_REFRESH.store(false, Ordering::Relaxed);
    done.map(drop)
}

/// Run the `update` command.
pub fn run(db_path: &str, paths: &[String], json: bool) -> Result<Output> {
    let stored_scan = db::open(db_path).and_then(|db| Ok((meta::project_root(&db)?, ScanOptions::stored(&db))));
    let (stored_root, options) = match stored_scan {
        Ok(pair) => pair,
        Err(error) => {
            if error.to_string().contains("no such table") {
                (None, ScanOptions::default())
            } else {
                return Err(error);
            }
        }
    };
    let has_stored_root = stored_root.as_deref().is_some_and(|root| !root.is_empty());
    if !has_stored_root {
        return fail("update cannot continue without a stored project_root; run `repo-graph scan <project> <db>` to rebuild the graph");
    }
    let root = js::resolve(stored_root.as_deref().unwrap_or("."));
    let paths: Vec<_> = paths
        .iter()
        .map(|path| {
            let absolute = js::resolve(path);
            if std::path::Path::new(&absolute).starts_with(&root) {
                return absolute;
            }
            for (end, _) in absolute.match_indices('/').skip(1) {
                if std::fs::canonicalize(&absolute[..end]).is_ok_and(|prefix| prefix == std::path::Path::new(&root)) {
                    return format!("{root}{}", &absolute[end..]);
                }
            }
            absolute
        })
        .collect();
    let paths = paths.as_slice();
    if let Some(path) = options.config.as_deref().filter(|path| !files::is_file(path)) {
        eprintln!("Update warning: the --config file of the scan is missing: {path}. Its custom edges are not in the graph.");
    }
    let config_hash = config::content_hash(&root, options.config.as_deref());
    let config = config::load(&root, options.config.as_deref())?.unwrap_or_default();
    let started = Instant::now();
    // Both limits are read before any work, so an invalid value never depends on the path that the update takes.
    let limits = Limits { closure: closure_budget()?, ceiling: file_ceiling()? };
    memory::check("update-load")?;
    let mut db = db::open(db_path)?;
    if schema::is_other_version(&db)? {
        drop(db);
        return rescan(db_path, &root, &options, paths, json, started, INCOMPATIBLE_SCHEMA);
    }
    // Reach rows have long keys in their indexes; SQLite's 2 MiB default would write most pages several times.
    db.execute_batch("PRAGMA cache_size = -4096")?;
    let (before, reason) = inspect(&db, paths)?;
    // Another configuration can add and remove edges of any file, so only a full scan is right.
    if matches!(reason, None | Some(EMPTY_INPUT)) && meta::get(&db, persist::CONFIG_HASH_KEY).unwrap_or_default() != config_hash {
        drop(db);
        return rescan(db_path, &root, &options, paths, json, started, CONFIG_CHANGED);
    }
    if before.is_conflict {
        progress!("Graph state diverged — falling back to full scan");
    }
    let changed = incremental::normalize(paths);
    let take_watches = || watch::Scanned::take(&root, &options.include, options.config.as_deref());
    let mut scanned = changed.iter().any(|path| is_configuration(path)).then(take_watches);
    let mut stored = stored_files(&db);
    let reader = scan::Reader::open(&root)?;
    let table_files = if reason == Some(MISSING_METADATA) {
        Vec::new()
    } else {
        db::rows(&db, "SELECT substr(key,8) FROM meta WHERE key GLOB 'convex:*'", [], |row| db::required(row, 0))?
    };
    let mut included = included(&db, &reader, &root, &options.include, &changed, &stored)?;
    // A bare file that the scan reads now is new to the graph.
    for path in &included.bare {
        stored.remove(path);
    }
    let (mut plan, compared, scan::Partial { mut snapshot, mut read, batches }) = loop {
        let followed = &included.followed;
        let (mut changes, compared) = if reason.is_none() { compare(&db, &reader, followed, &stored)? } else { Default::default() };
        changes.configured = config::configured_types(&config.custom_edges);
        let mut plan = plan(&db, paths, followed, &root, reason, &limits, &changes)?;
        if let Some(reason) = plan.fallback
            && plan.project_scan
            && has_stored_root
            && !is_refresh()
        {
            drop(reader);
            drop(db);
            return rescan(db_path, &root, &options, paths, json, started, reason);
        }
        if plan.is_everything && scanned.is_none() {
            scanned = Some(take_watches());
        }
        plan.sources.retain(|path| !included.bare.contains(path));
        plan.affected.extend(included.touched.iter().cloned());
        plan.affected = incremental::normalize(&plan.affected);
        // The scan needs the memory more than the pages that planning has read.
        db.execute_batch("PRAGMA shrink_memory")?;
        match plan.fallback {
            Some(reason) => progress!("Update full-scan fallback: {reason}"),
            None => progress!("Update bounded_scan started"),
        }
        let subset = scan::Subset { files: &plan.sources, affected: &plan.affected, stored: &stored, is_everything: plan.is_everything };
        let mut partial = reader.scan_subset(&subset)?;
        let writes_tables = |file: &persist::ScannedFile| {
            file.has_tables && (!stored.contains(&*file.path) || plan.affected.iter().any(|path| path == &*file.path))
        };
        if !plan.is_everything && !table_files.is_empty()
            && (partial.snapshot.records.iter().any(writes_tables) || table_files.iter().any(|path| plan.affected.contains(path)))
            && table_files.iter().any(|path| !plan.affected.contains(path))
        {
            plan.affected.extend(table_files.iter().cloned());
            plan.sources.extend(table_files.iter().filter(|path| files::is_file(path)).cloned());
            incremental::sort_unique(&mut plan.affected);
            incremental::sort_unique(&mut plan.sources);
            partial = reader.scan_subset(&scan::Subset { files: &plan.sources, affected: &plan.affected, stored: &stored, is_everything: false })?;
        }
        if !plan.is_everything {
            let affected: FxHashSet<&str> = plan.affected.iter().map(String::as_str).collect();
            let mut recorded = db.prepare("SELECT 1 FROM files WHERE path = ? AND content_hash <> ?")?;
            let mut extra = Vec::new();
            for file in &partial.snapshot.records {
                let path = &*file.path;
                if affected.contains(path) && !followed.iter().any(|known| known == path) && recorded.exists([path, &file.content_hash])? {
                    extra.push(path.to_string());
                }
            }
            if !extra.is_empty() {
                included.followed.extend(extra);
                incremental::sort_unique(&mut included.followed);
                continue;
            }
        }
        break (plan, compared, partial);
    };
    let (unreached, imports) = follow_imports(&db, &reader, &root, &plan, &snapshot, &stored, &included.bare)?;
    let scanned = scanned.map(|rows| (rows, reader.take_extended()));
    drop(reader);
    closure::remove(&mut snapshot, &mut read, &unreached);
    // The bare files that the scan did not read are file nodes, and every full rescan writes them again.
    let parsed: FxHashSet<&str> = read.iter().map(|path| &**path).collect();
    let mut bare: Vec<String> = included.bare.iter().filter(|path| !parsed.contains(path.as_str())).cloned().collect();
    // A file that nothing imports any more stays as a file node when a pattern matches it.
    let patterns = include::Patterns::new(&options.include);
    let is_matched = |path: &&String| files::is_file(path) && patterns.matches(&js::relative(&root, path));
    let left: Vec<String> = unreached.iter().filter(is_matched).cloned().collect();
    bare.extend(left.iter().cloned());
    incremental::sort_unique(&mut bare);
    let is_written = |path: &String| plan.fallback.is_some() || included.touched.contains(path) || left.contains(path);
    let written: Vec<String> = bare.iter().filter(|path| is_written(path) && files::is_file(path)).cloned().collect();
    // A file node that the scan parsed now gets the rows of a source file.
    let is_promoted = |path: &&String| parsed.contains(path.as_str()) && included.was_bare.contains(*path);
    let promoted: Vec<String> = included.bare.iter().filter(is_promoted).cloned().collect();
    for path in &changed {
        let config_change = is_configuration(path) && std::path::Path::new(path).starts_with(&root);
        if !config_change && !parsed.contains(path.as_str()) && !stored.contains(path) && !included.was_bare.contains(path) && !written.contains(path) {
            progress!("Update warning: did not apply {path}. The graph has no file at this path.");
        }
    }
    drop(parsed);
    if !promoted.is_empty() {
        plan.affected.extend(promoted.iter().cloned());
        plan.affected = incremental::normalize(&plan.affected);
    }
    if !written.is_empty() {
        let written = scan::add_included(&mut snapshot, written, &options.include);
        read.extend(written.iter().map(|path| Arc::from(path.as_str())));
        plan.affected.extend(written);
        plan.affected = incremental::normalize(&plan.affected);
    }
    // The plan rests on the interfaces that were compared, even if a file changed again since then.
    for (path, interface) in &mut snapshot.interfaces {
        if let Some(known) = compared.get(&**path)
            && let Some((hash, _)) = interface.split_once(' ')
        {
            *interface = format!("{hash} {known}");
        }
    }
    let batches = if plan.fallback.is_some() { batches } else { 1 };
    plan.bare = bare;
    plan.unreached = unreached.into_iter().collect();
    incremental::sort_unique(&mut plan.unreached);
    plan.affected.extend(plan.unreached.iter().cloned());
    plan.affected = incremental::normalize(&plan.affected);
    plan.imports = imports;
    memory::release_freed();
    memory::check("update-scan")?;
    let mut rewritten: Vec<String> = changed.iter().chain(&included.followed).chain(&included.touched).chain(&promoted).cloned().collect();
    if plan.is_everything {
        rewritten.extend(read.iter().map(ToString::to_string));
    }
    incremental::sort_unique(&mut rewritten);
    let watched = watch::Update { scanned, patterns: options.include, config: options.config };
    let mutations = publish(&mut db, snapshot, &read, &config, &plan, &rewritten, &root, watched)?;
    let report = report(&db, &before, &plan, &changed, &mutations, batches, started)?;
    Ok(output(&report, &plan, json))
}

/// The bare `--include` files before and after this update, and the files that they make the update follow.
fn included(
    db: &Connection,
    reader: &scan::Reader,
    root: &str,
    patterns: &[String],
    changed: &[String],
    stored: &FxHashSet<String>,
) -> Result<Included> {
    if patterns.is_empty() {
        return Ok(Included { followed: changed.to_vec(), ..Included::default() });
    }
    let listed = reader.listed();
    let was_bare = scan::stored_included(db);
    let follows_imports = reader.follows_imports();
    let is_bare = |path: &str| {
        !listed.contains(path) && (!follows_imports || !extract::has_script_extension(path) || was_bare.contains(path) || !stored.contains(path))
    };
    let mut matches = include::discover(root, patterns);
    // The environment layer makes some file nodes itself, such as that of `turbo.json`, and those are not included files.
    let layer: FxHashSet<Arc<str>> = contracts::env_file_contracts(root).0.into_iter().filter(|node| node.kind == "file").map(|node| node.file_path).collect();
    matches.retain(|path| !layer.contains(path.as_str()));
    let matched: FxHashSet<&str> = matches.iter().map(String::as_str).collect();
    let compiled = include::Patterns::new(patterns);
    let gone = stored.iter().filter(|path| !files::is_file(path) && compiled.matches(&js::relative(root, path)));
    let new = matches.iter().filter(|path| !stored.contains(*path));
    let mut appeared_or_vanished: Vec<String> = new.chain(gone).cloned().collect();
    incremental::sort_unique(&mut appeared_or_vanished);

    let mut bare: Vec<String> = matches.iter().filter(|path| is_bare(path)).cloned().collect();
    // A named or vanished file of the list, which no pattern matches any more.
    bare.extend(was_bare.iter().filter(|path| !matched.contains(path.as_str()) && !listed.contains(path.as_str())).cloned());
    incremental::sort_unique(&mut bare);
    let is_bare_change = |path: &String| {
        if files::is_file(path) { is_bare(path) } else { was_bare.contains(path) || !extract::has_script_extension(path) }
    };
    let (touched, sources): (Vec<String>, Vec<String>) = appeared_or_vanished.into_iter().partition(is_bare_change);
    // A configuration file also changes how imports resolve, so the update follows it too.
    let is_followed = |path: &&String| is_configuration(path) || !bare.contains(path) && !touched.contains(path);
    let mut followed: Vec<String> = changed.iter().filter(is_followed).cloned().collect();
    followed.extend(sources);
    followed.extend(touched.iter().filter(|path| is_configuration(path)).cloned());
    for path in &touched {
        followed.extend(importers(db, path)?);
    }
    if !touched.is_empty() {
        let added: Vec<&String> = touched.iter().filter(|path| files::is_file(path)).collect();
        if !added.is_empty() {
            followed.extend(named_by_package(db, reader, &added)?);
        }
    }
    let mut touched = touched;
    // A named bare file is written again, for its new content.
    touched.extend(changed.iter().filter(|path| bare.contains(path)).cloned());
    incremental::sort_unique(&mut touched);
    incremental::sort_unique(&mut followed);
    Ok(Included { bare, was_bare, touched, followed })
}

/// The files that a full scan no longer reads, since this update took their last import, and the new record of the
/// imports that reach unlisted files.
fn follow_imports(
    db: &Connection,
    reader: &scan::Reader,
    root: &str,
    plan: &Plan,
    snapshot: &Snapshot,
    stored: &FxHashSet<String>,
    bare: &[String],
) -> Result<(FxHashSet<String>, Option<Option<String>>)> {
    if !reader.follows_imports() {
        return Ok((FxHashSet::default(), Some(None)));
    }
    let listed = reader.listed();
    let is_unlisted = |path: &String| !listed.contains(path.as_str()) && !bare.contains(path);
    let old = closure::stored(db, root)?;
    // A database from before the record cannot get a complete one from a part of its files.
    let is_complete = plan.is_everything || old.is_some() || !stored.iter().any(|path| is_unlisted(path) && files::is_file(path));
    let mut imports = old.unwrap_or_default();
    let lost = if plan.is_everything { stored.clone() } else { closure::behind(&imports, &plan.affected) };
    let affected: FxHashSet<&str> = plan.affected.iter().map(String::as_str).collect();
    let is_rewritten = |path: &str| plan.is_everything || affected.contains(path) || !stored.contains(path);
    imports.retain(|source, _| !is_rewritten(source));
    let rewritten = snapshot.closures.iter().filter(|(source, _)| is_rewritten(source));
    imports.extend(closure::unlisted(rewritten, &listed));
    let unreached = closure::unimported(&imports, lost.into_iter().filter(is_unlisted).collect());
    imports.retain(|source, _| !unreached.contains(source));
    Ok((unreached, is_complete.then(|| closure::to_meta(&imports, root))))
}

/// The files with an import that names `path`, or that would name it if the file existed or vanished.
fn importers(db: &Connection, path: &str) -> Result<Vec<String>> {
    let stem = path.rsplit_once('.').map_or(path, |(stem, _)| stem);
    let mut targets = vec![path.to_string(), format!("{path}.ts"), format!("{stem}.ts")];
    if js::basename(stem) == "index" {
        targets.push(format!("{}.ts", js::dirname(path)));
    }
    let sql = "SELECT DISTINCT s.file_path FROM edges e JOIN nodes s ON s.id = e.source
      WHERE e.target = 'file:' || ? AND s.file_path <> ''";
    let mut found = Vec::new();
    for target in targets {
        found.extend(db::rows(db, sql, [&target], |row| db::required(row, 0))?);
    }
    found.retain(|importer: &String| files::is_file(importer));
    Ok(found)
}

/// Replace the database by a full scan with the options of the last one, and report it as the full-scan fallback.
fn rescan(
    db_path: &str,
    root: &str,
    options: &ScanOptions,
    paths: &[String],
    json: bool,
    started: Instant,
    reason: &'static str,
) -> Result<Output> {
    // A full scan replaces the database, which a query must not do.
    if is_refresh() {
        return fail(format!("the update needs a full scan: {reason}"));
    }
    let (before, _) = inspect(&db::open_readonly(db_path)?, paths)?;
    let before = Before { is_conflict: before.is_conflict || reason == INCOMPATIBLE_SCHEMA, ..before };
    progress!("Update full-scan fallback: {reason}");
    scan::run(root, db_path, options.config.as_deref(), &options.include)?;
    let db = db::open(db_path)?;
    let files = db::rows(&db, "SELECT path FROM files ORDER BY path", [], |row| db::required(row, 0))?;
    let count = |table: &str| -> Result<usize> { Ok(db::count(&db, &format!("SELECT COUNT(*) FROM {table}"), [])? as usize) };
    let nodes = count("nodes")?;
    let mutations = Mutations {
        nodes_inserted: nodes,
        edges_inserted: count("edges")?,
        search_rows_updated: nodes,
        files_updated: files.len(),
        ..Mutations::default()
    };
    let changed = incremental::normalize(paths);
    let plan = Plan {
        fallback: Some(reason),
        sources: files.clone(),
        affected: files,
        is_everything: true,
        project_scan: true,
        bare: Vec::new(),
        unreached: Vec::new(),
        imports: None,
    };
    let report = report(&db, &before, &plan, &changed, &mutations, 1, started)?;
    Ok(output(&report, &plan, json))
}

/// Print the result of an update.
fn output(report: &Value, plan: &Plan, json: bool) -> Output {
    progress!("Update complete completed");
    if json {
        return Output::success(js::stringify_pretty(report));
    }
    let number = |key: &str| report[key].as_i64().unwrap_or(0);
    let suffix = plan.fallback.map(|reason| format!(" [full-rescan fallback: {reason}]")).unwrap_or_default();
    progress!(
        "Updated {} files ({} → {} nodes, {} → {} edges){suffix}",
        number("filesUpdated"),
        number("nodesDeleted"),
        number("nodesInserted"),
        number("edgesDeleted"),
        number("edgesInserted")
    );
    Output::default()
}

/// Read the stored counts and decide whether the graph allows a bounded update.
fn inspect(db: &Connection, paths: &[String]) -> Result<(Before, Option<&'static str>)> {
    let has_meta = match db::first(db, "SELECT 1 FROM meta LIMIT 1", [], |_| Ok(())) {
        Ok(_) => true,
        Err(error) if error.to_string().contains("no such table") => false,
        Err(error) => return Err(error),
    };
    let metadata = if has_meta { meta::metadata(db).ok().flatten() } else { None };
    let is_current = |metadata: &serde_json::Map<String, Value>| metadata.get("schemaVersion").and_then(Value::as_str) == Some(schema::SCHEMA_VERSION);
    let is_conflict = !has_meta || metadata.as_ref().is_some_and(|metadata| !is_current(metadata));
    let reason = if paths.is_empty() {
        Some(EMPTY_INPUT)
    } else if metadata.is_none() {
        Some(MISSING_METADATA)
    } else if is_conflict {
        Some(INCOMPATIBLE_SCHEMA)
    } else {
        None
    };
    let (mut nodes, mut edges) = (0, 0);
    for path in paths.iter().map(|path| js::resolve(path)) {
        nodes += db::count(db, "SELECT COUNT(*) FROM nodes WHERE file_path = ?", [&path])?;
        let sql = "SELECT COUNT(*) FROM edges
          WHERE source IN (SELECT id FROM nodes WHERE file_path = ?1) OR target IN (SELECT id FROM nodes WHERE file_path = ?1)";
        edges += db::count(db, sql, [&path])?;
    }
    let files = match db::count(db, "SELECT COUNT(*) FROM files", []) {
        Ok(0) => db::count(db, "SELECT COUNT(DISTINCT file_path) FROM nodes WHERE file_path <> ''", []).unwrap_or(0),
        Ok(count) => count,
        Err(_) => 0,
    };
    Ok((Before { is_conflict, nodes, edges, files }, reason))
}

/// The names that each changed file can give another meaning, and the surfaces of the current files.
///
/// A surface is a [`link::interface`] without its content hash. A file that cannot be compared has no entry, so all its
/// names count as changed.
fn compare(db: &Connection, reader: &scan::Reader, changed: &[String], stored: &FxHashSet<String>) -> Result<(Changes, FxHashMap<String, String>)> {
    let is_compared = |path: &&String| files::is_file(path) && extract::has_script_extension(path);
    let readable: Vec<String> = changed.iter().filter(is_compared).cloned().collect();
    let subset = scan::Subset { files: &readable, affected: &[], stored, is_everything: false };
    let read: FxHashMap<Arc<str>, scan::Surface> = reader.interfaces(&subset)?.into_iter().map(|surface| (surface.path.clone(), surface)).collect();
    let mut changes = Changes::default();
    let mut compared = FxHashMap::default();
    let mut added: Vec<&String> = Vec::new();
    for path in changed {
        let surface = read.get(path.as_str());
        let new = surface.map(|surface| &surface.interface);
        for id in db::rows(db, "SELECT id FROM nodes WHERE file_path = ?", [path], |row| db::required(row, 0))? {
            if !surface.is_some_and(|surface| surface.nodes.contains(id.as_str())) {
                changes.removed.push(id);
            }
        }
        compared.extend(new.and_then(|new| Some((path.clone(), new.split_once(' ')?.1.to_string()))));
        let was_stored = stored.contains(path);
        // A build that does not store interfaces can have rewritten the file since.
        let old = match meta::get(db, &persist::interface_key(path))? {
            Some(value) if was_stored => {
                let hash = db::first(db, "SELECT content_hash FROM files WHERE path = ?", [path], |row| db::required(row, 0))?;
                hash.is_some_and(|hash| value.starts_with(&hash)).then_some(value)
            }
            _ => None,
        };
        let exists = files::is_file(path);
        if exists && !was_stored {
            added.push(path);
        }
        let is_known = match (was_stored, exists) {
            (true, true) => old.is_some() && new.is_some(),
            (false, true) => new.is_some(),
            (true, false) => old.is_some(),
            (false, false) => false,
        };
        if is_known {
            changes.names.insert(path.clone(), link::change(old.as_deref(), new.map(String::as_str).filter(|_| exists)));
        }
    }
    if !added.is_empty() {
        changes.renamed = named_by_package(db, reader, &added)?;
    }
    Ok((changes, compared))
}

/// The files with a specifier that is not a relative path and now names one of the `added` files.
fn named_by_package(db: &Connection, reader: &scan::Reader, added: &[&String]) -> Result<Vec<String>> {
    let sql = "SELECT key, value FROM meta WHERE key >= 'uses:' AND key < 'uses;' ORDER BY key";
    let rows = db::rows(db, sql, [], |row| Ok((db::required(row, 0)?, db::required(row, 1)?)))?;
    let specifiers: Vec<(String, Vec<String>)> = rows
        .into_iter()
        .filter_map(|(key, value)| Some((key.strip_prefix("uses:")?.to_string(), Uses::parse(&value)?.packages.into_iter().collect())))
        .collect();
    let added: FxHashSet<&str> = added.iter().map(|path| path.as_str()).collect();
    Ok(reader.importers_of(&specifiers, &added))
}

/// Choose between the bounded closure and the full-scan fallback.
fn plan(
    db: &Connection,
    paths: &[String],
    changed: &[String],
    root: &str,
    mut reason: Option<&'static str>,
    limits: &Limits,
    changes: &Changes,
) -> Result<Plan> {
    let mut closure: Option<Closure> = None;
    let mut named_unsafe = false;
    if reason.is_none() {
        progress!("Update closure_discovery started — discovering bounded update closure");
        let found = incremental::discover(db, changed, limits.closure, root, changes)?;
        let deleted: Vec<&String> = changed.iter().filter(|path| !files::is_file(path)).collect();
        if !found.within_budget {
            named_unsafe = found.unsafe_reason.is_some();
            reason = Some(if named_unsafe { UNSAFE_RESOLUTION } else { CLOSURE_TOO_LARGE });
            let message = found.unsafe_reason.as_deref().unwrap_or("affected closure exceeded safety budget");
            progress!("Update fallback — {message}");
        } else if incremental::leaves_stale_edges(db, &deleted, &found, &changes.configured)? {
            reason = Some(UNSAFE_RESOLUTION);
            progress!("Update fallback — a deleted file keeps edges from files outside the scanned closure");
        } else {
            progress!("Update closure_discovery completed");
        }
        closure = Some(found);
    }
    if reason == Some(CLOSURE_TOO_LARGE) {
        let limit = limits.ceiling + 1;
        let budget = Budget { max_files: limit, max_relationship_owners: limit, ..Budget::default() };
        closure = Some(incremental::discover(db, changed, budget, root, changes)?);
    }
    let (mut sources, mut affected) = match closure {
        // A complete closure with a reason means that only a scan of all indexed files is correct.
        Some(closure) if reason == Some(UNSAFE_RESOLUTION) && closure.within_budget => {
            let indexed = db::rows(db, "SELECT path FROM files ORDER BY path", [], |row| db::required(row, 0)).unwrap_or_default();
            let indexed: Vec<String> = indexed.iter().map(|path| js::resolve(path)).collect();
            (indexed.clone(), indexed)
        }
        Some(closure) => (closure.scanned, closure.affected),
        None => (paths.to_vec(), paths.to_vec()),
    };
    if sources.is_empty() {
        sources = paths.to_vec();
    }
    if reason.is_some() {
        sources.extend(changed.iter().cloned());
        sources = incremental::normalize(&sources);
        affected.extend(changed.iter().cloned());
        affected = incremental::normalize(&affected);
    }
    let mut is_everything = changed.iter().any(|path| is_configuration(path));
    if !is_everything && reason != Some(MISSING_METADATA) {
        for path in paths.iter().filter(|path| !extract::has_script_extension(path)) {
            if db.prepare_cached("SELECT 1 FROM watched WHERE path = ? AND kind = 'config'")?.exists([path])? {
                is_everything = true;
                break;
            }
        }
    }
    if is_everything {
        reason.get_or_insert(UNSAFE_RESOLUTION);
        let indexed: Vec<String> = stored_files(db).into_iter().filter(|path| extract::has_script_extension(path)).collect();
        sources.extend(indexed.iter().cloned());
        sources = incremental::normalize(&sources);
        affected.extend(indexed);
        affected = incremental::normalize(&affected);
    }
    sources.retain(|path| files::is_file(path));
    if reason.is_some() {
        let ceiling = limits.ceiling;
        if sources.len() > ceiling {
            return fail(format!("update closure exceeds REPO_GRAPH_UPDATE_MAX_FILES={ceiling}; run repo-graph scan"));
        }
    }
    let project_scan = matches!(reason, Some(INCOMPATIBLE_SCHEMA)) || (named_unsafe && !is_everything);
    Ok(Plan { fallback: reason, sources, affected, is_everything, project_scan, bare: Vec::new(), unreached: Vec::new(), imports: None })
}

/// Whether a file decides how imports are resolved.
fn is_configuration(path: &str) -> bool {
    watch::is_resolution_config(js::basename(path))
}

fn stored_files(db: &Connection) -> FxHashSet<String> {
    let indexed = db::rows(db, "SELECT path FROM files", [], |row| db::required(row, 0)).unwrap_or_default();
    indexed.iter().map(|path| js::resolve(path)).collect()
}

/// Generate the configured edges and replace the affected rows.
#[allow(clippy::too_many_arguments)]
fn publish(
    db: &mut Connection,
    snapshot: Snapshot,
    read: &[Arc<str>],
    config: &Config,
    plan: &Plan,
    changed: &[String],
    root: &str,
    watched: watch::Update,
) -> Result<Mutations> {
    let mut types = Vec::new();
    for rule in &config.custom_edges {
        if !types.contains(&rule.kind) {
            types.push(rule.kind.clone());
        }
    }
    let custom = if types.is_empty() { Generator::default() } else { custom_edges(db, &snapshot, config, plan)? };
    let is_bounded = plan.fallback.is_none();
    if is_bounded {
        progress!("Update bounded_scan completed");
    }
    memory::check("reach-rebuild")?;
    if is_bounded {
        progress!("Update persistence started");
    }
    let configured = (!types.is_empty()).then_some((types.as_slice(), &custom));
    let mut dropped = plan.unreached.clone();
    if plan.is_everything {
        let scanned: FxHashSet<&str> = snapshot.nodes.iter().map(|node| &*node.file_path).collect();
        dropped.extend(plan.affected.iter().filter(|path| extract::has_script_extension(path) && !scanned.contains(path.as_str())).cloned());
    }
    let scope = Scope { root, reconciled: &plan.affected, is_everything: plan.is_everything, changed, read, dropped: &dropped, configured, bare: &plan.bare, imports: plan.imports.as_ref().map(Option::as_deref), watched };
    let mutations = reconcile::apply(db, snapshot, scope)?;
    if is_bounded {
        progress!("Update persistence completed");
    }
    Ok(mutations)
}

fn custom_edges(db: &Connection, snapshot: &Snapshot, config: &Config, plan: &Plan) -> Result<Generator> {
    let stored = config::stored_candidates(db, &config.custom_edges)?;
    let mut candidates = reconcile::merge_candidates(stored, &snapshot.nodes, &plan.affected);
    // A full scan applies the custom edges before it adds the `--include` files.
    let bare: FxHashSet<&str> = plan.bare.iter().map(String::as_str).collect();
    candidates.retain(|node| !bare.contains(&*node.file_path));
    let sql = if config.custom_edges.iter().any(|rule| rule.kind == "imports") {
        "SELECT source, target FROM edges WHERE type = 'imports' AND configured = 0"
    } else {
        "SELECT source, target FROM edges WHERE type = 'imports'"
    };
    let mut imports: Vec<(Arc<str>, Arc<str>)> = db::rows(db, sql, [], |row| {
        Ok((db::required(row, 0)?.into(), db::required(row, 1)?.into()))
    })?;
    // The stored imports of a rewritten file are its old ones.
    let rewritten: FxHashSet<&str> = plan.affected.iter().map(String::as_str).collect();
    imports.retain(|(source, _)| !rewritten.contains(source.strip_prefix("file:").unwrap_or(source)));
    imports.extend(snapshot.edges.iter().filter(|edge| edge.kind == "imports").map(|edge| (edge.source.clone(), edge.target.clone())));
    Ok(Generator::of_candidates(config.custom_edges.clone(), candidates, imports))
}

/// Build the `--json` report.
fn report(db: &Connection, before: &Before, plan: &Plan, changed: &[String], mutations: &Mutations, batches: usize, started: Instant) -> Result<Value> {
    let count = |table: &str| db::count(db, &format!("SELECT COUNT(*) FROM {table}"), []).unwrap_or(0);
    // A count of zero falls back to the rows that the files had before.
    let or_before = |count: usize, before: i64| if count == 0 { before } else { count as i64 };
    let counts = json!({
        "nodesDeleted": mutations.nodes_deleted,
        "nodesInserted": mutations.nodes_inserted,
        "edgesDeleted": mutations.edges_deleted,
        "edgesInserted": mutations.edges_inserted,
        "filesUpdated": mutations.files_updated,
        "filesDeleted": mutations.files_deleted,
        "ftsRowsUpdated": mutations.search_rows_updated,
        "documentationRowsUpdated": mutations.documentation_rows_updated,
        "placeholdersReconciled": mutations.placeholders_reconciled,
        "packageOwnershipUpdated": mutations.package_ownership_updated,
    });
    let repository_files = if plan.fallback.is_some() { before.files.max(plan.sources.len() as i64) } else { before.files };
    let mut report = json!({
        "mode": if plan.fallback.is_some() { "full-rescan" } else { "incremental" },
        "conflict": before.is_conflict,
        "fallbackToFullScan": plan.fallback.is_some(),
        "metadataWritten": true,
        "filesUpdated": mutations.files_updated,
        "filesDeleted": mutations.files_deleted,
        "nodesDeleted": or_before(mutations.nodes_deleted, before.nodes),
        "nodesInserted": mutations.nodes_inserted,
        "edgesDeleted": or_before(mutations.edges_deleted, before.edges),
        "edgesInserted": mutations.edges_inserted,
        "filesScanned": plan.sources.len(),
        "affectedFileCount": plan.affected.len(),
        "mutations": counts,
        "changedFiles": changed,
        "scannedFiles": plan.sources,
        "affectedFiles": plan.affected,
        "benchmark": {
            "repositoryFileCount": repository_files,
            "graphFileCount": before.files,
            "changedFileCount": changed.len(),
            "affectedFileCount": plan.affected.len(),
            "scannedFileCount": plan.sources.len(),
            "elapsedMs": (started.elapsed().as_secs_f64() * 1000.0).round() as u64,
            "peakRssBytes": memory::rss_bytes(),
            "rowCounts": { "nodes": count("nodes"), "edges": count("edges"), "files": count("files"), "ftsRows": count("nodes_fts") },
            "fallback": plan.fallback.is_some(),
            "batches": batches,
            "maxActiveProjects": 1,
            "memoryLimitMiB": memory::limit_mib()?,
        },
        "atomicity": {
            "transactionallyPublished": true,
            "rollbackOnFailure": true,
            "preservesUnchangedRows": true,
            "mutationCounts": counts,
        },
    });
    if let Some(reason) = plan.fallback {
        report["fallback"] = json!({ "reason": reason, "message": format!("full-scan fallback: {reason}") });
        report["fallbackReason"] = json!(reason);
    }
    Ok(report)
}

/// Whole number from an environment variable, or `None` when it is unset or blank.
fn whole_variable(name: &str, minimum: f64, expected: &str) -> Result<Option<usize>> {
    let raw = std::env::var(name).unwrap_or_default();
    if js::trim(&raw).is_empty() {
        return Ok(None);
    }
    let value = js::to_number(&raw);
    if value.fract() != 0.0 || !(minimum..=9_007_199_254_740_991.0).contains(&value) {
        return fail(format!("Usage: {name} must be a {expected} integer"));
    }
    Ok(Some(value as usize))
}

fn closure_budget() -> Result<Budget> {
    let owners = whole_variable("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", 0.0, "non-negative")?;
    let default = Budget::default();
    Ok(Budget { max_relationship_owners: owners.unwrap_or(default.max_relationship_owners), ..default })
}

fn file_ceiling() -> Result<usize> {
    Ok(whole_variable("REPO_GRAPH_UPDATE_MAX_FILES", 1.0, "positive")?.unwrap_or(10_000))
}
