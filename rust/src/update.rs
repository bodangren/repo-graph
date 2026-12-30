//! Incremental graph update (`update.ts`).

use crate::config::{self, Config};
use crate::db;
use crate::files;
use crate::incremental::{self, Budget, Closure};
use crate::js;
use crate::memory;
use crate::meta;
use crate::model::{Edge, Output, Result, Snapshot, fail};
use crate::reconcile::{self, Mutations, Scope};
use crate::scan;
use crate::schema;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Instant;

const EMPTY_INPUT: &str = "empty-input";
const MISSING_METADATA: &str = "missing-required-metadata";
const INCOMPATIBLE_SCHEMA: &str = "incompatible-schema";
const UNSAFE_RESOLUTION: &str = "unsafe-resolution";
const CLOSURE_TOO_LARGE: &str = "affected-closure-too-large";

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
}

/// Graph state before the update.
struct Before {
    is_conflict: bool,
    nodes: i64,
    edges: i64,
    files: i64,
}

/// Run the `update` command.
pub fn run(db_path: &str, paths: &[String], json: bool) -> Result<Output> {
    let root = db::open(db_path).and_then(|db| meta::project_root(&db)).ok().flatten().unwrap_or_else(|| ".".into());
    let root = js::resolve(&root);
    let config = config::load(&root, None)?.unwrap_or_default();
    let started = Instant::now();
    // Both limits are read before any work, so an invalid value never depends on the path that the update takes.
    let limits = Limits { closure: closure_budget()?, ceiling: file_ceiling()? };
    memory::check("update-load")?;
    let mut db = db::open(db_path)?;
    // Reach rows have long keys in four indexes; SQLite's 2 MiB default would write most pages several times.
    db.execute_batch("PRAGMA cache_size = -4096")?;
    let (before, reason) = inspect(&db, paths)?;
    if before.is_conflict {
        eprintln!("Graph state diverged — falling back to full scan");
    }
    let changed = incremental::normalize(paths);
    let plan = plan(&db, paths, &changed, &root, reason, &limits)?;
    let packages = incremental::package_map(&db, &root, &plan.sources)?;
    // The scan needs the memory more than the pages that planning has read.
    db.execute_batch("PRAGMA shrink_memory")?;
    let mut batches = 1;
    let snapshot = match plan.fallback {
        Some(reason) => {
            eprintln!("Update fallback fallback — full-scan fallback: {reason}");
            let (snapshot, count) = scan::scan_files(&plan.sources, &root, &packages)?;
            batches = count;
            snapshot
        }
        None => {
            eprintln!("Update bounded_scan started");
            scan::scan_bounded(&plan.sources, &root, &packages)?
        }
    };
    memory::release_freed();
    memory::check("update-scan")?;
    let mutations = publish(&mut db, snapshot, &config, &plan, &changed, &root)?;
    let report = report(&db, &before, &plan, &changed, &mutations, batches, started)?;
    eprintln!("Update complete completed");
    if json {
        return Ok(Output::success(js::stringify_pretty(&report)));
    }
    let number = |key: &str| report[key].as_i64().unwrap_or(0);
    let suffix = plan.fallback.map(|reason| format!(" [full-rescan fallback: {reason}]")).unwrap_or_default();
    eprintln!(
        "Updated {} files ({} → {} nodes, {} → {} edges){suffix}",
        number("filesUpdated"),
        number("nodesDeleted"),
        number("nodesInserted"),
        number("edgesDeleted"),
        number("edgesInserted")
    );
    Ok(Output::default())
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

/// Choose between the bounded closure and the full-scan fallback.
fn plan(
    db: &Connection,
    paths: &[String],
    changed: &[String],
    root: &str,
    mut reason: Option<&'static str>,
    limits: &Limits,
) -> Result<Plan> {
    let mut closure: Option<Closure> = None;
    if reason.is_none() {
        eprintln!("Update closure_discovery started — discovering bounded update closure");
        let found = incremental::discover(db, changed, limits.closure, root)?;
        let deleted: Vec<&String> = changed.iter().filter(|path| !files::exists(path)).collect();
        if !found.within_budget {
            reason = Some(if found.unsafe_reason.is_some() { UNSAFE_RESOLUTION } else { CLOSURE_TOO_LARGE });
            let message = found.unsafe_reason.as_deref().unwrap_or("affected closure exceeded safety budget");
            eprintln!("Update fallback fallback — {message}");
        } else if incremental::leaves_stale_edges(db, &deleted, &found)? {
            reason = Some(UNSAFE_RESOLUTION);
            eprintln!("Update fallback fallback — a deleted file keeps edges from files outside the scanned closure");
        } else {
            eprintln!("Update closure_discovery completed");
        }
        closure = Some(found);
    }
    if reason == Some(CLOSURE_TOO_LARGE) {
        let limit = limits.ceiling + 1;
        closure = Some(incremental::discover(db, changed, Budget { max_files: limit, max_relationship_owners: limit, ..Budget::default() }, root)?);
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
        sources = incremental::normalize(&sources);
        affected.extend(changed.iter().cloned());
        affected = incremental::normalize(&affected);
    }
    sources.retain(|path| files::exists(path));
    if reason.is_some() {
        let ceiling = limits.ceiling;
        if sources.len() > ceiling {
            return fail(format!("update closure exceeds REPO_GRAPH_UPDATE_MAX_FILES={ceiling}; run repo-graph scan"));
        }
    }
    Ok(Plan { fallback: reason, sources, affected })
}

/// Generate the configured edges and replace the affected rows.
fn publish(db: &mut Connection, mut snapshot: Snapshot, config: &Config, plan: &Plan, changed: &[String], root: &str) -> Result<Mutations> {
    let types = config::configured_types(&config.custom_edges);
    let custom = if config.custom_edges.is_empty() { Vec::new() } else { custom_edges(db, &snapshot, config, plan)? };
    let is_bounded = plan.fallback.is_none();
    if is_bounded {
        eprintln!("Update bounded_scan completed");
    } else if !types.is_empty() {
        snapshot.edges.extend(custom.iter().cloned());
    }
    memory::check("reach-rebuild")?;
    if is_bounded {
        eprintln!("Update persistence started");
    }
    let configured = (!types.is_empty()).then_some((types.as_slice(), custom.as_slice()));
    let mutations = reconcile::apply(db, snapshot, &Scope { root, reconciled: &plan.affected, changed, configured })?;
    if is_bounded {
        eprintln!("Update persistence completed");
    }
    Ok(mutations)
}

fn custom_edges(db: &Connection, snapshot: &Snapshot, config: &Config, plan: &Plan) -> Result<Vec<Edge>> {
    let stored = config::stored_candidates(db, &config.custom_edges)?;
    let candidates = reconcile::merge_candidates(stored, &snapshot.nodes, &plan.affected);
    let mut imports: Vec<(Arc<str>, Arc<str>)> = db::rows(db, "SELECT source, target FROM edges WHERE type = 'imports'", [], |row| {
        Ok((db::required(row, 0)?.into(), db::required(row, 1)?.into()))
    })?;
    imports.extend(snapshot.edges.iter().filter(|edge| edge.kind == "imports").map(|edge| (edge.source.clone(), edge.target.clone())));
    config::apply(&candidates, &config.custom_edges, &imports)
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
