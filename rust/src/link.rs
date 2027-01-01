//! Resolution of each call to the declaration that it reaches.
//!
//! The `rule` field of an edge names the rule that found its target.
//! A case that no rule covers stays unresolved, because a wrong target is worse than no target.

use crate::extract::FileGraph;
use crate::files;
use crate::typeuse::Position;
use crate::uses::Change;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;
use std::sync::Arc;

/// A module of the repository that a specifier names.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Module {
    pub path: Arc<str>,
    /// Workspace source mapping replaced a built file by this source file.
    pub mapped: bool,
}

/// A binding of a package that is not part of the repository.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct External {
    /// Specifier of the package, as the id of an external node spells it.
    pub module: Arc<str>,
    /// Exported name; `None` for the namespace of the module.
    pub name: Option<Box<str>>,
}

impl External {
    /// The export that a call of the binding with these members reaches.
    fn export(&self, members: &[&str]) -> String {
        let named = self.name.as_deref().filter(|name| members.is_empty() || *name != "default");
        let parts: Vec<&str> = named.into_iter().chain(members.iter().copied()).collect();
        if parts.is_empty() { "default".to_string() } else { parts.join(".") }
    }
}

/// What a specifier names.
pub enum Source {
    Module(Module),
    External(Arc<str>),
}

/// The function of a package that a call reaches.
pub struct Function {
    pub module: Arc<str>,
    pub export: String,
}

/// The declaration of a call target.
pub enum Target<'g> {
    Repository(Answer<'g>),
    External(Function),
    Unknown,
}

/// What an exported name of a module stands for.
pub enum Export {
    /// A declaration or an imported binding of the same module.
    Local(Box<str>),
    /// `export { name as alias } from "..."`.
    From(Module, Box<str>),
    /// `export { name as alias } from "..."` of a package.
    External(External),
    /// `export * as name from "..."` of a module of the repository.
    Namespace(Module),
    /// Something without a declaration that the scanner can name. It still hides a star export of the same name.
    Opaque,
}

/// A top-level exported variable that is not a function.
pub struct Value {
    pub id: Arc<str>,
    /// `C` of `= new C()`.
    pub class: Option<Box<str>>,
}

/// What the first name of a called expression stands for at the call site.
#[derive(Clone, Default, PartialEq, Eq, Hash)]
pub enum Root {
    /// No parameter or inner declaration hides the module scope.
    #[default]
    Module,
    /// A parameter or an inner declaration hides it.
    Local,
    /// `const name = new C()`.
    Instance(Box<str>),
    /// `const { x: name } = await import("...")` gives `x`; `const name = await import("...")` gives no export name.
    Dynamic(Box<(Module, Option<Box<str>>)>),
    /// As `Dynamic`, for a package.
    External(Box<External>),
}

/// The rule of a resolved call. The order of the variants selects the rule of an edge that uses several.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Rule {
    LocalNewInstance,
    ObjectMember,
    NamespaceMember,
    DynamicImport,
    ImportThenExport,
    ReexportStar,
    ReexportNamed,
    DefaultExport,
    ExportedValue,
    WorkspaceSource,
}

impl Rule {
    fn name(self) -> &'static str {
        match self {
            Rule::LocalNewInstance => "local_new_instance",
            Rule::ObjectMember => "object_member",
            Rule::NamespaceMember => "namespace_member",
            Rule::DynamicImport => "dynamic_import",
            Rule::ImportThenExport => "import_then_export",
            Rule::ReexportStar => "reexport_star",
            Rule::ReexportNamed => "reexport_named",
            Rule::DefaultExport => "default_export",
            Rule::ExportedValue => "exported_value",
            Rule::WorkspaceSource => "workspace_source",
        }
    }
}

/// The rules that a lookup has used so far, and the space that it searches.
#[derive(Clone, Copy, Default)]
struct Trail {
    rule: Option<Rule>,
    mapped: bool,
    /// The lookup is for a type declaration, not for a value.
    is_type: bool,
}

impl Trail {
    fn note(&mut self, rule: Rule) {
        self.rule = Some(self.rule.map_or(rule, |known| known.min(rule)));
    }
}

