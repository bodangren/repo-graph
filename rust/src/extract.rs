//! Per-file graph extraction: symbols, documentation, imports, calls, schemas,
//! framework edges, string literals, parameters, routes, and code contracts.

use crate::contracts;
use crate::js;
use crate::jsdoc;
use crate::link::{self, Export, External, Module, Root, Source, Value};
use crate::model::{Edge, Error, Node, Result};
use crate::scope::{self, Scopes};
use crate::text::{self, SourceText};
use crate::tree::{self, Item, Plain, TopLevel, Tree, plain};
use crate::tsparse::FullStarts;
use crate::tsresolve::Resolver;
use crate::tspath;
use crate::typeuse::{self, TypeUse};
use crate::uses;
use oxc_allocator::Allocator;
use oxc_ast::AstKind;
use oxc_ast::ast::*;
use oxc_span::{GetSpan, Span};
use rustc_hash::{FxHashMap, FxHashSet};
use std::borrow::Cow;
use std::sync::Arc;
use std::time::Instant;

/// Import binding used to resolve calls across files.
pub struct Binding {
    pub is_default: bool,
    /// `* as local`.
    pub is_namespace: bool,
    pub local: Box<str>,
    pub imported: Box<str>,
}

/// Bindings of one import declaration whose target file is known.
pub struct ImportGroup {
    pub target: Arc<str>,
    /// Workspace source mapping gave the target.
    pub mapped: bool,
    pub bindings: Vec<Binding>,
}

/// The owner of a call that no declaration holds: the file.
pub const FILE_OWNER: u32 = u32::MAX;

/// How a file uses a name. Only a plain call gives a row when the name is not a declaration of the repository.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Use {
    Call,
    /// `new Name()`, which gives a `calls` edge.
    New,
    /// The name is passed on and not called, which gives a `references` edge.
    Value,
}

/// Use of a name, resolved after every file is scanned.
pub struct Call {
    pub used_as: Use,
    /// Index in [`FileGraph::owners`], or [`FILE_OWNER`].
    pub owner: u32,
    /// UTF-16 offset of the call.
    pub start: u32,
    pub line_start: u32,
    /// Where the called expression stands in [`FileGraph::call_text`].
    pub expression: std::ops::Range<u32>,
    /// What the first name of the expression stands for here.
    pub root: Root,
}

/// A name that a node uses without a plain call: a JSX tag, a hook, a table, or a call with a literal.
pub struct Reference {
    pub source: Arc<str>,
    pub table: bool,
    /// Type of the edge.
    pub kind: &'static str,
    pub expression: Box<str>,
    pub root: Root,
    /// Members of the metadata object for the literal values of the call.
    pub fields: Option<String>,
}

/// Name and id of a symbol that owns calls.
pub struct Owner {
    pub id: Arc<str>,
    pub name: Box<str>,
}

/// Nanoseconds spent in each scanner stage.
#[derive(Clone, Copy, Default)]
pub struct StageTimes(pub [u64; 6]);

/// Everything the scanner keeps from one file.
#[derive(Default)]
pub struct FileGraph {
    pub path: Arc<str>,
    pub package: Arc<str>,
    /// Id of the file node.
    pub file_id: Arc<str>,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub lookups: FxHashMap<Box<str>, Arc<str>>,
    pub imports: Vec<ImportGroup>,
    /// Import bindings of packages by local name.
    pub externals: FxHashMap<Box<str>, External>,
    /// What each exported name stands for, and the modules of `export *`.
    pub exports: FxHashMap<Box<str>, Export>,
    pub stars: Vec<Module>,
    /// Exported variables that are not functions.
    pub values: FxHashMap<Box<str>, Value>,
    /// The interfaces and type aliases that `lookups` gives another declaration under their name.
    pub types: FxHashMap<Box<str>, Arc<str>>,
    pub calls: Vec<Call>,
    /// The expressions of the calls and the names of the type uses, each one once. One buffer needs much less memory than a string for each call.
    pub call_text: String,
    pub references: Vec<Reference>,
    pub tables: Vec<(String, Arc<str>)>,
    pub type_uses: Vec<TypeUse>,
    pub owners: Vec<Owner>,
    pub unresolved_fetches: u64,
    pub times: StageTimes,
    /// Local files that the import closure adds.
    pub closure: Vec<String>,
    pub content_hash: String,
    /// Size and time of the file, taken before its bytes were read.
    pub stat: Option<(i64, i64)>,
    pub uses: Option<String>,
}

/// How imports of a file resolve.
#[derive(Clone, Copy)]
pub enum Modules<'r> {
    /// Every resolvable target counts, whether or not it is scanned.
    Planned(&'r Resolver<'r>),
    /// Only targets that a single in-memory Project would load.
    Project { resolver: &'r Resolver<'r>, indexed: &'r FxHashSet<Arc<str>> },
}

impl Modules<'_> {
    fn resolver(&self) -> &Resolver<'_> {
        match self {
            Modules::Planned(resolver) | Modules::Project { resolver, .. } => resolver,
        }
    }
}

/// Inputs shared by every file of one configuration.
pub struct Options<'r> {
    pub root: &'r str,
    pub modules: Modules<'r>,
    /// Collect the import closure while extracting.
    pub closure: bool,
}

struct Extractor<'s, 'a> {
    path: Arc<str>,
    package: Arc<str>,
    file_id: Arc<str>,
    source: &'s SourceText<'a>,
    tree: &'s Tree<'a>,
    items: &'s [Item<'s, 'a>],
    full_starts: &'s FullStarts,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    references: Vec<Reference>,
    families: FxHashMap<(&'static str, String), u32>,
    registered: FxHashMap<u32, u32>,
    owners: Vec<Owner>,
    /// The owner of a type in the declaration of each exported variable, by the entry of the declarator.
    variables: FxHashMap<u32, u32>,
    lookups: FxHashMap<Box<str>, Arc<str>>,
    types: FxHashMap<Box<str>, Arc<str>>,
    exported_names: FxHashSet<&'a str>,
    is_ambient: bool,
    /// Whether top-level declarations are public without a modifier.
    exports_all: bool,
}

struct Symbol<'n> {
    kind: &'static str,
    base_name: &'n str,
    /// Tree index of the registered declaration.
    index: u32,
    span: Span,
    exported: bool,
    parent: Arc<str>,
    form: &'static str,
    docs: Vec<jsdoc::Doc>,
    complexity: Option<&'static str>,
    extra_tag: Option<&'static str>,
}

/// Drop a leading byte-order mark, which TypeScript does not count in positions.
fn without_mark(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

/// Extract the graph rows of one file; `Err` when the TypeScript version cannot read it either.
pub fn extract_file(allocator: &Allocator, path: Arc<str>, package: Arc<str>, bytes: &[u8], options: &Options) -> Result<FileGraph> {
    let started = Instant::now();
    let decoded = String::from_utf8_lossy(bytes);
    let content = without_mark(&decoded);
    let source = SourceText::new(content);
    let file_id: Arc<str> = format!("file:{path}").into();
    let mut graph = FileGraph { path: path.clone(), package: package.clone(), file_id: file_id.clone(), content_hash: crate::files::hash_bytes(bytes), ..FileGraph::default() };
    let file_node = Node {
        id: file_id.clone(),
        kind: Cow::Borrowed("file"),
        name: path.rsplit('/').next().unwrap_or(&path).to_string().into(),
        file_path: path.clone(),
        line_start: Some(1),
        line_end: Some(source.line(content.len() as u32)),
        package_id: Some(package.clone()),
        ..Node::default()
    };
    if path.ends_with(".json") {
        graph.nodes.push(file_node);
        graph.times.0[0] = started.elapsed().as_nanos() as u64;
        return Ok(graph);
    }
    let (parsed, tree) = tree::parse_tree(allocator, &path, content);
    let program = parsed.program;
    check_specifiers(program)?;
    let items = tree::recovered_top_level(&parsed);
    let is_ambient = [".d.ts", ".d.mts", ".d.cts"].iter().any(|extension| path.ends_with(extension));
    let mut extractor = Extractor {
        path: path.clone(),
        package,
        file_id: file_id.clone(),
        source: &source,
        tree: &tree,
        items: &items,
        full_starts: &parsed.full_starts,
        nodes: vec![file_node],
        edges: Vec::new(),
        references: Vec::new(),
        families: FxHashMap::default(),
        registered: FxHashMap::default(),
        owners: Vec::new(),
        variables: FxHashMap::default(),
        lookups: FxHashMap::default(),
        types: FxHashMap::default(),
        exported_names: exported_names(program, &path),
        is_ambient,
        exports_all: is_ambient && is_external_module(program) && !has_export_statement(program),
    };
    extractor.symbols();
    let mut memo = ImportMemo { options, path: &path, resolved: FxHashMap::default() };
    (graph.imports, graph.externals) = extractor.imports(program, &mut memo, &mut graph.closure);
    let scopes = Scopes::new(&tree);
    (graph.exports, graph.stars) = scope::export_table(program, &mut |specifier| memo.source(specifier));
    let imported = imported_by_expression(&tree);
    extractor.link_edges(program, &mut memo, &graph.exports, &imported);
    let mut text = Shared::default();
    graph.calls = extractor.deferred_calls(&scopes, &mut memo, &mut text);
    let derived = extractor.derived();
    graph.values = extractor.values(&derived);
    let bound = graph.imports.iter().flat_map(|group| group.bindings.iter().map(|binding| &*binding.local));
    let bound = bound.filter(|local| !graph.externals.contains_key(*local)).collect();
    graph.type_uses = extractor.type_uses(&scopes, &mut memo, &bound, &graph.values, &mut text);
    graph.call_text = text.finish();
    let typed: FxHashSet<&str> = graph
        .type_uses
        .iter()
        .filter(|used| !used.position.is_value())
        .filter_map(|used| link::root_name(&graph.call_text[used.name.start as usize..used.name.end as usize]))
        .collect();
    let typed_imports: FxHashSet<&str> = tree
        .import_types
        .iter()
        .filter(|&&index| !matches!(tree.kind(tree.entries[index as usize].parent), AstKind::TSTypeQuery(_)))
        .filter_map(|&index| match tree.kind(index) {
            AstKind::TSImportType(import) => import.qualifier.is_some().then(|| import.source.value.as_str()),
            _ => None,
        })
        .collect();
    graph.uses = uses::collect(program, &graph.exports, &graph.values, &imported, &typed, &typed_imports, &mut |specifier| memo.key(specifier))
        .map(|found| found.serialize(options.root));
    graph.unresolved_fetches = extractor.code_contracts(&derived);
    let mut marks = [started; 7];
    marks[1] = Instant::now();
    extractor.schemas(&derived, &scopes, &mut graph.tables);
    marks[2] = Instant::now();
    extractor.framework_edges(&scopes, &mut memo);
    marks[3] = Instant::now();
    extractor.string_literals(&scopes, &mut memo);
    marks[4] = Instant::now();
    extractor.param_flow();
    marks[5] = Instant::now();
    extractor.routes(derived.routes);
    marks[6] = Instant::now();
    for (slot, pair) in graph.times.0.iter_mut().zip(marks.windows(2)) {
        *slot = (pair[1] - pair[0]).as_nanos() as u64;
    }
    graph.nodes = keep_last_by_id(extractor.nodes);
    graph.edges = extractor.edges;
    graph.edges.shrink_to_fit();
    graph.references = extractor.references;
    graph.references.shrink_to_fit();
    graph.types = extractor.types;
    graph.lookups = extractor.lookups;
    graph.owners = extractor.owners;
    Ok(graph)
}

/// Fail like ts-morph for an import whose module specifier is not a string literal, which only a file with a syntax error has.
///
/// One such file ends the whole scan. The converted tree marks the specifier with an empty literal that has no source text.
fn check_specifiers(program: &Program) -> Result<()> {
    let is_invalid = |statement: &Statement| matches!(statement, Statement::ImportDeclaration(import) if import.source.raw.is_none());
    if program.body.iter().any(is_invalid) {
        return Err(Error::Message("Expected the module specifier to be a string literal.".into()));
    }
    Ok(())
}

/// Remove repeated ids; the last node with an id wins.
fn keep_last_by_id(nodes: Vec<Node>) -> Vec<Node> {
    let mut positions: FxHashMap<Arc<str>, usize> = FxHashMap::default();
    let mut out: Vec<Node> = Vec::with_capacity(nodes.len());
    for node in nodes {
        match positions.get(&node.id) {
            Some(position) => out[*position] = node,
            None => {
                positions.insert(node.id.clone(), out.len());
                out.push(node);
            }
        }
    }
    out
}

/// The names that the calls and type uses of one file share. One buffer needs much less memory than a string for each.
#[derive(Default)]
struct Shared<'a> {
    text: String,
    places: FxHashMap<&'a str, std::ops::Range<u32>>,
}

