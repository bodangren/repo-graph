//! Bounded update closures (`incremental.ts`).

use crate::contracts::js_regex;
use crate::db;
use crate::extract;
use crate::files;
use crate::js;
use crate::meta;
use crate::model::Result;
use crate::persist;
use crate::uses::{self, Change, Uses};
use regex::Regex;
use rusqlite::{Connection, params};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::LazyLock;

/// Safety limits of one closure.
#[derive(Clone, Copy, Debug)]
pub struct Budget {
    pub max_files: usize,
    pub max_depth: usize,
    pub max_relationship_owners: usize,
}

impl Default for Budget {
    fn default() -> Self {
        Self { max_files: 512, max_depth: 3, max_relationship_owners: 256 }
    }
}

/// Source files that one bounded update scans and rewrites. All lists are in binary order.
#[derive(Debug)]
pub struct Closure {
    /// Changed files and the files whose relationships target them; their rows are replaced.
    pub affected: Vec<String>,
    /// Affected files plus the import targets that give read-only symbol context.
    pub scanned: Vec<String>,
    pub within_budget: bool,
    /// Why the changed paths cannot be updated in place.
    pub unsafe_reason: Option<String>,
}

/// Absolute, unique, and sorted form of paths given by the user.
pub fn normalize(paths: &[String]) -> Vec<String> {
    let mut paths: Vec<String> = paths.iter().map(|path| js::resolve(path)).collect();
    sort_unique(&mut paths);
    paths
}

/// Sort paths like JavaScript's default sort and drop repeated ones.
pub fn sort_unique(paths: &mut Vec<String>) {
    paths.sort_unstable_by(|left, right| js::utf16_compare(left, right));
    paths.dedup();
}

// A query that reads edges of every type skips the types of `Changes::configured`, its last parameter.

// The importers of a file that the graph does not hold yet, or no longer holds.
const IMPORTERS: &str = "SELECT DISTINCT s.file_path FROM edges e JOIN nodes s ON s.id = e.source
  WHERE e.target = 'file:' || ?1 AND (?2 OR e.type <> 'exports') AND e.type NOT IN (SELECT value FROM json_each(?3))
    AND s.file_path <> '' ORDER BY s.file_path";
// The files with an edge to one node.
const NODE_USERS: &str = "SELECT DISTINCT s.file_path FROM edges e JOIN nodes s ON s.id = e.source
  WHERE e.target = ?1 AND e.type NOT IN (SELECT value FROM json_each(?2)) AND s.file_path <> '' ORDER BY s.file_path";
// The files that take names from a module or pass them on.
const MODULE_USERS: &str = "SELECT DISTINCT s.file_path FROM edges e JOIN nodes s ON s.id = e.source
  WHERE e.target = 'file:' || ? AND e.type IN ('imports', 'exports', 'depends_on') AND s.file_path <> '' ORDER BY s.file_path";
const OWNERS: &str = "SELECT DISTINCT s.file_path FROM nodes t JOIN edges e ON e.target = t.id JOIN nodes s ON s.id = e.source
  WHERE t.file_path = ?1 AND (?2 OR e.type <> 'exports') AND e.type NOT IN (SELECT value FROM json_each(?3))
    AND s.file_path <> '' ORDER BY s.file_path";
// `CROSS JOIN` fixes the join order. SQLite would otherwise read every import of the graph for each file.
const IMPORTS: &str = "SELECT DISTINCT t.file_path FROM nodes s CROSS JOIN edges e ON e.source = s.id CROSS JOIN nodes t ON t.id = e.target
  WHERE s.file_path = ? AND e.type = 'imports' AND t.file_path <> '' ORDER BY t.file_path";

fn related(db: &Connection, sql: &str, path: &str) -> Result<Vec<String>> {
    db::rows(db, sql, [path], |row| db::required(row, 0))
}

/// The files with an edge into `path`; without `has_reexports`, not those that only re-export it.
fn dependents(db: &Connection, sql: &str, path: &str, has_reexports: bool, configured: &str) -> Result<Vec<String>> {
    db::rows(db, sql, params![path, has_reexports, configured], |row| db::required(row, 0))
}

