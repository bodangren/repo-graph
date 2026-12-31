//! TypeScript module resolution (`ts.resolveModuleName`) against the real file system.

use crate::watch;
use crate::js;
use crate::sourcemap::{self, Layout};
use crate::tsconfig::{self, CompilerOptions};
use crate::tspath as path;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, RandomState};
use std::sync::{Arc, OnceLock, RwLock};

const TYPESCRIPT: u8 = 1;
const JAVASCRIPT: u8 = 2;
const DECLARATION: u8 = 4;
const JSON: u8 = 8;

const IMPORTS: u8 = 2;
const SELF_NAME: u8 = 4;
const EXPORTS: u8 = 8;
const PATTERN_TRAILERS: u8 = 16;
const IMPORTS_ROOT: u8 = 64;
const ALL_FEATURES: u8 = 94;
const NODE16_FEATURES: u8 = 30;

/// TypeScript version used for `typesVersions` ranges.
const VERSION: [u64; 3] = [6, 0, 2];

const SHARDS: usize = 32;

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Missing,
    File,
    Directory,
}

/// Fields of a `package.json` that resolution reads.
#[derive(Default)]
struct Package {
    name: Option<String>,
    main: Option<String>,
    types: Option<String>,
    typings: Option<String>,
    tsconfig: Option<String>,
    exports: Option<Value>,
    imports: Option<Value>,
    version_paths: Option<Vec<(String, Vec<String>)>>,
}

/// File system access shared by config parsing and module resolution.
pub struct Host {
    kinds: Vec<RwLock<HashMap<String, Kind>>>,
    packages: Vec<RwLock<HashMap<String, Option<Arc<Package>>>>>,
    layouts: RwLock<HashMap<String, Option<Arc<Layout>>>>,
    /// Names of the packages of the repository, read on first use.
    own_names: OnceLock<HashSet<String>>,
    hasher: RandomState,
    /// The configurations that others extend, as they were read.
    extended: std::sync::Mutex<Vec<(String, watch::Stamp)>>,
}

impl Default for Host {
    fn default() -> Self {
        Self::new()
    }
}

impl Host {
    /// Create a host with empty caches.
    pub fn new() -> Self {
        Self {
            kinds: (0..SHARDS).map(|_| RwLock::default()).collect(),
            packages: (0..SHARDS).map(|_| RwLock::default()).collect(),
            layouts: RwLock::default(),
            own_names: OnceLock::new(),
            hasher: RandomState::new(),
            extended: Default::default(),
        }
    }

    /// Read a configuration that another one extends, and keep its stamp.
    pub fn read_extended(&self, file: &str) -> std::io::Result<Vec<u8>> {
        let stat = crate::files::stat(file);
        let bytes = crate::files::read(file);
        let stamp = bytes.as_ref().map_or_else(|_| watch::Stamp::default(), |bytes| watch::Stamp::new(stat, bytes));
        self.extended.lock().unwrap().push((file.to_string(), stamp));
        bytes
    }

    /// The configurations of [`Host::read_extended`].
    pub fn take_extended(&self) -> Vec<(String, watch::Stamp)> {
        std::mem::take(&mut self.extended.lock().unwrap())
    }

    fn shard(&self, key: &str) -> usize {
        self.hasher.hash_one(key) as usize % SHARDS
    }

    fn kind(&self, file: &str) -> Kind {
        let shard = &self.kinds[self.shard(file)];
        if let Some(kind) = shard.read().unwrap().get(file) {
            return *kind;
        }
        let kind = match std::fs::metadata(file) {
            Ok(metadata) if metadata.is_file() => Kind::File,
            Ok(metadata) if metadata.is_dir() => Kind::Directory,
            _ => Kind::Missing,
        };
        shard.write().unwrap().insert(file.to_string(), kind);
        kind
    }

    /// True when the path is a regular file.
    pub fn is_file(&self, file: &str) -> bool {
        self.kind(file) == Kind::File
    }

    /// True when the path is a directory.
    pub fn is_directory(&self, directory: &str) -> bool {
        self.kind(directory) == Kind::Directory
    }

    /// Resolve symbolic links, or return the path itself when that fails.
    pub fn realpath(&self, file: &str) -> String {
        std::fs::canonicalize(file).ok().and_then(|real| real.into_os_string().into_string().ok()).unwrap_or_else(|| file.to_string())
    }

