//! `tsconfig.json` parsing with TypeScript's option conversion and file matching.

mod json;
mod options;

use crate::js;
use crate::tspath as path;
use crate::tsparse::parse_json;
use crate::tsresolve::{Host, Resolver};
use json::Properties;
pub use json::read as read_json;
use options::{OptionInfo, Section};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

/// Diagnostics as `(code, message)`.
type Errors = Vec<(u32, String)>;

/// Compiler options that change file discovery or module resolution.
#[derive(Clone, Debug, Default)]
pub struct CompilerOptions {
    pub target: Option<i64>,
    pub module: Option<i64>,
    pub module_resolution: Option<i64>,
    pub base_url: Option<String>,
    pub paths: Option<Vec<(String, Vec<String>)>>,
    pub paths_base: Option<String>,
    pub root_dirs: Option<Vec<String>>,
    pub type_roots: Option<Vec<String>>,
    pub allow_js: Option<bool>,
    pub check_js: Option<bool>,
    pub resolve_json: Option<bool>,
    pub out_dir: Option<String>,
    pub declaration_dir: Option<String>,
    pub root_dir: Option<String>,
    pub conditions: Vec<String>,
    pub module_suffixes: Vec<String>,
    pub preserve_symlinks: bool,
    pub package_exports: Option<bool>,
    pub package_imports: Option<bool>,
    pub no_dts: bool,
    pub config_path: Option<String>,
}

/// `ModuleResolutionKind` values.
pub const CLASSIC: i64 = 1;
pub const NODE10: i64 = 2;
pub const NODE16: i64 = 3;
pub const NODE_NEXT: i64 = 99;
pub const BUNDLER: i64 = 100;

impl CompilerOptions {
    fn module_kind(&self) -> i64 {
        if let Some(module) = self.module {
            return module;
        }
        match self.target.filter(|target| *target != 0).unwrap_or(12) {
            99 => 99,
            target if target >= 9 => 7,
            target if target >= 7 => 6,
            target if target >= 2 => 5,
            _ => 1,
        }
    }

    /// `getEmitModuleResolutionKind`.
    pub fn resolution_kind(&self) -> i64 {
        if let Some(kind) = self.module_resolution {
            return kind;
        }
        match self.module_kind() {
            0 | 2 | 3 | 4 => CLASSIC,
            199 => NODE_NEXT,
            100..199 => NODE16,
            _ => BUNDLER,
        }
    }

    /// `getResolveJsonModule`.
    pub fn resolves_json(&self) -> bool {
        self.resolve_json.unwrap_or_else(|| matches!(self.module_kind(), 102 | 199) || self.resolution_kind() == BUNDLER)
    }

    /// `getAllowJSCompilerOption`.
    pub fn allows_js(&self) -> bool {
        self.allow_js.unwrap_or(self.check_js.unwrap_or(false))
    }
}

/// A parsed configuration and the files it includes.
#[derive(Clone, Debug)]
pub struct ParsedConfig {
    pub file_names: Vec<String>,
    pub options: CompilerOptions,
    /// `(diagnostic code, message)`.
    pub errors: Errors,
}