/// How the changed files differ from the files that the graph holds.
#[derive(Default)]
pub struct Changes {
    /// The names of each changed file that can have another meaning. A file without an entry can change every name.
    pub names: FxHashMap<String, Change>,
    /// Files that name a new file by a specifier that is not a relative path.
    pub renamed: Vec<String>,
    /// Ids of stored nodes that the changed files no longer have.
    pub removed: Vec<String>,
    /// Edge types of the configuration. The update generates all their edges anew, so such an edge gives no reason to
    /// scan its source.
    pub configured: Vec<String>,
}

fn uses_of(db: &Connection, path: &str) -> Result<Option<Uses>> {
    Ok(meta::get(db, &persist::uses_key(path))?.and_then(|stored| Uses::parse(&stored)))
}

/// The files that a changed name reaches through imports and re-exports, up to `limit` of them.
///
/// `replaced` holds the modules that gain or lose their file. Every importer of one is found, since its import edge changes.
fn name_users(db: &Connection, root: &str, changes: &Changes, seeds: Vec<(String, Change)>, replaced: &FxHashSet<String>, limit: usize) -> Result<Vec<String>> {
    let mut users: Vec<String> = Vec::new();
    let mut found: FxHashSet<String> = FxHashSet::default();
    let mut user = |path: &str| {
        if found.insert(path.to_string()) {
            users.push(path.to_string());
        }
        found.len()
    };
    let mut sent: FxHashMap<String, Change> = FxHashMap::default();
    let mut queue: VecDeque<(String, Change)> = VecDeque::new();
    let mut pass = |queue: &mut VecDeque<(String, Change)>, path: &str, change: Change| {
        let added = sent.entry(path.to_string()).or_insert_with(|| Change::Names(BTreeMap::new())).add(change);
        if !added.is_empty() {
            queue.push_back((path.to_string(), added));
        }
    };
    for path in &changes.renamed {
        user(path);
        if uses_of(db, path)?.is_none_or(|uses| uses.passes()) {
            pass(&mut queue, path, Change::Every);
        }
    }
    queue.extend(seeds);
    while let Some((module, change)) = queue.pop_front() {
        let is_replaced = replaced.contains(&module);
        let relative = js::relative(root, &module);
        for path in related(db, MODULE_USERS, &module)? {
            if is_replaced && user(&path) > limit {
                return Ok(users);
            }
            let Some(uses) = uses_of(db, &path)? else {
                if user(&path) > limit {
                    return Ok(users);
                }
                pass(&mut queue, &path, Change::Every);
                continue;
            };
            for (name, is_used, passed, is_type) in uses.from.get(&relative).into_iter().flatten() {
                let Some(only_types) = change.takes(name) else { continue };
                if *is_used && (*is_type || !only_types) && user(&path) > limit {
                    return Ok(users);
                }
                match passed.as_deref() {
                    Some(uses::EVERY) => pass(&mut queue, &path, change.starred()),
                    Some(passed) => pass(&mut queue, &path, Change::Names(BTreeMap::from([(passed.to_string(), only_types)]))),
                    None => {}
                }
            }
        }
    }
    Ok(users)
}

/// The other file names that an import of a new file can use, or that the new file takes the place of.
fn aliases(path: &str) -> Vec<String> {
    if !is_source(path) {
        return Vec::new();
    }
    let Some((mut stem, _)) = path.rsplit_once('.') else { return Vec::new() };
    stem = stem.strip_suffix(".d").unwrap_or(stem);
    let mut bases = vec![stem.to_string(), format!("{stem}/index")];
    if js::basename(stem) == "index" {
        bases.push(js::dirname(stem).to_string());
    }
    let names = bases.iter().flat_map(|base| [".ts", ".tsx", ".js", ".jsx"].iter().map(move |extension| format!("{base}{extension}")));
    names.filter(|name| name != path).collect()
}

