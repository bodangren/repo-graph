//! Downstream files of a change (`affected.ts`).

use crate::cli::Flags;
use crate::model::{Output, Result, fail};
use crate::reach::{self, Derivation, Side};
use crate::resolve::relative;
use crate::{db, js, memory, meta};
use regex::Regex;
use rusqlite::Connection;
use rustc_hash::{FxHashMap, FxHashSet};
use std::io::Read as _;

const DEFAULT_DEPTH: f64 = 3.0;

/// Largest part of stdin that is read for changed paths.
const MAX_STDIN_BYTES: usize = 1 << 20;

/// Separator of the node ids in a route.
const SEPARATOR: &str = " ← ";

/// Kind of an affected file, in display order.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Group {
    Tests,
    Routes,
    Components,
    DataAccess,
    Other,
}

impl Group {
    fn name(self) -> &'static str {
        match self {
            Group::Tests => "tests",
            Group::Routes => "routes",
            Group::Components => "components",
            Group::DataAccess => "dataAccess",
            Group::Other => "other",
        }
    }
}

/// A file that depends on a changed file.
#[derive(Debug)]
pub struct Affected {
    /// Path as shown, relative to the project root when it is known.
    pub path: String,
    /// Heading under which the file is listed.
    pub group: Group,
    /// Dependency routes from the changed file to this one; empty unless [`Options::routes`] is set.
    pub routes: Vec<String>,
}

/// Limits of a [`compute`] call.
pub struct Options<'a> {
    /// Project root that shown paths are relative to; without it they stay absolute.
    pub root: Option<&'a str>,
    /// Longest route in edges.
    pub depth: f64,
    /// Leave out files that are not tests.
    pub tests_only: bool,
    /// Glob that the whole stored path of a dependent file must match.
    pub filter: Option<&'a str>,
    /// Whether the reach table can answer this depth, when the caller has already checked it with [`reach::can_use`].
    pub reach_ready: Option<bool>,
    /// Collect every route. Without them each node is visited once, so deep traversals stay cheap.
    pub routes: bool,
}

/// Run the `affected` command.
pub fn run(db: &Connection, files: &[String], stdin: bool, tests_only: bool, filter: Option<&str>, flags: &Flags) -> Result<Output> {
    // The pattern is compiled only when a file depends on a change, so a bad one is refused here.
    if let Some(pattern) = filter
        && let Err(error) = filter_regex(pattern)
    {
        return fail(format!("Usage: --filter '{pattern}' is not a valid pattern: {error}"));
    }
    let text = if stdin { read_stdin()? } else { String::new() };
    let raw: Vec<&str> =
        if stdin { text.split('\n').map(js::trim).filter(|line| !line.is_empty()).collect() } else { files.iter().map(String::as_str).collect() };
    let root = meta::project_root(db)?.filter(|root| !root.is_empty());
    let root = root.as_deref();

    let (mut changed, mut skipped) = (Vec::with_capacity(raw.len()), Vec::new());
    for path in raw {
        match root {
            None => changed.push(path.to_string()),
            Some(root) => match inside_root(path, root) {
                Some(resolved) => changed.push(resolved),
                None => skipped.push(path),
            },
        }
    }
    if !skipped.is_empty() && !flags.json {
        let more = if skipped.len() > 5 { "..." } else { "" };
        eprintln!("Skipped {} path(s) outside project root: {}{more}", skipped.len(), skipped[..skipped.len().min(5)].join(", "));
    }
    changed.sort_by(|a, b| js::utf16_compare(a, b));

    let options =
        Options { root, depth: flags.depth.unwrap_or(DEFAULT_DEPTH), tests_only, filter, reach_ready: None, routes: flags.json };
    let affected = compute(db, &changed, &options)?;
    let mut shown: Vec<String> = changed.iter().map(|path| relative(path, root)).collect();
    shown.sort_by(|a, b| js::utf16_compare(a, b));
    Ok(Output::success(if flags.json { to_json(&shown, &affected, tests_only) } else { to_text(&shown, &affected) }))
}