/// The text of a file like `ts.sys.readFile` gives it, without a byte order mark.
pub fn decode(bytes: &[u8]) -> String {
    let utf16 = |unit: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = bytes[2..].chunks_exact(2).map(|pair| unit([pair[0], pair[1]])).collect();
        String::from_utf16_lossy(&units)
    };
    match bytes {
        [0xfe, 0xff, ..] => utf16(u16::from_be_bytes),
        [0xff, 0xfe, ..] => utf16(u16::from_le_bytes),
        [0xef, 0xbb, 0xbf, text @ ..] => String::from_utf8_lossy(text).into_owned(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

fn unreadable(file: &str) -> String {
    format!("Cannot read file '{file}'.")
}

fn read_file(file: &str) -> Result<String, String> {
    crate::files::read(file).map(|bytes| decode(&bytes)).map_err(|_| unreadable(file))
}

/// Read and parse one configuration; `Err` holds the first syntax error, or the error that TypeScript itself throws.
pub fn parse_config_file(host: &Host, config_path: &str) -> Result<ParsedConfig, String> {
    let raw = read_json(&read_file(config_path)?, path::base_name(config_path))?;
    let directory = js::dirname(config_path).to_string();
    let mut errors = Errors::new();
    let mut config = OwnConfig::from_json(host, raw, &directory, config_path, &mut errors);
    config.apply_extended(host, &directory, &[path::absolute(config_path, &directory)], &mut errors)?;
    let OwnConfig { raw, mut options, .. } = config;
    substitute_config_dir(&mut options, &directory);
    options.insert("configFilePath".into(), Value::String(config_path.to_string()));
    let options = to_options(&options);
    let file_names = file_names(host, &raw, &options, &directory, config_path, &mut errors);
    check_references(&raw, &mut errors)?;
    Ok(ParsedConfig { file_names, options, errors })
}

/// One configuration file before it is merged with those that it extends.
struct OwnConfig {
    raw: Value,
    options: Map<String, Value>,
    extended: Vec<String>,
}

/// `getDefaultCompilerOptions`.
fn default_options(config_path: &str) -> Map<String, Value> {
    let is_javascript = path::base_name(config_path) == "jsconfig.json";
    is_javascript.then(|| ("allowJs".to_string(), Value::Bool(true))).into_iter().collect()
}

/// Files that an `extends` value names (`getExtendsConfigPathOrArray`).
fn extended_paths(host: &Host, value: &Value, base: &str, errors: &mut Errors) -> Vec<String> {
    let Some(option) = Section::Root.option("extends") else { return Vec::new() };
    match value {
        Value::String(name) => extended_path(host, name, base, errors).into_iter().collect(),
        Value::Array(names) => {
            let mut paths = Vec::new();
            for name in names {
                match name {
                    Value::String(name) => paths.extend(extended_path(host, name, base, errors)),
                    _ => option.element().into_iter().for_each(|element| element.report_type(errors)),
                }
            }
            paths
        }
        _ => {
            option.report_type(errors);
            Vec::new()
        }
    }
}

/// Collects the options of an extended configuration while its text is converted.
struct Collector<'a> {
    host: &'a Host,
    base: &'a str,
    options: Map<String, Value>,
    extended: Vec<String>,
    /// First compiler option that is next to `compilerOptions`.
    misplaced: Option<String>,
}

impl Properties for Collector<'_> {
    fn set(&mut self, section: Section, name: &str, value: Option<&Value>, option: Option<&'static OptionInfo>, errors: &mut Errors) {
        let value = value.unwrap_or(&Value::Null);
        match option {
            Some(option) if section == Section::Root && option.name == "extends" => {
                self.extended = extended_paths(self.host, value, self.base, errors);
            }
            Some(option) => {
                let converted = option.convert(value, self.base, errors);
                if section == Section::Compiler {
                    self.options.insert(name.to_string(), converted);
                }
            }
            None if section != Section::Root => {
                if !name.is_empty() {
                    section.report_unknown(name, errors);
                }
            }
            None => {
                if name == "excludes" {
                    errors.push(unknown_excludes());
                }
                if self.misplaced.is_none() && Section::Compiler.option(name).is_some_and(OptionInfo::is_misplaced_in_root) {
                    self.misplaced = Some(name.to_string());
                }
            }
        }
    }
}

impl OwnConfig {
    /// Read the configuration that a command names (`parseOwnConfigOfJson`).
    fn from_json(host: &Host, raw: Value, base: &str, config_path: &str, errors: &mut Errors) -> Self {
        if raw.get("excludes").is_some() {
            errors.push(unknown_excludes());
        }
        let mut options = default_options(config_path);
        let mut ignored = Map::new();
        Section::Compiler.convert(&raw["compilerOptions"], base, &mut options, errors);
        Section::TypeAcquisition.convert(&raw["typeAcquisition"], base, &mut ignored, errors);
        Section::Watch.convert(&raw["watchOptions"], base, &mut ignored, errors);
        if let (Some(value), Some(option)) = (raw.get("compileOnSave"), Section::Root.option("compileOnSave")) {
            option.convert(value, base, errors);
        }
        let extends = raw.get("extends").filter(|value| is_truthy(value) || value.is_string());
        let extended = extends.map_or_else(Vec::new, |value| extended_paths(host, value, base, errors));
        Self { raw, options, extended }
    }

