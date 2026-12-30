//! Pre-commit check of one exported symbol (`verify.ts`).

mod classify;
mod guards;
mod snapshot;

use crate::cli::VerifyArgs;
use crate::db;
use crate::files;
use crate::git;
use crate::js;
use crate::meta;
use crate::model::{IMPACT_TRAVERSAL_EDGE_TYPES, Output, Result, TYPE_EDGE_TYPES, exit, fail};
use crate::reach;
use crate::resolve;
use crate::schema::SCHEMA_VERSION;
use classify::{Change, Verdict, classify};
use guards::Guard;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, params_from_iter};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Value, json};
use snapshot::{AliasKind, Snapshot};
use std::cell::RefCell;
use std::process::{Command, Stdio};

const SYMBOL_TYPES: [&str; 5] = ["function", "class", "interface", "type_alias", "variable"];

/// The types of the unresolved rows that hold the name of a base declaration.
const INHERITANCE_EDGE_TYPES: [&str; 2] = ["implements", "extends"];

/// Default caller depth.
const DEFAULT_DEPTH: f64 = 3.0;

/// Largest git output that the command accepts.
const MAX_GIT_OUTPUT: usize = 64 * 1024 * 1024;

const UNKNOWN_CONSUMERS: &str =
    "not all type consumers are in the graph: coverage unknown. Check the type consumers with the compiler (tsc --noEmit)";

/// A declaration that can be verified. A new export of a diff has no graph node yet.
struct Symbol {
    id: String,
    kind: String,
    name: String,
    file: String,
    tags: Option<String>,
}

impl Symbol {
    const NEW: &str = "new";

    fn is_new(&self) -> bool {
        self.kind == Self::NEW
    }

    /// The graph does not hold every use of these kinds, so an empty caller list proves nothing.
    fn has_unseen_consumers(&self) -> bool {
        matches!(self.kind.as_str(), "class" | "interface" | "type_alias")
    }
}

/// A caller within the requested depth.
struct Caller {
    file: String,
    symbol: String,
    depth: i64,
    absolute: String,
}

/// Run the `verify` command.
pub fn run(args: &VerifyArgs) -> Result<Output> {
    if !files::exists(&args.db) {
        let message = format!("Database not found: {}", args.db);
        if args.json {
            return Ok(Output::new(js::stringify(&json!({ "error": message })), exit::NOT_FOUND));
        }
        eprintln!("{message}");
        return Ok(Output::new("", exit::NOT_FOUND));
    }
    let db = db::open_readonly(&args.db)?;
    Verifier::new(&db, args)?.run()
}

/// State shared by the steps of one check.
struct Verifier<'v> {
    db: &'v Connection,
    args: &'v VerifyArgs,
    root: Option<String>,
    paths: Canonicalizer,
}

impl<'v> Verifier<'v> {
    fn new(db: &'v Connection, args: &'v VerifyArgs) -> Result<Self> {
        let root = meta::project_root(db)?.filter(|root| !root.is_empty());
        Ok(Self { db, args, paths: Canonicalizer { root: root.clone().unwrap_or_else(|| ".".into()), cache: RefCell::default() }, root })
    }

