//! Graph changes behind a git diff (`diff.ts`).

use crate::affected;
use crate::cli::DiffArgs;
use crate::db;
use crate::files;
use crate::git;
use crate::incremental::{self, Budget};
use crate::js;
use crate::meta::{self, Freshness};
use crate::model::{Edge, Node, Output, Result, exit, fail};
use crate::reach;
use crate::scan;
use rusqlite::Connection;
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Map, Value, json};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

/// Modified files that one run parses; the rest get no counts.
const PARSE_BUDGET: usize = 500;
const CLOSURE_BUDGET: Budget = Budget { max_files: 2000, max_depth: 3, max_relationship_owners: 1000 };
const MAX_DEPTH: f64 = 10.0;

/// Run the `diff` command.
pub fn run(args: &DiffArgs) -> Result<Output> {
    let refuse = |message: String| {
        eprintln!("{message}");
        Ok(Output::new("", exit::AMBIGUOUS))
    };
    if !files::exists(&args.db) {
        return refuse(format!("Database not found: {}", args.db));
    }
    let db = db::open_readonly(&args.db)?;
    let Some(root) = meta::project_root(&db)?.filter(|root| !root.is_empty()) else { return refuse("no project root".into()) };
    if git::run(&["rev-parse", "--is-inside-work-tree"], &root).is_none_or(|text| js::trim(&text) != "true") {
        return refuse(format!("not inside a git work tree: {root}"));
    }
    let sha = match git::resolve_ref(&args.reference, &root) {
        Ok(sha) => sha,
        Err(message) => return refuse(message),
    };
    let mut command = vec!["diff", "-z", "--name-status", "-M", "--relative", &sha];
    command.extend(args.committed.then_some("HEAD"));
    command.push("--");
    let Some(names) = git::run(&command, &root) else { return fail(format!("Git diff failed for ref {}.", args.reference)) };
    let (changes, ignored) = parse_changes(&root, &names);
    let mut report = match classify(&db, &root, changes)? {
        Ok(report) => report,
        Err(message) => return refuse(message),
    };

    let mut depth = args.depth.unwrap_or(1.0);
    if depth > MAX_DEPTH {
        depth = MAX_DEPTH;
        report.warnings.push("Diff depth exceeds 10; clamped to 10.".into());
    }
    let has_stale = add_stale_warnings(&mut report, &args.db);
    for warning in &report.warnings {
        eprintln!("{warning}");
    }
    let blast = blast_radius(&db, &root, &report.files, depth, args.scope.as_deref())?;
    let text = if args.json { render_json(&report, &blast, args, depth, ignored) } else { render_text(&report, &blast, ignored) };
    Ok(Output::new(text, if args.strict && has_stale { exit::NOT_FOUND } else { exit::SUCCESS }))
}

/// One changed TypeScript path as git reports it, relative to the project root.
#[derive(Debug, PartialEq)]
struct Change {
    path: String,
    git_status: char,
    renamed_from: Option<String>,
}

/// Read `git diff -z --name-status` output; the count is the number of paths that are not TypeScript.
fn parse_changes(root: &str, text: &str) -> (Vec<Change>, usize) {
    let relative = |path: &str| js::relative(root, &js::resolve_from(root, path));
    let mut changes = Vec::new();
    let mut ignored = 0;
    let mut add = |path: String, git_status: char, renamed_from: Option<String>| {
        if path.ends_with(".ts") || path.ends_with(".tsx") {
            changes.push(Change { path, git_status, renamed_from });
        } else {
            ignored += 1;
        }
    };
    let mut fields = text.split('\0');
    while let Some(status) = fields.next().filter(|status| !status.is_empty()) {
        let Some(path) = fields.next().map(relative) else { break };
        match status.chars().next() {
            Some('R' | 'C') => {
                let Some(new_path) = fields.next().map(relative) else { break };
                add(path.clone(), 'D', None);
                add(new_path, 'A', Some(path));
            }
            Some(code @ ('A' | 'M' | 'D' | 'T')) => add(path, code, None),
            _ => {}
        }
    }
    changes.sort_by(|left, right| js::utf16_compare(&left.path, &right.path));
    (changes, ignored)
}