impl<'a> Shared<'a> {
    fn place(&mut self, name: &'a str) -> std::ops::Range<u32> {
        let text = &mut self.text;
        let place = self.places.entry(name).or_insert_with(|| {
            let start = text.len() as u32;
            text.push_str(name);
            start..text.len() as u32
        });
        place.clone()
    }

    fn finish(mut self) -> String {
        self.text.shrink_to_fit();
        self.text
    }
}

/// The specifiers of the `import()` calls and types of a module that name their module in the text.
fn imported_by_expression<'a>(tree: &Tree<'a>) -> Vec<&'a str> {
    let calls = tree.calls.iter().filter_map(|&index| match tree.kind(index) {
        AstKind::ImportExpression(import) => Some(&import.source),
        _ => None,
    });
    let types = tree.import_types.iter().filter_map(|&index| match tree.kind(index) {
        AstKind::TSImportType(import) => Some(import.source.value.as_str()),
        _ => None,
    });
    calls.filter_map(|source| tree::string_value(source).or_else(|| tree::plain_template_value(source))).chain(types).collect()
}

/// Names that a separate export statement makes public.
fn exported_names<'a>(program: &Program<'a>, path: &str) -> FxHashSet<&'a str> {
    let mut names = FxHashSet::default();
    for statement in &program.body {
        match statement {
            Statement::ExportNamedDeclaration(export) if export.source.is_none() => {
                for specifier in &export.specifiers {
                    names.insert(specifier.local.name().as_str());
                }
            }
            Statement::ExportDefaultDeclaration(export) => {
                if let ExportDefaultDeclarationKind::Identifier(identifier) = &export.declaration {
                    names.insert(identifier.name.as_str());
                }
            }
            Statement::TSExportAssignment(export) => {
                if let Expression::Identifier(identifier) = &export.expression {
                    names.insert(identifier.name.as_str());
                }
            }
            Statement::ExpressionStatement(statement) if [".js", ".jsx", ".cjs", ".mjs"].iter().any(|extension| path.ends_with(extension)) => {
                commonjs_exports(&statement.expression, &mut names);
            }
            _ => {}
        }
    }
    names
}

/// `module.exports = name`, `module.exports = { a, b }`, and `exports.x = name`.
fn commonjs_exports<'a>(expression: &Expression<'a>, names: &mut FxHashSet<&'a str>) {
    let Expression::AssignmentExpression(assignment) = expression else { return };
    if !assignment.operator.is_assign() {
        return;
    }
    let AssignmentTarget::StaticMemberExpression(target) = &assignment.left else { return };
    let is_module_exports = |expression: &Expression| {
        matches!(expression, Expression::StaticMemberExpression(member) if member.property.name == "exports" && member.object.is_specific_id("module"))
    };
    let whole = target.property.name == "exports" && target.object.is_specific_id("module");
    if !whole && !target.object.is_specific_id("exports") && !is_module_exports(&target.object) {
        return;
    }
    match &assignment.right {
        Expression::Identifier(identifier) => {
            names.insert(identifier.name.as_str());
        }
        Expression::ObjectExpression(object) if whole => {
            let shorthand: Option<Vec<&'a str>> = object
                .properties
                .iter()
                .map(|property| match property {
                    ObjectPropertyKind::ObjectProperty(property) if property.shorthand => match &property.value {
                        Expression::Identifier(identifier) => Some(identifier.name.as_str()),
                        _ => None,
                    },
                    _ => None,
                })
                .collect();
            names.extend(shorthand.into_iter().flatten());
        }
        _ => {}
    }
}

/// `normalizeText`: trim every line and the whole text.
fn normalize_text(value: &str) -> String {
    let unified;
    let value = if value.contains('\r') {
        unified = value.replace("\r\n", "\n").replace('\r', "\n");
        &unified
    } else {
        value
    };
    if !value.contains('\n') {
        return js::trim(value).to_string();
    }
    let mut out = String::with_capacity(value.len());
    for (index, line) in value.split('\n').enumerate() {
        if index > 0 {
            out.push('\n');
        }
        out.push_str(js::trim(line));
    }
    js::trim(&out).to_string()
}

/// Build the serialized documentation record and its description.
fn documentation(docs: &[jsdoc::Doc], form: &str) -> (String, String) {
    let joined: Vec<&str> = docs.iter().map(|doc| doc.description.as_str()).filter(|text| !text.is_empty()).collect();
    let description = normalize_text(&joined.join("\n"));
    let mut params = String::new();
    let mut tags = String::new();
    let mut returns = None;
    for tag in docs.iter().flat_map(|doc| &doc.tags) {
        let comment = normalize_text(&tag.comment);
        let is_param = matches!(tag.name.as_str(), "param" | "arg" | "argument");
        let subject = if is_param { normalize_text(tag.subject.as_deref().unwrap_or("")) } else { String::new() };
        if !tags.is_empty() {
            tags.push(',');
        }
        tags.push_str("{\"name\":");
        js::push_json_string(&mut tags, &tag.name);
        tags.push_str(",\"text\":");
        js::push_json_string(&mut tags, &comment);
        if !subject.is_empty() {
            tags.push_str(",\"subject\":");
            js::push_json_string(&mut tags, &subject);
        }
        tags.push('}');
        if is_param {
            if !params.is_empty() {
                params.push(',');
            }
            params.push_str("{\"name\":");
            js::push_json_string(&mut params, &subject);
            params.push_str(",\"description\":");
            js::push_json_string(&mut params, &comment);
            params.push('}');
        } else if matches!(tag.name.as_str(), "returns" | "return") {
            returns = Some(comment);
        }
    }
    let mut out = String::with_capacity(96 + description.len() + params.len() + tags.len());
    out.push_str("{\"version\":1,\"hasJsDoc\":");
    out.push_str(if docs.is_empty() { "false" } else { "true" });
    out.push_str(",\"description\":");
    js::push_json_string(&mut out, &description);
    out.push_str(",\"params\":[");
    out.push_str(&params);
    out.push(']');
    if let Some(returns) = returns.filter(|text| !text.is_empty()) {
        out.push_str(",\"returns\":");
        js::push_json_string(&mut out, &returns);
    }
    out.push_str(",\"tags\":[");
    out.push_str(&tags);
    out.push_str("],\"declarationForm\":\"");
    out.push_str(form);
    out.push_str("\"}");
    (out, description)
}

/// Build one forward edge.
pub fn edge(source: &Arc<str>, target: impl Into<Arc<str>>, kind: &'static str, metadata: Option<String>) -> Edge {
    Edge { source: source.clone(), target: target.into(), kind: Cow::Borrowed(kind), metadata: metadata.map(Into::into) }
}

struct ImportMemo<'m, 'r> {
    options: &'m Options<'r>,
    path: &'m str,
    resolved: FxHashMap<String, Option<(String, bool)>>,
}

const RESOLUTION_SUFFIXES: [&str; 10] = ["", ".d.ts", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"];

fn is_path_specifier(specifier: &str) -> bool {
    specifier.starts_with('.') || specifier.starts_with('/')
}

/// `/\.[cm]?[jt]sx?$/`.
pub fn has_script_extension(path: &str) -> bool {
    let Some((_, extension)) = path.rsplit_once('.') else { return false };
    let extension = extension.strip_prefix(['c', 'm']).unwrap_or(extension);
    matches!(extension, "ts" | "tsx" | "js" | "jsx")
}

/// `/\.(?:[cm]?tsx?|d\.ts)$/`.
fn is_typescript_path(path: &str) -> bool {
    has_script_extension(path) && path.rsplit_once('.').is_some_and(|(_, extension)| extension.contains('t'))
}

fn excluded_reason(path: &str) -> &'static str {
    if path.split(['/', '\\']).any(|part| part == "_generated" || part == "generated") {
        "generated"
    } else if path.ends_with(".d.ts") {
        "declaration-only"
    } else if !is_typescript_path(path) {
        "non-typescript"
    } else {
        "excluded-by-config"
    }
}

impl FileGraph {
    /// Files whose declarations calls can reach through this file.
    ///
    /// `is_caller` adds the files that only the calls of this file can reach.
    pub fn context(&self, is_caller: bool) -> Vec<&str> {
        let passed: FxHashSet<&str> = self
            .exports
            .values()
            .filter_map(|export| if let Export::Local(name) = export { Some(&**name) } else { None })
            .chain(self.values.values().filter_map(|value| value.class.as_deref()))
            .collect();
        let mut found: Vec<&str> = self
            .imports
            .iter()
            .filter(|group| is_caller || group.bindings.iter().any(|binding| passed.contains(&*binding.local)))
            .map(|group| &*group.target)
            .collect();
        found.extend(self.exports.values().filter_map(|export| match export {
            Export::From(module, _) | Export::Namespace(module) => Some(&*module.path),
            _ => None,
        }));
        found.extend(self.stars.iter().map(|module| &*module.path));
        if is_caller {
            let types = self.type_uses.iter().filter_map(|used| used.root.as_deref());
            let references = self.references.iter().map(|reference| &reference.root);
            found.extend(self.calls.iter().map(|call| &call.root).chain(types).chain(references).filter_map(|root| {
                if let Root::Dynamic(dynamic) = root { Some(&*dynamic.0.path) } else { None }
            }));
        }
        found
    }
}