    /// Sorted file and directory names of one directory; links are followed.
    pub fn entries(&self, directory: &str) -> (Vec<String>, Vec<String>) {
        let mut files = Vec::new();
        let mut directories = Vec::new();
        let Ok(entries) = std::fs::read_dir(directory) else { return (files, directories) };
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            let Ok(mut kind) = entry.file_type() else { continue };
            if kind.is_symlink() {
                match std::fs::metadata(entry.path()) {
                    Ok(metadata) => kind = metadata.file_type(),
                    Err(_) => continue,
                }
            }
            if kind.is_file() {
                files.push(name);
            } else if kind.is_dir() {
                directories.push(name);
            }
        }
        files.sort_by(|left, right| js::utf16_compare(left, right));
        directories.sort_by(|left, right| js::utf16_compare(left, right));
        (files, directories)
    }

    /// The build layout of the package in a directory.
    pub fn layout(&self, package: &str) -> Option<Arc<Layout>> {
        if let Some(layout) = self.layouts.read().unwrap().get(package) {
            return layout.clone();
        }
        let layout = sourcemap::read_layout(self, package).map(Arc::new);
        self.layouts.write().unwrap().insert(package.to_string(), layout.clone());
        layout
    }

    /// The names in the `package.json` files below `root`, without installed packages. Links are not followed.
    fn own_names(&self, root: &str) -> &HashSet<String> {
        self.own_names.get_or_init(|| {
            let mut names = HashSet::new();
            let mut directories = vec![root.to_string()];
            while let Some(directory) = directories.pop() {
                for entry in std::fs::read_dir(&directory).into_iter().flatten().flatten() {
                    let (Ok(name), Ok(kind)) = (entry.file_name().into_string(), entry.file_type()) else { continue };
                    if kind.is_dir() && name != "node_modules" && !name.starts_with('.') {
                        directories.push(path::combine(&directory, &name));
                    } else if name == "package.json" {
                        names.extend(self.package(&directory).and_then(|package| package.name.clone()));
                    }
                }
            }
            names
        })
    }

    fn package(&self, directory: &str) -> Option<Arc<Package>> {
        let shard = &self.packages[self.shard(directory)];
        if let Some(package) = shard.read().unwrap().get(directory) {
            return package.clone();
        }
        let package = crate::files::read(path::combine(directory, "package.json")).ok().map(|bytes| Arc::new(read_package(&bytes)));
        shard.write().unwrap().insert(directory.to_string(), package.clone());
        package
    }
}

fn read_package(bytes: &[u8]) -> Package {
    let loose = || tsconfig::read_json(&tsconfig::decode(bytes), "package.json").unwrap_or_default();
    let Value::Object(mut fields) = serde_json::from_slice::<Value>(bytes).unwrap_or_else(|_| loose()) else { return Package::default() };
    let version_paths = match fields.get("typesVersions") {
        Some(Value::Object(versions)) => versions.iter().find(|(range, _)| version_matches(range)).and_then(|(_, paths)| {
            let paths = paths.as_object()?;
            Some(
                paths
                    .iter()
                    .map(|(pattern, targets)| {
                        let targets =
                            targets.as_array().map_or_else(Vec::new, |items| items.iter().filter_map(Value::as_str).map(str::to_string).collect());
                        (pattern.clone(), targets)
                    })
                    .collect(),
            )
        }),
        _ => None,
    };
    let mut text = |name: &str| match fields.remove(name) {
        Some(Value::String(text)) => Some(text),
        _ => None,
    };
    Package {
        name: text("name"),
        main: text("main"),
        types: text("types"),
        typings: text("typings"),
        tsconfig: text("tsconfig"),
        exports: fields.remove("exports"),
        imports: fields.remove("imports"),
        version_paths,
    }
}

/// Test the bundled TypeScript version against a semver range.
fn version_matches(range: &str) -> bool {
    range.split("||").any(|alternative| {
        let tokens: Vec<&str> = alternative.split_whitespace().collect();
        if let [low, "-", high] = tokens[..] {
            return compare_version(low).is_some_and(|(order, _)| order.is_ge()) && compare_version(high).is_some_and(|(order, _)| order.is_le());
        }
        tokens.iter().all(|token| {
            let operator_length = token.find(|ch: char| ch.is_ascii_alphanumeric() || ch == '*').unwrap_or(token.len());
            let (operator, version) = token.split_at(operator_length);
            if matches!(version, "*" | "x" | "X") {
                return true;
            }
            let Some((order, same_prefix)) = compare_version(version) else { return false };
            match operator {
                ">=" => order.is_ge(),
                ">" => order.is_gt() && !same_prefix,
                "<=" => order.is_le() || same_prefix,
                "<" => order.is_lt(),
                "^" => order.is_ge() && version.split('.').next() == Some("6"),
                "~" | "" | "=" => {
                    if operator == "~" {
                        let shared = version.split('.').take(2).count();
                        order.is_ge() && prefix_matches(version, shared)
                    } else {
                        same_prefix
                    }
                }
                _ => false,
            }
        })
    })
}

fn version_numbers(version: &str) -> Option<Vec<u64>> {
    let core = version.split(['-', '+']).next()?;
    let mut out = Vec::new();
    for part in core.trim_start_matches('v').split('.') {
        if matches!(part, "*" | "x" | "X") {
            break;
        }
        out.push(part.parse().ok()?);
    }
    Some(out)
}

/// Order of the bundled version against a possibly partial one, and prefix equality.
fn compare_version(version: &str) -> Option<(std::cmp::Ordering, bool)> {
    let numbers = version_numbers(version)?;
    let mut padded = [0u64; 3];
    padded.iter_mut().zip(&numbers).for_each(|(slot, number)| *slot = *number);
    Some((VERSION.cmp(&padded), prefix_matches(version, numbers.len())))
}

fn prefix_matches(version: &str, length: usize) -> bool {
    version_numbers(version).is_some_and(|numbers| numbers.iter().zip(VERSION).take(length).all(|(left, right)| *left == right))
}

/// A search result: `None` keeps searching, `Some(None)` stops without a match.
type Search = Option<Option<String>>;

/// Resolver for one set of compiler options.
pub struct Resolver<'h> {
    host: &'h Host,
    options: CompilerOptions,
    kind: i64,
    features: u8,
    conditions: Vec<String>,
    /// Root of the repository whose packages map built files to their sources.
    workspace: Option<String>,
}

#[derive(Clone, Copy)]
struct Lookup<'a> {
    resolver: &'a Resolver<'a>,
    features: u8,
    config: bool,
    /// Accept a package target that a build of the workspace would write.
    unbuilt: bool,
}