    /// Read a configuration that another one extends (`getExtendedConfig`). `stack` holds the files that lead to it.
    fn from_file(host: &Host, file: &str, stack: &[String], errors: &mut Errors) -> Result<Option<Self>, String> {
        let Ok(bytes) = host.read_extended(file) else {
            errors.push((5083, unreadable(file)));
            return Ok(None);
        };
        let text = decode(&bytes);
        let json = match parse_json(&text) {
            Ok(json) => json,
            Err(messages) => {
                errors.extend(messages.into_iter().map(|message| (1005, message)));
                return Ok(None);
            }
        };
        let base = path::directory(file);
        let resolved = path::absolute(file, base);
        let mut stack = stack.to_vec();
        let is_circular = stack.contains(&resolved);
        stack.push(resolved);
        if is_circular {
            errors.push((18000, format!("Circularity detected while resolving configuration: {}", stack.join(" -> "))));
            json::check(&json, errors);
            return Ok(None);
        }
        let mut collector = Collector { host, base, options: default_options(file), extended: Vec::new(), misplaced: None };
        let raw = json::convert_config(&json, path::base_name(file), Some(&mut collector), errors);
        let Collector { options, extended, misplaced, .. } = collector;
        if let Some(name) = misplaced.filter(|_| raw.get("compilerOptions").is_none()) {
            errors.push((6258, format!("'{name}' should be set inside the 'compilerOptions' object of the config json file")));
        }
        let mut config = Self { raw, options, extended };
        config.apply_extended(host, base, &stack, errors)?;
        Ok(Some(config))
    }

    /// Merge the extended configurations into this one (second half of `parseConfig`).
    fn apply_extended(&mut self, host: &Host, base: &str, stack: &[String], errors: &mut Errors) -> Result<(), String> {
        if self.options.get("paths").is_some_and(|value| !value.is_null()) {
            self.options.insert("pathsBasePath".into(), Value::String(base.to_string()));
        }
        if self.extended.is_empty() {
            return Ok(());
        }
        let mut inherited = Map::new();
        let mut lists: Vec<(&str, Value)> = Vec::new();
        for file in &self.extended {
            let Some(parent) = Self::from_file(host, file, stack, errors)? else { continue };
            for name in ["include", "exclude", "files"] {
                if self.raw.get(name).is_some_and(is_truthy) {
                    continue;
                }
                if let Some(specs) = parent.raw.get(name).filter(|specs| is_truthy(specs)) {
                    let difference = path::relative(base, path::directory(file));
                    lists.push((name, Value::Array(move_specs(specs, &difference)?)));
                }
            }
            inherited.extend(parent.options);
        }
        if let Value::Object(fields) = &mut self.raw {
            fields.extend(lists.into_iter().map(|(name, value)| (name.to_string(), value)));
        }
        inherited.extend(std::mem::take(&mut self.options));
        self.options = inherited;
        Ok(())
    }
}

fn unknown_excludes() -> (u32, String) {
    (6114, "Unknown option 'excludes'. Did you mean 'exclude'?".into())
}

/// Make inherited file specifications relative to the inheriting configuration. Values of a wrong type are handled like in JavaScript.
fn move_specs(specs: &Value, difference: &str) -> Result<Vec<Value>, String> {
    let characters = |text: &str| text.chars().map(|ch| Value::String(ch.into())).collect();
    let items: Vec<Value> = match specs {
        Value::Array(items) => items.clone(),
        Value::String(text) => characters(text),
        _ => Vec::new(),
    };
    let moved = items.into_iter().map(|item| match &item {
        Value::String(text) if is_config_dir(text) || path::is_rooted(text) => Ok(item),
        Value::String(text) => Ok(Value::String(path::combine(difference, text))),
        _ if is_truthy(&item) => {
            Err("path.charCodeAt is not a function. (In 'path.charCodeAt(0)', 'path.charCodeAt' is undefined)".to_string())
        }
        _ => Ok(Value::String(difference.to_string())),
    });
    moved.collect()
}

/// Check the project references, which are not used (`getProjectReferences`).
fn check_references(raw: &Value, errors: &mut Errors) -> Result<(), String> {
    for reference in spec_list(raw, "references", "object", errors).flatten().unwrap_or_default() {
        if reference.is_null() {
            return Err("null is not an object (evaluating 'ref.path')".into());
        }
        if !reference.get("path").is_some_and(Value::is_string) {
            errors.push((5024, "Compiler option 'reference.path' requires a value of type string.".into()));
        }
    }
    Ok(())
}