impl ImportMemo<'_, '_> {
    /// Resolution by the compiler alone, without the relative-path fallback.
    fn module(&mut self, specifier: &str) -> Option<String> {
        if let Some(found) = self.resolved.get(specifier) {
            return found.as_ref().map(|(file, _)| file.clone());
        }
        let found = self.options.modules.resolver().resolve_source(specifier, self.path).map(|(file, mapped)| (js::resolve(&file), mapped));
        self.resolved.insert(specifier.to_string(), found.clone());
        found.map(|(file, _)| file)
    }

    /// Whether workspace source mapping gave the file of a specifier that was resolved before.
    fn is_mapped(&self, specifier: &str) -> bool {
        matches!(self.resolved.get(specifier), Some(Some((_, true))))
    }

    /// The file of the repository that a specifier names.
    fn target(&mut self, specifier: &str) -> Option<Module> {
        let path = self.imported(specifier).filter(|path| !path.contains("/node_modules/"))?;
        Some(Module { path: path.into(), mapped: self.is_mapped(specifier) })
    }

    /// What a specifier names: a file of the repository, or a package.
    fn source(&mut self, specifier: &str) -> Option<Source> {
        match self.target(specifier) {
            Some(module) => Some(Source::Module(module)),
            None => self.external(specifier).map(Source::External),
        }
    }

    /// The module of a package specifier, as the id of an external node spells it.
    fn external(&mut self, specifier: &str) -> Option<Arc<str>> {
        let is_local = is_path_specifier(specifier) || ["#", "@/", "~/"].iter().any(|prefix| specifier.starts_with(prefix));
        if is_local || self.imported(specifier).is_some_and(|path| !path.contains("/node_modules/")) || self.is_own_package(specifier) {
            return None;
        }
        // These built-in modules exist only with the prefix.
        let name = specifier.strip_prefix("node:").filter(|name| !matches!(*name, "test" | "test/reporters" | "sea" | "sqlite"));
        Some(name.unwrap_or(specifier).into())
    }

    /// A package of the repository is never external, also when its files are not found.
    fn is_own_package(&self, specifier: &str) -> bool {
        self.options.modules.resolver().is_own_package(specifier)
    }

    /// `resolveImportedPath`.
    fn imported(&mut self, specifier: &str) -> Option<String> {
        let module = self.module(specifier).filter(|file| match self.options.modules {
            Modules::Planned(_) => true,
            // A Project loads JavaScript only when a configuration allows it, never from packages.
            Modules::Project { indexed, .. } => indexed.contains(file.as_str()) || is_typescript_path(file) || file.ends_with(".json"),
        });
        module.or_else(|| {
            if !is_path_specifier(specifier) {
                return None;
            }
            let base = js::resolve_from(js::dirname(self.path), specifier);
            RESOLUTION_SUFFIXES
                .iter()
                .map(|suffix| format!("{base}{suffix}"))
                .find(|candidate| std::fs::metadata(candidate).is_ok_and(|metadata| metadata.is_file()))
        })
    }

    /// The key of a specifier in [`uses::Uses::from`]: the file of its edge target, or `!` and the specifier.
    fn key(&mut self, specifier: &str) -> String {
        let (target, _) = self.classify(specifier);
        target.strip_prefix("file:").map_or_else(|| format!("!{specifier}"), str::to_string)
    }

    /// `classifyImport`: edge target and serialized metadata.
    fn classify(&mut self, specifier: &str) -> (String, String) {
        let metadata = |resolution: &str, actionability: &str, target: Option<&str>, reason: Option<&str>| {
            let mut out = format!("{{\"resolution\":\"{resolution}\",\"actionability\":\"{actionability}\",\"specifier\":");
            js::push_json_string(&mut out, specifier);
            if let Some(target) = target {
                out.push_str(",\"targetPath\":");
                js::push_json_string(&mut out, target);
            }
            if let Some(reason) = reason {
                out.push_str(",\"reason\":\"");
                out.push_str(reason);
                out.push('"');
            }
            out.push('}');
            out
        };
        let is_own = !is_path_specifier(specifier) && self.is_own_package(specifier);
        // An installed copy of a package of the repository is not that package.
        let resolved = self.imported(specifier).filter(|file| !(is_own && file.contains("/node_modules/")));
        if let Some(resolved) = resolved {
            let target = format!("file:{resolved}");
            let is_mapped = self.is_mapped(specifier);
            let metadata = |resolution: &str, actionability: &str, target: Option<&str>, reason: Option<&str>| {
                let mut out = metadata(resolution, actionability, target, reason);
                if is_mapped {
                    out.pop();
                    out.push_str(",\"mapped_source\":true}");
                }
                out
            };
            if !is_path_specifier(specifier) && resolved.contains("/node_modules/") {
                return (target, metadata("external", "non-actionable", Some(&resolved), Some("external-package")));
            }
            let reason = excluded_reason(&resolved);
            let known = match self.options.modules {
                Modules::Planned(_) => true,
                Modules::Project { indexed, .. } => indexed.contains(resolved.as_str()),
            };
            if reason == "excluded-by-config" && known {
                return (target, metadata("resolved-internal", "non-actionable", Some(&resolved), None));
            }
            return (target, metadata("intentionally-excluded", "non-actionable", Some(&resolved), Some(reason)));
        }
        if !is_path_specifier(specifier) {
            if specifier.starts_with('#') || is_own {
                let target = format!("unresolved-import:{}:{specifier}", self.path);
                return (target, metadata("unresolved", "non-actionable", None, Some("unresolved-module")));
            }
            return (format!("external-module:{specifier}"), metadata("external", "non-actionable", None, Some("external-package")));
        }
        let base = js::resolve_from(js::dirname(self.path), specifier);
        let guessed = if has_script_extension(&base) { base } else { format!("{base}.ts") };
        (format!("file:{guessed}"), metadata("unresolved", "actionable", Some(&guessed), Some("missing-internal-target")))
    }
}

/// Schema, field, and route facts derived from one file.
#[derive(Default)]
pub struct Derived {
    schemas: Vec<Schema>,
    validators: Vec<String>,
    pub routes: Vec<Route>,
    /// Declarations the scanner cannot turn into nodes; `audit` reports them.
    pub unsupported: Vec<Unsupported>,
}

struct Schema {
    name: String,
    key: String,
    table: bool,
    fields: Vec<Field>,
    lines: (u32, u32),
    exported: bool,
    /// Where the declaration at the top of the file starts whose value this schema is; `None` for a namesake inside one.
    declaration: Option<u32>,
}

struct Field {
    /// `schema.field`.
    name: String,
    key: String,
    reference: Option<(String, u32, String)>,
    lines: (u32, u32),
}

/// One discovered route.
pub struct Route {
    /// `METHOD path`.
    pub name: String,
    pub method: String,
    pub path: String,
    pub lines: Option<(u32, u32)>,
    tags: Vec<String>,
}

/// A schema or route form that the scanner does not support.
pub struct Unsupported {
    pub kind: Option<&'static str>,
    pub name: Option<String>,
    pub form: Option<String>,
    pub reason: &'static str,
}

const ROUTE_METHODS: [&str; 7] = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];

/// Extract schemas, fields, field references, and routes of a parsed file.
pub fn derive<'a>(path: &str, source: &SourceText<'a>, tree: &Tree<'a>, items: &[Item<'_, 'a>]) -> Derived {
    let mut derived = Derived::default();
    if let AstKind::Program(program) = tree.kind(0) {
        for statement in &program.body {
            let Statement::ImportDeclaration(import) = statement else { continue };
            if import.source.value != "convex/values" || import.import_kind.is_type() {
                continue;
            }
            for item in import.specifiers.iter().flatten() {
                if let ImportDeclarationSpecifier::ImportSpecifier(item) = item
                    && !item.import_kind.is_type() && item.imported.name() == "v"
                {
                    derived.validators.push(item.local.name.to_string());
                }
            }
        }
    }
    let lines = |span: Span| (source.line(span.start), source.line(span.end));
    let text = |span: Span| source.slice(span.start, span.end);

    for item in items.iter().filter(|item| item.has_export) {
        let TopLevel::Variable(variable) = &item.declaration else { continue };
        for declarator in &variable.declarations {
            if let Some(Expression::ObjectExpression(object)) = &declarator.init
                && is_object_schema(source, text(declarator.id.span()), object, &derived.validators)
            {
                derived.add_schema(source, text(declarator.id.span()), object, lines(declarator.span), true, Some(declarator.span.start), false);
            }
        }
    }
    for &index in &tree.calls {
        let AstKind::CallExpression(call) = tree.kind(index) else { continue };
        let form = text(call.callee.span());
        if form != "defineTable" && form != "z.object" {
            continue;
        }
        let name = schema_name(source, tree, index, call.span);
        let object = match call.arguments.first() {
            Some(Argument::ObjectExpression(object)) => Some(object),
            _ => None,
        };
        let exported = in_exported_statement(tree, index);
        match (object, name) {
            (Some(object), Some(name)) if !name.is_empty() => {
                derived.add_schema(source, &name, object, lines(call.span), exported, top_declaration(tree, index), form == "defineTable");
            }
            (object, name) => derived.unsupported.push(Unsupported {
                kind: Some("field"),
                name,
                form: Some(form.to_string()),
                reason: if object.is_none() && exported {
                    "schema-fields-require-an-object-literal"
                } else {
                    "schema-name-could-not-be-reconstructed"
                },
            }),
        }
    }
    derived.add_routes(path, source, tree, items);
    derived
}

/// Whether an exported object literal describes a shape: its name says so, or a validator of `z` or `v` gives a value.
/// Any other object is plain data.
fn is_object_schema(source: &SourceText, name: &str, object: &ObjectExpression, validators: &[String]) -> bool {
    name.to_ascii_lowercase().contains("schema")
        || object.properties.iter().any(|property| {
            let ObjectPropertyKind::ObjectProperty(property) = property else { return false };
            let value = property.value.span();
            let text = source.slice(value.start, value.end);
            text.starts_with("z.") || text.starts_with("v.") || text.split_once('.').is_some_and(|(root, _)| validators.iter().any(|v| v == root))
        })
}

/// Raw text of a property name, brackets included for a computed name.
fn raw_key<'a>(source: &SourceText<'a>, property: &ObjectProperty<'a>) -> &'a str {
    tree::name_text(source.text, property.key.span(), property.computed)
}