/// The target of one call.
pub struct Answer<'g> {
    pub target: &'g Arc<str>,
    /// Rule name and mapping flag of a target that the direct lookup does not give.
    pub rule: Option<(&'static str, bool)>,
}

/// What a name in a type position leads to.
pub enum TypeTarget<'g> {
    Repository(Answer<'g>),
    External(Function),
    /// No declaration: the use gives an unresolved row.
    Missing,
    Nothing,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Function,
    Class,
    Value,
    /// A declaration found in type space.
    Type,
}

/// Whether the id of a node is a declaration of type space.
pub fn is_type(id: &str) -> bool {
    ["interface:", "type_alias:", "class:"].iter().any(|prefix| id.starts_with(prefix))
}

/// A declaration that holds a value.
#[derive(Clone, Copy)]
struct Declaration<'g> {
    id: &'g Arc<str>,
    file: usize,
    kind: Kind,
    /// Class of an exported instance.
    instance_of: Option<&'g str>,
    trail: Trail,
}

enum Lookup<'g> {
    Found(Declaration<'g>),
    /// The module passes on a binding of a package.
    External(External),
    /// The name stands for all exports of the file.
    Namespace(usize, Trail),
    /// The module does not export the name.
    Missing,
    /// The name exists or can exist, but its declaration is not certain.
    Stop,
}

/// The shape of a called expression.
enum Shape<'e> {
    Name(&'e str),
    Member(&'e str, &'e str),
    /// A longer chain, or an expression with something else than names.
    Other,
}

fn is_name(text: &str) -> bool {
    let is_part = |ch: char| ch == '_' || ch == '$' || ch.is_alphanumeric();
    text.chars().next().is_some_and(|first| is_part(first) && !first.is_numeric()) && text.chars().all(is_part)
}

fn shape(expression: &str) -> Shape<'_> {
    let mut parts = expression.split('.').map(str::trim);
    match (parts.next(), parts.next(), parts.next()) {
        (Some(name), None, _) if is_name(name) => Shape::Name(name),
        (Some(object), Some(member), None) if is_name(object) && is_name(member) && object != "this" => Shape::Member(object, member),
        _ => Shape::Other,
    }
}

/// The names of an expression `a.b.c`, or `None` when it is something else. `?.` and `!` are allowed.
fn chain(expression: &str) -> Option<Vec<&str>> {
    let names: Vec<&str> = expression.split('.').map(|part| part.trim().trim_end_matches(['?', '!']).trim_end()).collect();
    let is_chain = names.iter().all(|name| is_name(name)) && !matches!(names[0], "this" | "super" | "import");
    is_chain.then_some(names)
}

/// The first name of a called expression, if it starts with one.
pub fn root_name(expression: &str) -> Option<&str> {
    let first = expression.split('.').next()?.trim();
    let first = first.strip_suffix(['?', '!']).unwrap_or(first);
    (is_name(first) && first != "this" && first != "super" && first != "import").then_some(first)
}

/// The import of a local name.
struct Imported<'g> {
    target: &'g str,
    mapped: bool,
    /// Name in the target module; `None` for a namespace import.
    name: Option<&'g str>,
}