/// Read stdin up to its limit, with a warning when there is more.
///
/// The Bun version drops the whole chunk that crosses the limit, so a slow writer can make it keep less.
fn read_stdin() -> Result<String> {
    let mut bytes = Vec::new();
    std::io::stdin().lock().take(MAX_STDIN_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_STDIN_BYTES {
        eprintln!("Warning: stdin exceeds 1 MiB limit — truncated.");
        bytes.truncate(MAX_STDIN_BYTES);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The absolute form of a path, or `None` when it is the root itself or lies outside of it.
fn inside_root(path: &str, root: &str) -> Option<String> {
    let resolved = js::resolve_from(root, path);
    let rel = js::relative(root, &resolved);
    // A file in the root whose name starts with two dots also counts as outside.
    if rel.is_empty() || rel.starts_with("..") { None } else { Some(resolved) }
}

fn to_text(changed: &[String], affected: &[Affected]) -> String {
    let mut lines = vec!["Affected files".to_string(), "===============".into(), format!("Changed ({}):", changed.len())];
    lines.extend(changed.iter().map(|path| format!("  {path}")));
    lines.push(String::new());
    for items in affected.chunk_by(|a, b| a.group == b.group) {
        lines.push(format!("{} ({}):", items[0].group.name(), items.len()));
        lines.extend(items.iter().map(|item| format!("  {}", item.path)));
        lines.push(String::new());
    }
    if affected.is_empty() {
        lines.push("(no affected files)".into());
    }
    lines.join("\n")
}

/// Written directly, because the routes can hold hundreds of megabytes.
fn to_json(changed: &[String], affected: &[Affected], tests_only: bool) -> String {
    let mut out = format!("{{\"changedFiles\":{},\"affected\":[", js::json_array(changed));
    for (index, item) in affected.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str("{\"path\":");
        js::push_json_string(&mut out, &item.path);
        out.push_str(",\"group\":\"");
        out.push_str(item.group.name());
        out.push_str("\",\"paths\":[");
        for (index, route) in item.routes.iter().enumerate() {
            out.push_str(if index > 0 { ",[" } else { "[" });
            for (index, id) in route.split(SEPARATOR).enumerate() {
                if index > 0 {
                    out.push(',');
                }
                js::push_json_string(&mut out, id);
            }
            out.push(']');
        }
        out.push_str("]}");
    }
    out.push_str(&format!("],\"truncated\":false,\"testsOnly\":{tests_only}}}"));
    out
}

/// A node of a changed file.
struct Seed {
    id: String,
    file_path: String,
    is_file: bool,
}

/// Files that depend on the changed files, by group and then by path.
///
/// Changed files are absolute paths as stored in the graph. One without any node is listed itself, without routes.
pub fn compute(db: &Connection, changed: &[String], options: &Options) -> Result<Vec<Affected>> {
    if changed.is_empty() {
        return Ok(Vec::new());
    }
    let use_reach = match options.reach_ready {
        Some(ready) => ready,
        None => reach::can_use(db, options.depth)?,
    };
    let mut graph = Graph::new(db);
    let mut found = Collector::new(options);
    for path in changed {
        let sql = "SELECT id, file_path, type FROM nodes WHERE file_path = ? OR id = ?";
        let seeds = db::rows(db, sql, [path, &format!("file:{path}")], |row| {
            Ok(Seed { id: db::required(row, 0)?, file_path: db::required(row, 1)?, is_file: db::required(row, 2)? == "file" })
        })?;
        if seeds.is_empty() {
            found.add_unknown(path);
            continue;
        }
        let stored = if use_reach { stored_routes(db, &seeds, options)? } else { None };
        match stored {
            Some(routes) => {
                for (file_path, route) in routes {
                    if let Some(index) = found.entry(&file_path)? {
                        found.entries[index].routes.extend(route);
                    }
                }
            }
            None => traverse(&mut graph, seeds, options, &mut found)?,
        }
    }
    Ok(found.finish())
}

/// Affected files in discovery order.
struct Collector<'a> {
    options: &'a Options<'a>,
    filter: Option<Regex>,
    entries: Vec<Affected>,
    by_path: FxHashMap<String, usize>,
    /// Entry of each stored file path; `None` for a file that the options leave out.
    by_file: FxHashMap<String, Option<usize>>,
}

impl<'a> Collector<'a> {
    fn new(options: &'a Options<'a>) -> Self {
        Self { options, filter: None, entries: Vec::new(), by_path: FxHashMap::default(), by_file: FxHashMap::default() }
    }

    fn insert(&mut self, key: &str, path: String, group: Group) -> usize {
        *self.by_path.entry(key.to_string()).or_insert_with(|| {
            self.entries.push(Affected { path, group, routes: Vec::new() });
            self.entries.len() - 1
        })
    }

    /// List a changed file that the graph does not know. The name filter does not apply to it.
    fn add_unknown(&mut self, path: &str) {
        let group = classify(path);
        if !self.options.tests_only || group == Group::Tests {
            self.insert(path, relative(path, self.options.root), group);
        }
    }

    /// Index of the entry for a dependent file, unless the options leave the file out.
    fn entry(&mut self, file_path: &str) -> Result<Option<usize>> {
        if let Some(entry) = self.by_file.get(file_path) {
            return Ok(*entry);
        }
        let group = classify(file_path);
        let entry = if (self.options.tests_only && group != Group::Tests) || !self.matches_filter(file_path)? {
            None
        } else {
            let path = relative(file_path, self.options.root);
            Some(self.insert(&path.clone(), path, group))
        };
        self.by_file.insert(file_path.to_string(), entry);
        Ok(entry)
    }

    fn matches_filter(&mut self, file_path: &str) -> Result<bool> {
        let Some(pattern) = self.options.filter.filter(|pattern| !pattern.is_empty()) else { return Ok(true) };
        if self.filter.is_none() {
            self.filter = Some(filter_regex(pattern)?);
        }
        Ok(self.filter.as_ref().is_some_and(|filter| filter.is_match(file_path)))
    }

    fn finish(mut self) -> Vec<Affected> {
        for entry in &mut self.entries {
            sort_routes(&mut entry.routes);
        }
        self.entries.sort_by(|a, b| a.group.cmp(&b.group).then_with(|| js::locale_compare(&a.path, &b.path)));
        self.entries
    }
}

/// Order routes by length and then by text, without duplicates.
fn sort_routes(routes: &mut Vec<String>) {
    let mut ranked: Vec<(usize, String)> = std::mem::take(routes).into_iter().map(|route| (route.matches(SEPARATOR).count(), route)).collect();
    ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| js::utf16_compare(&a.1, &b.1)));
    ranked.dedup();
    routes.extend(ranked.into_iter().map(|(_, route)| route));
}

