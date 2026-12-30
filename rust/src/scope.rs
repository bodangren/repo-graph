//! Names that one file binds: what hides the module scope at a call, and what the module exports.

use crate::link::{Export, External, Module, Root, Source};
use crate::tree::Tree;
use oxc_ast::AstKind;
use oxc_ast::ast::*;
use rustc_hash::FxHashMap;

/// How a declaration binds a name.
#[derive(Clone, Copy)]
enum Declared<'a> {
    Other,
    /// `const name = new class()`, declared by the entry `at`.
    Instance { class: &'a str, at: u32 },
    /// A simple `const` binding of `await import(specifier)`.
    Dynamic { specifier: &'a str, name: Option<&'a str> },
}

/// Declarations of one file by name, each with the entry of its scope.
pub struct Scopes<'a> {
    names: FxHashMap<&'a str, Vec<(u32, Declared<'a>)>>,
}

/// The specifier of `await import("...")`.
fn dynamic_specifier<'a>(expression: &Expression<'a>) -> Option<&'a str> {
    let Expression::AwaitExpression(awaited) = expression.get_inner_expression() else { return None };
    let Expression::ImportExpression(import) = awaited.argument.get_inner_expression() else { return None };
    crate::tree::string_value(&import.source)
}

/// `C` of `new C()`.
pub fn constructed<'a>(expression: &Expression<'a>) -> Option<&'a str> {
    let Expression::NewExpression(new) = expression.get_inner_expression() else { return None };
    match &new.callee {
        Expression::Identifier(class) => Some(class.name.as_str()),
        _ => None,
    }
}

/// The closest ancestor of an entry that accepts it as a scope.
pub fn scope(tree: &Tree, index: u32, is_function_wide: bool) -> u32 {
    let mut current = index;
    while current != 0 {
        current = tree.entries[current as usize].parent;
        match tree.kind(current) {
            AstKind::Function(_) | AstKind::ArrowFunctionExpression(_) | AstKind::StaticBlock(_) | AstKind::TSModuleBlock(_) => break,
            AstKind::FunctionBody(_)
            | AstKind::BlockStatement(_)
            | AstKind::ForStatement(_)
            | AstKind::ForInStatement(_)
            | AstKind::ForOfStatement(_)
            | AstKind::SwitchStatement(_)
                if !is_function_wide =>
            {
                break;
            }
            _ => {}
        }
    }
    current
}

impl<'a> Scopes<'a> {
    pub fn new(tree: &Tree<'a>) -> Self {
        let mut scopes = Self { names: FxHashMap::default() };
        for index in 0..tree.entries.len() as u32 {
            match tree.kind(index) {
                AstKind::VariableDeclarator(declarator) => scopes.variable(tree, index, declarator),
                AstKind::FormalParameters(parameters) => {
                    let function = tree.entries[index as usize].parent;
                    let patterns = parameters.items.iter().map(|item| &item.pattern);
                    for pattern in patterns.chain(parameters.rest.iter().map(|rest| &rest.rest.argument)) {
                        scopes.pattern(function, pattern);
                    }
                }
                AstKind::CatchClause(clause) => {
                    if let Some(parameter) = &clause.param {
                        scopes.pattern(index, &parameter.pattern);
                    }
                }
                AstKind::Function(function) => {
                    if let Some(id) = &function.id {
                        // The name of a function expression is visible only inside it.
                        let at = if function.r#type == FunctionType::FunctionExpression { index } else { scope(tree, index, false) };
                        scopes.declare(id.name.as_str(), at, Declared::Other);
                    }
                }
                AstKind::Class(class) => {
                    if let Some(id) = &class.id {
                        let at = if class.r#type == ClassType::ClassExpression { index } else { scope(tree, index, false) };
                        scopes.declare(id.name.as_str(), at, Declared::Other);
                    }
                }
                AstKind::TSEnumDeclaration(declaration) => {
                    scopes.declare(declaration.id.name.as_str(), scope(tree, index, false), Declared::Other);
                }
                _ => {}
            }
        }
        scopes
    }