/// The content hash of a file and digests of everything in it that the resolution of another file's calls can depend on:
/// `<content hash> <shape> {"<name>": "<digest>"}`.
///
/// A digest is `<values>` or `<values>+<types>`: an interface or a type alias beside a value of the name is seen only in
/// type positions. In a file without export statements a call can reach it too, so there it counts as a value.
/// Another file reaches a file only through its exports, so there is one digest for each name that it can ask for.
/// A file without export statements answers with every symbol. The shape is the part that all names depend on; it
/// starts with `*` when the file has `export *`. Paths under `root` count as relative ones.
pub fn interface(graph: &FileGraph, root: &str) -> String {
    let has_no_exports = graph.exports.is_empty() && graph.stars.is_empty();
    let digest = |mut rows: Vec<String>| {
        rows.sort_unstable();
        rows.dedup();
        files::hash_bytes(rows.join("\n").replace(root, "").as_bytes())["sha256:".len()..][..16].to_string()
    };
    // `Class.method`, `object.member`, and a repeated `name@line` belong to the name before the separator.
    let mut symbols: FxHashMap<&str, Vec<(&str, &str)>> = FxHashMap::default();
    let mut named: FxHashMap<&str, Vec<(&str, &str)>> = FxHashMap::default();
    for (name, id) in &graph.lookups {
        let head = name.split('.').next().unwrap_or(name);
        let plain = head.split('@').next().unwrap_or(head);
        symbols.entry(head).or_default().push((name, id));
        if plain != head {
            symbols.entry(plain).or_default().push((name, id));
        }
        named.entry(id).or_default().push((name, id));
    }
    let mut imported: FxHashMap<&str, Vec<String>> = FxHashMap::default();
    for group in &graph.imports {
        for binding in &group.bindings {
            let (local, name) = (&binding.local, &binding.imported);
            let kind = (binding.is_default, binding.is_namespace);
            imported.entry(local).or_default().push(format!("import\0{local}\0{name}\0{}\0{}\0{kind:?}", group.target, group.mapped));
        }
    }
    let external = |binding: &External| format!("external\0{}\0{:?}", binding.module, binding.name);
    // Everything that a local name of the file can lead to.
    let reached = |local: &str, rows: &mut Vec<String>| {
        rows.extend(graph.externals.get(local).map(external));
        rows.extend(graph.types.get(local).map(|id| format!("type\0{local}\0{id}")));
        let value = graph.values.get(local);
        rows.extend(value.map(|value| format!("value\0{local}\0{}\0{}", value.id, value.class.as_deref().unwrap_or_default())));
        for local in std::iter::once(local).chain(value.and_then(|value| value.class.as_deref())) {
            rows.extend(imported.get(local).into_iter().flatten().cloned());
            let same = graph.lookups.get(local).and_then(|id| named.get(&**id));
            for (name, id) in symbols.get(local).into_iter().flatten().chain(same.into_iter().flatten()) {
                rows.push(format!("symbol\0{name}\0{id}"));
            }
        }
    };
    let mut names: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for (name, export) in &graph.exports {
        let rows = names.entry(name).or_default();
        match export {
            Export::Local(local) => {
                rows.push(format!("export\0{local}"));
                reached(local, rows);
            }
            Export::From(module, source) => rows.push(format!("from\0{source}\0{}\0{}", module.path, module.mapped)),
            Export::External(binding) => rows.push(external(binding)),
            Export::Namespace(module) => rows.push(format!("namespace\0{}\0{}", module.path, module.mapped)),
            Export::Opaque => rows.push("opaque".to_string()),
        }
    }
    let own = graph.values.keys().map(|name| &**name);
    for name in own.chain(symbols.keys().copied().filter(|_| has_no_exports)) {
        if !graph.exports.contains_key(name) {
            reached(name, names.entry(name).or_default());
        }
    }
    let is_type_row = |row: &String| match row.split('\0').next() {
        Some("type") => true,
        Some("symbol") => row.rsplit('\0').next().is_some_and(|id| ["interface:", "type_alias:"].iter().any(|kind| id.starts_with(kind))),
        _ => false,
    };
    let names: BTreeMap<&str, String> = names
        .into_iter()
        .map(|(name, rows)| {
            let has_value = rows.iter().any(|row| !is_type_row(row) && !row.starts_with("export\0"));
            let (types, values): (Vec<String>, Vec<String>) = rows.into_iter().partition(|row| has_value && !has_no_exports && is_type_row(row));
            let types = if types.is_empty() { String::new() } else { format!("+{}", digest(types)) };
            (name, digest(values) + &types)
        })
        .collect();
    let mut shape: Vec<String> = graph.stars.iter().map(|module| format!("star\0{}\0{}", module.path, module.mapped)).collect();
    shape.extend(has_no_exports.then(|| "no exports".to_string()));
    let star = if graph.stars.is_empty() { "" } else { "*" };
    format!("{} {star}{} {}", graph.content_hash, digest(shape), serde_json::to_string(&names).unwrap_or_default())
}

/// The shape and the name digests of a stored [`interface`].
fn surface(interface: &str) -> Option<(&str, BTreeMap<String, String>)> {
    let mut parts = interface.splitn(3, ' ').skip(1);
    Some((parts.next()?, serde_json::from_str(parts.next()?).ok()?))
}