impl<'h> Resolver<'h> {
    /// Prepare resolution for the given compiler options.
    pub fn new(host: &'h Host, options: &CompilerOptions) -> Self {
        let kind = options.resolution_kind();
        let mut conditions: Vec<String> = Vec::new();
        if kind != tsconfig::NODE10 && kind != tsconfig::CLASSIC {
            conditions.push(if kind == tsconfig::BUNDLER { "import" } else { "require" }.into());
            if !options.no_dts {
                conditions.push("types".into());
            }
            if kind != tsconfig::BUNDLER {
                conditions.push("node".into());
            }
            conditions.extend(options.conditions.iter().cloned());
        }
        let mut features = match kind {
            tsconfig::NODE16 => NODE16_FEATURES,
            tsconfig::NODE_NEXT | tsconfig::BUNDLER => ALL_FEATURES,
            _ => 0,
        };
        if kind == tsconfig::BUNDLER {
            match options.package_exports {
                Some(true) => features |= EXPORTS,
                Some(false) => features &= !EXPORTS,
                None => {}
            }
            match options.package_imports {
                Some(true) => features |= IMPORTS,
                Some(false) => features &= !IMPORTS,
                None => {}
            }
        }
        Self { host, options: options.clone(), kind, features, conditions, workspace: None }
    }

    /// Map the built files of the packages under `root` to their sources.
    pub fn in_workspace(mut self, root: &str) -> Self {
        self.workspace = Some(root.to_string());
        self
    }

    /// Whether a specifier names a package of the repository, installed or not.
    pub fn is_own_package(&self, specifier: &str) -> bool {
        self.workspace.as_deref().is_some_and(|root| self.host.own_names(root).contains(split_package(specifier).0))
    }

    /// Resolve a package that a configuration extends.
    pub fn resolve_config(host: &Host, name: &str, base: &str) -> Option<String> {
        let options = CompilerOptions { module_resolution: Some(tsconfig::NODE_NEXT), ..CompilerOptions::default() };
        let resolver = Resolver::new(host, &options);
        let lookup = Lookup { resolver: &resolver, features: ALL_FEATURES, config: true, unbuilt: false };
        lookup.resolve(JSON, name, base)
    }

    /// Resolution as the compiler does it, without source mapping.
    #[cfg(test)]
    pub fn resolve(&self, name: &str, containing_file: &str) -> Option<String> {
        self.search(name, containing_file, false)
    }

    /// Resolve a module specifier from a source file to an absolute path, with the
    /// built files of workspace packages replaced by their sources.
    ///
    /// The second value is true when that replaced the file.
    pub fn resolve_source(&self, name: &str, containing_file: &str) -> Option<(String, bool)> {
        let is_package = !path::is_module_relative(name);
        let found = self.search(name, containing_file, is_package)?;
        // A built file of an installed package is never one of the workspace.
        let is_installed = in_node_modules(&found) && self.host.is_file(&found);
        if let Some(root) = &self.workspace
            && is_package
            && !is_installed
        {
            let is_entry = name.split('/').count() == if name.starts_with('@') { 2 } else { 1 };
            if let Some(source) = sourcemap::source_of(self.host, root, &found, is_entry) {
                return Some((source, true));
            }
        }
        Some((found, false))
    }

    fn search(&self, name: &str, containing_file: &str, unbuilt: bool) -> Option<String> {
        let directory = path::directory(containing_file);
        if self.kind == tsconfig::CLASSIC {
            return self.resolve_classic(name, directory);
        }
        let mut extensions = if self.options.no_dts { TYPESCRIPT | JAVASCRIPT } else { TYPESCRIPT | JAVASCRIPT | DECLARATION };
        if self.options.resolves_json() {
            extensions |= JSON;
        }
        Lookup { resolver: self, features: self.features, config: false, unbuilt }.resolve(extensions, name, directory)
    }

    fn resolve_classic(&self, name: &str, directory: &str) -> Option<String> {
        let lookup = Lookup { resolver: self, features: 0, config: false, unbuilt: false };
        let json = if self.options.resolve_json == Some(true) { JSON } else { 0 };
        for extensions in [TYPESCRIPT | DECLARATION, JAVASCRIPT | json] {
            let loader = |candidate: &str, extensions: u8| lookup.load_file(extensions, candidate);
            if let Some(found) = lookup.optional_settings(extensions, name, directory, &loader) {
                return Some(found);
            }
            if path::is_module_relative(name) {
                if let Some(found) = lookup.load_file(extensions, &path::normalize(&path::combine(directory, name))) {
                    return Some(found);
                }
                continue;
            }
            for ancestor in ancestors(directory) {
                if let Some(found) = lookup.load_file(extensions, &path::normalize(&path::combine(ancestor, name))) {
                    return Some(found);
                }
            }
            if extensions & TYPESCRIPT != 0 {
                for ancestor in ancestors(directory) {
                    if let Some(found) = lookup.immediate_node_modules(DECLARATION, name, ancestor, true).flatten() {
                        return Some(found);
                    }
                }
            }
        }
        None
    }
}

fn ancestors(directory: &str) -> impl Iterator<Item = &str> {
    let mut current = Some(directory);
    std::iter::from_fn(move || {
        let directory = current?;
        let parent = path::directory(directory);
        current = if directory == "/" || parent == directory || directory.is_empty() { None } else { Some(parent) };
        Some(directory)
    })
}

fn in_node_modules(file: &str) -> bool {
    file.contains("/node_modules/")
}

/// Strip a known extension, as `removeFileExtension` does.
fn strip_extension(file: &str) -> Option<&str> {
    [".d.ts", ".d.mts", ".d.cts", ".mjs", ".mts", ".cjs", ".cts", ".ts", ".js", ".tsx", ".jsx", ".json"]
        .iter()
        .find_map(|extension| file.strip_suffix(extension).filter(|rest| !rest.is_empty()))
}