/// State of a changed path in the graph and on disk.
#[derive(Clone, Copy, PartialEq)]
enum Status {
    Modified,
    Added,
    Removed,
}

impl Status {
    fn label(self) -> &'static str {
        match self {
            Status::Modified => "modified",
            Status::Added => "added",
            Status::Removed => "removed",
        }
    }
}

/// Graph rows that a rescan would add, remove, and change.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
struct Counts {
    nodes_added: usize,
    nodes_removed: usize,
    nodes_changed: usize,
    edges_added: usize,
    edges_removed: usize,
}

/// Row counts of one file, or why there are none.
#[derive(Clone, Copy, PartialEq)]
enum Delta {
    Counts(Counts),
    ScanCurrent,
    OverBudget,
    UnsafePath,
}

impl Delta {
    fn reason(self) -> Option<&'static str> {
        match self {
            Delta::Counts(_) => None,
            Delta::ScanCurrent => Some("scan-current"),
            Delta::OverBudget => Some("over-budget"),
            Delta::UnsafePath => Some("unsafe-path"),
        }
    }
}

struct DiffFile {
    change: Change,
    absolute: String,
    status: Status,
    delta: Delta,
}

/// Changed files that the graph or the disk knows.
struct Report {
    files: Vec<DiffFile>,
    unknown: usize,
    warnings: Vec<String>,
}

struct StoredNode {
    id: String,
    span: Option<i64>,
    summary: Option<String>,
    documentation: Option<String>,
    tags: Option<String>,
}

struct StoredEdge {
    source: String,
    target: String,
    kind: String,
    direction: String,
    weight: f64,
    metadata: String,
}

/// Graph rows that one file owns.
struct Stored {
    nodes: Vec<StoredNode>,
    edges: Vec<StoredEdge>,
}

impl Stored {
    fn read(db: &Connection, path: &str) -> Result<Self> {
        let sql = "SELECT id, line_end - line_start, summary, documentation, tags FROM nodes WHERE file_path = ? ORDER BY id";
        let nodes = db::rows(db, sql, [path], |row| {
            Ok(StoredNode {
                id: db::required(row, 0)?,
                span: row.get(1)?,
                summary: db::text(row, 2)?,
                documentation: db::text(row, 3)?,
                tags: db::text(row, 4)?,
            })
        })?;
        let sql = "SELECT e.source, e.target, e.type, e.direction, e.weight, e.metadata FROM edges e JOIN nodes n ON n.id = e.source
          WHERE n.file_path = ? ORDER BY e.source, e.target, e.type, e.direction";
        let edges = db::rows(db, sql, [path], |row| {
            Ok(StoredEdge {
                source: db::required(row, 0)?,
                target: db::required(row, 1)?,
                kind: db::required(row, 2)?,
                direction: db::required(row, 3)?,
                weight: row.get::<_, Option<f64>>(4)?.unwrap_or(0.5),
                metadata: db::required(row, 5)?,
            })
        })?;
        Ok(Self { nodes, edges })
    }

    /// Count the differences to freshly scanned rows of the same file.
    fn compare(&self, nodes: &[&Node], edges: &[&Edge]) -> Counts {
        let old: FxHashMap<&str, &StoredNode> = self.nodes.iter().map(|node| (node.id.as_str(), node)).collect();
        let fresh: FxHashSet<&str> = nodes.iter().map(|node| &*node.id).collect();
        let mut counts = Counts { nodes_removed: old.keys().filter(|id| !fresh.contains(**id)).count(), ..Counts::default() };
        for node in nodes {
            match old.get(&*node.id) {
                None => counts.nodes_added += 1,
                Some(stored) if !stored.matches(node) => counts.nodes_changed += 1,
                Some(_) => {}
            }
        }
        let old: FxHashSet<_> = self
            .edges
            .iter()
            .map(|edge| (&*edge.source, &*edge.target, &*edge.kind, &*edge.direction, edge.weight.to_bits(), &*edge.metadata))
            .collect();
        let fresh: FxHashSet<_> = edges
            .iter()
            .map(|edge| (&*edge.source, &*edge.target, &*edge.kind, "forward", 1f64.to_bits(), edge.metadata.as_deref().unwrap_or_default()))
            .collect();
        counts.edges_added = fresh.difference(&old).count();
        counts.edges_removed = old.difference(&fresh).count();
        counts
    }
}

