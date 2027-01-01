//! Which names each file takes from which module, and which of them it passes on.
//!
//! An update follows these rows from a changed name to the files that a change of it can affect.

use crate::link::{Export, Value};
use oxc_ast::ast::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::{BTreeMap, BTreeSet};

/// Stands for every name of a module: namespace imports, `export *`, and `await import()`.
pub const EVERY: &str = "*";

/// A name of a module that a file takes: the name, whether the file's own calls can reach it, the name under
/// which the file passes it on, and whether a type position of the file can name it.
pub type Use = (String, bool, Option<String>, bool);

/// The module statements of one file.
#[derive(Default)]
pub struct Uses {
    /// Uses by module: the path of a file, or `!` and a specifier that names no file.
    pub from: BTreeMap<String, Vec<Use>>,
    /// Specifiers that are not relative paths. A new file can change what they name.
    pub packages: BTreeSet<String>,
}

impl Uses {
    /// The stored form, with paths relative to `root`.
    pub fn serialize(self, root: &str) -> String {
        let prefix = format!("{root}/");
        let from: BTreeMap<&str, &Vec<Use>> =
            self.from.iter().map(|(module, uses)| (module.strip_prefix(&prefix).unwrap_or(module), uses)).collect();
        serde_json::to_string(&(from, &self.packages)).unwrap_or_default()
    }

    /// Read the stored form. Module paths stay relative.
    pub fn parse(stored: &str) -> Option<Self> {
        let (from, packages) = serde_json::from_str(stored).ok()?;
        Some(Self { from, packages })
    }

    /// Whether another file can reach a declaration of an imported module through this file.
    pub fn passes(&self) -> bool {
        self.from.values().flatten().any(|(_, _, passed, _)| passed.is_some())
    }
}

/// The module statements of a file, or `None` when it has none.
///
/// `module` gives the key of a specifier in [`Uses::from`]. `typed` holds the first names of the type positions, and
/// `typed_imports` the specifiers of `import("...").name` in a type position.
pub fn collect(
    program: &Program,
    exports: &FxHashMap<Box<str>, Export>,
    values: &FxHashMap<Box<str>, Value>,
    dynamic: &[&str],
    typed: &FxHashSet<&str>,
    typed_imports: &FxHashSet<&str>,
    module: &mut dyn FnMut(&str) -> String,
) -> Option<Uses> {
    // The exported names that resolve through each local name.
    let mut passed: FxHashMap<&str, BTreeSet<&str>> = FxHashMap::default();
    for (name, export) in exports {
        if let Export::Local(local) = export {
            passed.entry(local).or_default().insert(name);
            if let Some(class) = values.get(local).and_then(|value| value.class.as_deref()) {
                passed.entry(class).or_default().insert(name);
            }
        }
    }
    let mut uses = Uses::default();
    let mut found = false;
    let mut add = |uses: &mut Uses, specifier: &str, items: Vec<(&str, bool, Option<&str>, bool)>| {
        found = true;
        if !specifier.starts_with('.') && !specifier.starts_with('/') {
            uses.packages.insert(specifier.to_string());
        }
        let key = module(specifier);
        // Nothing of a package can change; only what the file passes on matters when a new file takes its place.
        let is_named = !key.starts_with('!');
        if key.contains("/node_modules/") {
            return;
        }
        let items = items.into_iter().filter(|(_, _, passed, _)| is_named || passed.is_some());
        let mut items = items.map(|(name, is_used, passed, is_type)| (name.to_string(), is_used, passed.map(str::to_string), is_type)).peekable();
        if is_named || items.peek().is_some() {
            uses.from.entry(key).or_default().extend(items);
        }
    };
    for statement in &program.body {
        match statement {
            Statement::ImportDeclaration(import) => {
                let mut items = Vec::new();
                for specifier in import.specifiers.iter().flatten() {
                    let (local, name) = match specifier {
                        ImportDeclarationSpecifier::ImportSpecifier(item) => (item.local.name.as_str(), item.imported.name()),
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(item) => (item.local.name.as_str(), "default".into()),
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(item) => (item.local.name.as_str(), EVERY.into()),
                    };
                    let name: &str = name.as_str();
                    // A default import of a file without export statements finds the symbol with its local name.
                    let other = (name == "default").then_some(local);
                    let is_type = typed.contains(local);
                    for name in std::iter::once(name).chain(other) {
                        match passed.get(local) {
                            Some(exported) => items.extend(exported.iter().map(|exported| (name.to_string(), Some(*exported), is_type))),
                            None => items.push((name.to_string(), None, is_type)),
                        }
                    }
                }
                add(&mut uses, &import.source.value, items.iter().map(|(name, passed, is_type)| (name.as_str(), true, *passed, *is_type)).collect());
            }
            Statement::ExportNamedDeclaration(export) => {
                if let Some(source) = &export.source {
                    let names: Vec<(String, String)> = export
                        .specifiers
                        .iter()
                        .map(|specifier| (specifier.local.name().to_string(), specifier.exported.name().to_string()))
                        .collect();
                    add(&mut uses, &source.value, names.iter().map(|(name, exported)| (name.as_str(), false, Some(exported.as_str()), false)).collect());
                }
            }
            Statement::ExportAllDeclaration(export) => {
                // Every change of a module can change what `export * as name from` gives under its one name.
                let name = export.exported.as_ref().map(|name| name.name());
                let passed = name.as_ref().map_or(EVERY, |name| name.as_str());
                add(&mut uses, &export.source.value, vec![(EVERY, false, Some(passed), false)]);
            }
            _ => {}
        }
    }
    let mut seen = FxHashSet::default();
    for specifier in dynamic.iter().filter(|specifier| seen.insert(**specifier)) {
        add(&mut uses, specifier, vec![(EVERY, true, None, typed_imports.contains(*specifier))]);
    }
    found.then_some(uses)
}

/// The names of a module that a change can give another meaning.
///
/// Each name says whether only its type declarations changed, which only a type position can meet.
#[derive(Clone, Debug, PartialEq)]
pub enum Change {
    Every,
    Names(BTreeMap<String, bool>),
}

impl Change {
    pub fn is_empty(&self) -> bool {
        matches!(self, Change::Names(names) if names.is_empty())
    }

    /// Whether a use of `name` can meet the change: `Some(true)` only when the use is in a type position.
    pub fn takes(&self, name: &str) -> Option<bool> {
        match self {
            Change::Every => Some(false),
            Change::Names(names) if name == EVERY => (!names.is_empty()).then(|| names.values().all(|is_type| *is_type)),
            Change::Names(names) => names.get(name).copied(),
        }
    }

    /// The change that `export *` passes on, which leaves `default` out.
    pub fn starred(&self) -> Self {
        match self {
            Change::Every => Change::Every,
            Change::Names(names) => {
                Change::Names(names.iter().filter(|(name, _)| *name != "default").map(|(name, is_type)| (name.clone(), *is_type)).collect())
            }
        }
    }

    /// Add `other` and return the part that is new.
    pub fn add(&mut self, other: Self) -> Self {
        match (&mut *self, other) {
            (Change::Every, _) => Change::Names(BTreeMap::new()),
            (_, Change::Every) => {
                *self = Change::Every;
                Change::Every
            }
            (Change::Names(known), Change::Names(names)) => Change::Names(
                names
                    .into_iter()
                    .filter(|(name, is_type)| {
                        let is_new = known.get(name).is_none_or(|known| *known && !is_type);
                        if is_new {
                            known.insert(name.clone(), *is_type);
                        }
                        is_new
                    })
                    .collect(),
            ),
        }
    }
}