/// The names that can have another meaning between two [`interface`]s of a file.
///
/// One side is `None` for a new or a deleted file, whose names all change.
pub fn change(old: Option<&str>, new: Option<&str>) -> Change {
    match (old.map(surface), new.map(surface)) {
        (Some(Some((old_shape, old))), Some(Some((new_shape, new)))) => {
            if old_shape != new_shape {
                return Change::Every;
            }
            let values = |digest: &String| digest.split('+').next().unwrap_or_default().to_string();
            let names = old.keys().chain(new.keys()).filter(|name| old.get(*name) != new.get(*name));
            let only_types = |name: &String| old.get(name).zip(new.get(name)).is_some_and(|(old, new)| values(old) == values(new));
            Change::Names(names.map(|name| (name.clone(), only_types(name))).collect())
        }
        (Some(Some((shape, names))), None) | (None, Some(Some((shape, names)))) if !shape.starts_with('*') => {
            Change::Names(names.into_keys().map(|name| (name, false)).collect())
        }
        _ => Change::Every,
    }
}

/// Lookups across the files of one scan.
pub struct Linker<'g> {
    graphs: &'g [FileGraph],
    by_path: FxHashMap<&'g str, usize>,
}

impl<'g> Linker<'g> {
    pub fn new(graphs: &'g [FileGraph]) -> Self {
        Self { graphs, by_path: graphs.iter().enumerate().map(|(index, graph)| (&*graph.path, index)).collect() }
    }