/// Find the files that an update of `changed` must rewrite and scan.
///
/// The [changed names](name_users) and the edges to removed nodes give the files to rewrite. A changed file whose
/// names are not known takes every file with a reverse edge instead. Stored imports and the imports in the current
/// source text give the files that are only read.
pub fn discover(db: &Connection, changed: &[String], budget: Budget, root: &str, changes: &Changes) -> Result<Closure> {
    let mut affected: BTreeSet<String> = changed.iter().cloned().collect();
    let mut order: Vec<String> = changed.to_vec();
    let mut queue: VecDeque<(String, usize)> = changed.iter().filter(|path| !changes.names.contains_key(*path)).map(|path| (path.clone(), 0)).collect();
    let mut owners: FxHashSet<String> = FxHashSet::default();
    let mut replaced: FxHashSet<String> = FxHashSet::default();
    let mut seeds: Vec<(String, Change)> = Vec::new();
    let configured = serde_json::to_string(&changes.configured).map_err(std::io::Error::from)?;
    let is_stored = |path: &str| -> Result<bool> { Ok(db::count(db, "SELECT COUNT(*) FROM nodes WHERE file_path = ?", [path])? > 0) };
    for path in changed {
        let change = changes.names.get(path).cloned().unwrap_or(Change::Every);
        let exists = files::is_file(path);
        let was_stored = is_stored(path)?;
        if !exists || !was_stored {
            replaced.insert(path.clone());
        }
        if exists && !was_stored {
            for alias in aliases(path) {
                // A new file that takes the place of another one gives the importers of that file all of its own names.
                let change = if is_stored(&alias)? { Change::Every } else { change.clone() };
                replaced.insert(alias.clone());
                if !changes.names.contains_key(path) {
                    queue.push_back((alias.clone(), 0));
                }
                seeds.push((alias, change));
            }
        }
        seeds.push((path.clone(), change));
    }
    'search: while let Some((path, depth)) = queue.pop_front() {
        if depth >= budget.max_depth {
            continue;
        }
        let is_replaced = replaced.contains(&path);
        let owned = dependents(db, OWNERS, &path, is_replaced, &configured)?;
        for owner in owned.into_iter().chain(dependents(db, IMPORTERS, &path, is_replaced, &configured)?) {
            if owner == path || !owners.insert(owner.clone()) {
                continue;
            }
            if owners.len() > budget.max_relationship_owners {
                break 'search;
            }
            if affected.insert(owner.clone()) {
                order.push(owner.clone());
                queue.push_back((owner, depth + 1));
            }
        }
    }
    // Files taken for a name are relationship owners like the others.
    let limit = budget.max_relationship_owners;
    let mut users = name_users(db, root, changes, seeds, &replaced, limit)?;
    for id in &changes.removed {
        users.extend(db::rows(db, NODE_USERS, params![id, configured], |row| db::required(row, 0))?);
    }
    for path in users {
        if !changed.contains(&path) {
            owners.insert(path.clone());
        }
        if affected.insert(path.clone()) {
            order.push(path);
        }
    }

    let mut context: BTreeSet<String> = BTreeSet::new();
    let mut queue: VecDeque<(String, usize)> = order.into_iter().map(|path| (path, 0)).collect();
    let mut seen: FxHashSet<String> = FxHashSet::default();
    while let Some((path, depth)) = queue.pop_front() {
        if depth >= budget.max_depth {
            continue;
        }
        for dependency in related(db, IMPORTS, &path)? {
            if !files::is_file(&dependency) {
                continue;
            }
            if !affected.contains(&dependency) {
                context.insert(dependency.clone());
            }
            if seen.insert(dependency.clone()) {
                queue.push_back((dependency, depth + 1));
            }
        }
    }

    // The stored graph does not know the imports that the edit added.
    let mut queue: VecDeque<(String, usize)> = changed.iter().map(|path| (path.clone(), 0)).collect();
    let mut seen: FxHashSet<String> = FxHashSet::default();
    while let Some((path, depth)) = queue.pop_front() {
        if depth >= budget.max_depth || !seen.insert(path.clone()) {
            continue;
        }
        for dependency in live_imports(&path) {
            if !affected.contains(&dependency) {
                context.insert(dependency.clone());
            }
            if !seen.contains(&dependency) {
                queue.push_back((dependency, depth + 1));
            }
        }
    }

    let unsafe_reason = unsafe_path(changed, root);
    let mut affected: Vec<String> = affected.into_iter().collect();
    sort_unique(&mut affected);
    let mut scanned: Vec<String> = affected.iter().cloned().chain(context).collect();
    sort_unique(&mut scanned);
    let within_budget = unsafe_reason.is_none() && owners.len() <= budget.max_relationship_owners && scanned.len() <= budget.max_files;
    Ok(Closure { affected, scanned, within_budget, unsafe_reason })
}