    fn run(&self) -> Result<Output> {
        let args = self.args;
        if args.symbol.is_empty() {
            return self.usage("A symbol name is required.");
        }
        let depth = args.depth.unwrap_or(DEFAULT_DEPTH);
        if depth.fract() != 0.0 || depth < 1.0 {
            return self.usage("The depth must be a whole number of 1 or more.");
        }
        if let Some(version) = meta::metadata(self.db)?.and_then(|map| map.get("schemaVersion").cloned())
            && version != SCHEMA_VERSION
        {
            return self.usage(&format!("The graph schema version is {}. Run repo-graph scan again.", js_text(&version)));
        }

        let mut changed: Vec<String> = args.changed.iter().map(|file| self.paths.canonical(file)).collect();
        let mut revision = "HEAD".to_string();
        if let Some(reference) = &args.diff {
            let Some(root) = &self.root else { return self.usage("The project root is unknown. Cannot run git diff.") };
            revision = match git::resolve_ref(reference, root) {
                Ok(sha) => sha,
                Err(message) => return self.usage(&message),
            };
            let Some(names) = git::run(&["diff", "-z", "--name-only", "--relative", &revision, "--"], root) else {
                return self.usage(&format!("Git diff failed for ref {reference}."));
            };
            changed = names.split('\0').filter(|name| !name.is_empty()).map(|name| self.paths.canonical(name)).collect();
        }

        let mut candidates = self.candidates(&revision, &changed)?;
        if candidates.len() > 1 {
            return Ok(self.ambiguous(&candidates));
        }
        let Some(symbol) = candidates.pop() else {
            return self.usage(&format!("Symbol not found: {}. Only exported declarations can be verified.", args.symbol));
        };
        let file = self.paths.canonical(&symbol.file);
        // The defining file is part of a proposed change, even when the caller omits it.
        if args.diff.is_none() && !changed.contains(&file) {
            changed.push(file.clone());
        }
        let changed_set: FxHashSet<&str> = changed.iter().map(String::as_str).collect();

        // Graph data of any other file that changed after the scan is unreliable.
        let stale = meta::stale_files(self.db);
        let stale_paths: FxHashSet<String> = stale.iter().map(|entry| self.paths.canonical(&entry.path)).collect();
        let mut unexpected: Vec<&String> = stale_paths.iter().filter(|path| **path != file && !changed_set.contains(path.as_str())).collect();
        if !unexpected.is_empty() {
            unexpected.sort_by(|left, right| js::utf16_compare(left, right));
            return Ok(self.stale(&unexpected));
        }

        let (change, reason) = match self.classify_change(&symbol, &file, &revision, stale_paths.contains(&file))? {
            Ok(verdict) => verdict,
            Err(message) => return self.usage(&message),
        };

        // A reason can quote the source, for example a parameter pattern with its default.
        let is_env = files::is_env_file(&symbol.file) || files::is_env_file(&file);
        let reason = if is_env && !reason.is_empty() { files::ENV_TEXT.into() } else { reason };

        let callers = if symbol.is_new() { Vec::new() } else { self.describe(&self.callers(&symbol, depth)?)? };
        let uncovered: Vec<&Caller> =
            callers.iter().filter(|caller| !changed_set.contains(self.paths.canonical(&caller.absolute).as_str())).collect();
        let (direct, transitive): (Vec<&Caller>, Vec<&Caller>) = uncovered.into_iter().partition(|caller| caller.depth == 1);

        let guards_path = args.guards.clone().unwrap_or_else(|| guards::default_path(&args.db));
        let rules = if guards_path.is_empty() { Ok(Vec::new()) } else { guards::load(&guards_path, args.guards.is_some()) };
        let rules = match rules {
            Ok(rules) => rules,
            Err(message) => return self.usage(&message),
        };
        let guards = guards::evaluate(self.db, rules, &changed, self.canonical_root().as_deref())?;

        let is_guard_failed = guards.iter().any(|guard| !guard.pass);
        let is_breaking = change == Change::Breaking;
        let (verdict, code) = if is_guard_failed || (is_breaking && !direct.is_empty()) {
            ("fail", exit::NOT_FOUND)
        } else if is_breaking && symbol.has_unseen_consumers() && (callers.is_empty() || self.can_have_other_users(&symbol)?) {
            ("unknown", exit::AMBIGUOUS)
        } else {
            ("pass", exit::SUCCESS)
        };
        let report = Report {
            symbol: &symbol.name,
            file: self.relative(&symbol.file),
            change,
            reason,
            callers: callers.iter().collect(),
            direct,
            transitive,
            guards,
            verdict,
            stale: self.sorted_relative(stale.iter()),
            missing: self.sorted_relative(stale.iter().filter(|entry| entry.reason == meta::StaleReason::Deleted)),
            checked_at: self.checked_at()?,
        };
        Ok(Output::new(if args.json { report.json() } else { report.text() }, code))
    }

