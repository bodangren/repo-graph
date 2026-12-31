//! The walk of a project root and the `watched` rows: the configurations of a graph, and the files that a scan found and
//! did not read.

use crate::db;
use crate::extract;
use crate::files;
use crate::include;
use crate::js;
use crate::model::Result;
use rusqlite::{Connection, params};
use rustc_hash::{FxHashMap, FxHashSet};

/// Directories that the walk skips everywhere.
const SKIPPED: [&str; 2] = ["node_modules", ".git"];
/// Directories that the walk skips only in the root, or next to a `package.json` or `tsconfig.json`.
const OUTPUTS: [&str; 6] = ["dist", "build", ".next", ".turbo", "out", "coverage"];
const DEFAULT_CONFIG: &str = "build-graph.config.json";

/// Whether a file name is that of a configuration that decides how imports resolve.
pub fn is_resolution_config(name: &str) -> bool {
    name == "package.json" || (name.starts_with("tsconfig") && name.ends_with(".json"))
}

fn is_manifest(name: &str) -> bool {
    matches!(name, "package.json" | "tsconfig.json")
}

/// What the walk looks for.
pub struct Rules<'a> {
    root: &'a str,
    patterns: include::Patterns,
    /// Without `--config`, the file in the root holds the custom edges.
    has_default_config: bool,
}

/// A file of the walk.
pub struct Found {
    pub path: String,
    pub is_config: bool,
}

impl<'a> Rules<'a> {
    pub fn new(root: &'a str, patterns: &[String], config: Option<&str>) -> Self {
        Self { root, patterns: include::Patterns::new(patterns), has_default_config: config.is_none() }
    }

    /// The kind of a file of a directory, or `None` when the graph does not watch it.
    fn classify(&self, path: &str, name: &str, is_root: bool) -> Option<Found> {
        let is_config = is_resolution_config(name) || (is_root && self.has_default_config && name == DEFAULT_CONFIG);
        let is_source = || {
            extract::has_script_extension(name)
                || (!self.patterns.is_empty() && self.patterns.matches(&js::relative(self.root, path)))
        };
        (is_config || is_source()).then(|| Found { path: path.to_string(), is_config })
    }

    /// Give every watched file below the root to `found`. Links are not followed.
    ///
    /// `enters` decides about a directory below the root that has its own `.git`.
    pub fn walk(&self, enters: &mut dyn FnMut(&str) -> bool, found: &mut dyn FnMut(Found)) {
        let mut directories = vec![self.root.to_string()];
        while let Some(directory) = directories.pop() {
            let is_root = directory == self.root;
            let Ok(entries) = std::fs::read_dir(&directory) else { continue };
            let entries: Vec<(String, std::fs::FileType)> = entries
                .flatten()
                .filter_map(|entry| Some((entry.file_name().to_string_lossy().into_owned(), entry.file_type().ok()?)))
                .collect();
            if !is_root && entries.iter().any(|(name, _)| name == ".git") && !enters(&directory) {
                continue;
            }
            let has_manifest = entries.iter().any(|(name, _)| is_manifest(name));
            for (name, kind) in entries {
                if kind.is_dir() {
                    let is_output = (is_root || has_manifest) && OUTPUTS.contains(&name.as_str());
                    if !SKIPPED.contains(&name.as_str()) && !is_output {
                        directories.push(js::join(&directory, &name));
                    }
                } else if kind.is_file()
                    && let Some(file) = self.classify(&js::join(&directory, &name), &name, is_root)
                {
                    found(file);
                }
            }
        }
    }