    /// Names that an `await import()` binds.
    pub fn dynamic_names(&self) -> impl Iterator<Item = &'a str> {
        self.names.iter().filter(|(_, declared)| declared.iter().any(|(_, declared)| matches!(declared, Declared::Dynamic { .. }))).map(|(name, _)| *name)
    }

    fn declare(&mut self, name: &'a str, scope: u32, declared: Declared<'a>) {
        self.names.entry(name).or_default().push((scope, declared));
    }

    fn pattern(&mut self, scope: u32, pattern: &BindingPattern<'a>) {
        for identifier in pattern.get_binding_identifiers() {
            self.declare(identifier.name.as_str(), scope, Declared::Other);
        }
    }

    fn variable(&mut self, tree: &Tree<'a>, index: u32, declarator: &'a VariableDeclarator<'a>) {
        let parent = tree.entries[index as usize].parent;
        let kind = match tree.kind(parent) {
            AstKind::VariableDeclaration(declaration) => declaration.kind,
            _ => return self.pattern(scope(tree, index, false), &declarator.id),
        };
        let at = scope(tree, parent, kind == VariableDeclarationKind::Var);
        // A `let` can change before the call.
        let init = declarator.init.as_ref().filter(|_| kind == VariableDeclarationKind::Const);
        if let Some(specifier) = init.and_then(dynamic_specifier) {
            match &declarator.id {
                BindingPattern::BindingIdentifier(id) => {
                    return self.declare(id.name.as_str(), at, Declared::Dynamic { specifier, name: None });
                }
                BindingPattern::ObjectPattern(object) => {
                    for property in &object.properties {
                        match (property.key.static_name(), &property.value) {
                            (Some(_), BindingPattern::BindingIdentifier(value)) if !property.computed => {
                                let name = match &property.key {
                                    PropertyKey::StaticIdentifier(key) => Some(key.name.as_str()),
                                    _ => None,
                                };
                                let declared = name.map_or(Declared::Other, |name| Declared::Dynamic { specifier, name: Some(name) });
                                self.declare(value.name.as_str(), at, declared);
                            }
                            (_, value) => self.pattern(at, value),
                        }
                    }
                    if let Some(rest) = &object.rest {
                        self.pattern(at, &rest.argument);
                    }
                    return;
                }
                _ => {}
            }
        }
        if let (BindingPattern::BindingIdentifier(id), Some(class)) = (&declarator.id, init.and_then(constructed)) {
            return self.declare(id.name.as_str(), at, Declared::Instance { class, at: index });
        }
        self.pattern(at, &declarator.id);
    }

    /// The innermost declaration of a name that is visible at an entry.
    fn find(&self, tree: &Tree<'a>, index: u32, name: &str) -> Option<(u32, Declared<'a>)> {
        let declarations = self.names.get(name)?;
        let mut current = index;
        loop {
            if let Some(found) = declarations.iter().find(|(scope, _)| *scope == current) {
                return Some(*found);
            }
            if current == 0 {
                return None;
            }
            current = tree.entries[current as usize].parent;
        }
    }

    /// What `name` stands for at an entry. `source` tells what a specifier names.
    pub fn root(&self, tree: &Tree<'a>, index: u32, name: &str, source: &mut dyn FnMut(&str) -> Option<Source>) -> Root {
        match self.find(tree, index, name) {
            None => Root::Module,
            Some((scope, Declared::Other)) => {
                if scope == 0 {
                    Root::Module
                } else {
                    Root::Local
                }
            }
            Some((_, Declared::Instance { class, at })) => match self.find(tree, at, class) {
                // A class of an inner scope is not the class of the same name outside it.
                Some((scope, _)) if scope != 0 => Root::Local,
                _ => Root::Instance(class.into()),
            },
            Some((_, Declared::Dynamic { specifier, name })) => match source(specifier) {
                Some(Source::Module(module)) => Root::Dynamic(Box::new((module, name.map(Into::into)))),
                Some(Source::External(module)) => Root::External(Box::new(External { module, name: name.map(Into::into) })),
                None => Root::Local,
            },
        }
    }
}

