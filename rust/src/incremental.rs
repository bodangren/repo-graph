//! Bounded update closures (`incremental.ts`).

use crate::contracts::js_regex;
use crate::db;
use crate::extract;
use crate::files;
use crate::js;
use crate::model::Result;
use regex::Regex;
use rusqlite::Connection;
use rustc_hash::FxHashSet;
use std::collections::{BTreeSet, HashMap, VecDeque};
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

const OWNERS: &str = "SELECT DISTINCT s.file_path FROM nodes t JOIN edges e ON e.target = t.id JOIN nodes s ON s.id = e.source
  WHERE t.file_path = ? AND s.file_path <> '' ORDER BY s.file_path";
// `CROSS JOIN` fixes the join order. SQLite would otherwise read every import of the graph for each file.
const IMPORTS: &str = "SELECT DISTINCT t.file_path FROM nodes s CROSS JOIN edges e ON e.source = s.id CROSS JOIN nodes t ON t.id = e.target
  WHERE s.file_path = ? AND e.type = 'imports' AND t.file_path <> '' ORDER BY t.file_path";

fn related(db: &Connection, sql: &str, path: &str) -> Result<Vec<String>> {
    db::rows(db, sql, [path], |row| db::required(row, 0))
}

/// Find the files that an update of `changed` must rewrite and scan.
///
/// Reverse edges give the files to rewrite. Stored imports and the imports in
/// the current source text give the files that are only read.
pub fn discover(db: &Connection, changed: &[String], budget: Budget, root: &str) -> Result<Closure> {
    let mut affected: BTreeSet<String> = changed.iter().cloned().collect();
    let mut order: Vec<String> = changed.to_vec();
    let mut queue: VecDeque<(String, usize)> = changed.iter().map(|path| (path.clone(), 0)).collect();
    let mut owners: FxHashSet<String> = FxHashSet::default();
    'search: while let Some((path, depth)) = queue.pop_front() {
        if depth >= budget.max_depth {
            continue;
        }
        for owner in related(db, OWNERS, &path)? {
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

    let mut context: BTreeSet<String> = BTreeSet::new();
    let mut queue: VecDeque<(String, usize)> = order.into_iter().map(|path| (path, 0)).collect();
    let mut seen: FxHashSet<String> = FxHashSet::default();
    while let Some((path, depth)) = queue.pop_front() {
        if depth >= budget.max_depth {
            continue;
        }
        for dependency in related(db, IMPORTS, &path)? {
            if !files::exists(&dependency) {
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
    let Ok(bytes) = std::fs::read(path) else { return Vec::new() };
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
            SUFFIXES.iter().map(|suffix| format!("{base}{suffix}")).find(|candidate| is_source(candidate) && files::exists(candidate))
        })
        .collect();
    sort_unique(&mut found);
    found
}

/// Whether a deleted file keeps edges from files that the closure does not scan.
///
/// Those edges would keep their old import classification, unlike in a clean scan.
pub fn leaves_stale_edges(db: &Connection, deleted: &[&String], closure: &Closure) -> Result<bool> {
    let scanned: FxHashSet<&str> = closure.scanned.iter().map(String::as_str).collect();
    let sql = "SELECT DISTINCT COALESCE(s.file_path, '') FROM nodes t JOIN edges e ON e.target = t.id LEFT JOIN nodes s ON s.id = e.source
      WHERE t.file_path = ?";
    for path in deleted {
        if related(db, sql, path)?.iter().any(|source| source.is_empty() || !scanned.contains(js::resolve(source).as_str())) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Package id of every path: the stored one, else the deepest directory with a `tsconfig.json`.
pub fn package_map(db: &Connection, root: &str, paths: &[String]) -> Result<HashMap<String, String>> {
    // Files of one path share a package, so its first row answers for all.
    let mut stored = db.prepare_cached("SELECT package_id FROM nodes WHERE file_path = ? LIMIT 1")?;
    let mut packages = HashMap::with_capacity(paths.len());
    for path in paths {
        let mut rows = stored.query([path])?;
        let package = match rows.next()? {
            Some(row) => db::text(row, 0)?.filter(|package| !package.is_empty()),
            None => None,
        };
        packages.insert(path.clone(), package.unwrap_or_else(|| deepest_package(path, root)));
    }
    Ok(packages)
}

fn deepest_package(path: &str, root: &str) -> String {
    let mut directory = js::dirname(path);
    loop {
        let is_root = directory == root;
        if files::exists(&js::join(directory, "tsconfig.json")) {
            let name = if is_root { "root" } else { js::basename(directory) };
            return if name.is_empty() { "root".into() } else { name.to_string() };
        }
        let parent = js::dirname(directory);
        if is_root || parent == directory {
            return "root".into();
        }
        directory = parent;
    }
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