    /// What [`Rules::walk`] would give for one existing path.
    pub fn covers(&self, path: &str, enters: &mut dyn FnMut(&str) -> bool) -> Option<Found> {
        let below = path.strip_prefix(self.root.trim_end_matches('/'))?.strip_prefix('/')?;
        let names: Vec<&str> = below.split('/').collect();
        let (name, parents) = names.split_last()?;
        let mut directory = self.root.to_string();
        for (depth, part) in parents.iter().enumerate() {
            let is_output = OUTPUTS.contains(part)
                && (depth == 0 || ["package.json", "tsconfig.json"].iter().any(|manifest| files::exists(&js::join(&directory, manifest))));
            directory = js::join(&directory, part);
            let is_link = !std::fs::symlink_metadata(&directory).is_ok_and(|metadata| metadata.is_dir());
            if SKIPPED.contains(part) || is_output || is_link {
                return None;
            }
            if std::fs::symlink_metadata(js::join(&directory, ".git")).is_ok() && !enters(&directory) {
                return None;
            }
        }
        std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file()).then(|| self.classify(path, name, parents.is_empty()))?
    }
}

/// The size, time, and content hash of a file. All are `None` when it cannot be read.
#[derive(Clone, Default)]
pub struct Stamp {
    pub content_hash: Option<String>,
    pub size: Option<i64>,
    pub modified_at: Option<i64>,
}

impl Stamp {
    /// The stamp of `bytes`, which were read after `stat` was taken.
    pub fn new(stat: Option<(i64, i64)>, bytes: &[u8]) -> Self {
        Self { content_hash: Some(files::hash_bytes(bytes)), size: stat.map(|stat| stat.0), modified_at: stat.map(|stat| stat.1) }
    }

    /// Take the size and time, and then read. An edit between them leaves the record behind the file.
    pub fn take(path: &str) -> Self {
        let stat = files::stat(path);
        std::fs::read(path).map_or_else(|_| Self::default(), |bytes| Self::new(stat, &bytes))
    }
}

/// A list of paths below one root that takes little memory: one buffer, with each directory once. A scan holds it from
/// its walk to its end.
#[derive(Default)]
struct Paths {
    /// Names, each with a NUL after it. A directory starts and ends with `/`, and the names that follow are in it.
    text: String,
    /// Where the last directory of `text` is.
    directory: std::ops::Range<usize>,
}

impl Paths {
    /// Add `below`, the path of a file from the root, which starts with `/`.
    fn push(&mut self, below: &str) {
        let (directory, name) = below.split_at(below.rfind('/').map_or(0, |slash| slash + 1));
        if &self.text[self.directory.clone()] != directory {
            let start = self.text.len();
            self.text.push_str(directory);
            self.directory = start..self.text.len();
            self.text.push('\0');
        }
        self.text.push_str(name);
        self.text.push('\0');
    }

    /// The paths as they were added, below `root`.
    fn below<'a>(&'a self, root: &'a str) -> impl Iterator<Item = String> + 'a {
        let mut directory = "";
        self.text.split_terminator('\0').filter_map(move |entry| {
            if entry.starts_with('/') {
                directory = entry;
                return None;
            }
            Some(format!("{root}{directory}{entry}"))
        })
    }
}

/// The `watched` rows that a full scan collects before it discovers the projects.
#[derive(Default)]
pub struct Scanned {
    pub configs: FxHashMap<String, Stamp>,
    sources: Paths,
    root: String,
    /// Directories with their own `.git`.
    checkouts: Vec<String>,
}

impl Scanned {
    pub fn take(root: &str, patterns: &[String], config: Option<&str>) -> Self {
        let mut scanned = Self { root: root.trim_end_matches('/').to_string(), ..Self::default() };
        let Self { configs, sources, checkouts, root: below } = &mut scanned;
        let mut enters = |directory: &str| {
            checkouts.push(format!("{directory}/"));
            true
        };
        Rules::new(root, patterns, config).walk(&mut enters, &mut |file| {
            if file.is_config {
                let stamp = Stamp::take(&file.path);
                configs.insert(file.path, stamp);
            } else {
                sources.push(&file.path[below.len()..]);
            }
        });
        // The configuration of custom edges, which can be anywhere, or missing.
        if let Some(config) = config {
            let config = js::resolve(config);
            let stamp = Stamp::take(&config);
            configs.insert(config, stamp);
        }
        scanned.sources.text.shrink_to_fit();
        scanned
    }