/// Raw source text of a class member name, brackets included for a computed name.
pub fn member_name<'a>(source: &SourceText<'a>, method: &MethodDefinition<'a>) -> &'a str {
    tree::name_text(source.text, method.key.span(), method.computed)
}

/// Name of a function declaration for parameters and rendered elements, where an empty name counts as none.
fn enriched_name<'s>(function: &'s Function) -> &'s str {
    function.id.as_ref().map(|id| id.name.as_str()).filter(|name| !name.is_empty()).unwrap_or("anonymous")
}

fn is_assignment_property(property: &ObjectProperty) -> bool {
    !property.shorthand && !property.method && property.kind == PropertyKind::Init
}

fn schema_name(source: &SourceText, tree: &Tree, index: u32, call: Span) -> Option<String> {
    match tree.kind(tree.parent(index)?) {
        AstKind::ObjectProperty(property) if is_assignment_property(property) && property.value.span().end == call.end && property.value.span().start == call.start => {
            Some(raw_key(source, property).to_string())
        }
        AstKind::VariableDeclarator(declarator) => {
            let id = declarator.id.span();
            Some(source.slice(id.start, id.end).to_string())
        }
        _ => None,
    }
}

/// Where the declarator starts whose value a node is, when that is a variable at the top of the file.
fn top_declaration(tree: &Tree, index: u32) -> Option<u32> {
    let declarator = tree.parent(index)?;
    let declaration = tree.parent(declarator)?;
    let AstKind::VariableDeclarator(variable) = tree.kind(declarator) else { return None };
    let is_variable = matches!(tree.kind(declaration), AstKind::VariableDeclaration(_));
    let mut outer = tree.parent(declaration);
    if let Some(export) = outer
        && matches!(tree.kind(export), AstKind::ExportNamedDeclaration(_))
    {
        outer = tree.parent(export);
    }
    (is_variable && outer.is_some_and(|outer| matches!(tree.kind(outer), AstKind::Program(_)))).then_some(variable.span.start)
}

/// Whether the nearest variable statement around a node has the `export` keyword.
fn in_exported_statement(tree: &Tree, index: u32) -> bool {
    let mut current = index;
    while let Some(parent) = tree.parent(current) {
        if let AstKind::VariableDeclaration(declaration) = tree.kind(parent)
            && let Some(outer) = tree.parent(parent)
        {
            let in_loop_head = match tree.kind(outer) {
                AstKind::ForStatement(statement) => declaration.span.start < statement.body.span().start,
                AstKind::ForInStatement(statement) => declaration.span.start < statement.body.span().start,
                AstKind::ForOfStatement(statement) => declaration.span.start < statement.body.span().start,
                _ => false,
            };
            if !in_loop_head {
                return matches!(tree.kind(outer), AstKind::ExportNamedDeclaration(_));
            }
        }
        current = parent;
    }
    false
}

/// Names inside `[param]` and `[...param]` path segments.
fn bracket_params(path: &str, mut each: impl FnMut(&str, std::ops::Range<usize>)) {
    let mut from = 0;
    while let Some(open) = path[from..].find('[').map(|offset| from + offset) {
        let name_start = if path[open + 1..].starts_with("...") { open + 4 } else { open + 1 };
        // `[^\]]+` needs one character; `[...]` falls back to the dots themselves.
        let Some(close) = path[open + 1..].find(']').map(|offset| open + 1 + offset) else { return };
        let name_start = if name_start >= close { open + 1 } else { name_start };
        if name_start >= close {
            from = open + 1;
            continue;
        }
        each(&path[name_start..close], open..close + 1);
        from = close + 1;
    }
}