impl StoredNode {
    /// Compare everything but the position, so that moved code is not a change.
    fn matches(&self, node: &Node) -> bool {
        let span = node.line_start.zip(node.line_end).map(|(start, end)| i64::from(end) - i64::from(start));
        self.span == span && self.summary == node.summary && self.documentation == node.documentation && self.tags == node.tags
    }
}

/// Files that are safe to read: regular files whose real path is below the real project root.
struct SafePaths(Option<PathBuf>);

impl SafePaths {
    fn new(root: &str) -> Self {
        Self(std::fs::canonicalize(root).ok())
    }

    fn contains(&self, path: &str) -> bool {
        std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file())
            && self.0.as_ref().is_some_and(|root| std::fs::canonicalize(path).is_ok_and(|real| real.starts_with(root)))
    }
}

/// Whether the target of a link has the size and time that the graph recorded.
fn link_is_current(db: &Connection, path: &str) -> bool {
    if !Path::new(path).is_file() {
        return false;
    }
    let stored = db::first(db, "SELECT size, modified_at FROM files WHERE path = ?", [path], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)));
    stored.is_ok_and(|stored| stored.is_some() && stored == files::stat(path))
}

/// Compare every changed file with its stored rows; the inner `Err` says why the run needs a new scan instead.
fn classify(db: &Connection, root: &str, changes: Vec<Change>) -> Result<Result<Report, String>> {
    let safe = SafePaths::new(root);
    let mut report = Report { files: Vec::new(), unknown: 0, warnings: Vec::new() };
    // Files to parse, by index in the report.
    let mut pending: Vec<(usize, Stored)> = Vec::new();
    let mut modified = 0;
    for change in changes {
        let absolute = js::resolve_from(root, &change.path);
        let stored = Stored::read(db, &absolute)?;
        let on_disk = std::fs::symlink_metadata(&absolute).ok();
        let status = match (&on_disk, stored.nodes.is_empty()) {
            (None, true) => {
                report.unknown += 1;
                continue;
            }
            (None, false) => Status::Removed,
            (Some(_), true) => Status::Added,
            (Some(_), false) => Status::Modified,
        };
        let is_current = || {
            if on_disk.as_ref().is_some_and(|metadata| metadata.is_symlink()) {
                link_is_current(db, &absolute)
            } else {
                safe.contains(&absolute) && meta::file_freshness(db, &absolute) == Freshness::Current
            }
        };
        let delta = if status == Status::Removed {
            Delta::Counts(Counts { nodes_removed: stored.nodes.len(), edges_removed: stored.edges.len(), ..Counts::default() })
        } else if status == Status::Modified && is_current() {
            Delta::ScanCurrent
        } else if !safe.contains(&absolute) {
            Delta::UnsafePath
        } else if status == Status::Modified && modified >= PARSE_BUDGET {
            Delta::OverBudget
        } else {
            modified += usize::from(status == Status::Modified);
            pending.push((report.files.len(), stored));
            Delta::Counts(Counts::default())
        };
        report.files.push(DiffFile { change, absolute, status, delta });
    }

    let changed: Vec<String> = pending.iter().map(|(index, _)| report.files[*index].absolute.clone()).collect();
    let closure = incremental::discover(db, &changed, CLOSURE_BUDGET, root)?;
    if !closure.within_budget {
        let reason = closure.unsafe_reason.as_deref().unwrap_or("closure limit");
        return Ok(Err(format!("diff budget exceeded: 2000 files, depth 3, 1000 relationship owners ({reason})")));
    }
    let selected: Vec<String> = closure.scanned.into_iter().filter(|path| safe.contains(path)).collect();
    if !selected.is_empty() {
        count_differences(root, selected, &pending, &mut report.files)?;
    }

    let paths = |delta: Delta| report.files.iter().filter(move |file| file.delta == delta).map(|file| printable(&file.change.path));
    let over_budget: Vec<String> = paths(Delta::OverBudget).collect();
    let mut warnings = Vec::new();
    if !over_budget.is_empty() {
        warnings.push(format!("Diff parse budget {PARSE_BUDGET} exceeded; over-budget skipped: {}", over_budget.join(", ")));
    }
    warnings.extend(paths(Delta::UnsafePath).map(|path| format!("Diff skipped unsafe path: {path}")));
    report.warnings = warnings;
    Ok(Ok(report))
}

