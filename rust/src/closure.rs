//! The imports that make a scan read files which the root `tsconfig.json` does not list. An update drops such a file
//! when it takes away its last import.

use crate::js;
use crate::meta;
use crate::model::{Result, Snapshot};
use crate::persist;
use rusqlite::Connection;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;
use std::sync::Arc;

/// For each importing file, the unlisted files that its imports reach. Paths are absolute.
pub type Imports = BTreeMap<String, Vec<String>>;

/// The unlisted targets in the import closure of each file.
pub fn unlisted<'a>(closures: impl Iterator<Item = &'a (Arc<str>, Vec<String>)>, listed: &FxHashSet<Arc<str>>) -> Imports {
    let mut imports = Imports::new();
    for (source, targets) in closures {
        let mut targets: Vec<String> = targets.iter().filter(|target| !listed.contains(target.as_str())).cloned().collect();
        targets.sort_unstable();
        targets.dedup();
        if !targets.is_empty() {
            imports.insert(source.to_string(), targets);
        }
    }
    imports
}

/// The value of [`persist::CLOSURE_KEY`], with paths relative to the root; `None` when no file is read for an import.
pub fn to_meta(imports: &Imports, root: &str) -> Option<String> {
    let relative: BTreeMap<String, Vec<String>> = imports
        .iter()
        .map(|(source, targets)| (js::relative(root, source), targets.iter().map(|target| js::relative(root, target)).collect()))
        .collect();
    (!relative.is_empty()).then(|| serde_json::to_string(&relative).unwrap_or_default())
}

/// The record of a database; `None` when it has none.
pub fn stored(db: &Connection, root: &str) -> Result<Option<Imports>> {
    let Some(value) = meta::get(db, persist::CLOSURE_KEY)? else { return Ok(None) };
    let relative: FxHashMap<String, Vec<String>> = serde_json::from_str(&value).unwrap_or_default();
    let absolute = |path: &str| js::resolve_from(root, path);
    Ok(Some(relative.iter().map(|(source, targets)| (absolute(source), targets.iter().map(|target| absolute(target)).collect())).collect()))
}

/// The files that `sources` made a scan read, also through one another.
pub fn behind(imports: &Imports, sources: &[String]) -> FxHashSet<String> {
    let mut found = FxHashSet::default();
    let mut queue: Vec<&String> = sources.iter().collect();
    while let Some(source) = queue.pop() {
        for target in imports.get(source).into_iter().flatten() {
            if found.insert(target.clone()) {
                queue.push(target);
            }
        }
    }
    found
}

/// The files of `lost` that no other file imports, directly or through files of `lost`.
pub fn unimported(imports: &Imports, mut lost: FxHashSet<String>) -> FxHashSet<String> {
    let outside = imports.iter().filter(|(source, _)| !lost.contains(*source));
    let mut queue: Vec<&String> = outside.flat_map(|(_, targets)| targets).collect();
    while let Some(target) = queue.pop() {
        if lost.remove(target) {
            queue.extend(imports.get(target).into_iter().flatten());
        }
    }
    lost
}

/// Take the rows of `files` out of a snapshot.
pub fn remove(snapshot: &mut Snapshot, read: &mut Vec<Arc<str>>, files: &FxHashSet<String>) {
    let is_kept = |path: &str| !files.contains(path);
    let gone: FxHashSet<Arc<str>> = snapshot.nodes.iter().filter(|node| !is_kept(&node.file_path)).map(|node| node.id.clone()).collect();
    snapshot.nodes.retain(|node| is_kept(&node.file_path));
    snapshot.edges.retain(|edge| !gone.contains(&edge.source));
    snapshot.unresolved.retain(|row| !gone.contains(&row.source));
    snapshot.contract_unresolved.retain(|(path, _)| is_kept(path));
    snapshot.interfaces.retain(|(path, _)| is_kept(path));
    snapshot.uses.retain(|(path, _)| is_kept(path));
    read.retain(|path| is_kept(path));
}