    /// Output of an error that the caller can fix.
    fn usage(&self, message: &str) -> Result<Output> {
        let text = if self.args.json { js::stringify(&json!({ "error": message })) } else { message.to_string() };
        Ok(Output::new(text, exit::AMBIGUOUS))
    }

    fn ambiguous(&self, candidates: &[Symbol]) -> Output {
        let text = if self.args.json {
            let described: Vec<Value> = candidates
                .iter()
                .map(|symbol| json!({ "id": symbol.id, "symbol": symbol.name, "type": symbol.kind, "file": self.relative(&symbol.file) }))
                .collect();
            js::stringify(&json!({ "error": "The symbol name is ambiguous.", "candidates": described }))
        } else {
            let lines: String =
                candidates.iter().map(|symbol| format!("\n  {}  {}  {}", symbol.kind, self.relative(&symbol.file), symbol.id)).collect();
            format!("The symbol name is ambiguous. Use --file to choose one:{lines}")
        };
        Output::new(text, exit::AMBIGUOUS)
    }

    fn stale(&self, paths: &[&String]) -> Output {
        let root = self.canonical_root();
        let shown: Vec<String> = paths.iter().map(|path| resolve::relative(path, root.as_deref())).collect();
        let message = format!(
            "The graph is stale for {} file(s) outside the changed set: {}. Run repo-graph update <db> <file...>, then verify again.",
            shown.len(),
            shown[..shown.len().min(5)].join(", ")
        );
        let text = if self.args.json { js::stringify(&json!({ "error": message, "stale": shown })) } else { message };
        Output::new(text, exit::AMBIGUOUS)
    }

    fn relative(&self, path: &str) -> String {
        resolve::relative(path, self.root.as_deref())
    }