/// Scan the selected files and set the counts of the pending ones.
fn count_differences(root: &str, selected: Vec<String>, pending: &[(usize, Stored)], files: &mut [DiffFile]) -> Result<()> {
    let config = js::resolve_from(root, "tsconfig.json");
    let (snapshot, _) = scan::scan_configured(files::exists(&config).then_some(config.as_str()), Some(selected))?;
    let mut rows: FxHashMap<&str, (Vec<&Node>, Vec<&Edge>)> =
        pending.iter().map(|(index, _)| (files[*index].absolute.as_str(), Default::default())).collect();
    let mut owners: FxHashMap<&str, &str> = FxHashMap::default();
    for node in &snapshot.nodes {
        if let Some((nodes, _)) = rows.get_mut(&*node.file_path) {
            nodes.push(node);
            owners.insert(&node.id, &node.file_path);
        }
    }
    for edge in &snapshot.edges {
        if let Some((_, edges)) = owners.get(&*edge.source).and_then(|path| rows.get_mut(path)) {
            edges.push(edge);
        }
    }
    let counts: Vec<Counts> = pending
        .iter()
        .map(|(index, stored)| {
            let (nodes, edges) = &rows[files[*index].absolute.as_str()];
            stored.compare(nodes, edges)
        })
        .collect();
    for ((index, _), counts) in pending.iter().zip(counts) {
        files[*index].delta = Delta::Counts(counts);
    }
    Ok(())
}

/// Warn about files whose stored rows are old or cannot be compared; true when a file is stale.
fn add_stale_warnings(report: &mut Report, db_path: &str) -> bool {
    let db_path = shell_quote(db_path);
    let mut has_stale = false;
    let mut current: Vec<&DiffFile> = Vec::new();
    for file in report.files.iter().filter(|file| file.status == Status::Modified) {
        let counts = match file.delta {
            Delta::UnsafePath => continue,
            Delta::ScanCurrent => {
                current.push(file);
                continue;
            }
            Delta::OverBudget => std::array::from_fn(|_| "null".to_string()),
            Delta::Counts(counts) => {
                [counts.nodes_added, counts.nodes_removed, counts.nodes_changed, counts.edges_added, counts.edges_removed].map(|count| count.to_string())
            }
        };
        has_stale = true;
        let [added, removed, changed, edges_added, edges_removed] = counts;
        report.warnings.push(format!(
            "Diff stale file {}; counts: nodes added {added}, removed {removed}, changed {changed}; edges added {edges_added}, removed {edges_removed}. \
             The graph may miss other changes. Refresh with repo-graph update {db_path} {}.",
            printable(&file.change.path),
            shell_quote(&file.absolute),
        ));
    }
    if !current.is_empty() {
        let paths: Vec<String> = current.iter().map(|file| printable(&file.change.path)).collect();
        let quoted: Vec<String> = current.iter().map(|file| shell_quote(&file.absolute)).collect();
        report.warnings.push(format!(
            "Diff scan-current files {}; counts are null. Refresh with repo-graph update {db_path} {}.",
            paths.join(", "),
            quoted.join(" ")
        ));
    }
    has_stale
}