/// Compile a `--filter` pattern for whole stored paths.
///
/// `*` matches any characters of one line. The Bun version puts `?` into its regular expression as it is, so `?` makes
/// the character before it optional, and a `?` with nothing to repeat is an error. JavaScript repeats UTF-16 code units
/// there, so a character of two units cannot disappear: only its second unit is optional.
fn filter_regex(pattern: &str) -> Result<Regex> {
    let mut source = String::from("^");
    let mut last = '\0';
    // Number of `?` that can still follow: the second one after a character only makes the first one lazy.
    let mut repeats = 0;
    for ch in pattern.chars() {
        match ch {
            '?' if repeats == 0 => return fail("a `?` has no character to make optional"),
            '?' => {
                repeats -= 1;
                if last.len_utf16() == 1 {
                    source.push('?');
                }
                continue;
            }
            '*' => {
                repeats = 1;
                source.push_str("[^\\n\\r\\u{2028}\\u{2029}]*");
            }
            _ => {
                repeats = 2;
                source.push_str(&regex::escape(ch.encode_utf8(&mut [0; 4])));
            }
        }
        last = ch;
    }
    source.push('$');
    Regex::new(&source).or_else(|error| fail(error.to_string()))
}

/// Files with their routes, as `(file path, route)` in discovery order.
type Routes = Vec<(String, Option<String>)>;