    fn sorted_relative<'s>(&self, stale: impl Iterator<Item = &'s meta::StaleFile>) -> Vec<String> {
        let mut paths: Vec<String> = stale.map(|entry| self.relative(&entry.path)).collect();
        paths.sort_by(|left, right| js::utf16_compare(left, right));
        paths
    }

    fn canonical_root(&self) -> Option<String> {
        self.root.as_deref().map(|root| self.paths.canonical(root))
    }

    /// Time of the last scan: the stored metadata, or the newest file record.
    fn checked_at(&self) -> Result<Value> {
        let newest = db::first(self.db, "SELECT MAX(indexed_at) AS indexed_at FROM files", [], |row| {
            Ok(match row.get_ref(0)? {
                ValueRef::Integer(value) => Value::from(value),
                ValueRef::Real(value) => Value::from(value),
                _ => Value::from(0),
            })
        })?;
        let stored = meta::metadata(self.db)?.and_then(|map| map.get("lastIndexedAt").cloned()).filter(|value| !value.is_null());
        Ok(stored.or(newest).unwrap_or_else(|| Value::from(0)))
    }

    /// Exported declarations that match the symbol name or node id and the `--file` filter.
    fn candidates(&self, revision: &str, changed: &[String]) -> Result<Vec<Symbol>> {
        let name = &self.args.symbol;
        let mut candidates = Vec::new();
        for symbol in find_symbols(self.db, name)? {
            if self.is_exported(&symbol, revision)? {
                candidates.push(symbol);
            }
        }
        // A new export has no graph node yet. In diff mode, find it in the changed files.
        if self.args.diff.is_some() {
            let mut known: FxHashSet<String> = candidates.iter().map(|symbol| self.paths.canonical(&symbol.file)).collect();
            for file in changed.iter().filter(|file| is_source_file(file)) {
                if !known.contains(file) && self.working_export(file, name)?.is_some() {
                    known.insert(file.clone());
                    let (id, kind) = (format!("new:{file}"), Symbol::NEW.to_string());
                    candidates.push(Symbol { id, kind, name: name.clone(), file: file.clone(), tags: None });
                }
            }
        }
        if let Some(wanted) = self.args.file.as_ref().filter(|file| !file.is_empty()) {
            let wanted = self.paths.canonical(wanted);
            candidates.retain(|symbol| self.paths.canonical(&symbol.file) == wanted);
        }
        Ok(candidates)
    }

    /// A declaration counts when the scan tagged it, or when the working tree or the base revision exports it.
    fn is_exported(&self, symbol: &Symbol, revision: &str) -> Result<bool> {
        let tags: Value =
            symbol.tags.as_ref().filter(|tags| !tags.is_empty()).and_then(|tags| js::parse_json(tags).ok()).unwrap_or_default();
        if tags.as_array().is_some_and(|tags| tags.iter().any(|tag| tag == "exported")) {
            return Ok(true);
        }
        let file = self.paths.canonical(&symbol.file);
        let working = read_working(&file)?;
        let base = match self.root.as_deref().map(|root| read_revision(revision, &file, root)) {
            Some(GitText::Text(text)) => Some(text),
            _ => None,
        };
        if working.is_none() && base.is_none() {
            return Ok(tags.is_null());
        }
        Ok([working, base].iter().flatten().any(|text| snapshot::from_source(text, &symbol.name).is_some()))
    }

    fn working_export(&self, file: &str, name: &str) -> Result<Option<Snapshot>> {
        Ok(read_working(file)?.and_then(|text| snapshot::from_source(&text, name)))
    }

    /// Compare the old and new declaration; the inner `Err` holds a message for the user.
    fn classify_change(&self, symbol: &Symbol, file: &str, revision: &str, is_stale: bool) -> Result<Result<Verdict, String>> {
        if let (Some(reference), Some(root)) = (&self.args.diff, &self.root) {
            let before = match read_revision(revision, file, root) {
                GitText::Text(text) => snapshot::from_source(&text, &symbol.name),
                GitText::Absent => None,
                GitText::Unreadable => {
                    let shown = resolve::relative(file, self.canonical_root().as_deref());
                    return Ok(Err(format!("Git could not read {shown} at {reference}.")));
                }
            };
            return Ok(match (before, self.working_export(file, &symbol.name)?) {
                (None, None) => Err(format!("The symbol {} is not exported in either revision.", symbol.name)),
                (None, Some(_)) => Ok((Change::Additive, "A new export was added.".into())),
                (Some(_), None) => Ok((Change::Breaking, "The export was removed or renamed.".into())),
                (Some(before), Some(after)) => Ok(classify(&before, &after)),
            });
        }
        let Some(proposed) = &self.args.new_sig else { return Ok(Ok((Change::None, String::new()))) };
        let Some(baseline) = self.baseline(symbol, file, is_stale)? else {
            let reason = "The defining file changed after the scan and git HEAD has no copy of the declaration.";
            return Ok(Err(format!("old signature unknown: use --diff <ref>. {reason}")));
        };
        let next = snapshot::from_text(proposed, &symbol.name);
        if matches!((&baseline, &next), (Snapshot::Function { .. }, Snapshot::Alias { kind: AliasKind::Text, .. })) {
            return Ok(Err("The new signature is not a function signature.".into()));
        }
        Ok(Ok(classify(&baseline, &next)))
    }

    /// Old declaration for a proposed signature: a stored signature, then git HEAD, then a working
    /// tree that the scan still matches.
    fn baseline(&self, symbol: &Symbol, file: &str, is_stale: bool) -> Result<Option<Snapshot>> {
        if db::rows(self.db, "PRAGMA table_info(nodes)", [], |row| db::required(row, 1))?.iter().any(|column| column == "signature") {
            let stored = db::first(self.db, "SELECT signature FROM nodes WHERE id = ?", [&symbol.id], |row| db::required(row, 0))?;
            if let Some(stored) = stored.filter(|text| !text.is_empty()) {
                return Ok(Some(snapshot::from_text(&stored, &symbol.name)));
            }
        }
        if let Some(root) = &self.root
            && let GitText::Text(head) = read_revision("HEAD", file, root)
            && let Some(found) = snapshot::from_source(&head, &symbol.name)
        {
            return Ok(Some(found));
        }
        if is_stale { Ok(None) } else { self.working_export(file, &symbol.name) }
    }

    /// Whether a type can have a user that the callers do not show. A `.d.ts` file declares for code that the scan does
    /// not read, and an unresolved use of the name can stand for this declaration.
    fn can_have_other_users(&self, symbol: &Symbol) -> Result<bool> {
        if [".d.ts", ".d.mts", ".d.cts"].iter().any(|extension| symbol.file.ends_with(extension)) {
            return Ok(true);
        }
        // A name has no character that `GLOB` reads as a pattern.
        let sql = "SELECT 1 FROM unresolved WHERE type = 'uses_type' AND (expression = ?1 OR expression GLOB '*.' || ?1) LIMIT 1";
        Ok(db::first(self.db, sql, [&symbol.name], |_| Ok(()))?.is_some())
    }

    /// Minimum depth per caller id. Direct users of a type, implementors, and extenders count as direct callers.
    fn callers(&self, symbol: &Symbol, depth: f64) -> Result<FxHashMap<String, i64>> {
        let mut callers = if reach::can_use(self.db, depth)? {
            let mut callers = FxHashMap::default();
            for row in reach::read(self.db, reach::Side::Target, std::slice::from_ref(&symbol.id), depth)? {
                let known = callers.entry(row.source).or_insert(row.depth);
                *known = row.depth.min(*known);
            }
            callers.remove(&symbol.id);
            callers
        } else {
            walk_callers(self.db, &symbol.id, depth)?
        };
        // The reach table holds no type edges. A heritage clause without a target is a row that holds only the name.
        let sql = format!(
            "SELECT source FROM edges WHERE target = ? AND type IN ({})
       UNION SELECT source FROM unresolved WHERE expression = ? AND type IN ({})
       ORDER BY source",
            db::placeholders(TYPE_EDGE_TYPES.len()),
            db::placeholders(INHERITANCE_EDGE_TYPES.len())
        );
        let params = [symbol.id.as_str()]
            .into_iter()
            .chain(TYPE_EDGE_TYPES)
            .chain([symbol.name.as_str()])
            .chain(INHERITANCE_EDGE_TYPES);
        for source in db::rows(self.db, &sql, params_from_iter(params), |row| db::required(row, 0))? {
            if source != symbol.id {
                callers.insert(source, 1);
            }
        }
        Ok(callers)
    }

    /// Callers with a file, sorted by depth, file, and name.
    fn describe(&self, depths: &FxHashMap<String, i64>) -> Result<Vec<Caller>> {
        let ids: Vec<&String> = depths.keys().collect();
        let mut callers = Vec::with_capacity(ids.len());
        for chunk in ids.chunks(500) {
            let sql = format!("SELECT id, name, file_path AS filePath FROM nodes WHERE id IN ({})", db::placeholders(chunk.len()));
            let rows = db::rows(self.db, &sql, params_from_iter(chunk), |row| {
                Ok((db::required(row, 0)?, db::required(row, 1)?, db::required(row, 2)?))
            })?;
            for (id, symbol, absolute) in rows.into_iter().filter(|(_, _, file)| !file.is_empty()) {
                callers.push(Caller { file: self.relative(&absolute), symbol, depth: depths[&id], absolute });
            }
        }
        callers.sort_by(|left, right| {
            left.depth
                .cmp(&right.depth)
                .then_with(|| js::utf16_compare(&left.file, &right.file))
                .then_with(|| js::utf16_compare(&left.symbol, &right.symbol))
        });
        Ok(callers)
    }
}