fn is_word(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// A derived node: id, type, name, and lines.
type Identity = (String, &'static str, String, Option<(u32, u32)>);

impl Derived {
    #[allow(clippy::too_many_arguments)]
    fn add_schema(&mut self, source: &SourceText, name: &str, object: &ObjectExpression, lines: (u32, u32), exported: bool, declaration: Option<u32>, table: bool) {
        if declaration.is_some() {
            self.schemas.retain(|schema| schema.name != name);
        } else if self.schemas.iter().any(|schema| schema.name == name && schema.declaration.is_some()) {
            return;
        }
        let key = if self.schemas.iter().any(|schema| schema.name == name) { format!("{name}@{}", object.span.start) } else { name.to_string() };
        let mut fields = Vec::new();
        for property in &object.properties {
            let ObjectPropertyKind::ObjectProperty(property) = property else { continue };
            if !is_assignment_property(property) {
                continue;
            }
            let field = format!("{name}.{}", raw_key(source, property));
            let mut reference = None;
            let lines = (source.line(property.span.start), source.line(property.span.end));
            if let Plain::Call(call) = plain(&property.value) {
                let callee = call.callee.span();
                if let Some(receiver) = source.slice(callee.start, callee.end).strip_suffix(".id")
                    && (receiver == "v" || self.validators.iter().any(|v| v == receiver))
                    && let Some(Argument::StringLiteral(target)) = call.arguments.first()
                {
                    reference = Some((receiver.to_string(), tree::index_of(&call.node_id), target.value.to_string()));
                }
            }
            let repeated = key != name && self.schemas.iter().flat_map(|schema| &schema.fields).any(|other| other.name == field);
            let field_key = if repeated { format!("{key}.{}", raw_key(source, property)) } else { field.clone() };
            fields.push(Field { key: field_key, name: field, lines, reference });
        }
        self.schemas.push(Schema { name: name.to_string(), key, lines, exported, declaration, table, fields });
    }

    fn add_route(&mut self, method: &str, path: &str, lines: Option<(u32, u32)>, tags: &[String]) {
        let method = method.to_uppercase();
        self.routes.push(Route { name: format!("{method} {path}"), method, path: path.to_string(), lines, tags: tags.to_vec() });
    }

    fn add_routes<'a>(&mut self, path: &str, source: &SourceText<'a>, tree: &Tree<'a>, items: &[Item<'_, 'a>]) {
        let lines = |span: Span| Some((source.line(span.start), source.line(span.end)));
        let in_app = path.contains("/app/") || path.contains("\\app\\");
        let is_route = path.ends_with("/route.ts") || path.ends_with("\\route.ts");
        let is_page = ["/page.tsx", "\\page.tsx", "/page.ts", "\\page.ts"].iter().any(|suffix| path.ends_with(suffix));
        if in_app && (is_route || is_page) {
            let marker = if is_route { "/route.ts" } else { "/page." };
            let raw = path.find("/app/").map_or(path, |app| {
                // `slice(app + 4, lastIndexOf(marker))` is empty when the end precedes the start.
                path.get(app + 4..path.rfind(marker).unwrap_or(path.len() - 1)).unwrap_or("")
            });
            let mut normalized = String::with_capacity(raw.len());
            let mut tags = Vec::new();
            let mut copied = 0;
            bracket_params(raw, |name, range| {
                normalized.push_str(&raw[copied..range.start]);
                normalized.push(':');
                normalized.push_str(name);
                copied = range.end;
                tags.push(format!("param:{name}"));
            });
            normalized.push_str(&raw[copied..]);
            if let Some(mode) = route_mode(items).filter(|mode| !mode.is_empty()) {
                tags.push(format!("mode:{mode}"));
            }
            if is_page {
                self.add_route("GET", &normalized, None, &tags);
            } else {
                for item in items {
                    match &item.declaration {
                        TopLevel::Function(function) if function.body.is_some() || function.declare => {
                            let Some(id) = &function.id else { continue };
                            let method = id.name.to_uppercase();
                            if ROUTE_METHODS.contains(&method.as_str()) {
                                self.add_route(&method, &normalized, lines(item.span), &tags);
                            }
                        }
                        _ => {}
                    }
                }
                for item in items.iter().filter(|item| item.has_export) {
                    let TopLevel::Variable(variable) = &item.declaration else { continue };
                    for declarator in &variable.declarations {
                        let id = declarator.id.span();
                        let method = source.slice(id.start, id.end).to_uppercase();
                        if ROUTE_METHODS.contains(&method.as_str())
                            && matches!(&declarator.init, Some(Expression::ArrowFunctionExpression(_) | Expression::FunctionExpression(_)))
                        {
                            self.add_route(&method, &normalized, lines(declarator.span), &tags);
                        }
                    }
                }
            }
        }
        for &index in &tree.calls {
            let AstKind::CallExpression(call) = tree.kind(index) else { continue };
            let callee = call.callee.span();
            if callee.size() > 512 {
                continue;
            }
            let expression = source.slice(callee.start, callee.end);
            let Some((receiver, member)) = expression.rsplit_once('.') else { continue };
            if !is_word(member) {
                continue;
            }
            let method = member.to_lowercase();
            let literal = match call.arguments.first() {
                Some(Argument::StringLiteral(literal)) if call.arguments.len() >= 2 => Some(literal.value.as_str()),
                _ => None,
            };
            if let Some(path) = literal
                && is_word(receiver)
            {
                if matches!(method.as_str(), "get" | "post" | "put" | "delete" | "patch") {
                    self.add_route(&method, path, lines(call.span), &[]);
                } else if matches!(method.as_str(), "options" | "head" | "connect" | "trace" | "all" | "route") {
                    self.unsupported.push(Unsupported {
                        kind: Some("route"),
                        name: Some(format!("{} {path}", method.to_uppercase())),
                        form: Some(format!("hono:{method}")),
                        reason: "route-method-is-not-supported-by-the-scanner",
                    });
                }
            }
            if receiver.rsplit('.').next() != Some("router") || !receiver.split('.').all(is_word) {
                continue;
            }
            if matches!(method.as_str(), "query" | "mutation") {
                let name = literal.map(str::to_string).or_else(|| {
                    if call.arguments.is_empty() {
                        return None;
                    }
                    let mut parts = Vec::new();
                    let mut current = index;
                    while let Some(parent) = tree.parent(current) {
                        if let AstKind::ObjectProperty(property) = tree.kind(parent)
                            && is_assignment_property(property)
                        {
                            parts.push(raw_key(source, property));
                        }
                        current = parent;
                    }
                    parts.reverse();
                    (!parts.is_empty()).then(|| parts.join("."))
                });
                if let Some(name) = name.filter(|name| !name.is_empty()) {
                    self.add_route(&method, &name, lines(call.span), &[]);
                }
            } else if !call.arguments.is_empty() {
                self.unsupported.push(Unsupported {
                    kind: Some("route"),
                    name: None,
                    form: Some(format!("trpc:{method}")),
                    reason: "router-procedure-is-not-supported-by-the-scanner",
                });
            }
        }
    }

    /// Distinct schema names in discovery order.
    pub fn schema_names(&self) -> impl Iterator<Item = &str> {
        self.schemas.iter().map(|schema| schema.name.as_str())
    }

    /// Ids of the derived field and route nodes with their type, name, and lines.
    pub fn identities(&self, path: &str) -> Vec<Identity> {
        let fields = self.schemas.iter().flat_map(|schema| &schema.fields).map(|field| (format!("field:{path}:{}", field.key), "field", field.name.clone(), Some(field.lines)));
        let routes = self.routes.iter().map(|route| (format!("route:{path}:{}:{}", route.method, route.path), "route", route.name.clone(), route.lines));
        fields.chain(routes).collect()
    }
}

/// Value of an exported `mode` string constant.
fn route_mode<'a>(items: &[Item<'_, 'a>]) -> Option<&'a str> {
    items.iter().filter(|item| item.has_export).find_map(|item| {
        let TopLevel::Variable(variable) = &item.declaration else { return None };
        variable.declarations.iter().find_map(|declarator| match (&declarator.id, &declarator.init) {
            (BindingPattern::BindingIdentifier(id), Some(Expression::StringLiteral(value))) if id.name == "mode" => Some(value.value.as_str()),
            _ => None,
        })
    })
}

impl<'s, 'a> Extractor<'s, 'a> {
    fn text(&self, span: Span) -> &'a str {
        self.source.slice(span.start, span.end)
    }

    fn lines(&self, span: Span) -> (u32, u32) {
        (self.source.line(span.start), self.source.line(span.end))
    }

    fn docs(&self, full_start: u32, end: u32, with_trailing: bool) -> Vec<jsdoc::Doc> {
        text::jsdoc_ranges(self.source.text, full_start as usize, end as usize, with_trailing)
            .into_iter()
            .map(|(start, stop)| jsdoc::parse(self.source.text, start, stop))
            .collect()
    }

    fn complexity(&self, index: u32) -> &'static str {
        match self.tree.within(&self.tree.branches, index).len() {
            16.. => "complex",
            6.. => "moderate",
            _ => "simple",
        }
    }

    fn is_exported(&self, item: &Item, name: Option<&str>) -> bool {
        item.has_export || self.exports_all || name.is_some_and(|name| self.exported_names.contains(name))
    }

    fn add_symbol(&mut self, symbol: Symbol) -> Arc<str> {
        let key = |family: &str| (symbol.kind, family.to_string());
        let duplicates = self.families.get(&key(symbol.base_name)).copied().unwrap_or(0);
        let (line_start, line_end) = self.lines(symbol.span);
        let name = if duplicates == 0 { symbol.base_name.to_string() } else { format!("{}@{line_start}", symbol.base_name) };
        let id: Arc<str> = format!("{}:{}:{name}", symbol.kind, self.path).into();
        let tags: Vec<&str> = symbol.exported.then_some("exported").into_iter().chain(symbol.extra_tag).collect();
        let (documentation, description) = documentation(&symbol.docs, symbol.form);
        self.nodes.push(Node {
            id: id.clone(),
            kind: Cow::Borrowed(symbol.kind),
            name: name.clone().into(),
            file_path: self.path.clone(),
            line_start: Some(line_start),
            line_end: Some(line_end),
            summary: (!description.is_empty()).then_some(description.into()),
            documentation: Some(documentation.into()),
            tags: (!tags.is_empty()).then(|| js::json_array(&tags).into()),
            complexity: symbol.complexity,
            package_id: Some(self.package.clone()),
        });
        let owner = self.owners.len() as u32;
        self.registered.insert(symbol.index, owner);
        self.owners.push(Owner { id: id.clone(), name: name.as_str().into() });
        *self.families.entry(key(&name)).or_default() += 1;
        for (index, _) in name.match_indices('@') {
            *self.families.entry(key(&name[..index])).or_default() += 1;
        }
        for lookup in [symbol.base_name, &name] {
            match self.lookups.get_mut(lookup) {
                Some(existing) if js::utf16_compare(existing, &id).is_le() => {}
                Some(existing) => *existing = id.clone(),
                None => {
                    self.lookups.insert(lookup.into(), id.clone());
                }
            }
        }
        // Another declaration of the name, such as a function, can stand before a type in `lookups`.
        if matches!(symbol.kind, "interface" | "type_alias") && !self.lookups.get(symbol.base_name).is_some_and(|known| link::is_type(known)) {
            self.types.entry(symbol.base_name.into()).or_insert_with(|| id.clone());
        }
        self.edges.push(edge(&symbol.parent, id.clone(), "contains", None));
        id
    }

    /// Declare functions, variable functions, classes, interfaces, and aliases in scanner order.
    fn symbols(&mut self) {
        let file_id = self.file_id.clone();
        let items = self.items;
        for item in items {
            let TopLevel::Function(function) = &item.declaration else { continue };
            if function.body.is_none() && !function.declare && !self.is_ambient {
                continue;
            }
            let name = function.id.as_ref().map(|id| id.name.as_str());
            self.add_symbol(Symbol {
                kind: "function",
                base_name: name.unwrap_or(if item.has_default { "default" } else { "anonymous" }),
                index: tree::index_of(&function.node_id),
                span: item.span,
                exported: self.is_exported(item, name),
                parent: file_id.clone(),
                form: "function",
                docs: self.docs(item.full_start, item.span.end, false),
                complexity: function.body.as_ref().map(|body| self.complexity(tree::index_of(&body.node_id))),
                extra_tag: None,
            });
        }
        for item in items {
            let TopLevel::Variable(variable) = &item.declaration else { continue };
            let mut statement_docs = None;
            for declarator in &variable.declarations {
                let (index, span, form) = match &declarator.init {
                    Some(Expression::ArrowFunctionExpression(arrow)) => (tree::index_of(&arrow.node_id), arrow.span, "arrow_function"),
                    Some(Expression::FunctionExpression(function)) => (tree::index_of(&function.node_id), function.span, "function_expression"),
                    _ => continue,
                };
                let mut docs = self.docs(self.initializer_full_start(declarator), span.end, true);
                let mut form = form;
                if docs.is_empty() {
                    let count = statement_docs.get_or_insert_with(|| self.docs(item.full_start, item.span.end, false)).len();
                    if count > 0 {
                        docs = self.docs(item.full_start, item.span.end, false);
                        form = "variable_function";
                    }
                }
                self.add_symbol(Symbol {
                    kind: "function",
                    base_name: self.text(declarator.id.span()),
                    index,
                    span,
                    exported: item.has_export,
                    parent: file_id.clone(),
                    form,
                    docs,
                    complexity: Some(self.complexity(index)),
                    extra_tag: None,
                });
            }
        }
        for item in items {
            if let TopLevel::Class(class) = &item.declaration {
                self.class(item, class);
            }
        }
        for item in items {
            let TopLevel::Interface(interface) = &item.declaration else { continue };
            let name = interface.id.name.as_str();
            self.add_symbol(Symbol {
                kind: "interface",
                base_name: name,
                index: tree::index_of(&interface.node_id),
                span: item.span,
                exported: self.is_exported(item, Some(name)),
                parent: file_id.clone(),
                form: "interface",
                docs: self.docs(item.full_start, item.span.end, false),
                complexity: None,
                extra_tag: None,
            });
        }
        for item in items {
            let TopLevel::TypeAlias(alias) = &item.declaration else { continue };
            let name = alias.id.name.as_str();
            self.add_symbol(Symbol {
                kind: "type_alias",
                base_name: name,
                index: tree::index_of(&alias.node_id),
                span: item.span,
                exported: self.is_exported(item, Some(name)),
                parent: file_id.clone(),
                form: "type_alias",
                docs: self.docs(item.full_start, item.span.end, false),
                complexity: None,
                extra_tag: None,
            });
        }
    }

    /// End of the `=` token before an initializer.
    fn initializer_full_start(&self, declarator: &VariableDeclarator) -> u32 {
        let after = declarator.type_annotation.as_ref().map_or(declarator.id.span().end, |annotation| annotation.span.end);
        let bytes = self.source.text.as_bytes();
        let mut pos = text::skip_trivia(self.source.text, after as usize);
        while pos < bytes.len() && bytes[pos] != b'=' {
            pos = text::skip_trivia(self.source.text, pos + 1);
        }
        pos as u32 + 1
    }

    fn class(&mut self, item: &Item<'s, 'a>, class: &'s Class<'a>) {
        let name = class.id.as_ref().map(|id| id.name.as_str());
        let class_name = name.unwrap_or("anonymous");
        let class_exported = self.is_exported(item, name);
        let class_id = self.add_symbol(Symbol {
            kind: "class",
            base_name: class_name,
            index: tree::index_of(&class.node_id),
            span: item.span,
            exported: class_exported,
            parent: self.file_id.clone(),
            form: "class",
            docs: self.docs(item.full_start, item.span.end, false),
            complexity: None,
            extra_tag: None,
        });
        let is_ambient = class.declare || self.is_ambient;
        let mut previous = class.body.span.start + 1;
        let mut members: Vec<(&'s MethodDefinition<'a>, u32)> = Vec::new();
        for element in &class.body.body {
            let span = element.span();
            // A stray `;` is a class element of its own in TypeScript.
            let mut next = text::skip_trivia(self.source.text, previous as usize);
            while self.source.text.as_bytes().get(next) == Some(&b';') && (next as u32) < span.start {
                previous = next as u32 + 1;
                next = text::skip_trivia(self.source.text, previous as usize);
            }
            if let ClassElement::MethodDefinition(method) = element {
                members.push((method, self.full_starts.get(&span.start).copied().unwrap_or(previous)));
            }
            previous = span.end;
        }
        for constructors in [false, true] {
            for (method, full_start) in &members {
                let is_abstract = method.r#type == MethodDefinitionType::TSAbstractMethodDefinition;
                let wanted = if constructors { MethodDefinitionKind::Constructor } else { MethodDefinitionKind::Method };
                if method.kind != wanted || (method.value.body.is_none() && !is_ambient && (constructors || !is_abstract)) {
                    continue;
                }
                let is_public = !matches!(method.accessibility, Some(TSAccessibility::Private | TSAccessibility::Protected));
                let mut span = method.span;
                if let Some(decorator) = method.decorators.first() {
                    span.start = span.start.min(decorator.span.start);
                }
                let method_name = if constructors { "constructor".to_string() } else { member_name(self.source, method).to_string() };
                self.add_symbol(Symbol {
                    kind: "function",
                    base_name: &format!("{class_name}.{method_name}"),
                    index: tree::index_of(&method.node_id),
                    span,
                    exported: class_exported && (constructors || is_public),
                    parent: class_id.clone(),
                    form: if constructors { "constructor" } else { "public_method" },
                    docs: self.docs(*full_start, span.end, false),
                    complexity: method.value.body.as_ref().map(|body| self.complexity(tree::index_of(&body.node_id))),
                    extra_tag: Some(if constructors {
                        "constructor"
                    } else if is_public {
                        "public"
                    } else {
                        "internal"
                    }),
                });
            }
        }
    }

    /// Emit import edges and collect call-resolution bindings and closure targets.
    fn imports(
        &mut self,
        program: &Program<'a>,
        memo: &mut ImportMemo,
        closure: &mut Vec<String>,
    ) -> (Vec<ImportGroup>, FxHashMap<Box<str>, External>) {
        let mut groups = Vec::new();
        let mut externals = FxHashMap::default();
        for statement in &program.body {
            let Statement::ImportDeclaration(import) = statement else { continue };
            let specifier = import.source.value.as_str();
            let (target, metadata) = memo.classify(specifier);
            self.edges.push(edge(&self.file_id, target, "imports", Some(metadata)));
            if let Some(module) = memo.external(specifier) {
                for item in import.specifiers.iter().flatten() {
                    let name = match item {
                        ImportDeclarationSpecifier::ImportSpecifier(item) => Some(item.imported.name().as_str().into()),
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(_) => Some("default".into()),
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(_) => None,
                    };
                    externals.insert(item.local().name.as_str().into(), External { module: module.clone(), name });
                }
            }
            let Some(target) = memo.imported(specifier) else { continue };
            let mut bindings = Vec::with_capacity(import.specifiers.as_ref().map_or(0, |items| items.len()));
            for item in import.specifiers.iter().flatten() {
                match item {
                    ImportDeclarationSpecifier::ImportSpecifier(item) => {
                        let (local, imported) = (item.local.name.as_str().into(), item.imported.name().as_str().into());
                        bindings.push(Binding { is_default: false, is_namespace: false, local, imported });
                    }
                    ImportDeclarationSpecifier::ImportDefaultSpecifier(item) => {
                        let local = item.local.name.as_str().into();
                        bindings.push(Binding { is_default: true, is_namespace: false, local, imported: "default".into() });
                    }
                    ImportDeclarationSpecifier::ImportNamespaceSpecifier(item) => {
                        bindings.push(Binding { is_default: false, is_namespace: true, local: item.local.name.as_str().into(), imported: "*".into() });
                    }
                }
            }
            if !bindings.is_empty() {
                groups.push(ImportGroup { target: target.into(), mapped: memo.is_mapped(specifier), bindings });
            }
        }
        if memo.options.closure {
            self.closure(program, memo, closure);
        }
        groups.shrink_to_fit();
        (groups, externals)
    }

    /// Edges from a module to the modules that it re-exports, and to the modules of its `import()` calls.
    ///
    /// No import edge records them, and an update follows them back to the files that a change can affect.
    fn link_edges(&mut self, program: &Program<'a>, memo: &mut ImportMemo, exports: &FxHashMap<Box<str>, Export>, dynamic: &[&str]) {
        let passed: FxHashSet<&str> =
            exports.values().filter_map(|export| if let Export::Local(name) = export { Some(&**name) } else { None }).collect();
        let mut links: Vec<(&'static str, &str)> = dynamic.iter().map(|specifier| ("depends_on", *specifier)).collect();
        for statement in &program.body {
            let source = match statement {
                Statement::ExportNamedDeclaration(export) => export.source.as_ref(),
                Statement::ExportAllDeclaration(export) => Some(&export.source),
                Statement::ImportDeclaration(import) => {
                    let is_passed = import.specifiers.iter().flatten().any(|item| passed.contains(item.local().name.as_str()));
                    is_passed.then_some(&import.source)
                }
                _ => None,
            };
            links.extend(source.map(|source| ("exports", source.value.as_str())));
        }
        links.sort_unstable();
        links.dedup();
        for (kind, specifier) in links {
            let (target, _) = memo.classify(specifier);
            if target.starts_with("file:") && !target.contains("/node_modules/") {
                self.edges.push(edge(&self.file_id, target, kind, None));
            }
        }
    }

    /// Nodes of the top-level exported variables that are not functions.
    ///
    /// A variable that declares a schema keeps the schema node, so that its name stays unique.
    fn values(&mut self, derived: &Derived) -> FxHashMap<Box<str>, Value> {
        let mut values = FxHashMap::default();
        for item in self.items {
            let TopLevel::Variable(variable) = &item.declaration else { continue };
            for declarator in &variable.declarations {
                let BindingPattern::BindingIdentifier(binding) = &declarator.id else { continue };
                let name = binding.name.as_str();
                let is_function = matches!(&declarator.init, Some(Expression::ArrowFunctionExpression(_) | Expression::FunctionExpression(_)));
                if is_function || !self.is_exported(item, Some(name)) {
                    continue;
                }
                let (line_start, line_end) = self.lines(declarator.span);
                let start = Some(declarator.span.start);
                let is_schema = derived.schemas.iter().any(|schema| schema.name == name && schema.declaration == start);
                let id: Arc<str> = format!("{}:{}:{name}", if is_schema { "schema" } else { "variable" }, self.path).into();
                if !is_schema {
                    self.nodes.push(Node {
                        id: id.clone(),
                        kind: Cow::Borrowed("variable"),
                        name: name.to_string().into(),
                        file_path: self.path.clone(),
                        line_start: Some(line_start),
                        line_end: Some(line_end),
                        tags: Some("[\"exported\"]".into()),
                        package_id: Some(self.package.clone()),
                        ..Node::default()
                    });
                    self.edges.push(edge(&self.file_id, id.clone(), "contains", None));
                }
                let class = declarator.init.as_ref().and_then(scope::constructed).map(Into::into);
                self.variables.insert(tree::index_of(&declarator.node_id), self.owners.len() as u32);
                self.owners.push(Owner { id: id.clone(), name: name.into() });
                values.insert(name.into(), Value { id, class });
            }
        }
        values
    }

    /// Local files that `ts.preProcessFile` and module resolution would add.
    fn closure(&self, program: &Program<'a>, memo: &mut ImportMemo, closure: &mut Vec<String>) {
        let mut specifiers: FxHashSet<&'a str> = FxHashSet::default();
        for entry in &self.tree.entries {
            match entry.kind {
                AstKind::ImportDeclaration(import) => {
                    specifiers.insert(import.source.value.as_str());
                }
                AstKind::ExportNamedDeclaration(export) => {
                    specifiers.extend(export.source.as_ref().map(|source| source.value.as_str()));
                }
                AstKind::ExportAllDeclaration(export) => {
                    specifiers.insert(export.source.value.as_str());
                }
                AstKind::ImportExpression(import) => {
                    specifiers.extend(tree::string_value(&import.source).or_else(|| tree::plain_template_value(&import.source)));
                }
                AstKind::TSExternalModuleReference(reference) => {
                    specifiers.insert(reference.expression.value.as_str());
                }
                AstKind::TSImportType(import) => {
                    specifiers.insert(import.source.value.as_str());
                }
                AstKind::CallExpression(call) if call.callee.is_specific_id("require") => {
                    let argument = call.arguments.first().and_then(Argument::as_expression);
                    specifiers.extend(argument.and_then(|argument| tree::string_value(argument).or_else(|| tree::plain_template_value(argument))));
                }
                AstKind::CallExpression(call) if call.callee.is_specific_id("define") => {
                    let list = call.arguments.iter().take(2).find_map(|argument| match argument {
                        Argument::ArrayExpression(list) => Some(list),
                        _ => None,
                    });
                    for element in list.iter().flat_map(|list| &list.elements) {
                        specifiers.extend(element.as_expression().and_then(tree::string_value));
                    }
                }
                AstKind::TSModuleDeclaration(module) => {
                    if let TSModuleDeclarationName::StringLiteral(name) = &module.id
                        && (entry.parent != 0 || is_external_module(program))
                    {
                        specifiers.insert(name.value.as_str());
                    }
                }
                _ => {}
            }
        }
        for specifier in specifiers {
            if specifier.is_empty() {
                continue;
            }
            if let Some(target) = memo.module(specifier)
                && !target.contains("/node_modules/")
            {
                closure.push(target);
            }
        }
        for reference in reference_paths(self.source.text) {
            let target = js::resolve_from(js::dirname(&self.path), reference);
            if std::fs::exists(&target).unwrap_or(false) {
                closure.push(target);
            }
        }
    }

    /// Owner symbol of a node: the innermost registered declaration around it.
    fn owner(&self, index: u32) -> Option<u32> {
        let mut current = index;
        while current != 0 {
            current = self.tree.entries[current as usize].parent;
            if let Some(owner) = self.registered.get(&current) {
                return Some(*owner);
            }
        }
        None
    }

    /// What the first name of an expression stands for at an entry.
    fn root_of(&self, index: u32, expression: &str, scopes: &Scopes<'a>, memo: &mut ImportMemo) -> Root {
        let mut source = |specifier: &str| memo.source(specifier);
        link::root_name(expression).map_or_else(Root::default, |name| scopes.root(self.tree, index, name, &mut source))
    }

    fn deferred_calls(&self, scopes: &Scopes<'a>, memo: &mut ImportMemo, text: &mut Shared<'a>) -> Vec<Call> {
        let mut calls = Vec::with_capacity(self.tree.calls.len());
        // A repeated call of one owner gives the same row as the first one, which has the smallest line.
        let mut seen = FxHashSet::default();
        // The list of calls also holds `import()`, which calls nothing.
        let called = self.tree.calls.iter().filter_map(|&index| match self.tree.kind(index) {
            AstKind::CallExpression(call) => Some((index, call.callee.span(), call.span.start, Use::Call)),
            _ => None,
        });
        for (index, span, start, used_as) in called.chain(self.other_uses(scopes)) {
            let owner = self.owner(index).unwrap_or(FILE_OWNER);
            let expression = self.text(span);
            let line_start = self.source.line(start);
            let root = self.root_of(index, expression, scopes, memo);
            if !seen.insert((owner, expression, root.clone(), used_as)) {
                continue;
            }
            calls.push(Call { used_as, owner, start: self.source.utf16(start), line_start, expression: text.place(expression), root });
        }
        // The list is also sized for repeated calls and `import()` expressions, which give no entry.
        calls.shrink_to_fit();
        calls
    }

    /// The owner of a type at an entry: the innermost declaration with a node that holds it, or the file.
    fn type_owner(&self, index: u32) -> u32 {
        let mut current = index;
        loop {
            if let Some(owner) = self.registered.get(&current) {
                return *owner;
            }
            // The annotation of a variable that holds a function belongs to the function.
            if let AstKind::VariableDeclarator(declarator) = self.tree.kind(current) {
                let function = match &declarator.init {
                    Some(Expression::ArrowFunctionExpression(arrow)) => self.registered.get(&tree::index_of(&arrow.node_id)),
                    Some(Expression::FunctionExpression(function)) => self.registered.get(&tree::index_of(&function.node_id)),
                    _ => None,
                };
                if let Some(owner) = function.or_else(|| self.variables.get(&current)) {
                    return *owner;
                }
            }
            if current == 0 {
                return FILE_OWNER;
            }
            current = self.tree.entries[current as usize].parent;
        }
    }

    /// The type uses that can give an edge or a row. `bound` holds the names that imports of the repository bind.
    fn type_uses(
        &self,
        scopes: &Scopes<'a>,
        memo: &mut ImportMemo,
        bound: &FxHashSet<&str>,
        values: &FxHashMap<Box<str>, Value>,
        text: &mut Shared<'a>,
    ) -> Vec<TypeUse> {
        let hidden = typeuse::Hidden::new(self.tree);
        let mut uses = Vec::new();
        let mut seen = FxHashSet::default();
        for site in typeuse::sites(self.tree) {
            let name = self.text(site.name);
            let first = link::root_name(name);
            let is_heritage = site.position.is_heritage();
            let mut root = None;
            if let Some(specifier) = site.import {
                let Some(module) = memo.target(specifier) else { continue };
                root = Some(Root::Dynamic(Box::new((module, None))));
            } else if site.position.is_value() {
                match self.root_of(site.index, name, scopes, memo) {
                    Root::Local => continue,
                    Root::External(_) if !is_heritage => continue,
                    Root::Module => {
                        // Only a name of the repository, or a member of `this`, can give `typeof` a result.
                        let is_known = |first: &str| {
                            let is_value = |id: &Arc<str>| id.starts_with("function:") || id.starts_with("class:");
                            bound.contains(first) || values.contains_key(first) || self.lookups.get(first).is_some_and(is_value)
                        };
                        if !is_heritage && !first.map_or_else(|| name.starts_with("this."), is_known) {
                            continue;
                        }
                    }
                    other => root = Some(other),
                }
            } else {
                // `as const` is not a type.
                let Some(first) = first.filter(|_| name != "const") else { continue };
                if hidden.hides(self.tree, site.index, first) {
                    continue;
                }
                let is_declared = || {
                    !name.contains('.') && (self.types.contains_key(name) || self.lookups.get(name).is_some_and(|id| link::is_type(id)))
                };
                if !is_heritage && !bound.contains(first) && !is_declared() {
                    continue;
                }
            }
            let owner = self.type_owner(site.index);
            if seen.insert((owner, name, site.position, root.clone())) {
                uses.push(TypeUse { position: site.position, owner, name: text.place(name), root: root.map(Box::new) });
            }
        }
        uses.shrink_to_fit();
        uses
    }

    /// The `new` expressions, and the names that can stand for a function or a class and that the file passes on.
    ///
    /// Each one is an entry, the span of the called expression or of the name (or `namespace.name`), and the start of
    /// the use.
    fn other_uses(&self, scopes: &Scopes<'a>) -> Vec<(u32, Span, u32, Use)> {
        // The names that an import or a top-level declaration of the file binds.
        let mut names: FxHashSet<&str> = scopes.dynamic_names().collect();
        let mut namespaces: FxHashSet<&str> = FxHashSet::default();
        for (index, entry) in self.tree.entries.iter().enumerate() {
            match entry.kind {
                AstKind::ImportDefaultSpecifier(item) => {
                    names.insert(item.local.name.as_str());
                }
                AstKind::ImportSpecifier(item) => {
                    names.insert(item.local.name.as_str());
                }
                AstKind::ImportNamespaceSpecifier(item) => {
                    namespaces.insert(item.local.name.as_str());
                }
                AstKind::Function(Function { id: Some(id), .. }) | AstKind::Class(Class { id: Some(id), .. }) if self.is_top_level(index as u32) => {
                    names.insert(id.name.as_str());
                }
                AstKind::VariableDeclarator(VariableDeclarator {
                    id: BindingPattern::BindingIdentifier(id),
                    init: Some(Expression::ArrowFunctionExpression(_) | Expression::FunctionExpression(_)),
                    ..
                }) if self.is_top_level(index as u32) => {
                    names.insert(id.name.as_str());
                }
                _ => {}
            }
        }
        let mut found = Vec::new();
        for (index, entry) in self.tree.entries.iter().enumerate() {
            if let AstKind::NewExpression(new) = entry.kind {
                found.push((index as u32, new.callee.span(), new.span.start, Use::New));
            }
            let AstKind::IdentifierReference(identifier) = entry.kind else { continue };
            let name = identifier.name.as_str();
            let (mut index, mut span) = (index as u32, identifier.span);
            if namespaces.contains(name) {
                let parent = self.tree.entries[index as usize].parent;
                let AstKind::StaticMemberExpression(member) = self.tree.kind(parent) else { continue };
                (index, span) = (parent, member.span);
            } else if !names.contains(name) {
                continue;
            }
            if self.is_value(index) {
                found.push((index, span, span.start, Use::Value));
            }
        }
        found
    }

    /// Whether only `export` can stand between an entry and the module.
    fn is_top_level(&self, index: u32) -> bool {
        let mut current = self.tree.entries[index as usize].parent;
        while current != 0 {
            if !matches!(
                self.tree.kind(current),
                AstKind::VariableDeclaration(_) | AstKind::ExportNamedDeclaration(_) | AstKind::ExportDefaultDeclaration(_)
            ) {
                return false;
            }
            current = self.tree.entries[current as usize].parent;
        }
        true
    }

    /// Whether the expression at an entry is used as a value: not called, not an element name, not a type, and not
    /// only exported or extended.
    fn is_value(&self, index: u32) -> bool {
        let mut span = self.tree.kind(index).span();
        let mut parent = self.tree.entries[index as usize].parent;
        // Parentheses and type assertions do not change the value.
        while matches!(
            self.tree.kind(parent),
            AstKind::ParenthesizedExpression(_)
                | AstKind::TSNonNullExpression(_)
                | AstKind::TSAsExpression(_)
                | AstKind::TSSatisfiesExpression(_)
                | AstKind::TSTypeAssertion(_)
                | AstKind::TSInstantiationExpression(_)
        ) {
            span = self.tree.kind(parent).span();
            parent = self.tree.entries[parent as usize].parent;
        }
        match self.tree.kind(parent) {
            AstKind::CallExpression(call) => call.callee.span() != span,
            AstKind::NewExpression(new) => new.callee.span() != span,
            AstKind::Class(class) => class.super_class.as_ref().is_none_or(|super_class| super_class.span() != span),
            AstKind::JSXOpeningElement(_)
            | AstKind::JSXClosingElement(_)
            | AstKind::JSXMemberExpression(_)
            | AstKind::ExportSpecifier(_)
            | AstKind::ExportDefaultDeclaration(_)
            | AstKind::TSExportAssignment(_)
            | AstKind::TSTypeReference(_)
            | AstKind::TSQualifiedName(_)
            | AstKind::TSTypeQuery(_)
            | AstKind::TSInterfaceHeritage(_)
            | AstKind::TSClassImplements(_) => false,
            _ => true,
        }
    }

    fn derived(&self) -> Derived {
        derive(&self.path, self.source, self.tree, self.items)
    }

    fn schemas(&mut self, derived: &Derived, scopes: &Scopes<'a>, tables: &mut Vec<(String, Arc<str>)>) {
        for schema in &derived.schemas {
            let id: Arc<str> = format!("schema:{}:{}", self.path, schema.key).into();
            if schema.table {
                tables.push((schema.name.clone(), id.clone()));
            }
            self.nodes.push(Node {
                id: id.clone(),
                kind: Cow::Borrowed("schema"),
                name: schema.name.clone().into(),
                file_path: self.path.clone(),
                line_start: Some(schema.lines.0),
                line_end: Some(schema.lines.1),
                tags: schema.exported.then(|| "[\"exported\"]".into()),
                package_id: Some(self.package.clone()),
                ..Node::default()
            });
            self.edges.push(edge(&self.file_id, id, "contains", None));
        }
        for (schema, field) in derived.schemas.iter().flat_map(|schema| schema.fields.iter().map(move |field| (schema, field))) {
            let id: Arc<str> = format!("field:{}:{}", self.path, field.key).into();
            let source: Arc<str> = format!("schema:{}:{}", self.path, schema.key).into();
            self.nodes.push(Node {
                id: id.clone(),
                kind: Cow::Borrowed("field"),
                name: field.name.clone().into(),
                file_path: self.path.clone(),
                line_start: Some(field.lines.0),
                line_end: Some(field.lines.1),
                package_id: Some(self.package.clone()),
                ..Node::default()
            });
            self.edges.push(edge(&source, id, "has_field", None));
        }
        let mut last = FxHashMap::default();
        for field in derived.schemas.iter().flat_map(|schema| &schema.fields) {
            if let Some((receiver, index, target)) = &field.reference {
                let table = derived.validators.contains(receiver) && matches!(scopes.root(self.tree, *index, receiver, &mut |_| None), Root::Module);
                if table || receiver == "v" {
                    last.insert(&field.key, (target.as_str(), table));
                }
            }
        }
        for (field, (target, table)) in last {
            let source: Arc<str> = format!("field:{}:{field}", self.path).into();
            self.references.push(Reference { source, table, kind: "references", expression: target.into(), root: Root::Module, fields: None });
        }
    }

    fn routes(&mut self, routes: Vec<Route>) {
        for route in routes {
            let id: Arc<str> = format!("route:{}:{}:{}", self.path, route.method, route.path).into();
            self.nodes.push(Node {
                id: id.clone(),
                kind: Cow::Borrowed("route"),
                name: route.name.into(),
                file_path: self.path.clone(),
                line_start: route.lines.map(|lines| lines.0),
                line_end: route.lines.map(|lines| lines.1),
                tags: (!route.tags.is_empty()).then(|| js::json_array(&route.tags).into()),
                package_id: Some(self.package.clone()),
                ..Node::default()
            });
            self.edges.push(edge(&self.file_id, id, "contains", None));
        }
    }

    /// Tree indexes of the bodies that the enrichment passes inspect: a block, or the expression of a concise arrow.
    fn enriched_functions(&self) -> Vec<u32> {
        let mut out = Vec::new();
        for item in self.items {
            let TopLevel::Function(function) = &item.declaration else { continue };
            if let Some(body) = &function.body {
                out.push(tree::index_of(&body.node_id));
            }
        }
        for item in self.items {
            let TopLevel::Variable(variable) = &item.declaration else { continue };
            for declarator in &variable.declarations {
                let Some(Expression::ArrowFunctionExpression(arrow)) = &declarator.init else { continue };
                let mut body = tree::index_of(&arrow.body.node_id);
                if arrow.expression {
                    // Skip the synthetic statement, then an optional-chain wrapper.
                    body += 2;
                    if matches!(self.tree.kind(body), AstKind::ChainExpression(_)) {
                        body += 1;
                    }
                }
                out.push(body);
            }
        }
        out
    }

    /// Hook calls and elements. The source is the declaration around one, or the file.
    fn framework_edges(&mut self, scopes: &Scopes<'a>, memo: &mut ImportMemo) {
        let mut found = Vec::new();
        let mut add = |index: u32, kind: &'static str, expression: String| {
            let root = self.root_of(index, &expression, scopes, memo);
            found.push(Reference { source: self.owner_id(index), table: false, kind, expression: expression.into(), root, fields: None });
        };
        for &index in &self.tree.calls {
            let AstKind::CallExpression(call) = self.tree.kind(index) else { continue };
            let callee = self.text(call.callee.span());
            if !callee.starts_with("use") {
                continue;
            }
            let kind = match callee {
                "useQuery" | "useSuspenseQuery" => "queries",
                "useMutation" => "mutates",
                _ if !callee.contains('.') => {
                    add(index, "uses_hook", callee.to_string());
                    continue;
                }
                _ => continue,
            };
            let argument = call.arguments.first().and_then(Argument::as_expression);
            if let Some((parts, Some(root))) = argument.and_then(tree::property_chain) {
                add(index, kind, format!("{root}.{}", parts.join(".")));
            }
        }
        for &index in &self.tree.elements {
            let AstKind::JSXElement(element) = self.tree.kind(index) else { continue };
            let tag = self.text(element.opening_element.name.span());
            if tag.starts_with(|ch: char| ch.is_ascii_uppercase()) {
                add(index, "renders", tag.to_string());
            }
        }
        self.references.extend(found);
    }

    /// Calls whose literal arguments the graph keeps. The plain call of each one is recorded with all other calls.
    fn string_literals(&mut self, scopes: &Scopes<'a>, memo: &mut ImportMemo) {
        let mut found = Vec::new();
        for body in self.enriched_functions() {
            let source = self.owner_id(body);
            let mut add = |index: u32, expression: &str, fields: String| {
                let root = self.root_of(index, expression, scopes, memo);
                found.push(Reference { source: source.clone(), table: false, kind: "calls", expression: expression.into(), root, fields: Some(fields) });
            };
            for &index in self.tree.within(&self.tree.calls, body) {
                let AstKind::CallExpression(call) = self.tree.kind(index) else { continue };
                let argument = |position: usize| call.arguments.get(position).and_then(Argument::as_expression);
                match self.text(call.callee.span()) {
                    callee @ ("fetch" | "router.push") if !call.arguments.is_empty() => {
                        if let Some(text) = argument(0).and_then(tree::string_value).filter(|text| !text.is_empty()) {
                            add(index, callee, format!("\"string_literal\":{}", js::json_string(text)));
                        }
                    }
                    "eq" if call.arguments.len() >= 2 => {
                        let column = argument(0).and_then(tree::property_chain).map(|(parts, root)| {
                            let mut out = String::new();
                            for part in root.into_iter().chain(parts.iter().map(String::as_str)) {
                                if !out.is_empty() {
                                    out.push('.');
                                }
                                out.push_str(part);
                            }
                            out
                        });
                        let value = argument(1).and_then(|argument| match argument {
                            Expression::Identifier(identifier) => Some(identifier.name.as_str()),
                            other => tree::string_value(other),
                        });
                        let mut fields = Vec::new();
                        if let Some(column) = column.filter(|text| !text.is_empty()) {
                            fields.push(format!("\"column_ref\":{}", js::json_string(&column)));
                        }
                        if let Some(value) = value.filter(|text| !text.is_empty()) {
                            fields.push(format!("\"value_ref\":{}", js::json_string(value)));
                        }
                        if !fields.is_empty() {
                            add(index, "eq", fields.join(","));
                        }
                    }
                    _ => {}
                }
            }
            for &index in self.tree.within(&self.tree.tagged, body) {
                let AstKind::TaggedTemplateExpression(tagged) = self.tree.kind(index) else { continue };
                if self.text(tagged.tag.span()) == "sql" {
                    // A template without its end loses its last character, as in the TypeScript version.
                    let mut query = self.text(tagged.quasi.span).chars();
                    let query = query.next().and(query.next_back()).map_or("", |_| query.as_str());
                    add(index, "sql", format!("\"query_template\":{}", js::json_string(query)));
                }
            }
        }
        self.references.extend(found);
    }

    fn param_flow(&mut self) {
        let items = self.items;
        for item in items {
            let TopLevel::Function(function) = &item.declaration else { continue };
            if function.body.is_none() && !function.declare && !self.is_ambient {
                continue;
            }
            let name = enriched_name(function);
            if let Some(this) = &function.this_param {
                self.param(name, "this", this.span, false);
            }
            self.params(name, &function.params);
        }
        for item in items {
            let TopLevel::Variable(variable) = &item.declaration else { continue };
            for declarator in &variable.declarations {
                if let Some(Expression::ArrowFunctionExpression(arrow)) = &declarator.init {
                    self.params(self.text(declarator.id.span()), &arrow.params);
                }
            }
        }
    }

    fn params(&mut self, function: &str, params: &FormalParameters<'a>) {
        for param in &params.items {
            self.param_pattern(function, &param.pattern, param.span);
        }
        if let Some(rest) = &params.rest {
            self.param_pattern(function, &rest.rest.argument, rest.span);
        }
    }

    fn param_pattern(&mut self, function: &str, pattern: &BindingPattern<'a>, span: Span) {
        match pattern {
            BindingPattern::BindingIdentifier(identifier) => self.param(function, identifier.name.as_str(), span, false),
            BindingPattern::AssignmentPattern(assignment) => self.param_pattern(function, &assignment.left, span),
            BindingPattern::ObjectPattern(object) => {
                for property in &object.properties {
                    let name = match &property.value {
                        BindingPattern::AssignmentPattern(assignment) => assignment.left.span(),
                        other => other.span(),
                    };
                    self.param(function, self.text(name), property.span, true);
                }
                if let Some(rest) = &object.rest {
                    self.param(function, self.text(rest.argument.span()), rest.span, true);
                }
            }
            BindingPattern::ArrayPattern(_) => {}
        }
    }

    fn param(&mut self, function: &str, name: &str, span: Span, destructured: bool) {
        let id: Arc<str> = format!("param:{}:{function}:{name}", self.path).into();
        let (line_start, line_end) = self.lines(span);
        self.nodes.push(Node {
            id: id.clone(),
            kind: Cow::Borrowed("param"),
            name: name.to_string().into(),
            file_path: self.path.clone(),
            line_start: Some(line_start),
            line_end: Some(line_end),
            tags: destructured.then(|| "[\"destructured\"]".into()),
            package_id: Some(self.package.clone()),
            ..Node::default()
        });
        self.edges.push(edge(&id, format!("function:{}:{function}", self.path), "param_flow", None));
    }

    /// Emit HTTP and environment contracts; returns the unresolved fetch count.
    fn code_contracts(&mut self, derived: &Derived) -> u64 {
        let mut unresolved = 0;
        let mut found: Vec<(Arc<str>, String, &'static str, u32)> = Vec::new();
        if !self.path.ends_with("/page.ts") && !self.path.ends_with("/page.tsx") {
            for route in &derived.routes {
                if ROUTE_METHODS.contains(&route.method.as_str()) && route.path.starts_with('/') {
                    let source = format!("route:{}:{}:{}", self.path, route.method, route.path).into();
                    // A later route with the same id replaces the earlier location.
                    let line = derived.routes.iter().rfind(|other| other.name == route.name).and_then(|other| other.lines).map_or(1, |lines| lines.0);
                    found.push((source, contracts::http_id(&route.method, &route.path), "provides", line));
                }
            }
        }
        for &index in &self.tree.calls {
            let AstKind::CallExpression(call) = self.tree.kind(index) else { continue };
            if self.text(call.callee.span()) != "fetch" || call.arguments.is_empty() {
                continue;
            }
            match contracts::fetch_target(call) {
                Some((method, path)) => found.push((self.owner_id(index), contracts::http_id(&method, &path), "consumes", self.source.line(call.span.start))),
                None => unresolved += 1,
            }
        }
        for &index in &self.tree.accesses {
            let AstKind::StaticMemberExpression(member) = self.tree.kind(index) else { continue };
            if member.object.span().size() == 11 && self.text(member.object.span()) == "process.env" && contracts::is_env_name(&member.property.name) {
                found.push((self.owner_id(index), format!("env:{}", member.property.name), "consumes", self.source.line(member.span.start)));
            }
        }
        for (source, contract, kind, line) in found {
            contracts::add_contract(&mut self.nodes, &mut self.edges, &source, &contract, kind, &self.path, line);
        }
        unresolved
    }

    fn owner_id(&self, index: u32) -> Arc<str> {
        self.owner(index).map_or_else(|| self.file_id.clone(), |owner| self.owners[owner as usize].id.clone())
    }
}

