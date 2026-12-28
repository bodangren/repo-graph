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
    use super::segment_regex;

    #[test]
    fn matches_single_segments() {
        assert!(segment_regex("*.js?n").is_match("a.json"));
        assert!(!segment_regex("*.json").is_match("a.jsonx"));
        assert!(segment_regex("a(b)[c]").is_match("a(b)[c]"));
    }
}