/// `String(value)` of a metadata value.
fn js_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Object(_) => "[object Object]".into(),
        Value::Array(items) => {
            items.iter().map(|item| if item.is_null() { String::new() } else { js_text(item) }).collect::<Vec<_>>().join(",")
        }
        other => js::stringify(other),
    }
}

/// True for the extensions that can hold an export.
fn is_source_file(path: &str) -> bool {
    let Some((_, extension)) = path.rsplit_once('.') else { return false };
    let extension = extension.strip_prefix(['c', 'm']).unwrap_or(extension);
    matches!(extension, "js" | "ts" | "jsx" | "tsx")
}

fn find_symbols(db: &Connection, symbol: &str) -> Result<Vec<Symbol>> {
    let sql = format!(
        "SELECT id, type, name, file_path AS filePath, line_start AS lineStart, line_end AS lineEnd, tags
       FROM nodes
       WHERE (name = ? OR id = ?) AND type IN ({}) AND file_path <> ''
       ORDER BY file_path, id",
        db::placeholders(SYMBOL_TYPES.len())
    );
    db::rows(db, &sql, params_from_iter([symbol, symbol].into_iter().chain(SYMBOL_TYPES)), |row| {
        Ok(Symbol {
            id: db::required(row, 0)?,
            kind: db::required(row, 1)?,
            name: db::required(row, 2)?,
            file: db::required(row, 3)?,
            tags: db::text(row, 6)?,
        })
    })
}