fn unsafe_path(changed: &[String], root: &str) -> Option<String> {
    changed.iter().find_map(|path| {
        let relative = js::relative(root, path);
        if relative.is_empty() || relative.starts_with("..") {
            Some(format!("path outside project root: {path}"))
        } else if !is_source(path) {
            Some(format!("unsupported source path: {path}"))
        } else {
            None
        }
    })
}

fn is_source(path: &str) -> bool {
    extract::has_script_extension(&path.to_ascii_lowercase())
}

/// Relative imports in the current text of a file, resolved without a compiler.
fn live_imports(path: &str) -> Vec<String> {
    static PATTERNS: LazyLock<[Regex; 3]> = LazyLock::new(|| {
        [
            r#"(?-u:\b)import\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']"#,
            r#"(?-u:\b)export\s+(?:[^;]*?\s+from\s+)["']([^"']+)["']"#,
            r#"(?-u:\b)(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)"#,
        ]
        .map(js_regex)
    });
    const SUFFIXES: [&str; 12] =
        ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".d.ts", "/index.ts", "/index.tsx", "/index.mts", "/index.cts"];
    let Ok(bytes) = files::read(path) else { return Vec::new() };
    let source = String::from_utf8_lossy(&bytes);
    let specifiers: BTreeSet<&str> = PATTERNS
        .iter()
        .flat_map(|pattern| pattern.captures_iter(&source))
        .filter_map(|captures| captures.get(1).map(|specifier| specifier.as_str()))
        .filter(|specifier| specifier.starts_with('.'))
        .collect();
    let mut found: Vec<String> = specifiers
        .into_iter()
        .filter_map(|specifier| {
            let base = js::resolve_from(js::dirname(path), specifier);
            SUFFIXES.iter().map(|suffix| format!("{base}{suffix}")).find(|candidate| is_source(candidate) && files::is_file(candidate))
        })
        .collect();
    sort_unique(&mut found);
    found
}

/// Whether a deleted file keeps edges from files that the closure does not scan.
///
/// Those edges would keep their old import classification, unlike in a clean scan.
pub fn leaves_stale_edges(db: &Connection, deleted: &[&String], closure: &Closure, configured: &[String]) -> Result<bool> {
    let scanned: FxHashSet<&str> = closure.scanned.iter().map(String::as_str).collect();
    let sql = "SELECT DISTINCT COALESCE(s.file_path, '') FROM nodes t JOIN edges e ON e.target = t.id LEFT JOIN nodes s ON s.id = e.source
      WHERE t.file_path = ?1 AND e.type NOT IN (SELECT value FROM json_each(?2))";
    let configured = serde_json::to_string(configured).map_err(std::io::Error::from)?;
    for path in deleted {
        let sources = db::rows(db, sql, params![path, configured], |row| db::required(row, 0))?;
        if sources.iter().any(|source| source.is_empty() || !scanned.contains(js::resolve(source).as_str())) {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_live_imports() {
        let root = std::env::temp_dir().join(format!("repo-graph-live-{}", std::process::id()));
        std::fs::create_dir_all(root.join("lib")).unwrap();
        let root = root.to_str().unwrap().to_string();
        for (file, text) in [
            ("a.ts", "import { x,\n y } from './b';\nimport \"./lib\";\nexport * from './c.js'\nconst d = require( './d' ), e = import('./missing');\nimport z from 'pkg';"),
            ("b.tsx", ""),
            ("lib/index.ts", ""),
            ("c.js", ""),
            ("d.mts", ""),
        ] {
            std::fs::write(format!("{root}/{file}"), text).unwrap();
        }
        let found: Vec<String> = live_imports(&format!("{root}/a.ts")).iter().map(|path| path[root.len() + 1..].to_string()).collect();
        assert_eq!(found, ["b.tsx", "c.js", "d.mts", "lib/index.ts"]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_paths_that_an_update_cannot_own() {
        let check = |path: &str| unsafe_path(&[path.to_string()], "/p");
        assert_eq!(check("/p/a.TSX"), None);
        assert_eq!(check("/q/a.ts").as_deref(), Some("path outside project root: /q/a.ts"));
        assert_eq!(check("/p/a.md").as_deref(), Some("unsupported source path: /p/a.md"));
    }
}