/// Routes of the files that depend on the seeds, from the reach table: `(file path, route)` in discovery order.
///
/// `None` means that a stored pair has no real route, so the edges must answer instead.
fn stored_routes(db: &Connection, seeds: &[Seed], options: &Options) -> Result<Option<Routes>> {
    memory::check("affected-depth")?;
    let ids: Vec<String> = seeds.iter().map(|seed| seed.id.clone()).collect();
    let derivations = reach::read(db, Side::Target, &ids, options.depth)?;
    let mut found = Vec::new();
    let mut files: FxHashMap<&str, Option<String>> = FxHashMap::default();
    for row in &derivations {
        if !files.contains_key(row.source.as_str()) {
            files.insert(&row.source, file_of(db, &row.source)?.filter(|path| !path.is_empty()));
        }
        let Some(file_path) = &files[row.source.as_str()] else { continue };
        let routes = reach::routes(db, row, options.depth)?;
        if routes.is_empty() {
            return Ok(None);
        }
        for route in routes {
            found.push((file_path.clone(), options.routes.then(|| join_reversed(&route, &[]))));
        }
    }
    let is_consistent = push_cycles(db, seeds, options, &derivations, &mut found)?;
    Ok(is_consistent.then_some(found))
}

/// Add the routes on which a changed file depends on itself: seed to middle, and back. False for inconsistent rows.
fn push_cycles(
    db: &Connection,
    seeds: &[Seed],
    options: &Options,
    derivations: &[Derivation],
    found: &mut Vec<(String, Option<String>)>,
) -> Result<bool> {
    let files: Vec<&Seed> = seeds.iter().filter(|seed| seed.is_file).collect();
    if !derivations.iter().any(|row| files.iter().any(|seed| seed.id == row.target)) {
        return Ok(true);
    }
    let ids: Vec<String> = files.iter().map(|seed| seed.id.clone()).collect();
    let outward = reach::read(db, Side::Source, &ids, options.depth)?;
    let by_pair: FxHashMap<(&str, &str), &Derivation> = outward.iter().map(|row| ((row.source.as_str(), row.target.as_str()), row)).collect();
    for seed in files {
        for back in derivations.iter().filter(|row| row.target == seed.id && row.source != seed.id) {
            let Some(out) = by_pair.get(&(seed.id.as_str(), back.source.as_str())) else { continue };
            let (out, back) = (reach::routes(db, out, options.depth)?, reach::routes(db, back, options.depth)?);
            if out.is_empty() || back.is_empty() {
                return Ok(false);
            }
            for first in &out {
                for second in back.iter().filter(|second| (first.len() + second.len() - 2) as f64 <= options.depth) {
                    let route = options.routes.then(|| join_reversed(second, &first[..first.len() - 1]));
                    found.push((seed.file_path.clone(), route));
                }
            }
        }
    }
    Ok(true)
}

/// Join the ids of `route` and then of `rest`, each from its end.
fn join_reversed(route: &[String], rest: &[String]) -> String {
    let ids: Vec<&str> = route.iter().rev().chain(rest.iter().rev()).map(String::as_str).collect();
    ids.join(SEPARATOR)
}

/// Path of a file node, or `None` for other nodes.
fn file_of(db: &Connection, id: &str) -> Result<Option<String>> {
    db::first(db, "SELECT file_path FROM nodes WHERE id = ? AND type = 'file'", [id], |row| db::required(row, 0))
}

/// Nodes that the traversals have reached, with lazily loaded neighbours.
struct Graph<'d> {
    db: &'d Connection,
    sql: String,
    ids: Vec<String>,
    index: FxHashMap<String, u32>,
    /// Distinct sources of the edges into each node.
    dependents: Vec<Option<Vec<u32>>>,
    /// Collector entry of each node; the inner value is `None` for nodes that are not files or that the options leave out.
    entries: Vec<Option<Option<usize>>>,
}

impl<'d> Graph<'d> {
    fn new(db: &'d Connection) -> Self {
        // Few edges meet at one node, so checking their types is cheaper than one index search for each type.
        let sql = format!("SELECT source FROM edges WHERE target = ? AND +type IN ({})", reach::traversal_types_sql());
        Self { db, sql, ids: Vec::new(), index: FxHashMap::default(), dependents: Vec::new(), entries: Vec::new() }
    }

    /// Indexes of the distinct nodes, in the order that their ids have inside a route.
    fn intern(&mut self, mut ids: Vec<String>) -> Vec<u32> {
        ids.sort_unstable_by(|a, b| a.bytes().chain(SEPARATOR.bytes()).cmp(b.bytes().chain(SEPARATOR.bytes())));
        ids.dedup();
        ids.into_iter()
            .map(|id| match self.index.get(&id) {
                Some(index) => *index,
                None => {
                    let index = self.ids.len() as u32;
                    self.index.insert(id.clone(), index);
                    self.ids.push(id);
                    self.dependents.push(None);
                    self.entries.push(None);
                    index
                }
            })
            .collect()
    }