fn is_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::String(text) => !text.is_empty(),
        Value::Number(number) => number.as_f64() != Some(0.0),
        _ => true,
    }
}

fn is_config_dir(text: &str) -> bool {
    text.len() >= 12 && text.is_char_boundary(12) && text[..12].eq_ignore_ascii_case("${configdir}")
}

fn replace_config_dir(text: &str, base: &str) -> String {
    path::absolute(&text.replacen("${configDir}", "./", 1), base)
}

fn substitute_config_dir(options: &mut Map<String, Value>, base: &str) {
    for (name, value) in options.iter_mut() {
        if !Section::Compiler.option(name).is_some_and(OptionInfo::has_paths) {
            continue;
        }
        match value {
            Value::String(text) if is_config_dir(text) => *text = replace_config_dir(text, base),
            Value::Array(items) => {
                for item in items {
                    if let Value::String(text) = item
                        && is_config_dir(text)
                    {
                        *text = replace_config_dir(text, base);
                    }
                }
            }
            Value::Object(paths) if name == "paths" => {
                for targets in paths.values_mut().filter_map(Value::as_array_mut) {
                    for item in targets {
                        if let Value::String(text) = item
                            && is_config_dir(text)
                        {
                            *text = replace_config_dir(text, base);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn extended_path(host: &Host, name: &str, base: &str, errors: &mut Errors) -> Option<String> {
    let name = name.replace('\\', "/");
    if path::is_rooted(&name) || name.starts_with("./") || name.starts_with("../") {
        let mut target = path::absolute(&name, base);
        if !host.is_file(&target) && !target.ends_with(".json") {
            target.push_str(".json");
            if !host.is_file(&target) {
                errors.push((6053, format!("File '{name}' not found.")));
                return None;
            }
        }
        return Some(target);
    }
    if let Some(target) = Resolver::resolve_config(host, &name, base) {
        return Some(target);
    }
    if name.is_empty() {
        errors.push((18051, "Compiler option 'extends' cannot be given an empty string.".into()));
    } else {
        errors.push((6053, format!("File '{name}' not found.")));
    }
    None
}

fn to_options(raw: &Map<String, Value>) -> CompilerOptions {
    let text = |name: &str| raw.get(name).and_then(Value::as_str).map(str::to_string);
    let flag = |name: &str| raw.get(name).and_then(Value::as_bool);
    let number = |name: &str| raw.get(name).and_then(Value::as_i64);
    let list = |name: &str| {
        raw.get(name).and_then(Value::as_array).map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>())
    };
    CompilerOptions {
        target: number("target"),
        module: number("module"),
        module_resolution: number("moduleResolution"),
        base_url: text("baseUrl"),
        paths: raw.get("paths").and_then(Value::as_object).map(|paths| {
            paths
                .iter()
                .map(|(pattern, targets)| {
                    let targets = targets.as_array().map_or_else(Vec::new, |items| items.iter().filter_map(Value::as_str).map(str::to_string).collect());
                    (pattern.clone(), targets)
                })
                .collect()
        }),
        paths_base: text("pathsBasePath"),
        root_dirs: list("rootDirs"),
        type_roots: list("typeRoots"),
        allow_js: flag("allowJs"),
        check_js: flag("checkJs"),
        resolve_json: flag("resolveJsonModule"),
        out_dir: text("outDir"),
        declaration_dir: text("declarationDir"),
        root_dir: text("rootDir"),
        conditions: list("customConditions").unwrap_or_default(),
        module_suffixes: list("moduleSuffixes").unwrap_or_default(),
        preserve_symlinks: flag("preserveSymlinks").unwrap_or(false),
        package_exports: flag("resolvePackageJsonExports"),
        package_imports: flag("resolvePackageJsonImports"),
        no_dts: flag("noDtsResolution").unwrap_or(false),
        config_path: text("configFilePath"),
    }
}

fn spec_list(raw: &Value, name: &str, element: &str, errors: &mut Errors) -> Option<Option<Vec<Value>>> {
    match raw.get(name) {
        None | Some(Value::Null) => None,
        Some(Value::Array(items)) => {
            let valid = items.iter().all(|item| if element == "string" { item.is_string() } else { item.is_object() || item.is_array() || item.is_null() });
            if !valid {
                errors.push((5024, format!("Compiler option '{name}' requires a value of type {element}.")));
            }
            Some(Some(items.clone()))
        }
        Some(_) => {
            errors.push((5024, format!("Compiler option '{name}' requires a value of type Array.")));
            Some(None)
        }
    }
}

const TS_GROUPS: [&[&str]; 3] = [&[".ts", ".tsx", ".d.ts"], &[".cts", ".d.cts"], &[".mts", ".d.mts"]];
const JS_GROUPS: [&[&str]; 3] = [&[".ts", ".tsx", ".d.ts", ".js", ".jsx"], &[".cts", ".d.cts", ".cjs"], &[".mts", ".d.mts", ".mjs"]];

fn file_names(
    host: &Host,
    raw: &Value,
    options: &CompilerOptions,
    base: &str,
    config_path: &str,
    errors: &mut Errors,
) -> Vec<String> {
    let references = spec_list(raw, "references", "object", errors);
    let files = spec_list(raw, "files", "string", errors);
    let file_specs = files.clone().flatten();
    if let Some(specs) = &file_specs {
        let no_references = references.is_none() || references.as_ref().is_some_and(|list| list.as_ref().is_some_and(Vec::is_empty));
        if specs.is_empty() && no_references && raw.get("extends").is_none() {
            errors.push((18002, format!("The 'files' list in config file '{config_path}' is empty.")));
        }
    }
    let mut include = spec_list(raw, "include", "string", errors).flatten();
    let exclude_entry = spec_list(raw, "exclude", "string", errors);
    let mut exclude = exclude_entry.clone().flatten();
    if exclude_entry.is_none() {
        let outputs: Vec<Value> = [&options.out_dir, &options.declaration_dir].into_iter().flatten().filter(|dir| !dir.is_empty()).cloned().map(Value::String).collect();
        if !outputs.is_empty() {
            exclude = Some(outputs);
        }
    }
    let mut default_include = false;
    if file_specs.is_none() && include.is_none() {
        include = Some(vec![Value::String("**/*".into())]);
        default_include = true;
    }
    let include_text = include.as_ref().map(|specs| js::json_array(&specs.iter().filter_map(Value::as_str).collect::<Vec<_>>()));
    let exclude_text = exclude.as_ref().map(|specs| js::json_array(&specs.iter().filter_map(Value::as_str).collect::<Vec<_>>()));
    let include = include.map(|specs| valid_specs(&specs, true, base, errors));
    let exclude = exclude.map(|specs| valid_specs(&specs, false, base, errors)).unwrap_or_default();

    let mut literal: Vec<String> = Vec::new();
    let mut literal_set = HashSet::new();
    for spec in file_specs.iter().flatten().filter_map(Value::as_str) {
        let spec = if is_config_dir(spec) { replace_config_dir(spec, base) } else { spec.to_string() };
        let file = path::absolute(&spec, base);
        if literal_set.insert(file.clone()) {
            literal.push(file);
        }
    }
    let groups: &[&[&str]] = if options.allows_js() { &JS_GROUPS } else { &TS_GROUPS };
    let mut wildcard: Vec<Option<String>> = Vec::new();
    let mut wildcard_index: HashMap<String, usize> = HashMap::new();
    if let Some(include) = include.filter(|specs| !specs.is_empty()) {
        for file in match_files(host, base, groups, &exclude, &include) {
            if has_higher_priority(&file, &literal_set, &wildcard_index, groups) {
                continue;
            }
            remove_lower_priority(&file, &mut wildcard, &mut wildcard_index, groups);
            if !literal_set.contains(&file) && !wildcard_index.contains_key(&file) {
                wildcard_index.insert(file.clone(), wildcard.len());
                wildcard.push(Some(file));
            }
        }
    }
    literal.extend(wildcard.into_iter().flatten());
    if literal.is_empty() && raw.get("files").is_none() && raw.get("references").is_none() {
        let _ = default_include;
        errors.push((
            18003,
            format!(
                "No inputs were found in config file '{config_path}'. Specified 'include' paths were '{}' and 'exclude' paths were '{}'.",
                include_text.unwrap_or_else(|| "[]".into()),
                exclude_text.unwrap_or_else(|| "[]".into())
            ),
        ));
    }
    literal
}

fn has_extension(file: &str, extension: &str) -> bool {
    file.len() > extension.len() && file.ends_with(extension)
}

fn change_extension(file: &str, extension: &str) -> String {
    for known in [".d.ts", ".d.mts", ".d.cts", ".mjs", ".mts", ".cjs", ".cts", ".ts", ".js", ".tsx", ".jsx", ".json"] {
        if has_extension(file, known) {
            return format!("{}{extension}", &file[..file.len() - known.len()]);
        }
    }
    format!("{file}{extension}")
}

fn has_higher_priority(file: &str, literal: &HashSet<String>, wildcard: &HashMap<String, usize>, groups: &[&[&str]]) -> bool {
    let Some(group) = groups.iter().find(|group| group.iter().any(|extension| has_extension(file, extension))) else { return false };
    for extension in *group {
        if has_extension(file, extension) && (*extension != ".ts" || !has_extension(file, ".d.ts")) {
            return false;
        }
        let candidate = change_extension(file, extension);
        if literal.contains(&candidate) || wildcard.contains_key(&candidate) {
            if *extension == ".d.ts" && (has_extension(file, ".js") || has_extension(file, ".jsx")) {
                continue;
            }
            return true;
        }
    }
    false
}

fn remove_lower_priority(file: &str, wildcard: &mut [Option<String>], index: &mut HashMap<String, usize>, groups: &[&[&str]]) {
    let Some(group) = groups.iter().find(|group| group.iter().any(|extension| has_extension(file, extension))) else { return };
    for extension in group.iter().rev() {
        if has_extension(file, extension) {
            return;
        }
        if let Some(position) = index.remove(&change_extension(file, extension)) {
            wildcard[position] = None;
        }
    }
}

/// `invalidDotDotAfterRecursiveWildcard`.
fn has_parent_after_recursion(spec: &str) -> bool {
    let wildcard = if spec.starts_with("**/") { Some(0) } else { spec.find("/**/") };
    let last_parent = if spec.ends_with("/..") { Some(spec.len()) } else { spec.rfind("/../") };
    wildcard.is_some_and(|wildcard| last_parent.is_some_and(|parent| parent > wildcard))
}

fn parent_after_recursion(spec: &str) -> (u32, String) {
    let rule = "File specification cannot contain a parent directory ('..') that appears after a recursive directory wildcard ('**')";
    (5065, format!("{rule}: '{spec}'."))
}

fn valid_specs(specs: &[Value], no_trailing_recursion: bool, base: &str, errors: &mut Errors) -> Vec<String> {
    let mut out = Vec::new();
    for spec in specs.iter().filter_map(Value::as_str) {
        let trimmed = spec.strip_suffix('/').unwrap_or(spec);
        if no_trailing_recursion && (trimmed == "**" || trimmed.ends_with("/**")) {
            errors.push((5010, format!("File specification cannot end in a recursive directory wildcard ('**'): '{spec}'.")));
            continue;
        }
        if has_parent_after_recursion(spec) {
            errors.push(parent_after_recursion(spec));
            continue;
        }
        out.push(if is_config_dir(spec) { replace_config_dir(spec, base) } else { spec.to_string() });
    }
    out
}

/// One include or exclude pattern as normalized path components.
struct Pattern {
    components: Vec<String>,
}

#[derive(Clone, Copy, PartialEq)]
enum Usage {
    Files,
    Directories,
    Exclude,
}

impl Pattern {
    fn new(spec: &str, base: &str, usage: Usage) -> Option<Self> {
        let mut components: Vec<String> = path::normalized_components(spec, base).split_off(1);
        let last = components.last().cloned().unwrap_or_default();
        if spec.is_empty() || usage != Usage::Exclude && last == "**" {
            return None;
        }
        if !last.contains(['.', '*', '?']) {
            components.push("**".into());
            components.push("*".into());
        }
        Some(Self { components })
    }

    fn matches(&self, parts: &[&str], usage: Usage) -> bool {
        match_from(&self.components, parts, usage)
    }
}

fn is_package_folder(part: &str) -> bool {
    matches!(part, "node_modules" | "bower_components" | "jspm_packages")
}

fn match_from(pattern: &[String], parts: &[&str], usage: Usage) -> bool {
    match usage {
        // An exclude pattern matches a path or any of its parents.
        Usage::Exclude if pattern.is_empty() => return true,
        // A directory matches when it is a prefix of the pattern.
        Usage::Directories if parts.is_empty() => return true,
        Usage::Files if pattern.is_empty() => return parts.is_empty(),
        _ => {}
    }
    let Some((component, rest)) = pattern.split_first() else { return false };
    if component == "**" {
        for skip in 0..=parts.len() {
            if skip > 0 {
                let part = parts[skip - 1];
                if part.is_empty() || (usage != Usage::Exclude && (part.starts_with('.') || is_package_folder(part))) {
                    return false;
                }
            }
            if match_from(rest, &parts[skip..], usage) {
                return true;
            }
        }
        return false;
    }
    let Some((part, remaining)) = parts.split_first() else { return false };
    if usage != Usage::Exclude {
        let has_special = component.chars().any(|ch| !ch.is_ascii_alphanumeric() && ch != '_' && !js::is_js_space(ch));
        if has_special && is_package_folder(part) {
            return false;
        }
    }
    segment_matches(component, part, usage) && match_from(rest, remaining, usage)
}

fn segment_matches(pattern: &str, part: &str, usage: Usage) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let part: Vec<char> = part.chars().collect();
    fn walk(pattern: &[char], part: &[char], usage: Usage, leading: bool) -> bool {
        let Some((head, rest)) = pattern.split_first() else { return part.is_empty() };
        match head {
            '*' => {
                let mut length = 0;
                loop {
                    if walk(rest, &part[length..], usage, false) {
                        return true;
                    }
                    let Some(next) = part.get(length) else { return false };
                    if usage != Usage::Exclude && leading && length == 0 && *next == '.' {
                        return false;
                    }
                    // A `.min.js` file needs an explicit pattern.
                    if usage == Usage::Files && *next == '.' && part[length + 1..].iter().collect::<String>() == "min.js" {
                        return false;
                    }
                    length += 1;
                }
            }
            '?' => part.split_first().is_some_and(|(next, tail)| !(usage != Usage::Exclude && leading && *next == '.') && walk(rest, tail, usage, false)),
            _ => part.split_first().is_some_and(|(next, tail)| next == head && walk(rest, tail, usage, false)),
        }
    }
    walk(&pattern, &part, usage, true)
}

fn split_parts(path: &str) -> Vec<&str> {
    path.split('/').filter(|part| !part.is_empty()).collect()
}

/// `matchFiles`: files grouped by the first include pattern that matches them.
fn match_files(host: &Host, base: &str, groups: &[&[&str]], exclude: &[String], include: &[String]) -> Vec<String> {
    let extensions: Vec<&str> = groups.iter().flat_map(|group| group.iter().copied()).collect();
    let include_files: Vec<Pattern> = include.iter().filter_map(|spec| Pattern::new(spec, base, Usage::Files)).collect();
    let include_directories: Vec<Pattern> = include.iter().filter_map(|spec| Pattern::new(spec, base, Usage::Directories)).collect();
    let excluded: Vec<Pattern> = exclude.iter().filter_map(|spec| Pattern::new(spec, base, Usage::Exclude)).collect();
    let mut results: Vec<Vec<String>> = include_files.iter().map(|_| Vec::new()).collect();
    let mut bases = vec![path::normalize(base)];
    let mut include_bases: Vec<String> = include.iter().map(|spec| include_base(&path::normalize(&path::combine(base, spec)))).collect();
    include_bases.sort_by(|left, right| js::utf16_compare(left, right));
    for candidate in include_bases {
        if bases.iter().all(|existing| !path::contains(existing, &candidate)) {
            bases.push(candidate);
        }
    }
    let mut visited = HashSet::new();
    let mut stack: Vec<String> = bases.into_iter().rev().collect();
    while let Some(directory) = stack.pop() {
        if !visited.insert(host.realpath(&directory)) {
            continue;
        }
        let (files, directories) = host.entries(&directory);
        for name in files {
            if !extensions.iter().any(|extension| has_extension(&name, extension)) {
                continue;
            }
            let file = path::combine(&directory, &name);
            let parts = split_parts(&file);
            if excluded.iter().any(|pattern| pattern.matches(&parts, Usage::Exclude)) {
                continue;
            }
            if let Some(index) = include_files.iter().position(|pattern| pattern.matches(&parts, Usage::Files)) {
                results[index].push(file);
            }
        }
        for name in directories.into_iter().rev() {
            let child = path::combine(&directory, &name);
            let parts = split_parts(&child);
            let included = include_directories.is_empty() || include_directories.iter().any(|pattern| pattern.matches(&parts, Usage::Directories));
            if included && !excluded.iter().any(|pattern| pattern.matches(&parts, Usage::Exclude)) {
                stack.push(child);
            }
        }
    }
    results.into_iter().flatten().collect()
}

fn include_base(absolute: &str) -> String {
    match absolute.find(['*', '?']) {
        None => {
            if path::base_name(absolute).contains('.') {
                path::directory(absolute).to_string()
            } else {
                absolute.to_string()
            }
        }
        Some(offset) => absolute[..absolute[..offset].rfind('/').unwrap_or(0)].to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matches(spec: &str, file: &str, usage: Usage) -> bool {
        Pattern::new(spec, "/r", usage).is_some_and(|pattern| pattern.matches(&split_parts(file), usage))
    }

    #[test]
    fn matches_include_and_exclude_patterns() {
        assert!(matches("src", "/r/src/a/b.ts", Usage::Files));
        assert!(matches("**/*", "/r/a.ts", Usage::Files));
        assert!(!matches("**/*", "/r/node_modules/a.ts", Usage::Files));
        assert!(!matches("**/*", "/r/.next/a.ts", Usage::Files));
        assert!(matches(".next/types/**/*.ts", "/r/.next/types/x/a.ts", Usage::Files));
        assert!(matches("*.config.ts", "/r/next.config.ts", Usage::Files));
        assert!(matches("scripts/**/*.ts", "/r/scripts", Usage::Directories));
        assert!(!matches("scripts/**/*.ts", "/r/src", Usage::Directories));
        assert!(matches("node_modules", "/r/node_modules/x", Usage::Exclude));
        assert!(matches("dist", "/r/dist/a.ts", Usage::Exclude));
        assert!(matches("**/*.test.ts", "/r/a/b.test.ts", Usage::Exclude));
        assert!(!matches("**/*.test.ts", "/r/a/b.ts", Usage::Exclude));
        assert!(!matches("*.js", "/r/a.min.js", Usage::Files));
    }

    #[test]
    fn reports_wrong_options() {
        let mut errors = Errors::new();
        let declared = serde_json::json!({
            "strct": true, "target": "es4", "outDir": 1, "lib": "dom", "moduleSuffixes": [2], "help": true, "Force": 1, "types": null,
        });
        Section::Compiler.convert(&declared, "/r", &mut Map::new(), &mut errors);
        Section::Watch.convert(&serde_json::json!({ "excludeFiles": ["**/../a"] }), "/r", &mut Map::new(), &mut errors);
        Section::TypeAcquisition.convert(&serde_json::json!(["enable"]), "/r", &mut Map::new(), &mut errors);
        let messages: Vec<&str> = errors.iter().map(|(_, message)| message.as_str()).collect();
        assert_eq!(messages[0], "Unknown compiler option 'strct'. Did you mean 'strict'?");
        assert!(messages[1].starts_with("Argument for '--target' option must be: 'es6', 'es2015'"));
        assert_eq!(messages[2], "Compiler option 'outDir' requires a value of type string.");
        assert_eq!(messages[3], "Compiler option 'lib' requires a value of type Array.");
        assert_eq!(messages[4], "Compiler option 'suffix' requires a value of type string.");
        assert_eq!(messages[5], "Option 'help' can only be specified on command line.");
        assert_eq!(messages[6], "Compiler option '--Force' may only be used with '--build'.");
        assert!(messages[7].ends_with("after a recursive directory wildcard ('**'): '**/../a'."));
        assert_eq!(messages[8..], ["Unknown type acquisition option '0'."]);
    }
}