/// Files that depend on one changed file.
struct Blast<'f> {
    file: &'f str,
    /// Dependent path and whether it is a test, by path.
    dependents: Vec<(String, bool)>,
}

/// Dependents of every changed file, largest group first. Nothing in the graph can depend on an added file.
fn blast_radius<'f>(db: &Connection, root: &str, files: &'f [DiffFile], depth: f64, scope: Option<&str>) -> Result<Vec<Blast<'f>>> {
    let reach_ready = files.iter().any(|file| file.status != Status::Added) && reach::can_use(db, depth)?;
    let options = affected::Options { root: Some(root), depth, tests_only: false, filter: None, reach_ready: Some(reach_ready), routes: false };
    let mut blast = Vec::with_capacity(files.len());
    for file in files {
        let path = file.change.path.as_str();
        let entries = if file.status == Status::Added { Vec::new() } else { affected::compute(db, std::slice::from_ref(&file.absolute), &options)? };
        let mut dependents: Vec<(String, bool)> = entries
            .into_iter()
            .map(|entry| entry.path.strip_prefix("./").map(str::to_string).unwrap_or(entry.path))
            .filter(|dependent| dependent != path && scope.is_none_or(|scope| dependent.starts_with(scope)))
            .map(|dependent| {
                let is_test = affected::is_test_file(&dependent);
                (dependent, is_test)
            })
            .collect();
        dependents.sort_by(|left, right| js::utf16_compare(&left.0, &right.0));
        blast.push(Blast { file: path, dependents });
    }
    blast.sort_by(|left, right| right.dependents.len().cmp(&left.dependents.len()).then_with(|| js::utf16_compare(left.file, right.file)));
    Ok(blast)
}

fn totals(files: &[DiffFile]) -> Counts {
    let mut total = Counts::default();
    for file in files {
        if let Delta::Counts(counts) = file.delta {
            total.nodes_added += counts.nodes_added;
            total.nodes_removed += counts.nodes_removed;
            total.nodes_changed += counts.nodes_changed;
            total.edges_added += counts.edges_added;
            total.edges_removed += counts.edges_removed;
        }
    }
    total
}

fn render_json(report: &Report, blast: &[Blast], args: &DiffArgs, depth: f64, ignored: usize) -> String {
    let counts_json = |counts: Counts| {
        (
            json!({ "added": counts.nodes_added, "removed": counts.nodes_removed, "changed": counts.nodes_changed }),
            json!({ "added": counts.edges_added, "removed": counts.edges_removed }),
        )
    };
    let files: Vec<Value> = report
        .files
        .iter()
        .map(|file| {
            let mut out = Map::new();
            out.insert("path".into(), json!(file.change.path));
            out.insert("gitStatus".into(), json!(file.change.git_status));
            if let Some(old) = &file.change.renamed_from {
                out.insert("renamedFrom".into(), json!(old));
            }
            out.insert("status".into(), json!(file.status.label()));
            let (nodes, edges) = match file.delta {
                Delta::Counts(counts) => counts_json(counts),
                _ => (json!({ "added": null, "removed": null, "changed": null }), json!({ "added": null, "removed": null })),
            };
            out.insert("nodes".into(), nodes);
            out.insert("edges".into(), edges);
            if let Some(reason) = file.delta.reason() {
                out.insert("deltaReason".into(), json!(reason));
            }
            Value::Object(out)
        })
        .collect();
    let blast: Vec<Value> = blast
        .iter()
        .map(|entry| {
            let dependents: Vec<Value> =
                entry.dependents.iter().map(|(path, is_test)| json!({ "path": path, "group": if *is_test { "test" } else { "source" } })).collect();
            json!({ "file": entry.file, "dependentCount": dependents.len(), "dependents": dependents })
        })
        .collect();
    let (nodes, edges) = counts_json(totals(&report.files));
    let mut out = json!({
        "ref": args.reference,
        "committed": args.committed,
        "files": files,
        "unknown": report.unknown,
        "ignored": ignored,
        "totals": { "nodes": nodes, "edges": edges },
        "blastRadius": blast,
        "depth": depth,
    });
    if let Some(scope) = &args.scope {
        out["scope"] = json!(scope);
    }
    out["warnings"] = json!(report.warnings);
    js::stringify(&out)
}