    /// Store the rows. The `files` table must be complete: it says which files the scan read.
    pub fn write(mut self, db: &Connection, extended: Vec<(String, Stamp)>) -> Result<()> {
        // A checkout inside the root with no stored file is not part of the project.
        let mut unused = Vec::new();
        for checkout in &self.checkouts {
            if !has_stored_below(db, checkout)? {
                unused.push(checkout.as_str());
            }
        }
        let is_used = |path: &str| !unused.iter().any(|checkout| path.starts_with(checkout));
        self.configs.retain(|path, _| is_used(path));
        // A configuration that another one extends is watched wherever it is.
        for (path, stamp) in extended {
            self.configs.entry(path).or_insert(stamp);
        }
        for (path, stamp) in &self.configs {
            write_config(db, path, stamp)?;
        }
        let sql = "INSERT OR IGNORE INTO watched (path, kind) SELECT ?1, 'skipped' WHERE NOT EXISTS (SELECT 1 FROM files WHERE path = ?1)";
        let mut insert = db.prepare(sql)?;
        for path in self.sources.below(&self.root).filter(|path| is_used(path)) {
            insert.execute([path])?;
        }
        Ok(())
    }
}

/// Whether the graph holds a file below `directory`, which ends with `/`.
fn has_stored_below(db: &Connection, directory: &str) -> Result<bool> {
    // `0` is the character after `/`.
    let end = format!("{}0", &directory[..directory.len() - 1]);
    let sql = "SELECT 1 FROM files WHERE path >= ? AND path < ?";
    Ok(db.prepare_cached(sql)?.exists([directory, &end])?)
}

fn write_config(db: &Connection, path: &str, stamp: &Stamp) -> Result<()> {
    let sql = "INSERT OR REPLACE INTO watched (path, kind, content_hash, size, modified_at) VALUES (?, 'config', ?, ?, ?)";
    db.prepare_cached(sql)?.execute(params![path, stamp.content_hash, stamp.size, stamp.modified_at])?;
    Ok(())
}

/// What an update changes in `watched`.
pub struct Update {
    patterns: Vec<String>,
    config: Option<String>,
    /// The named configurations as they were before the update read them; `None` when the file is gone.
    named: Vec<(String, Option<Stamp>)>,
}

impl Update {
    /// Take the stamps of the named configurations, before the update reads them.
    pub fn take(named: &[String], patterns: &[String], config: Option<&str>) -> Self {
        let mut update = Self { patterns: patterns.to_vec(), config: config.map(str::to_string), named: Vec::new() };
        update.add(named);
        update
    }

    /// Take the stamps of more configurations that the update follows, such as one that a pattern newly matches.
    pub fn add(&mut self, paths: &[String]) {
        for path in paths.iter().map(|path| js::resolve(path)).filter(|path| is_resolution_config(js::basename(path))) {
            if !self.named.iter().any(|(known, _)| *known == path) {
                let stamp = files::exists(&path).then(|| Stamp::take(&path));
                self.named.push((path, stamp));
            }
        }
    }

    /// Move each of `paths` into or out of the skipped files, and rewrite the rows of the named configurations. The
    /// `files` table must be up to date.
    pub fn write<'p>(&self, db: &Connection, root: &str, paths: impl Iterator<Item = &'p str>) -> Result<()> {
        let rules = Rules::new(root, &self.patterns, self.config.as_deref());
        let mut is_entered = |directory: &str| has_stored_below(db, &format!("{directory}/")).unwrap_or(true);
        for (path, stamp) in &self.named {
            match stamp {
                Some(stamp) => {
                    let is_known = db.prepare_cached("SELECT 1 FROM watched WHERE path = ? AND kind = 'config'")?.exists([path])?;
                    if is_known || rules.covers(path, &mut is_entered).is_some() {
                        write_config(db, path, stamp)?;
                    }
                }
                // The row of the `--config` file stays, so that the loss of the file shows.
                None if self.config.as_deref() != Some(path) => {
                    db.prepare_cached("DELETE FROM watched WHERE path = ?")?.execute([path])?;
                }
                None => {}
            }
        }
        let mut seen = FxHashSet::default();
        for path in paths.filter(|path| seen.insert(*path)) {
            let is_stored = db.prepare_cached("SELECT 1 FROM files WHERE path = ?")?.exists([path])?;
            let is_skipped = !is_stored && rules.covers(path, &mut is_entered).is_some_and(|file| !file.is_config);
            if is_skipped {
                db.prepare_cached("INSERT OR IGNORE INTO watched (path, kind) VALUES (?, 'skipped')")?.execute([path])?;
            } else {
                db.prepare_cached("DELETE FROM watched WHERE path = ? AND kind = 'skipped'")?.execute([path])?;
            }
        }
        Ok(())
    }
}