    /// Resolve one call of the file at `file`: a declaration of the repository first, then a function of a package.
    pub fn target(&self, file: usize, expression: &str, owner: &str, root: &Root) -> Target<'g> {
        match self.answer(file, expression, owner, root) {
            Some(answer) => Target::Repository(answer),
            None => self.external(file, expression, root).map_or(Target::Unknown, Target::External),
        }
    }

    /// The function of a package that a chain of names reaches through an import binding.
    fn external(&self, file: usize, expression: &str, root: &Root) -> Option<Function> {
        let names = chain(expression)?;
        let graph = &self.graphs[file];
        let (first, mut members) = (*names.first()?, &names[1..]);
        let exported = |path: &str, name: &str| match self.export(*self.by_path.get(path)?, name, Trail::default(), &mut FxHashSet::default()) {
            Lookup::External(binding) => Some(binding),
            _ => None,
        };
        // The namespace of a repository module gives the export that the first member names.
        let mut member_of = |path: &str| {
            let (name, rest) = members.split_first()?;
            members = rest;
            exported(path, name)
        };
        let binding = match root {
            Root::Local | Root::Instance(_) => return None,
            Root::External(binding) => (**binding).clone(),
            Root::Dynamic(dynamic) => match &**dynamic {
                (module, Some(name)) => exported(&module.path, name)?,
                (module, None) => member_of(&module.path)?,
            },
            Root::Module => match graph.externals.get(first) {
                Some(binding) => binding.clone(),
                None => {
                    let import = self.import(graph, first)?;
                    match import.name {
                        Some(name) => exported(import.target, name)?,
                        None => member_of(import.target)?,
                    }
                }
            },
        };
        Some(Function { export: binding.export(members), module: binding.module })
    }

    /// The declaration of the repository that one call of the file at `file` reaches.
    fn answer(&self, file: usize, expression: &str, owner: &str, root: &Root) -> Option<Answer<'g>> {
        let graph = &self.graphs[file];
        let shape = shape(expression);
        let mut trail = Trail::default();
        let found = match root {
            Root::Local | Root::External(_) => return None,
            Root::Instance(class) => {
                let Shape::Member(_, member) = shape else { return None };
                let class = self.class(file, class, &mut trail)?;
                trail.note(Rule::LocalNewInstance);
                (self.method(class, member)?, trail)
            }
            Root::Dynamic(dynamic) => {
                let (module, name) = &**dynamic;
                trail.note(Rule::DynamicImport);
                trail.mapped |= module.mapped;
                let target = *self.by_path.get(&*module.path)?;
                match (shape, name) {
                    (Shape::Name(_), Some(name)) => self.callable(self.exported(target, name, trail)?),
                    (Shape::Member(_, member), Some(name)) => self.member_of_export(target, name, member, trail, None)?,
                    (Shape::Member(_, member), None) => self.callable(self.exported(target, member, trail)?),
                    _ => return None,
                }
            }
            Root::Module => {
                let direct = self.direct(graph, expression, owner);
                let unchanged = |target| Some(Answer { target, rule: None });
                match shape {
                    Shape::Name(name) => {
                        if let Some(local) = graph.lookups.get(name) {
                            return unchanged(local);
                        }
                        let Some(import) = self.import(graph, name) else { return direct.and_then(unchanged) };
                        trail.mapped |= import.mapped;
                        let target = *self.by_path.get(import.target)?;
                        if !trail.mapped && self.has_no_exports(target) {
                            return direct.and_then(unchanged);
                        }
                        self.callable(self.exported(target, import.name?, trail)?)
                    }
                    Shape::Member(object, member) => {
                        if let Some(local) = graph.lookups.get(&*format!("{object}.{member}")) {
                            return unchanged(local);
                        }
                        let Some(import) = self.import(graph, object) else { return direct.and_then(unchanged) };
                        trail.mapped |= import.mapped;
                        let target = *self.by_path.get(import.target)?;
                        if !trail.mapped && self.has_no_exports(target) {
                            return direct.and_then(unchanged);
                        }
                        match import.name {
                            None => {
                                trail.note(Rule::NamespaceMember);
                                self.callable(self.exported(target, member, trail)?)
                            }
                            Some(name) => self.member_of_export(target, name, member, trail, direct)?,
                        }
                    }
                    Shape::Other => return direct.and_then(unchanged),
                }
            }
        };
        let (target, trail) = found;
        // A target that the direct lookup also gives keeps the metadata that it always had.
        let is_direct = !trail.mapped && matches!(root, Root::Module) && self.direct(graph, expression, owner) == Some(target);
        Some(Self::found(target, trail, is_direct))
    }

    fn found(target: &'g Arc<str>, trail: Trail, is_direct: bool) -> Answer<'g> {
        let rule = trail.rule.or(trail.mapped.then_some(Rule::WorkspaceSource));
        Answer { target, rule: rule.filter(|_| !is_direct).map(|rule| (rule.name(), trail.mapped)) }
    }

    /// Resolve one type use of the file at `file`. `owner` is the name of its source, which `this` can refer to.
    pub fn type_target(&self, file: usize, position: Position, name: &str, owner: &str, root: Option<&Root>) -> TypeTarget<'g> {
        let graph = &self.graphs[file];
        let root = root.unwrap_or(&Root::Module);
        let is_import = name.strip_prefix("import").is_some_and(|rest| rest.trim_start().starts_with('('));
        let found = match root {
            Root::Dynamic(dynamic) if is_import => self.imported_member(&dynamic.0, name, !position.is_value()),
            _ if position.is_value() => self.value_answer(file, name, owner, root),
            _ => self.type_answer(file, name),
        };
        if let Some(answer) = found {
            return TypeTarget::Repository(answer);
        }
        if is_import {
            return TypeTarget::Missing;
        }
        // A heritage clause always gives an edge or a row. Another use gives one only for a name of the repository.
        let is_heritage = position.is_heritage();
        if let Some(function) = self.external(file, name, root) {
            return if is_heritage { TypeTarget::External(function) } else { TypeTarget::Nothing };
        }
        let is_bound = || {
            matches!(root, Root::Dynamic(_))
                || root_name(name).is_some_and(|first| !graph.externals.contains_key(first) && self.import(graph, first).is_some())
        };
        if is_heritage || is_bound() { TypeTarget::Missing } else { TypeTarget::Nothing }
    }

    /// The value that `typeof name` or a superclass stands for, as a call of the name resolves.
    fn value_answer(&self, file: usize, name: &str, owner: &str, root: &Root) -> Option<Answer<'g>> {
        let graph = &self.graphs[file];
        if matches!(root, Root::Module)
            && let Shape::Name(name) = shape(name)
            && let Some(value) = graph.values.get(name)
        {
            return Some(Answer { target: &value.id, rule: None });
        }
        let is_value = |id: &str| ["function:", "class:", "variable:", "schema:"].iter().any(|prefix| id.starts_with(prefix));
        self.answer(file, name, owner, root).filter(|answer| is_value(answer.target))
    }

    /// The declaration that `import("...").name` stands for, as a member of a namespace import.
    fn imported_member(&self, module: &Module, written: &str, is_type: bool) -> Option<Answer<'g>> {
        let member = written.rsplit_once(')')?.1.trim().strip_prefix('.')?.trim();
        let trail = Trail { rule: Some(Rule::NamespaceMember), mapped: module.mapped, is_type };
        let found = self.exported(*self.by_path.get(&*module.path)?, member, trail)?;
        let (target, trail) = self.callable(found);
        Some(Self::found(target, trail, false))
    }

    /// The type declaration that a name of type space stands for.
    fn type_answer(&self, file: usize, name: &str) -> Option<Answer<'g>> {
        let graph = &self.graphs[file];
        let mut trail = Trail { is_type: true, ..Trail::default() };
        let (found, direct) = match shape(name) {
            Shape::Name(name) => {
                if let Some(local) = self.type_declared(file, name) {
                    return Some(Answer { target: local, rule: None });
                }
                let import = self.import(graph, name)?;
                trail.mapped = import.mapped;
                let target = *self.by_path.get(import.target)?;
                let imported = import.name?;
                let direct = self.type_declared(target, imported).or_else(|| self.type_declared(target, name).filter(|_| imported == "default"));
                (self.exported(target, imported, trail)?, direct)
            }
            Shape::Member(object, member) => {
                let import = self.import(graph, object)?;
                trail.mapped = import.mapped;
                let target = *self.by_path.get(import.target)?;
                let found = match import.name {
                    None => {
                        trail.note(Rule::NamespaceMember);
                        self.exported(target, member, trail)?
                    }
                    Some(name) => match self.export(target, name, trail, &mut FxHashSet::default()) {
                        Lookup::Namespace(target, trail) => self.exported(target, member, trail)?,
                        Lookup::Found(_) | Lookup::External(_) | Lookup::Missing | Lookup::Stop => return None,
                    },
                };
                (found, None)
            }
            Shape::Other => return None,
        };
        let is_direct = !found.trail.mapped && direct == Some(found.id);
        Some(Self::found(found.id, found.trail, is_direct))
    }

    /// The interface, type alias, or class that a file declares under a name.
    fn type_declared(&self, file: usize, name: &str) -> Option<&'g Arc<str>> {
        let graph = &self.graphs[file];
        graph.types.get(name).or_else(|| graph.lookups.get(name).filter(|id| is_type(id)))
    }

    /// Local symbols of the file first, then the symbol of the imported file with the imported name.
    fn direct(&self, graph: &'g FileGraph, expression: &str, owner: &str) -> Option<&'g Arc<str>> {
        let mut parts = expression.rsplit('.');
        let called = parts.next().unwrap_or(expression);
        let qualifier = parts.next();
        let local = |name: &str| graph.lookups.get(name);
        let named = qualifier.filter(|qualifier| !qualifier.is_empty());
        // The file, which has no name here, holds no members for `this`.
        if named.is_none_or(|qualifier| qualifier == "this" && !owner.is_empty())
            && let Some(target) = local(called)
        {
            return Some(target);
        }
        if let Some(qualifier) = named {
            if let Some(target) = local(&format!("{qualifier}.{called}")) {
                return Some(target);
            }
            if qualifier == "this"
                && let Some((class, _)) = owner.split_once('.')
                && let Some(target) = local(&format!("{class}.{called}"))
            {
                return Some(target);
            }
        }
        // `a.b.c()` does not call anything of an import `b`.
        let requested = match shape(expression) {
            Shape::Name(name) => name,
            Shape::Member(object, _) => object,
            Shape::Other => return None,
        };
        let lookup = |path: &str, name: &str| self.by_path.get(path).and_then(|index| self.graphs[*index].lookups.get(name));
        for group in &graph.imports {
            if let Some(binding) = group.bindings.iter().find(|binding| !binding.is_namespace && &*binding.local == requested) {
                if binding.is_default {
                    return lookup(&group.target, "default").or_else(|| lookup(&group.target, requested));
                }
                return lookup(&group.target, &binding.imported);
            }
        }
        None
    }

    fn import(&self, graph: &'g FileGraph, local: &str) -> Option<Imported<'g>> {
        graph.imports.iter().find_map(|group| {
            let binding = group.bindings.iter().find(|binding| &*binding.local == local)?;
            Some(Imported { target: &group.target, mapped: group.mapped, name: (!binding.is_namespace).then_some(&*binding.imported) })
        })
    }

    /// The function, class, or exported value that a file declares under a name; in type space, the type declaration.
    fn declared(&self, file: usize, name: &str, trail: Trail) -> Option<Declaration<'g>> {
        let graph = &self.graphs[file];
        if trail.is_type {
            let id = self.type_declared(file, name)?;
            return Some(Declaration { id, file, kind: Kind::Type, instance_of: None, trail });
        }
        if let Some(value) = graph.values.get(name) {
            return Some(Declaration { id: &value.id, file, kind: Kind::Value, instance_of: value.class.as_deref(), trail });
        }
        let id = graph.lookups.get(name)?;
        let kind = if id.starts_with("function:") {
            Kind::Function
        } else if id.starts_with("class:") {
            Kind::Class
        } else {
            return None;
        };
        Some(Declaration { id, file, kind, instance_of: None, trail })
    }

    fn has_no_exports(&self, file: usize) -> bool {
        self.graphs[file].exports.is_empty() && self.graphs[file].stars.is_empty()
    }

    /// The declaration of an export, only when it is certain.
    fn exported(&self, file: usize, name: &str, trail: Trail) -> Option<Declaration<'g>> {
        match self.export(file, name, trail, &mut FxHashSet::default()) {
            Lookup::Found(found) => Some(found),
            Lookup::External(_) | Lookup::Namespace(..) | Lookup::Missing | Lookup::Stop => None,
        }
    }

    fn export(&self, file: usize, name: &str, mut trail: Trail, visited: &mut FxHashSet<(usize, Box<str>)>) -> Lookup<'g> {
        if !visited.insert((file, name.into())) {
            return Lookup::Missing;
        }
        let graph = &self.graphs[file];
        if name == "default" {
            trail.note(Rule::DefaultExport);
        }
        match graph.exports.get(name) {
            Some(Export::Local(local)) => {
                // `export { local as name }` gives the declaration another name.
                if name != "default" && **local != *name {
                    trail.note(Rule::ReexportNamed);
                }
                if let Some(found) = self.declared(file, local, trail) {
                    return Lookup::Found(found);
                }
                if let Some(binding) = graph.externals.get(local) {
                    return Lookup::External(binding.clone());
                }
                let Some(import) = self.import(graph, local) else { return Lookup::Stop };
                trail.note(Rule::ImportThenExport);
                trail.mapped |= import.mapped;
                match (self.by_path.get(import.target), import.name) {
                    (Some(&target), Some(name)) => self.export(target, name, trail, visited),
                    (Some(&target), None) => Lookup::Namespace(target, trail),
                    (None, _) => Lookup::Stop,
                }
            }
            Some(Export::From(module, source)) => {
                trail.note(Rule::ReexportNamed);
                trail.mapped |= module.mapped;
                match self.by_path.get(&*module.path) {
                    Some(&target) => self.export(target, source, trail, visited),
                    None => Lookup::Stop,
                }
            }
            Some(Export::External(binding)) => Lookup::External(binding.clone()),
            Some(Export::Namespace(module)) => {
                trail.note(Rule::NamespaceMember);
                trail.mapped |= module.mapped;
                self.by_path.get(&*module.path).map_or(Lookup::Stop, |&target| Lookup::Namespace(target, trail))
            }
            Some(Export::Opaque) => Lookup::Stop,
            None if name != "default" && !graph.stars.is_empty() => self.star(file, name, trail, visited),
            // A CommonJS or ambient file has no export statement. Its symbols answer as they always did.
            None if self.has_no_exports(file) => self.declared(file, name, trail).map_or(Lookup::Missing, Lookup::Found),
            None => Lookup::Missing,
        }
    }

    /// Search every `export *` of a file. Two declarations of one name make it ambiguous.
    fn star(&self, file: usize, name: &str, mut trail: Trail, visited: &mut FxHashSet<(usize, Box<str>)>) -> Lookup<'g> {
        trail.note(Rule::ReexportStar);
        let mut found: Option<Declaration<'g>> = None;
        let mut passed: Option<External> = None;
        let mut namespace: Option<(usize, Trail)> = None;
        for module in &self.graphs[file].stars {
            let Some(&target) = self.by_path.get(&*module.path) else { continue };
            let mut branch = trail;
            branch.mapped |= module.mapped;
            match self.export(target, name, branch, visited) {
                Lookup::Found(next) => match found {
                    Some(first) if first.id != next.id => return Lookup::Stop,
                    Some(_) => {}
                    None => found = Some(next),
                },
                Lookup::External(next) => match &passed {
                    Some(first) if *first != next => return Lookup::Stop,
                    _ => passed = Some(next),
                },
                Lookup::Namespace(file, next) => match namespace {
                    Some((first, _)) if first != file => return Lookup::Stop,
                    _ => namespace = Some((file, next)),
                },
                Lookup::Stop => return Lookup::Stop,
                Lookup::Missing => {}
            }
        }
        match (found, passed, namespace) {
            (Some(found), None, None) => Lookup::Found(found),
            (None, Some(binding), None) => Lookup::External(binding),
            (None, None, Some((file, next))) => Lookup::Namespace(file, next),
            (None, None, None) => Lookup::Missing,
            _ => Lookup::Stop,
        }
    }

    /// The class that a name of a file stands for, declared or imported.
    fn class(&self, file: usize, name: &str, trail: &mut Trail) -> Option<Declaration<'g>> {
        let found = match self.declared(file, name, *trail) {
            Some(found) => found,
            None => {
                let import = self.import(&self.graphs[file], name)?;
                let mut next = *trail;
                next.mapped |= import.mapped;
                self.exported(*self.by_path.get(import.target)?, import.name?, next)?
            }
        };
        *trail = found.trail;
        (found.kind == Kind::Class).then_some(found)
    }

    fn method(&self, class: Declaration<'g>, member: &str) -> Option<&'g Arc<str>> {
        // The id of a class is `class:<path>:<name>`.
        let graph = &self.graphs[class.file];
        let name = class.id.strip_prefix("class:")?.strip_prefix(&*graph.path)?.strip_prefix(':')?;
        graph.lookups.get(&*format!("{name}.{member}"))
    }

    fn callable(&self, mut found: Declaration<'g>) -> (&'g Arc<str>, Trail) {
        if found.kind == Kind::Value {
            found.trail.note(Rule::ExportedValue);
        }
        (found.id, found.trail)
    }

    /// The target of `name.member()`, where `name` is an export of the file.
    fn member_of_export(&self, file: usize, name: &str, member: &str, trail: Trail, direct: Option<&'g Arc<str>>) -> Option<(&'g Arc<str>, Trail)> {
        match self.export(file, name, trail, &mut FxHashSet::default()) {
            Lookup::Found(object) => self.member(object, member, direct),
            Lookup::Namespace(target, trail) => Some(self.callable(self.exported(target, member, trail)?)),
            Lookup::External(_) | Lookup::Missing | Lookup::Stop => None,
        }
    }

    /// The target of `object.member()`. `direct` is the answer of the direct lookup.
    fn member(&self, object: Declaration<'g>, member: &str, direct: Option<&'g Arc<str>>) -> Option<(&'g Arc<str>, Trail)> {
        let mut trail = object.trail;
        match object.kind {
            Kind::Value => {
                trail.note(Rule::ObjectMember);
                // An instance of a known class points to the method, and to itself if the method is not known.
                let mut through = trail;
                let class = object.instance_of.and_then(|class| self.class(object.file, class, &mut through));
                let method = class.and_then(|class| self.method(class, member));
                Some(method.map_or((object.id, trail), |method| (method, through)))
            }
            Kind::Class => match self.method(object, member) {
                Some(method) => {
                    trail.note(Rule::ObjectMember);
                    Some((method, trail))
                }
                // Only what the direct lookup already gave: the class of a direct import.
                None => direct.filter(|direct| *direct == object.id).map(|direct| (direct, trail)),
            },
            // `fn.call()` and the like: only what the direct lookup already gave.
            Kind::Function => direct.filter(|direct| *direct == object.id).map(|direct| (direct, trail)),
            // A call searches value space, which gives no such declaration.
            Kind::Type => None,
        }
    }
}