/// The export table of a module and the modules of its `export *` statements, in source order.
pub fn export_table(
    program: &Program,
    module: &mut dyn FnMut(&str) -> Option<Source>,
) -> (FxHashMap<Box<str>, Export>, Vec<Module>) {
    let mut names: FxHashMap<Box<str>, Export> = FxHashMap::default();
    let mut stars = Vec::new();
    let local = |name: &str| Export::Local(name.into());
    for statement in &program.body {
        match statement {
            Statement::ExportNamedDeclaration(export) => {
                let declared: Vec<&str> = match &export.declaration {
                    Some(Declaration::VariableDeclaration(variable)) => variable
                        .declarations
                        .iter()
                        .flat_map(|declarator| declarator.id.get_binding_identifiers())
                        .map(|id| id.name.as_str())
                        .collect(),
                    Some(Declaration::FunctionDeclaration(function)) => function.id.iter().map(|id| id.name.as_str()).collect(),
                    Some(Declaration::ClassDeclaration(class)) => class.id.iter().map(|id| id.name.as_str()).collect(),
                    Some(Declaration::TSInterfaceDeclaration(interface)) => vec![interface.id.name.as_str()],
                    Some(Declaration::TSTypeAliasDeclaration(alias)) => vec![alias.id.name.as_str()],
                    Some(Declaration::TSEnumDeclaration(declaration)) => vec![declaration.id.name.as_str()],
                    // A namespace hides a star export of the same name, like every declaration here.
                    Some(Declaration::TSModuleDeclaration(namespace)) => match &namespace.id {
                        TSModuleDeclarationName::Identifier(id) => vec![id.name.as_str()],
                        TSModuleDeclarationName::StringLiteral(_) => Vec::new(),
                    },
                    _ => Vec::new(),
                };
                for name in declared {
                    names.insert(name.into(), local(name));
                }
                let source = export.source.as_ref().map(|source| module(source.value.as_str()));
                for specifier in &export.specifiers {
                    let from = specifier.local.name();
                    let target = match &source {
                        None => local(from.as_str()),
                        Some(Some(Source::Module(module))) => Export::From(module.clone(), from.as_str().into()),
                        Some(Some(Source::External(module))) => {
                            Export::External(External { module: module.clone(), name: Some(from.as_str().into()) })
                        }
                        Some(None) => Export::Opaque,
                    };
                    names.insert(specifier.exported.name().as_str().into(), target);
                }
            }
            Statement::ExportDefaultDeclaration(export) => {
                let target = match &export.declaration {
                    // The scanner names a function without a name `default`, and such a class `anonymous`.
                    ExportDefaultDeclarationKind::FunctionDeclaration(function) => {
                        local(function.id.as_ref().map_or("default", |id| id.name.as_str()))
                    }
                    ExportDefaultDeclarationKind::ClassDeclaration(class) => {
                        local(class.id.as_ref().map_or("anonymous", |id| id.name.as_str()))
                    }
                    ExportDefaultDeclarationKind::Identifier(identifier) => local(identifier.name.as_str()),
                    ExportDefaultDeclarationKind::TSInterfaceDeclaration(interface) => local(interface.id.name.as_str()),
                    _ => Export::Opaque,
                };
                names.insert("default".into(), target);
            }
            Statement::TSExportAssignment(export) => {
                let target = match &export.expression {
                    Expression::Identifier(identifier) => local(identifier.name.as_str()),
                    _ => Export::Opaque,
                };
                names.insert("default".into(), target);
            }
            Statement::ExportAllDeclaration(export) => match &export.exported {
                Some(name) => {
                    let target = match module(export.source.value.as_str()) {
                        Some(Source::Module(module)) => Export::Namespace(module),
                        _ => Export::Opaque,
                    };
                    names.insert(name.name().as_str().into(), target);
                }
                None => {
                    if let Some(Source::Module(found)) = module(export.source.value.as_str()) {
                        stars.push(found);
                    }
                }
            },
            _ => {}
        }
    }
    (names, stars)
}