/// Breadth-first search over reverse traversal edges, for databases without a valid reach table.
fn walk_callers(db: &Connection, root: &str, depth: f64) -> Result<FxHashMap<String, i64>> {
    let mut found: FxHashMap<String, i64> = FxHashMap::default();
    let mut frontier = vec![root.to_string()];
    let mut hop = 1;
    while hop as f64 <= depth && !frontier.is_empty() {
        let mut next = Vec::new();
        for chunk in frontier.chunks(500) {
            let sql = format!(
                "SELECT DISTINCT source FROM edges WHERE target IN ({}) AND type IN ({}) ORDER BY source",
                db::placeholders(chunk.len()),
                db::placeholders(IMPACT_TRAVERSAL_EDGE_TYPES.len())
            );
            let params = chunk.iter().map(String::as_str).chain(IMPACT_TRAVERSAL_EDGE_TYPES);
            for source in db::rows(db, &sql, params_from_iter(params), |row| db::required(row, 0))? {
                if source != root && !found.contains_key(&source) {
                    found.insert(source.clone(), hop);
                    next.push(source);
                }
            }
        }
        frontier = next;
        hop += 1;
    }
    Ok(found)
}

/// Text of a file in the working tree, or `None` when it does not exist.
fn read_working(path: &str) -> Result<Option<String>> {
    if !files::exists(path) {
        return Ok(None);
    }
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        // Bun opens a directory and fails on the read, without a path in the message.
        Err(error) if error.kind() == std::io::ErrorKind::IsADirectory => fail("EISDIR: illegal operation on a directory, read"),
        Err(error) => fail(js::io_error(&error, "open", path)),
    }
}

/// Content of a file at a revision.
enum GitText {
    Text(String),
    Absent,
    Unreadable,
}

fn read_revision(revision: &str, file: &str, root: &str) -> GitText {
    let relative = js::relative(root, file);
    if relative.is_empty() || relative.starts_with("..") {
        return GitText::Unreadable;
    }
    let output = Command::new("git").args(["show", &format!("{revision}:./{relative}")]).current_dir(root).stdin(Stdio::null()).output();
    match output {
        Ok(output) if output.status.success() && output.stdout.len() <= MAX_GIT_OUTPUT => {
            GitText::Text(String::from_utf8_lossy(&output.stdout).into_owned())
        }
        Ok(output) => {
            let message = String::from_utf8_lossy(&output.stderr);
            let is_absent = ["does not exist in", "exists on disk, but not in"].iter().any(|text| message.contains(text));
            if is_absent { GitText::Absent } else { GitText::Unreadable }
        }
        Err(_) => GitText::Unreadable,
    }
}