/// Best `paths` entry for a name: an exact key, else the longest matching prefix.
fn match_pattern<'p>(paths: &'p [(String, Vec<String>)], name: &str) -> Option<(&'p [String], Option<String>)> {
    let mut best: Option<(&'p [String], usize, String)> = None;
    for (pattern, targets) in paths {
        match pattern.split_once('*') {
            None if pattern == name => return Some((targets, None)),
            None => {}
            Some((_, suffix)) if suffix.contains('*') => {}
            Some((prefix, suffix)) => {
                if name.len() >= prefix.len() + suffix.len()
                    && name.starts_with(prefix)
                    && name.ends_with(suffix)
                    && best.as_ref().is_none_or(|(_, length, _)| prefix.len() > *length)
                {
                    best = Some((targets, prefix.len(), name[prefix.len()..name.len() - suffix.len()].to_string()));
                }
            }
        }
    }
    best.map(|(targets, _, star)| (targets, Some(star)))
}

impl Lookup<'_> {
    fn host(&self) -> &Host {
        self.resolver.host
    }

    fn resolve(&self, extensions: u8, name: &str, directory: &str) -> Option<String> {
        let (found, external) = if self.resolver.kind == tsconfig::NODE10 && !self.config {
            let first = extensions & (TYPESCRIPT | DECLARATION);
            let second = extensions & !(TYPESCRIPT | DECLARATION);
            match self.attempt(first, name, directory) {
                Some(Some(found)) => Some(found),
                Some(None) => None,
                None => self.attempt(second, name, directory).flatten(),
            }
        } else {
            self.attempt(extensions, name, directory).flatten()
        }?;
        if external && !self.resolver.options.preserve_symlinks && !path::is_module_relative(name) {
            return Some(self.host().realpath(&found));
        }
        Some(found)
    }

    fn attempt(&self, extensions: u8, name: &str, directory: &str) -> Option<Option<(String, bool)>> {
        if extensions == 0 {
            return None;
        }
        let loader = |candidate: &str, extensions: u8| self.load_relative(extensions, candidate, true);
        if let Some(found) = self.optional_settings(extensions, name, directory, &loader) {
            let external = in_node_modules(&found);
            return Some(Some((found, external)));
        }
        if path::is_module_relative(name) {
            let combined = path::combine(directory, name);
            let last = path::components(&combined).last().copied().unwrap_or_default().to_string();
            let mut candidate = path::normalize(&combined);
            if (last == "." || last == "..") && !candidate.ends_with('/') {
                candidate.push('/');
            }
            return self.load_relative(extensions, &candidate, true).map(|found| Some((found, false)));
        }
        if self.features & IMPORTS != 0
            && name.starts_with('#')
            && let Some(result) = self.load_imports(extensions, name, directory)
        {
            return Some(result.map(|found| (found, false)));
        }
        if self.features & SELF_NAME != 0
            && let Some(result) = self.load_self_name(extensions, name, directory)
        {
            return Some(result.map(|found| (found, false)));
        }
        if name.contains(':') {
            return None;
        }
        let mut result = self.nearest_node_modules(extensions, name, directory);
        if result.is_none() && extensions & DECLARATION != 0 {
            result = self.type_roots(name).map(Some);
        }
        result.map(|found| found.map(|found| (found, true)))
    }

    /// `paths`, then `baseUrl` or `rootDirs`.
    fn optional_settings(&self, extensions: u8, name: &str, directory: &str, loader: &dyn Fn(&str, u8) -> Option<String>) -> Option<String> {
        let options = &self.resolver.options;
        if let Some(paths) = &options.paths
            && !path::is_relative(name)
        {
            let base = options.base_url.as_ref().or(options.paths_base.as_ref()).cloned().unwrap_or_else(js::cwd);
            if let Some(result) = self.load_with_paths(extensions, name, &base, paths, loader)
                && result.is_some()
            {
                return result;
            }
        }
        if !path::is_module_relative(name) {
            let base = options.base_url.as_ref()?;
            return loader(&path::normalize(&path::combine(base, name)), extensions);
        }
        let root_dirs = options.root_dirs.as_ref()?;
        let candidate = path::normalize(&path::combine(directory, name));
        let (matched, prefix) = root_dirs
            .iter()
            .filter_map(|root| {
                let mut normalized = path::normalize(root);
                if !normalized.ends_with('/') {
                    normalized.push('/');
                }
                candidate.starts_with(&normalized).then_some((root, normalized))
            })
            .fold(None, |best: Option<(&String, String)>, entry| match best {
                Some(best) if best.1.len() >= entry.1.len() => Some(best),
                _ => Some(entry),
            })?;
        if let Some(found) = loader(&candidate, extensions) {
            return Some(found);
        }
        let suffix = &candidate[prefix.len()..];
        root_dirs.iter().filter(|root| *root != matched).find_map(|root| loader(&path::combine(&path::normalize(root), suffix), extensions))
    }

    /// `tryLoadModuleUsingPaths`: `Some(None)` when a pattern matched without a file.
    fn load_with_paths(
        &self,
        extensions: u8,
        name: &str,
        base: &str,
        paths: &[(String, Vec<String>)],
        loader: &dyn Fn(&str, u8) -> Option<String>,
    ) -> Search {
        let (targets, star) = match_pattern(paths, name)?;
        for target in targets {
            let replaced = match star.as_deref() {
                Some(star) if !star.is_empty() => target.replacen('*', star, 1),
                _ => target.clone(),
            };
            let candidate = path::normalize(&path::combine(base, &replaced));
            if strip_extension(target).is_some()
                && let Some(found) = self.try_file(&candidate)
            {
                return Some(Some(found));
            }
            if let Some(found) = loader(&candidate, extensions) {
                return Some(Some(found));
            }
        }
        Some(None)
    }

    fn load_relative(&self, extensions: u8, candidate: &str, use_package: bool) -> Option<String> {
        if !candidate.ends_with('/') {
            if !self.host().is_directory(path::directory(candidate)) {
                return None;
            }
            if let Some(found) = self.load_file(extensions, candidate) {
                return Some(found);
            }
        }
        if !self.host().is_directory(strip_slash(candidate)) {
            return None;
        }
        let package = if use_package { self.package(candidate) } else { None };
        self.load_directory(extensions, candidate, package.as_deref().map(|package| (candidate, package)))
    }

    fn package(&self, directory: &str) -> Option<Arc<Package>> {
        self.host().package(strip_slash(directory))
    }

    /// `loadModuleFromFile`.
    fn load_file(&self, extensions: u8, candidate: &str) -> Option<String> {
        self.load_file_exact(extensions, candidate).or_else(|| self.add_extensions(candidate, extensions, ""))
    }

    /// `loadModuleFromFileNoImplicitExtensions`.
    fn load_file_exact(&self, extensions: u8, candidate: &str) -> Option<String> {
        if !path::base_name(candidate).contains('.') {
            return None;
        }
        let stem = strip_extension(candidate).unwrap_or_else(|| &candidate[..candidate.rfind('.').unwrap_or(candidate.len())]);
        self.add_extensions(stem, extensions, &candidate[stem.len()..])
    }

    fn add_extensions(&self, stem: &str, extensions: u8, original: &str) -> Option<String> {
        let try_list = |list: &[(u8, &str)]| {
            list.iter().filter(|(flag, _)| extensions & flag != 0).find_map(|(_, extension)| self.try_file(&format!("{stem}{extension}")))
        };
        match original {
            ".mjs" | ".mts" | ".d.mts" => try_list(&[(TYPESCRIPT, ".mts"), (DECLARATION, ".d.mts"), (JAVASCRIPT, ".mjs")]),
            ".cjs" | ".cts" | ".d.cts" => try_list(&[(TYPESCRIPT, ".cts"), (DECLARATION, ".d.cts"), (JAVASCRIPT, ".cjs")]),
            ".json" => try_list(&[(DECLARATION, ".d.json.ts"), (JSON, ".json")]),
            ".tsx" | ".jsx" => {
                try_list(&[(TYPESCRIPT, ".tsx"), (TYPESCRIPT, ".ts"), (DECLARATION, ".d.ts"), (JAVASCRIPT, ".jsx"), (JAVASCRIPT, ".js")])
            }
            ".ts" | ".d.ts" | ".js" | "" => {
                try_list(&[(TYPESCRIPT, ".ts"), (TYPESCRIPT, ".tsx"), (DECLARATION, ".d.ts"), (JAVASCRIPT, ".js"), (JAVASCRIPT, ".jsx")])
                    .or_else(|| if self.config { self.try_file(&format!("{stem}.json")) } else { None })
            }
            _ => {
                let is_declaration = original.starts_with(".d.") && original.ends_with(".ts");
                if extensions & DECLARATION != 0 && !is_declaration { self.try_file(&format!("{stem}.d{original}.ts")) } else { None }
            }
        }
    }

    fn try_file(&self, file: &str) -> Option<String> {
        let suffixes = &self.resolver.options.module_suffixes;
        if suffixes.is_empty() {
            return self.host().is_file(file).then(|| file.to_string());
        }
        let stem = strip_extension(file).unwrap_or(file);
        let extension = &file[stem.len()..];
        suffixes.iter().map(|suffix| format!("{stem}{suffix}{extension}")).find(|candidate| self.host().is_file(candidate))
    }

    /// `loadFileNameFromPackageJsonField`.
    fn load_package_file(&self, extensions: u8, candidate: &str) -> Option<String> {
        let has = |list: &[&str]| list.iter().any(|extension| candidate.ends_with(extension));
        if (extensions & TYPESCRIPT != 0 && has(&[".ts", ".cts", ".mts", ".tsx"])) || (extensions & DECLARATION != 0 && has(&[".d.ts", ".d.cts", ".d.mts"])) {
            return self.try_file(candidate).map(|_| candidate.to_string());
        }
        if self.config && extensions == JSON && candidate.ends_with(".json") {
            return self.try_file(candidate).map(|_| candidate.to_string());
        }
        self.load_file_exact(extensions, candidate)
    }

    /// `loadNodeModuleFromDirectoryWorker`.
    fn load_directory(&self, extensions: u8, candidate: &str, package: Option<(&str, &Package)>) -> Option<String> {
        let mut package_file = None;
        if let Some((directory, package)) = package
            && strip_slash(directory) == strip_slash(candidate)
        {
            let field = |value: &Option<String>| value.as_ref().filter(|text| !text.is_empty()).map(|text| path::normalize(&path::combine(directory, text)));
            package_file = if self.config {
                field(&package.tsconfig)
            } else {
                let mut file = None;
                if extensions & DECLARATION != 0 {
                    file = field(&package.typings).or_else(|| field(&package.types));
                }
                if file.is_none() && extensions & (TYPESCRIPT | JAVASCRIPT | DECLARATION) != 0 {
                    file = field(&package.main);
                }
                file
            };
        }
        let loader = |file: &str, extensions: u8| {
            self.load_package_file(extensions, file).or_else(|| {
                let widened = if extensions == DECLARATION { TYPESCRIPT | DECLARATION } else { extensions };
                self.load_relative(widened, file, false)
            })
        };
        let index = path::combine(candidate, if self.config { "tsconfig" } else { "index" });
        if let Some(paths) = package.and_then(|(_, package)| package.version_paths.as_ref())
            && package_file.as_ref().is_none_or(|file| path::contains(candidate, file))
        {
            let name = path::relative(candidate, package_file.as_deref().unwrap_or(&index));
            if let Some(result) = self.load_with_paths(extensions, &name, candidate, paths, &loader) {
                return result;
            }
        }
        if let Some(file) = &package_file
            && let Some(found) = loader(file, extensions).or_else(|| self.unbuilt_file(file))
        {
            return Some(found);
        }
        self.load_file(extensions, &index)
    }

    fn scope(&self, directory: &str) -> Option<(String, Arc<Package>)> {
        ancestors(directory).find_map(|ancestor| self.package(ancestor).map(|package| (ancestor.to_string(), package)))
    }

    fn load_self_name(&self, extensions: u8, name: &str, directory: &str) -> Search {
        let (scope, package) = self.scope(directory)?;
        package.exports.as_ref().filter(|exports| is_truthy(exports))?;
        let own = path::components(package.name.as_deref()?);
        let parts = path::components(name);
        if own.iter().enumerate().any(|(index, part)| parts.get(index) != Some(part)) {
            return None;
        }
        let rest = &parts[own.len()..];
        let subpath = if rest.is_empty() { ".".to_string() } else { format!("./{}", rest.join("/")) };
        if self.resolver.options.allows_js() && !in_node_modules(directory) {
            return self.load_exports(&scope, &package, extensions, &subpath);
        }
        self.load_exports(&scope, &package, extensions & (TYPESCRIPT | DECLARATION), &subpath)
            .or_else(|| self.load_exports(&scope, &package, extensions & !(TYPESCRIPT | DECLARATION), &subpath))
    }

    fn load_exports(&self, scope: &str, package: &Package, extensions: u8, subpath: &str) -> Search {
        let exports = package.exports.as_ref().filter(|exports| is_truthy(exports))?;
        if subpath == "." {
            let main = match exports {
                Value::Object(map) if map.keys().any(|key| key.starts_with('.')) => map.get("."),
                _ => Some(exports),
            };
            return self.load_target(scope, extensions, main.filter(|main| is_truthy(main))?, "", false, false);
        }
        let map = exports.as_object().filter(|map| map.keys().all(|key| key.starts_with('.')))?;
        self.load_export_map(scope, extensions, subpath, map, false)
    }

    fn load_imports(&self, extensions: u8, name: &str, directory: &str) -> Search {
        if name == "#" || (name.starts_with("#/") && self.features & IMPORTS_ROOT == 0) {
            return None;
        }
        let (scope, package) = self.scope(directory)?;
        self.load_export_map(&scope, extensions, name, package.imports.as_ref()?.as_object()?, true)
    }

    fn load_export_map(&self, scope: &str, extensions: u8, name: &str, table: &serde_json::Map<String, Value>, imports: bool) -> Search {
        if !name.ends_with('/')
            && !name.contains('*')
            && let Some(target) = table.get(name)
        {
            return self.load_target(scope, extensions, target, "", false, imports);
        }
        let mut keys: Vec<&String> = table.keys().filter(|key| key.matches('*').count() == 1 || key.ends_with('/')).collect();
        keys.sort_by(|left, right| compare_pattern_keys(left, right));
        for key in keys {
            let target = &table[key.as_str()];
            if let Some((prefix, suffix)) = key.split_once('*') {
                if !suffix.is_empty() {
                    if self.features & PATTERN_TRAILERS != 0 && name.starts_with(prefix) && name.ends_with(suffix) {
                        let end = name.len().saturating_sub(suffix.len()).max(prefix.len());
                        return self.load_target(scope, extensions, target, &name[prefix.len()..end], true, imports);
                    }
                } else if let Some(rest) = name.strip_prefix(prefix) {
                    return self.load_target(scope, extensions, target, rest, true, imports);
                }
            } else if let Some(rest) = name.strip_prefix(key.as_str()) {
                return self.load_target(scope, extensions, target, rest, false, imports);
            }
        }
        None
    }

    /// `loadModuleFromTargetExportOrImport`: only a `null` target ends the search without a file.
    fn load_target(&self, scope: &str, extensions: u8, target: &Value, subpath: &str, pattern: bool, imports: bool) -> Search {
        match target {
            Value::String(target) => {
                if !pattern && !subpath.is_empty() && !target.ends_with('/') {
                    return None;
                }
                if !target.starts_with("./") {
                    if !imports || target.starts_with("../") || target.starts_with('/') {
                        return None;
                    }
                    let name = if pattern { target.replace('*', subpath) } else { format!("{target}{subpath}") };
                    return self.resolve(extensions, &name, &format!("{scope}/")).map(Some);
                }
                let is_forbidden = |part: &&str| matches!(*part, ".." | "." | "node_modules");
                if path::components(target)[1..].iter().skip(1).any(is_forbidden) || path::components(subpath).iter().any(is_forbidden) {
                    return None;
                }
                let resolved = path::combine(scope, target);
                let file = path::absolute(&if pattern { resolved.replace('*', subpath) } else { format!("{resolved}{subpath}") }, "/");
                let found = self.load_input_file(extensions, &file).or_else(|| self.load_package_file(extensions, &file));
                found.or_else(|| self.unbuilt_file(&file)).map(Some)
            }
            Value::Object(conditions) => conditions
                .iter()
                .filter(|(condition, _)| {
                    *condition == "default"
                        || self.resolver.conditions.iter().any(|active| active == *condition)
                        || (self.resolver.conditions.iter().any(|active| active == "types")
                            && condition.strip_prefix("types@").is_some_and(version_matches))
                })
                .find_map(|(_, target)| self.load_target(scope, extensions, target, subpath, pattern, imports)),
            Value::Array(targets) => targets.iter().find_map(|target| self.load_target(scope, extensions, target, subpath, pattern, imports)),
            Value::Null => Some(None),
            _ => None,
        }
    }

    /// A missing package target that the sources of a workspace package would build.
    fn unbuilt_file(&self, file: &str) -> Option<String> {
        let root = self.resolver.workspace.as_deref().filter(|_| self.unbuilt)?;
        sourcemap::source_of(self.host(), root, file, true).map(|_| file.to_string())
    }

    /// `tryLoadInputFileForPath`: map an export of build output back to its source.
    fn load_input_file(&self, extensions: u8, file: &str) -> Option<String> {
        let options = &self.resolver.options;
        if self.config || (options.out_dir.is_none() && options.declaration_dir.is_none()) || in_node_modules(file) {
            return None;
        }
        let config = options.config_path.as_deref()?;
        let source_root = options.root_dir.clone().unwrap_or_else(|| path::directory(config).to_string());
        let source_root = strip_slash(&source_root).to_string();
        let mut outputs: Vec<&String> = options.declaration_dir.iter().collect();
        if options.out_dir != options.declaration_dir {
            outputs.extend(options.out_dir.iter());
        }
        for output in outputs {
            let output = path::absolute(output, &source_root);
            if !path::contains(&output, file) || file.len() <= output.len() {
                continue;
            }
            let base = path::combine(&source_root, &file[output.len() + 1..]);
            for (extension, inputs) in [
                (".mjs", &[".mts", ".mjs"][..]),
                (".cjs", &[".cts", ".cjs"]),
                (".js", &[".tsx", ".ts", ".jsx", ".js"]),
                (".json", &[".json"]),
                (".d.mts", &[".mts", ".mjs"]),
                (".d.cts", &[".cts", ".cjs"]),
                (".d.ts", &[".tsx", ".ts", ".jsx", ".js"]),
            ] {
                let Some(stem) = base.strip_suffix(extension) else { continue };
                for input in inputs {
                    if !extension_allowed(extensions, input) {
                        continue;
                    }
                    let candidate = format!("{stem}{input}");
                    if self.host().is_file(&candidate) {
                        return self.load_package_file(extensions, &candidate);
                    }
                }
            }
        }
        None
    }

    fn nearest_node_modules(&self, extensions: u8, name: &str, directory: &str) -> Search {
        for extensions in [extensions & (TYPESCRIPT | DECLARATION), extensions & !(TYPESCRIPT | DECLARATION)] {
            if extensions == 0 {
                continue;
            }
            for ancestor in ancestors(strip_slash(directory)) {
                if path::base_name(ancestor) == "node_modules" {
                    continue;
                }
                if let Some(Some(found)) = self.immediate_node_modules(extensions, name, ancestor, false) {
                    return Some(Some(found));
                }
            }
        }
        None
    }

    fn immediate_node_modules(&self, extensions: u8, name: &str, directory: &str, types_only: bool) -> Search {
        let folder = path::combine(directory, "node_modules");
        if !self.host().is_directory(&folder) {
            return None;
        }
        if !types_only
            && let Some(found) = self.specific_node_modules(extensions, name, &folder)
        {
            return Some(Some(found));
        }
        if extensions & DECLARATION != 0 {
            let types = path::combine(&folder, "@types");
            if self.host().is_directory(&types) {
                return self.specific_node_modules(DECLARATION, &mangle_scoped(name), &types).map(Some);
            }
        }
        None
    }

    fn specific_node_modules(&self, extensions: u8, name: &str, folder: &str) -> Option<String> {
        let candidate = path::normalize(&path::combine(folder, name));
        let (package_name, rest) = split_package(name);
        let package_directory = path::combine(folder, package_name);
        let own_package = self.package(&candidate);
        let root_package = if rest.is_empty() { None } else { self.package(&package_directory) };
        if !rest.is_empty()
            && let Some(own) = &own_package
            && (self.features & EXPORTS == 0 || root_package.as_ref().is_none_or(|root| root.exports.is_none()))
        {
            return self.load_file(extensions, &candidate).or_else(|| self.load_directory(extensions, &candidate, Some((&candidate, own))));
        }
        let package = if rest.is_empty() { own_package } else { root_package };
        if let Some(package) = &package
            && self.features & EXPORTS != 0
            && package.exports.as_ref().is_some_and(is_truthy)
        {
            let subpath = path::combine(".", rest);
            return self.load_exports(&package_directory, package, extensions, &subpath).flatten();
        }
        let loader = |file: &str, extensions: u8| {
            self.load_file(extensions, file)
                .or_else(|| self.load_directory(extensions, file, package.as_deref().map(|package| (package_directory.as_str(), package))))
        };
        if !rest.is_empty()
            && let Some(paths) = package.as_ref().and_then(|package| package.version_paths.as_ref())
            && let Some(result) = self.load_with_paths(extensions, rest, &package_directory, paths, &loader)
        {
            return result;
        }
        loader(&candidate, extensions)
    }

    fn type_roots(&self, name: &str) -> Option<String> {
        for root in self.resolver.options.type_roots.as_ref()? {
            let is_types = strip_slash(root).ends_with("/node_modules/@types");
            let lookup = if is_types { mangle_scoped(name) } else { name.to_string() };
            let candidate = path::combine(root, &lookup);
            if self.host().is_directory(path::directory(&candidate))
                && let Some(found) = self.load_file(DECLARATION, &candidate)
            {
                return Some(found);
            }
            if self.host().is_directory(&candidate) {
                let package = self.package(&candidate);
                if let Some(found) = self.load_directory(DECLARATION, &candidate, package.as_deref().map(|package| (candidate.as_str(), package))) {
                    return Some(found);
                }
            }
        }
        None
    }
}

