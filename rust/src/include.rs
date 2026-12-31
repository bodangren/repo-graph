//! `--include` glob discovery (`include.ts`).

use crate::contracts::js_regex;
use crate::js;
use regex::Regex;
use rustc_hash::FxHashSet;

/// Directories that every project walk skips.
pub const SKIP_DIRECTORIES: [&str; 8] = ["node_modules", ".git", "dist", "build", ".next", ".turbo", "out", "coverage"];
const MAX_DEPTH: usize = 20;

/// Entry of a directory listing in file system order; links are not followed.
pub struct Entry {
    pub name: String,
    pub is_directory: bool,
    pub is_file: bool,
}

/// List a directory without the skipped names, or `None` when it is unreadable.
pub fn list(directory: &str) -> Option<Vec<Entry>> {
    let entries = std::fs::read_dir(directory).ok()?;
    Some(
        entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().to_string_lossy().into_owned();
                let kind = entry.file_type().ok()?;
                (!SKIP_DIRECTORIES.contains(&name.as_str()))
                    .then_some(Entry { name, is_directory: kind.is_dir(), is_file: kind.is_file() })
            })
            .collect(),
    )
}

/// How many TypeScript files below the root are not in `known`.
///
/// Declaration files, the skipped directories, and other checkouts inside the root are not counted.
pub fn unknown_typescript(root: &str, known: &FxHashSet<&str>) -> usize {
    let is_typescript = |name: &str| {
        name.rsplit_once('.').is_some_and(|(stem, extension)| {
            matches!(extension, "ts" | "tsx" | "mts" | "cts") && !stem.ends_with(".d")
        })
    };
    let mut count = 0;
    let mut directories = vec![root.to_string()];
    while let Some(directory) = directories.pop() {
        for entry in list(&directory).into_iter().flatten() {
            let path = js::join(&directory, &entry.name);
            if entry.is_directory {
                if !std::path::Path::new(&js::join(&path, ".git")).exists() {
                    directories.push(path);
                }
            } else if entry.is_file && is_typescript(&entry.name) && !known.contains(path.as_str()) {
                count += 1;
            }
        }
    }
    count
}

/// Unique absolute paths that match the patterns, in discovery order.
pub fn discover(project_dir: &str, patterns: &[String]) -> Vec<String> {
    let mut found = Vec::new();
    for pattern in patterns {
        let parts: Vec<&str> = pattern.split('/').collect();
        let regexes: Vec<Regex> = parts.iter().map(|part| segment_regex(part)).collect();
        walk(project_dir, 0, 0, &parts, &regexes, &mut found);
    }
    let mut seen = FxHashSet::default();
    found.retain(|path: &String| seen.insert(path.clone()));
    found
}

/// Compiled `--include` patterns.
pub struct Patterns(Vec<(Vec<String>, Vec<Regex>)>);

impl Patterns {
    pub fn new(patterns: &[String]) -> Self {
        let compile = |pattern: &String| {
            let parts: Vec<String> = pattern.split('/').map(str::to_string).collect();
            let regexes = parts.iter().map(|part| segment_regex(part)).collect();
            (parts, regexes)
        };
        Self(patterns.iter().map(compile).collect())
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Whether [`discover`] finds a file at this path below the root, also when the file is gone.
    pub fn matches(&self, relative: &str) -> bool {
        let names: Vec<&str> = relative.split('/').collect();
        !names.iter().any(|name| SKIP_DIRECTORIES.contains(name))
            && self.0.iter().any(|(parts, regexes)| {
                let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
                matches_from(&names, &parts, regexes)
            })
    }
}

fn matches_from(names: &[&str], parts: &[&str], regexes: &[Regex]) -> bool {
    match (parts.first(), names.first()) {
        (Some(&"**"), _) => {
            matches_from(names, &parts[1..], &regexes[1..]) || (names.len() > 1 && matches_from(&names[1..], parts, regexes))
        }
        (Some(_), Some(name)) => {
            regexes[0].is_match(name) && (parts.len() == 1 && names.len() == 1 || matches_from(&names[1..], &parts[1..], &regexes[1..]))
        }
        _ => false,
    }
}

fn walk(directory: &str, index: usize, depth: usize, parts: &[&str], regexes: &[Regex], found: &mut Vec<String>) {
    if index >= parts.len() || depth > MAX_DEPTH {
        return;
    }
    if parts[index] == "**" {
        walk(directory, index + 1, depth, parts, regexes, found);
        for entry in list(directory).into_iter().flatten().filter(|entry| entry.is_directory) {
            walk(&js::join(directory, &entry.name), index, depth + 1, parts, regexes, found);
        }
        return;
    }
    let is_last = index + 1 == parts.len();
    for entry in list(directory).into_iter().flatten().filter(|entry| regexes[index].is_match(&entry.name)) {
        let path = js::join(directory, &entry.name);
        if is_last && entry.is_file {
            found.push(js::resolve(&path));
        } else if !is_last && entry.is_directory {
            walk(&path, index + 1, depth + 1, parts, regexes, found);
        }
    }
}

fn segment_regex(segment: &str) -> Regex {
    let mut pattern = String::from("^");
    for ch in segment.chars() {
        match ch {
            '*' => pattern.push_str(".*"),
            '?' => pattern.push_str(r"[^\n\r\x{2028}\x{2029}]"),
            _ => pattern.push_str(&regex::escape(ch.encode_utf8(&mut [0; 4]))),
        }
    }
    pattern.push('$');
    js_regex(&pattern)
}

#[cfg(test)]
mod tests {
    use super::{Patterns, segment_regex};

    #[test]
    fn matches_paths_like_the_walk() {
        let is_match = |path: &str, pattern: &str| Patterns::new(&[pattern.to_string()]).matches(path);
        assert!(is_match("notes/plan.md", "notes/*.md"));
        assert!(is_match("plan.md", "**/*.md"));
        assert!(is_match("a/b/plan.md", "**/*.md"));
        assert!(!is_match("notes/deep/plan.md", "notes/*.md"));
        assert!(!is_match("notes", "notes/*.md"));
        assert!(!is_match("dist/plan.md", "**/*.md"));
        assert!(!is_match("notes/plan.md", "notes/**"));
    }

    #[test]
    fn matches_single_segments() {
        assert!(segment_regex("*.js?n").is_match("a.json"));
        assert!(!segment_regex("*.json").is_match("a.jsonx"));
        assert!(segment_regex("a(b)[c]").is_match("a(b)[c]"));
    }
}