    /// Take the dependents of a node; the caller puts them back.
    fn take_dependents(&mut self, node: u32) -> Result<Vec<u32>> {
        if let Some(sources) = self.dependents[node as usize].take() {
            return Ok(sources);
        }
        let sources = db::rows(self.db, &self.sql, [&self.ids[node as usize]], |row| db::required(row, 0))?;
        Ok(self.intern(sources))
    }

    fn entry(&mut self, node: u32, found: &mut Collector) -> Result<Option<usize>> {
        if let Some(entry) = self.entries[node as usize] {
            return Ok(entry);
        }
        let entry = match file_of(self.db, &self.ids[node as usize])? {
            Some(path) => found.entry(&path)?,
            None => None,
        };
        self.entries[node as usize] = Some(entry);
        Ok(entry)
    }

    /// The route from a seed to the last step.
    fn route(&self, steps: &[Step]) -> String {
        let mut ids = Vec::new();
        let mut step = steps.last();
        while let Some(current) = step {
            ids.push(self.ids[current.node as usize].as_str());
            step = current.previous.map(|index| &steps[index as usize]);
        }
        ids.reverse();
        ids.join(SEPARATOR)
    }
}

/// One step of a walk: the node it reaches and the index of the step before it.
struct Step {
    node: u32,
    previous: Option<u32>,
}

/// Collect the dependents of the seeds from the edges, one level at a time and each level in the order of its routes.
fn traverse(graph: &mut Graph, seeds: Vec<Seed>, options: &Options, found: &mut Collector) -> Result<()> {
    let seeds = graph.intern(seeds.into_iter().map(|seed| seed.id).collect());
    let mut steps: Vec<Step> = seeds.into_iter().map(|node| Step { node, previous: None }).collect();
    // Without routes only the first walk to a node counts. A seed counts as reached when a cycle leads back to it.
    let mut reached = FxHashSet::default();
    let mut level = 0..steps.len();
    let mut depth = 1.0;
    while depth <= options.depth && !level.is_empty() {
        memory::check("affected-depth")?;
        let next = steps.len();
        for previous in level {
            let node = steps[previous].node;
            let dependents = graph.take_dependents(node)?;
            for dependent in &dependents {
                if !options.routes && !reached.insert(*dependent) {
                    continue;
                }
                steps.push(Step { node: *dependent, previous: Some(previous as u32) });
                if let Some(entry) = graph.entry(*dependent, found)?.filter(|_| options.routes) {
                    found.entries[entry].routes.push(graph.route(&steps));
                }
            }
            graph.dependents[node as usize] = Some(dependents);
        }
        level = next..steps.len();
        depth += 1.0;
    }
    Ok(())
}

fn classify(path: &str) -> Group {
    if is_test_file(path) {
        Group::Tests
    } else if is_route_file(path, &["page", "layout", "route", "loading", "error", "not-found"]) {
        Group::Routes
    } else if is_component_file(path) {
        Group::Components
    } else if is_data_access_file(path) {
        Group::DataAccess
    } else {
        Group::Other
    }
}

/// Whether a path lies in a test directory or has a test file name.
pub fn is_test_file(path: &str) -> bool {
    let mut segments = path.split('/');
    segments.next_back();
    if segments.any(|segment| matches!(segment, "__tests__" | "e2e" | "playwright")) {
        return true;
    }
    path.rsplit_once('.').is_some_and(|(stem, extension)| {
        is_script(extension.strip_prefix(['c', 'm']).unwrap_or(extension)) && (stem.ends_with(".test") || stem.ends_with(".spec"))
    })
}

fn is_script(extension: &str) -> bool {
    matches!(extension, "ts" | "tsx" | "js" | "jsx")
}

/// A path without its script extension, or `None` for other files.
fn script_stem(path: &str) -> Option<&str> {
    path.rsplit_once('.').filter(|(_, extension)| is_script(extension)).map(|(stem, _)| stem)
}