/// One path policy for graph paths and supplied paths: absolute, with `/` separators and
/// resolved symlinks.
struct Canonicalizer {
    root: String,
    cache: RefCell<FxHashMap<String, String>>,
}

impl Canonicalizer {
    fn canonical(&self, input: &str) -> String {
        if let Some(known) = self.cache.borrow().get(input) {
            return known.clone();
        }
        let canonical = real_path(&js::resolve_from(&self.root, &input.replace('\\', "/")));
        self.cache.borrow_mut().insert(input.to_string(), canonical.clone());
        canonical
    }
}

/// Resolve symlinks; a path that does not exist resolves through its nearest existing parent.
fn real_path(absolute: &str) -> String {
    match std::fs::canonicalize(absolute) {
        Ok(real) => real.to_string_lossy().into_owned(),
        Err(_) if absolute == "/" => absolute.to_string(),
        Err(_) => js::join(&real_path(js::dirname(absolute)), js::basename(absolute)),
    }
}

/// Everything the output shows.
struct Report<'r> {
    symbol: &'r str,
    file: String,
    change: Change,
    reason: String,
    callers: Vec<&'r Caller>,
    direct: Vec<&'r Caller>,
    transitive: Vec<&'r Caller>,
    guards: Vec<Guard>,
    verdict: &'static str,
    stale: Vec<String>,
    missing: Vec<String>,
    checked_at: Value,
}

impl Report<'_> {
    fn message(&self) -> Option<&'static str> {
        (self.verdict == "unknown").then_some(UNKNOWN_CONSUMERS)
    }

    fn json(&self) -> String {
        let callers = |list: &[&Caller]| -> Vec<Value> {
            list.iter().map(|caller| json!({ "file": caller.file, "symbol": caller.symbol, "depth": caller.depth })).collect()
        };
        let guards: Vec<Value> =
            self.guards.iter().map(|guard| json!({ "id": guard.id, "kind": guard.kind, "pass": guard.pass })).collect();
        let mut report = json!({
            "symbol": self.symbol,
            "file": self.file,
            "change": self.change.as_str(),
            "callers": callers(&self.callers),
            "uncovered": callers(&self.direct),
            "uncoveredTransitive": callers(&self.transitive),
            "guards": guards,
            "verdict": self.verdict,
        });
        if let Some(message) = self.message() {
            report["message"] = message.into();
        }
        report["freshness"] = json!({ "stale": self.stale, "missing": self.missing, "checkedAt": self.checked_at });
        js::stringify(&report)
    }

    fn text(&self) -> String {
        let reason = if self.reason.is_empty() { String::new() } else { format!(" — {}", self.reason) };
        let mut lines = vec![format!("Verify: {}  {}", self.symbol, self.file), format!("Change: {}{reason}", self.change.as_str())];
        let mut section = |title: &str, rows: Vec<String>| {
            lines.extend([String::new(), format!("{title} ({}):", rows.len())]);
            lines.extend(if rows.is_empty() { vec!["  (none)".into()] } else { rows });
        };
        let callers = |list: &[&Caller]| -> Vec<String> {
            list.iter().map(|caller| format!("  depth {}  {}  {}", caller.depth, caller.symbol, caller.file)).collect()
        };
        section("Callers", callers(&self.callers));
        section("Uncovered direct callers and implementors", callers(&self.direct));
        section("Uncovered transitive callers, possible impact, not in the verdict", callers(&self.transitive));
        let guard_line = |guard: &Guard| {
            format!("  {}  {}  {}  {}", guard.id, guard.kind, if guard.pass { "pass" } else { "fail" }, guard.detail)
        };
        section("Guards", self.guards.iter().map(guard_line).collect());
        if !self.stale.is_empty() {
            lines.extend([String::new(), "Stale files (re-scan recommended):".into()]);
            lines.extend(self.stale.iter().map(|file| format!("  {file}")));
        }
        lines.extend([String::new(), format!("Verdict: {}", self.verdict)]);
        lines.extend(self.message().map(str::to_string));
        lines.join("\n")
    }
}