/// The stored rows of one table as `path`, kind, and stamp, in database order.
pub fn rows(db: &Connection, sql: &str) -> Result<Vec<(String, String, Stamp)>> {
    db::rows(db, sql, [], |row| {
        let stamp = Stamp { content_hash: db::text(row, 2)?, size: row.get(3)?, modified_at: row.get(4)? };
        Ok((db::required(row, 0)?, db::required(row, 1)?, stamp))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(name: &str, paths: &[&str]) -> String {
        let root = std::env::temp_dir().join(format!("repo-graph-walk-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for path in paths {
            let file = root.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "x").unwrap();
        }
        root.to_str().unwrap().to_string()
    }

    #[test]
    fn the_walk_and_the_single_path_agree() {
        let paths = [
            "a.ts",
            "notes.md",
            "package.json",
            "build-graph.config.json",
            "dist/out.ts",
            "src/app/build/page.ts",
            "pkg/tsconfig.json",
            "pkg/dist/out.js",
            "node_modules/x/index.ts",
            "nested/.git",
            "nested/inner.ts",
            "src/tsconfig.build.json",
            "src/data.json",
        ];
        let root = tree("rules", &paths);
        std::os::unix::fs::symlink(format!("{root}/src"), format!("{root}/linked")).unwrap();
        let rules = Rules::new(&root, &["*.md".to_string()], None);
        let mut found = Vec::new();
        rules.walk(&mut |_| false, &mut |file| found.push(file.path[root.len() + 1..].to_string()));
        found.sort();
        let expected =
            ["a.ts", "build-graph.config.json", "notes.md", "package.json", "pkg/tsconfig.json", "src/app/build/page.ts", "src/tsconfig.build.json"];
        assert_eq!(found, expected);
        let covered: Vec<&str> =
            paths.into_iter().filter(|path| rules.covers(&format!("{root}/{path}"), &mut |_| false).is_some()).collect();
        let mut covered: Vec<&str> = covered;
        covered.sort_unstable();
        assert_eq!(covered, expected);
        assert!(rules.covers(&format!("{root}/linked/app/build/page.ts"), &mut |_| false).is_none());
        assert!(rules.covers(&format!("{root}/nested/inner.ts"), &mut |_| true).is_some());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_compact_list_gives_back_its_paths() {
        let below = ["/a.ts", "/b.ts", "/x/c.ts", "/x/y/d.ts", "/x/e.ts", "/f.ts"];
        let mut paths = Paths::default();
        below.iter().for_each(|path| paths.push(path));
        assert_eq!(paths.below("/root").collect::<Vec<_>>(), below.map(|path| format!("/root{path}")));
    }

    #[test]
    fn a_stamp_takes_the_time_of_the_file_and_the_hash_of_its_bytes() {
        let root = tree("stamp", &["a.ts"]);
        let path = format!("{root}/a.ts");
        let stamp = Stamp::take(&path);
        assert_eq!(stamp.content_hash, Some(files::hash_bytes(b"x")));
        assert_eq!(stamp.size.zip(stamp.modified_at), files::stat(&path));
        assert!(Stamp::take(&format!("{root}/gone")).content_hash.is_none());
        std::fs::remove_dir_all(root).unwrap();
    }
}