/// Whether a statement other than a declaration sets the exports; a declaration file without one exports everything.
fn has_export_statement(program: &Program) -> bool {
    program.body.iter().any(|statement| match statement {
        Statement::ExportNamedDeclaration(export) => export.declaration.is_none(),
        Statement::ExportDefaultDeclaration(export) => export.declaration.is_expression(),
        Statement::ExportAllDeclaration(_) | Statement::TSExportAssignment(_) => true,
        _ => false,
    })
}

fn is_external_module(program: &Program) -> bool {
    program.body.iter().any(|statement| {
        statement.is_module_declaration()
            || matches!(statement, Statement::TSImportEqualsDeclaration(import) if matches!(import.module_reference, TSModuleReference::ExternalModuleReference(_)))
    })
}

/// Paths of `/// <reference path="..." />` directives before the first token.
fn reference_paths(source: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let end = text::skip_trivia(source, 0);
    if !source[..end].contains("<reference") {
        return out;
    }
    for line in source[..end].lines() {
        let Some(directive) = line.trim_start().strip_prefix("///").map(str::trim_start) else { continue };
        let Some(attributes) = directive.strip_prefix("<reference") else { continue };
        let Some(start) = attributes.find("path") else { continue };
        let value = attributes[start + 4..].trim_start().strip_prefix('=').map(str::trim_start).unwrap_or_default();
        if let Some(quote) = value.chars().next().filter(|ch| matches!(ch, '"' | '\''))
            && let Some(close) = value[1..].find(quote)
        {
            out.push(&value[1..1 + close]);
        }
    }
    out
}

/// Directory-based package id of a file (`getPackageIdForFile`).
pub fn package_id(path: &str, configs: &[String]) -> String {
    let directory = js::dirname(path);
    let mut best: Option<(&str, usize)> = None;
    for config in configs {
        let owner = js::dirname(config);
        if directory != owner && !tspath::contains(owner, directory) {
            continue;
        }
        let depth = owner.split('/').count();
        if best.is_none_or(|(_, deepest)| depth > deepest) {
            best = Some((owner, depth));
        }
    }
    best.map_or_else(|| "root".to_string(), |(owner, _)| js::basename(owner).to_string())
}
