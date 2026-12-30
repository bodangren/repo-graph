//! The declarations that a source file holds now.

use crate::extract;
use crate::js;
use crate::text::SourceText;
use crate::tree::{self, Item, TopLevel};
use oxc_allocator::Allocator;
use oxc_ast::ast::*;
use oxc_span::GetSpan;
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Value, json};
use std::borrow::Cow;

pub use crate::extract::Unsupported;

type Names<'a> = FxHashSet<Cow<'a, str>>;

/// Current symbol names and derived nodes of one file.
pub struct Live<'a> {
    /// Path as the derived node ids spell it.
    pub path: String,
    /// Names per node type; a type without an entry cannot be audited.
    pub names: FxHashMap<&'static str, Names<'a>>,
    /// Parameter names per function.
    pub params: FxHashMap<&'a str, FxHashSet<&'a str>>,
    /// JSON form of each field and route by node id.
    pub derived: FxHashMap<String, Value>,
    /// Distinct unsupported forms in report order.
    pub unsupported: Vec<Unsupported>,
}

/// Top-level functions that count as declared: overload signatures of an implementation do not.
pub fn functions<'i, 's, 'a>(items: &'i [Item<'s, 'a>], in_declaration_file: bool) -> impl Iterator<Item = (&'i Item<'s, 'a>, &'s Function<'a>)> {
    items.iter().filter_map(move |item| match item.declaration {
        TopLevel::Function(function) if function.body.is_some() || function.declare || in_declaration_file => Some((item, function)),
        _ => None,
    })
}

/// Methods or constructors of a class that count as declared.
pub fn methods<'s, 'a>(class: &'s Class<'a>, kind: MethodDefinitionKind, in_declaration_file: bool) -> impl Iterator<Item = &'s MethodDefinition<'a>> {
    class.body.body.iter().filter_map(move |element| match element {
        ClassElement::MethodDefinition(method) if method.kind == kind => {
            let is_abstract = kind == MethodDefinitionKind::Method && method.r#type == MethodDefinitionType::TSAbstractMethodDefinition;
            (method.value.body.is_some() || class.declare || in_declaration_file || is_abstract).then_some(&**method)
        }
        _ => None,
    })
}

/// True for a file that holds only declarations.
pub fn is_declaration_file(path: &str) -> bool {
    [".d.ts", ".d.mts", ".d.cts"].iter().any(|extension| path.ends_with(extension))
}

/// Collect the parameter names that the scanner turns into nodes.
fn param_names<'a>(source: &SourceText<'a>, has_this: bool, params: &FormalParameters<'a>) -> FxHashSet<&'a str> {
    let mut names = FxHashSet::default();
    if has_this {
        names.insert("this");
    }
    let mut add = |pattern: &BindingPattern<'a>| match pattern {
        BindingPattern::BindingIdentifier(identifier) => {
            names.insert(identifier.name.as_str());
        }
        BindingPattern::ObjectPattern(object) => {
            let values = object.properties.iter().map(|property| match &property.value {
                BindingPattern::AssignmentPattern(assignment) => assignment.left.span(),
                other => other.span(),
            });
            for span in values.chain(object.rest.iter().map(|rest| rest.argument.span())) {
                names.insert(source.slice(span.start, span.end));
            }
        }
        _ => {}
    };
    params.items.iter().map(|param| &param.pattern).chain(params.rest.iter().map(|rest| &rest.rest.argument)).for_each(&mut add);
    names
}

impl<'a> Live<'a> {
    /// Parse a source text and collect its declarations.
    pub fn parse(allocator: &'a Allocator, path: &str, content: &str) -> Self {
        let content = allocator.alloc_str(content.strip_prefix('\u{feff}').unwrap_or(content));
        // A relative path becomes absolute in the TypeScript version's in-memory file system.
        let path = js::resolve_from("/", path);
        let ambient = is_declaration_file(&path);
        let source = SourceText::new(content);
        let (parsed, tree) = tree::parse_tree(allocator, &path, content);
        let items = tree::recovered_top_level(&parsed);
        let derived = extract::derive(&path, &source, &tree, &items);

        let mut params = FxHashMap::default();
        let mut functions_found = Names::default();
        for (_, function) in functions(&items, ambient) {
            if let Some(id) = &function.id {
                functions_found.insert(id.name.as_str().into());
                params.insert(id.name.as_str(), param_names(&source, function.this_param.is_some(), &function.params));
            }
        }
        let [mut classes, mut interfaces, mut aliases, mut variables] = [const { Vec::new() }; 4];
        for item in &items {
            match &item.declaration {
                TopLevel::Variable(variable) => {
                    for declarator in &variable.declarations {
                        if let BindingPattern::BindingIdentifier(identifier) = &declarator.id {
                            variables.push(identifier.name.as_str());
                        }
                        if let Some(Expression::ArrowFunctionExpression(arrow)) = &declarator.init {
                            let id = declarator.id.span();
                            let name = source.slice(id.start, id.end);
                            functions_found.insert(name.into());
                            params.insert(name, param_names(&source, false, &arrow.params));
                        }
                    }
                }
                TopLevel::Class(class) => {
                    let Some(id) = &class.id else { continue };
                    let name = id.name.as_str();
                    classes.push(name);
                    for method in methods(class, MethodDefinitionKind::Method, ambient) {
                        functions_found.insert(format!("{name}.{}", extract::member_name(&source, method)).into());
                    }
                    if methods(class, MethodDefinitionKind::Constructor, ambient).next().is_some() {
                        functions_found.insert(format!("{name}.constructor").into());
                    }
                }
                TopLevel::Interface(interface) => interfaces.push(interface.id.name.as_str()),
                TopLevel::TypeAlias(alias) => aliases.push(alias.id.name.as_str()),
                TopLevel::Function(_) | TopLevel::Other => {}
            }
        }
        let names = |list: Vec<&'a str>| list.into_iter().map(Cow::Borrowed).collect::<Names>();
        let names = FxHashMap::from_iter([
            ("function", functions_found),
            ("class", names(classes)),
            ("interface", names(interfaces)),
            ("type_alias", names(aliases)),
            ("variable", names(variables)),
            ("schema", derived.schema_names().map(|name| Cow::Owned(name.to_string())).collect()),
        ]);
        let identities = derived.identities(&path).into_iter().map(|(id, kind, name, lines)| {
            let mut identity = json!({ "id": id, "type": kind, "name": name, "filePath": path });
            if let (Some((start, end)), Some(identity)) = (lines, identity.as_object_mut()) {
                identity.insert("lineStart".into(), start.into());
                identity.insert("lineEnd".into(), end.into());
            }
            (id, identity)
        });
        Self { names, params, derived: identities.collect(), unsupported: distinct(derived.unsupported), path }
    }
}

/// Drop repeated forms (the last one wins) and sort the rest by name and reason.
fn distinct(entries: Vec<Unsupported>) -> Vec<Unsupported> {
    let mut out: Vec<Unsupported> = Vec::new();
    for entry in entries {
        let is_same = |known: &&mut Unsupported| {
            known.kind == entry.kind
                && known.name.as_deref().unwrap_or("") == entry.name.as_deref().unwrap_or("")
                && known.form == entry.form
        };
        match out.iter_mut().find(is_same) {
            Some(known) => *known = entry,
            None => out.push(entry),
        }
    }
    out.sort_by(|left, right| {
        let names = (left.name.as_deref().unwrap_or(""), right.name.as_deref().unwrap_or(""));
        js::locale_compare(names.0, names.1).then_with(|| js::locale_compare(left.reason, right.reason))
    });
    out
}