fn strip_slash(directory: &str) -> &str {
    if directory.len() > 1 { directory.strip_suffix('/').unwrap_or(directory) } else { directory }
}

fn is_truthy(value: &Value) -> bool {
    !matches!(value, Value::Null | Value::Bool(false)) && value.as_str() != Some("")
}

fn extension_allowed(extensions: u8, extension: &str) -> bool {
    let flag = match extension {
        ".js" | ".jsx" | ".mjs" | ".cjs" => JAVASCRIPT,
        ".ts" | ".tsx" | ".mts" | ".cts" => TYPESCRIPT,
        ".json" => JSON,
        _ => DECLARATION,
    };
    extensions & flag != 0
}

fn split_package(name: &str) -> (&str, &str) {
    let mut index = name.find('/');
    if name.starts_with('@') {
        index = index.and_then(|first| name[first + 1..].find('/').map(|second| first + 1 + second));
    }
    index.map_or((name, ""), |index| (&name[..index], &name[index + 1..]))
}

fn mangle_scoped(name: &str) -> String {
    match name.strip_prefix('@') {
        Some(rest) if rest.contains('/') => rest.replacen('/', "__", 1),
        _ => name.to_string(),
    }
}

fn compare_pattern_keys(left: &str, right: &str) -> std::cmp::Ordering {
    let base = |key: &str| key.find('*').map_or(key.len(), |index| index + 1);
    base(right)
        .cmp(&base(left))
        .then_with(|| (!left.contains('*')).cmp(&!right.contains('*')))
        .then_with(|| right.len().cmp(&left.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_type_version_ranges() {
        assert!(version_matches(">=4.2"));
        assert!(version_matches("*"));
        assert!(!version_matches("<=5.0"));
        assert!(!version_matches("<4.7 || ~5.1"));
        assert!(version_matches("6.0"));
    }

    #[test]
    fn orders_export_patterns_by_specificity() {
        let mut keys = vec!["./*", "./features/*", "./features/*.js"];
        keys.sort_by(|left, right| compare_pattern_keys(left, right));
        assert_eq!(keys, vec!["./features/*.js", "./features/*", "./*"]);
        assert_eq!(split_package("@a/b/c/d"), ("@a/b", "c/d"));
        assert_eq!(mangle_scoped("@a/b"), "a__b");
    }

    #[test]
    fn resolves_paths_exports_and_type_packages() {
        let root = std::env::temp_dir().join(format!("repo-graph-resolve-{}", std::process::id()));
        let root = root.to_str().unwrap().to_string();
        for (file, text) in [
            ("src/app.ts", ""),
            ("src/lib/index.tsx", ""),
            ("src/util.ts", ""),
            ("node_modules/exp/package.json", r#"{"exports":{".":{"import":"./i.js","types":"./t.d.ts"},"./sub/*":{"types":"./lib/*.d.ts","import":"./lib/*.js"},"./no":null}}"#),
            ("node_modules/exp/t.d.ts", ""),
            ("node_modules/exp/i.js", ""),
            ("node_modules/exp/lib/x.js", ""),
            ("node_modules/exp/lib/x.d.ts", ""),
            ("node_modules/plain/index.js", ""),
            ("node_modules/@types/plain/index.d.ts", ""),
        ] {
            let target = format!("{root}/{file}");
            std::fs::create_dir_all(js::dirname(&target)).unwrap();
            std::fs::write(target, text).unwrap();
        }
        let host = Host::new();
        let options = CompilerOptions {
            module: Some(99),
            module_resolution: Some(tsconfig::BUNDLER),
            paths: Some(vec![("@/*".into(), vec!["./src/*".into()])]),
            paths_base: Some(root.clone()),
            ..CompilerOptions::default()
        };
        let resolver = Resolver::new(&host, &options);
        let from = format!("{root}/src/app.ts");
        let resolve = |name: &str| resolver.resolve(name, &from).map(|file| file[root.len()..].to_string());
        assert_eq!(resolve("./lib").as_deref(), Some("/src/lib/index.tsx"));
        assert_eq!(resolve("./util.js").as_deref(), Some("/src/util.ts"));
        assert_eq!(resolve("@/util").as_deref(), Some("/src/util.ts"));
        assert_eq!(resolve("exp").as_deref(), Some("/node_modules/exp/t.d.ts"));
        assert_eq!(resolve("exp/sub/x").as_deref(), Some("/node_modules/exp/lib/x.d.ts"));
        assert_eq!(resolve("exp/sub/x.js"), None);
        assert_eq!(resolve("exp/no"), None);
        assert_eq!(resolve("plain").as_deref(), Some("/node_modules/@types/plain/index.d.ts"));
        assert_eq!(resolve("./missing"), None);
        std::fs::remove_dir_all(root).unwrap();
    }
}