fn render_text(report: &Report, blast: &[Blast], ignored: usize) -> String {
    let mut out = String::new();
    for file in &report.files {
        let _ = write!(out, "{}: {}", printable(&file.change.path), file.status.label());
        if let Some(old) = &file.change.renamed_from {
            let _ = write!(out, " (renamed from {})", printable(old));
        }
        if let Some(reason) = file.delta.reason() {
            let _ = write!(out, " ({reason})");
        }
        out.push('\n');
    }
    let total = totals(&report.files);
    let _ = write!(
        out,
        "Ignored: {ignored}\nUnknown: {}\nTotals: nodes added {}, removed {}, changed {}; edges added {}, removed {}",
        report.unknown, total.nodes_added, total.nodes_removed, total.nodes_changed, total.edges_added, total.edges_removed
    );
    for entry in blast {
        let _ = write!(out, "\n{}: {} dependents", printable(entry.file), entry.dependents.len());
        for (title, tests) in [("source", false), ("tests", true)] {
            let group: Vec<&String> = entry.dependents.iter().filter(|(_, is_test)| *is_test == tests).map(|(path, _)| path).collect();
            if group.is_empty() {
                continue;
            }
            let _ = write!(out, "\n{title} ({}):", group.len());
            for path in group {
                let _ = write!(out, "\n  {}", printable(path));
            }
        }
    }
    out
}

/// Path with its control characters escaped, for output that people read.
fn printable(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for ch in path.chars() {
        if ch.is_control() {
            let _ = write!(out, "\\u{:04x}", u32::from(ch));
        } else {
            out.push(ch);
        }
    }
    out
}

/// Printable path as one shell word.
fn shell_quote(path: &str) -> String {
    format!("'{}'", printable(path).replace('\'', "'\\''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_name_status_output() {
        let (changes, ignored) = parse_changes("/p", "M\0b.ts\0R087\0z.ts\0a.tsx\0A\0c.md\0U\0d.ts\0T\0e.ts\0");
        let seen: Vec<(&str, char, Option<&str>)> =
            changes.iter().map(|change| (change.path.as_str(), change.git_status, change.renamed_from.as_deref())).collect();
        assert_eq!(seen, [("a.tsx", 'A', Some("z.ts")), ("b.ts", 'M', None), ("e.ts", 'T', None), ("z.ts", 'D', None)]);
        assert_eq!(ignored, 1);
        assert_eq!(parse_changes("/p", ""), (Vec::new(), 0));
    }

    #[test]
    fn quotes_paths_for_people_and_shells() {
        assert_eq!(printable("a\nb\u{7f}\u{85}é"), "a\\u000ab\\u007f\\u0085é");
        assert_eq!(shell_quote("it's"), "'it'\\''s'");
    }

    #[test]
    fn counts_moved_code_as_unchanged() {
        let node = |id: &str, start: u32, end: u32| Node { id: id.into(), line_start: Some(start), line_end: Some(end), ..Node::default() };
        let stored = |id: &str, span: i64| StoredNode { id: id.into(), span: Some(span), summary: None, documentation: None, tags: None };
        let old = Stored { nodes: vec![stored("a", 2), stored("b", 2), stored("c", 2)], edges: Vec::new() };
        let (moved, longer, added) = (node("a", 5, 7), node("b", 1, 9), node("d", 1, 1));
        let edge = Edge { source: "a".into(), target: "b".into(), kind: "calls".into(), metadata: None };
        let counts = old.compare(&[&moved, &longer, &added], &[&edge, &edge]);
        assert_eq!(counts, Counts { nodes_added: 1, nodes_removed: 1, nodes_changed: 1, edges_added: 1, edges_removed: 0 });
    }
}