/// Whether a path is a route: one of the `names` below `/app/`, or any script below `/pages/` or `/api/`.
pub fn is_route_file(path: &str, names: &[&str]) -> bool {
    // The part between the directory and the end must stay on one line, as `.` in a JavaScript pattern does.
    let is_below = |path: &str, directory: &str| {
        path.rfind(directory).is_some_and(|start| !path[start + directory.len()..].contains(['\n', '\r', '\u{2028}', '\u{2029}']))
    };
    script_stem(path).is_some_and(|stem| {
        stem.rsplit_once('/').is_some_and(|(directory, name)| names.contains(&name) && is_below(directory, "/app/"))
            || is_below(stem, "/pages/")
            || is_below(stem, "/api/")
    })
}

/// Whether a path is a script in a component directory.
pub fn is_component_file(path: &str) -> bool {
    (path.contains("/components/") || path.contains("/component/")) && script_stem(path).is_some()
}

fn is_data_access_file(path: &str) -> bool {
    ["/db/", "/model/", "/models/", "/repositorie/", "/repositories/"].iter().any(|directory| path.contains(directory))
        || script_stem(path).is_some_and(|stem| stem.ends_with("/queries"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_classified_by_anchored_rules() {
        for (path, group) in [
            ("/p/src/a.test.ts", Group::Tests),
            ("/p/src/a.spec.mjsx", Group::Tests),
            ("e2e/a.ts", Group::Tests),
            ("/p/app/x/__tests__/page.tsx", Group::Tests),
            ("/p/src/e2e", Group::Other),
            ("/p/src/mye2e/a.ts", Group::Other),
            ("/p/src/a.test.ts.snap", Group::Other),
            ("/p/app/x/page.tsx", Group::Routes),
            ("/p/app//not-found.js", Group::Routes),
            ("/p/app/page.tsx", Group::Other),
            ("/p/app/x\n/page.tsx", Group::Other),
            ("/p/app/x\n/app/y/page.tsx", Group::Routes),
            ("/p/pages/.ts", Group::Routes),
            ("/p/api/x.mts", Group::Other),
            ("/p/component/a.jsx", Group::Components),
            ("/p/components/a.css", Group::Other),
            ("/p/repositorie/a", Group::DataAccess),
            ("/p/repository/a.ts", Group::Other),
            ("/p/queries.ts", Group::DataAccess),
            ("/p/myqueries.ts", Group::Other),
        ] {
            assert_eq!(classify(path), group, "{path:?}");
        }
    }

    #[test]
    fn filters_keep_the_meaning_of_question_marks() {
        let matches = |pattern: &str, path: &str| filter_regex(pattern).unwrap().is_match(path);
        assert!(matches("*src/*.ts", "/p/src/a/b.ts"));
        assert!(!matches("src/*", "/p/src/a.ts"));
        assert!(matches("/ab?c", "/ac") && matches("/ab??c", "/abc") && matches("/*?c", "/abc"));
        assert!(matches("/😀?", "/😀") && !matches("/😀?", "/"));
        assert!(matches("/[id].ts", "/[id].ts") && !matches("/[id].ts", "/i.ts"));
        assert!(!matches("/a*", "/a\nb"));
        for pattern in ["?a", "a???", "*??"] {
            assert_eq!(filter_regex(pattern).unwrap_err().to_string(), "a `?` has no character to make optional");
        }
    }

    #[test]
    fn routes_are_ranked_by_length_and_text() {
        let mut routes: Vec<String> = ["a ← c ← b", "a ← d", "a ← \u{ffff}", "a ← 😀", "a ← d"].map(String::from).into();
        sort_routes(&mut routes);
        assert_eq!(routes, ["a ← d", "a ← 😀", "a ← \u{ffff}", "a ← c ← b"]);
    }

    #[test]
    fn paths_must_stay_inside_the_root() {
        assert_eq!(inside_root("./src//a.ts", "/p").as_deref(), Some("/p/src/a.ts"));
        assert_eq!(inside_root("/p/b/../a.ts", "/p").as_deref(), Some("/p/a.ts"));
        for path in ["", ".", "..", "../p2/a.ts", "/etc/passwd", "..hidden.ts"] {
            assert_eq!(inside_root(path, "/p"), None, "{path}");
        }
    }
}
