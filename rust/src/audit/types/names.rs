//! Name lookup: scopes, bindings, imports, exports, and global declarations.

use super::lattice::{Type, union};
use super::script;
use super::{NodeRef, Project, Scope};
use crate::audit::live::is_declaration_file;
use crate::js;
use crate::tree;
use oxc_allocator::Box;
use oxc_ast::AstKind;
use oxc_ast::ast::*;
use oxc_syntax::node::NodeId;
use rustc_hash::FxHashMap;
use std::cell::Cell;

/// What a name lookup wants.
#[derive(Clone, Copy)]
pub enum Meaning<'t> {
    Value,
    /// A type, with the arguments that a generic declaration receives.
    Type(&'t [Type]),
}

/// Top-level declarations of the files that are not modules, and of `declare global` blocks.
#[derive(Default)]
pub struct Globals<'a> {
    names: FxHashMap<&'a str, Vec<(usize, &'a Statement<'a>)>>,
}

impl<'a> Globals<'a> {
    /// Add what a loaded file declares for every file.
    pub fn add(&mut self, file: usize, program: &'a Program<'a>) {
        let is_module = is_module(program);
        let mut add = |statement: &'a Statement<'a>| {
            for name in declared_names(statement) {
                self.names.entry(name).or_default().push((file, statement));
            }
        };
        for statement in &program.body {
            match declaration_of(statement) {
                Some(Declaration::TSGlobalDeclaration(global)) => global.body.body.iter().for_each(&mut add),
                _ if !is_module => add(statement),
                _ => {}
            }
        }
    }
}

/// Whether a program has imports or exports.
fn is_module(program: &Program) -> bool {
    program.body.iter().any(|statement| match statement {
        Statement::TSImportEqualsDeclaration(import) => matches!(import.module_reference, TSModuleReference::ExternalModuleReference(_)),
        other => other.is_module_declaration(),
    })
}

/// Positions of the top-level statements that declare each name.
pub fn index<'a>(program: &'a Program<'a>) -> FxHashMap<&'a str, Vec<usize>> {
    let mut names: FxHashMap<&str, Vec<usize>> = FxHashMap::default();
    for (position, statement) in program.body.iter().enumerate() {
        for name in declared_names(statement) {
            names.entry(name).or_default().push(position);
        }
    }
    names
}

fn declared_names<'a>(statement: &'a Statement<'a>) -> Vec<&'a str> {
    let id = |id: &'a Option<BindingIdentifier<'a>>| id.iter().map(|id| id.name.as_str()).collect();
    match statement {
        Statement::ImportDeclaration(import) => import.specifiers.iter().flatten().map(|specifier| specifier.local().name.as_str()).collect(),
        Statement::ExportDefaultDeclaration(export) => match &export.declaration {
            ExportDefaultDeclarationKind::FunctionDeclaration(function) => id(&function.id),
            ExportDefaultDeclarationKind::ClassDeclaration(class) => id(&class.id),
            ExportDefaultDeclarationKind::TSInterfaceDeclaration(interface) => vec![interface.id.name.as_str()],
            _ => Vec::new(),
        },
        other => match declaration_of(other) {
            Some(Declaration::VariableDeclaration(variable)) => {
                let bound = variable.declarations.iter().flat_map(|declarator| declarator.id.get_binding_identifiers());
                bound.map(|id| id.name.as_str()).collect()
            }
            Some(Declaration::FunctionDeclaration(function)) => id(&function.id),
            Some(Declaration::ClassDeclaration(class)) => id(&class.id),
            Some(Declaration::TSEnumDeclaration(item)) => vec![item.id.name.as_str()],
            Some(Declaration::TSInterfaceDeclaration(interface)) => vec![interface.id.name.as_str()],
            Some(Declaration::TSTypeAliasDeclaration(alias)) => vec![alias.id.name.as_str()],
            Some(Declaration::TSImportEqualsDeclaration(import)) => vec![import.id.name.as_str()],
            Some(Declaration::TSModuleDeclaration(module)) => match &module.id {
                TSModuleDeclarationName::Identifier(id) => vec![id.name.as_str()],
                TSModuleDeclarationName::StringLiteral(_) => Vec::new(),
            },
            _ => Vec::new(),
        },
    }
}

/// The declaration inside an export statement, or the statement itself.
fn declaration_of<'s, 'a>(statement: &'s Statement<'a>) -> Option<&'s Declaration<'a>> {
    match statement {
        Statement::ExportNamedDeclaration(export) => export.declaration.as_ref(),
        other => other.as_declaration(),
    }
}

/// Candidate paths of a relative import, in resolution order.
fn import_candidates(from: &str, specifier: &str) -> Vec<String> {
    if !specifier.starts_with('.') && !specifier.starts_with('/') {
        return Vec::new();
    }
    let base = js::resolve_from(js::dirname(from), specifier);
    let with = |stem: &str, extensions: &[&str]| extensions.iter().map(|extension| format!("{stem}{extension}")).collect::<Vec<_>>();
    let mut candidates = with(&base, &[".ts", ".tsx", ".d.ts"]);
    let replaced: [(&str, &[&str]); 4] =
        [(".js", &[".ts", ".tsx", ".d.ts"]), (".jsx", &[".tsx", ".d.ts"]), (".mjs", &[".mts", ".d.mts"]), (".cjs", &[".cts", ".d.cts"])];
    for (written, extensions) in replaced {
        if let Some(stem) = base.strip_suffix(written) {
            candidates.extend(with(stem, extensions));
        }
    }
    if [".ts", ".tsx", ".mts", ".cts"].iter().any(|extension| base.ends_with(extension)) {
        candidates.push(base.clone());
    }
    candidates.extend(with(&base, &["/index.ts", "/index.tsx", "/index.d.ts"]));
    candidates
}

/// Name of a property that is known without evaluating code.
pub fn key_name<'a>(key: &PropertyKey<'a>, computed: bool) -> Option<std::borrow::Cow<'a, str>> {
    match key {
        PropertyKey::PrivateIdentifier(private) => Some(format!("#{}", private.name).into()),
        _ if computed && !matches!(key, PropertyKey::StringLiteral(_) | PropertyKey::NumericLiteral(_)) => None,
        _ => key.static_name(),
    }
}

impl<'a> Project<'a> {
    /// Type of a name in scope; an unknown name is `any`.
    pub(super) fn lookup(&self, from: NodeRef, name: &str, meaning: Meaning) -> Type {
        self.find(from, name, meaning).unwrap_or(Type::Any)
    }

    /// Search the scopes around a node, then the global declarations.
    pub(super) fn find(&self, from: NodeRef, name: &str, meaning: Meaning) -> Option<Type> {
        let file = &self.files[from.scope.file];
        if !script::is_script(&file.path) {
            let mut current = from.index;
            while current != 0 {
                let previous = current;
                current = file.tree.entries[current as usize].parent;
                if let Some(found) = self.find_in_scope(from.sibling(current), previous, name, meaning) {
                    return Some(found);
                }
            }
        }
        self.global(name, meaning)
    }

    /// Type of a name that some file declares for every file.
    pub(super) fn global(&self, name: &str, meaning: Meaning) -> Option<Type> {
        let mut found = self.globals.names.get(name)?.iter();
        found.find_map(|(file, statement)| self.declared(Scope::of_file(*file), std::slice::from_ref(*statement), name, meaning))
    }

    fn find_in_scope(&self, node: NodeRef, child: u32, name: &str, meaning: Meaning) -> Option<Type> {
        let scope = node.scope;
        let is_value = matches!(meaning, Meaning::Value);
        let type_parameter = |parameters: &'a Option<Box<'a, TSTypeParameterDeclaration<'a>>>| {
            let parameter = parameters.as_ref()?.params.iter().find(|parameter| !is_value && parameter.name.name == name)?;
            let bound = self.argument_of(scope, scope.at(&parameter.node_id).key());
            Some(bound.unwrap_or_else(|| parameter.constraint.as_ref().map_or(Type::Solid, |constraint| self.type_of_node(scope, constraint))))
        };
        let loop_variable = |variable: &'a VariableDeclaration<'a>| self.variable(scope, variable, name);
        match self.kind(node) {
            AstKind::Program(program) => {
                let positions = self.files[scope.file].names.get(name)?;
                positions.iter().find_map(|position| self.declared(scope, &program.body[*position..=*position], name, meaning))
            }
            AstKind::FunctionBody(body) => {
                let own = self.declared(scope, &body.statements, name, meaning);
                own.or_else(|| if is_value { self.hoisted(node, name) } else { None })
            }
            AstKind::BlockStatement(block) => self.declared(scope, &block.body, name, meaning),
            AstKind::TSModuleBlock(block) => self.declared(scope, &block.body, name, meaning),
            AstKind::StaticBlock(block) => self.declared(scope, &block.body, name, meaning),
            AstKind::SwitchStatement(switch) => switch.cases.iter().find_map(|case| self.declared(scope, &case.consequent, name, meaning)),
            AstKind::Function(function) => type_parameter(&function.type_parameters)
                .or_else(|| if is_value { self.parameter(node, &function.params, name) } else { None })
                .or_else(|| {
                    let is_own = is_value && function.is_expression() && function.id.as_ref().is_some_and(|id| id.name == name);
                    is_own.then_some(Type::Node(node))
                }),
            AstKind::ArrowFunctionExpression(arrow) => {
                type_parameter(&arrow.type_parameters).or_else(|| if is_value { self.parameter(node, &arrow.params, name) } else { None })
            }
            AstKind::TSFunctionType(function) => type_parameter(&function.type_parameters),
            AstKind::TSMethodSignature(method) => type_parameter(&method.type_parameters),
            AstKind::TSCallSignatureDeclaration(call) => type_parameter(&call.type_parameters),
            AstKind::TSInterfaceDeclaration(interface) => type_parameter(&interface.type_parameters),
            AstKind::TSTypeAliasDeclaration(alias) => type_parameter(&alias.type_parameters),
            AstKind::Class(class) => type_parameter(&class.type_parameters).or_else(|| {
                let is_own = class.id.as_ref().is_some_and(|id| id.name == name);
                is_own.then(|| self.class_type(scope, class, meaning))
            }),
            AstKind::ForStatement(body) if is_value => match &body.init {
                Some(ForStatementInit::VariableDeclaration(variable)) => loop_variable(variable),
                _ => None,
            },
            AstKind::ForOfStatement(ForOfStatement { left: ForStatementLeft::VariableDeclaration(variable), .. })
            | AstKind::ForInStatement(ForInStatement { left: ForStatementLeft::VariableDeclaration(variable), .. })
                if is_value && child != tree::index_of(&variable.node_id) =>
            {
                loop_variable(variable)
            }
            AstKind::CatchClause(clause) if is_value => {
                clause.param.as_ref().and_then(|param| self.bound(scope, &param.pattern, &|| Type::Any, name))
            }
            _ => None,
        }
    }

    /// Type of a `var` that a nested block of a function body declares.
    fn hoisted(&self, body: NodeRef, name: &str) -> Option<Type> {
        let entries = &self.files[body.scope.file].tree.entries;
        let mut index = body.index + 1;
        while index < entries[body.index as usize].end {
            match entries[index as usize].kind {
                AstKind::Function(_) | AstKind::ArrowFunctionExpression(_) | AstKind::Class(_) => {
                    index = entries[index as usize].end;
                    continue;
                }
                AstKind::VariableDeclaration(variable) if variable.kind.is_var() => {
                    if let Some(found) = self.variable(body.scope, variable, name) {
                        return Some(found);
                    }
                }
                _ => {}
            }
            index += 1;
        }
        None
    }

    fn parameter(&self, function: NodeRef, params: &'a FormalParameters<'a>, name: &str) -> Option<Type> {
        let scope = function.scope;
        let found = params.items.iter().enumerate().find_map(|(index, param)| {
            let declared = || match (&param.type_annotation, &param.initializer) {
                (None, Some(initializer)) => self.expression(scope, initializer),
                (annotation, initializer) => {
                    let base = match annotation {
                        Some(annotation) => self.type_of_node(scope, &annotation.type_annotation),
                        None => self.contextual_parameter(function, index),
                    };
                    if initializer.is_some() { base.filter(|part| *part != Type::Undefined) } else { base.or_undefined(param.optional) }
                }
            };
            self.bound(scope, &param.pattern, &declared, name)
        });
        found.or_else(|| self.bound(scope, &params.rest.as_ref()?.rest.argument, &|| Type::Any, name))
    }

    fn contextual_parameter(&self, function: NodeRef, index: usize) -> Type {
        let parameter = self.contextual_signature(function).and_then(|signature| {
            let annotation = self.signature(signature)?.params.items.get(index)?.type_annotation.as_ref()?;
            Some(self.type_of_node(signature.scope, &annotation.type_annotation))
        });
        parameter.unwrap_or(Type::Any)
    }

    /// Type that a binding pattern gives a name, or `None` when it does not bind it.
    pub(super) fn bound(&self, scope: Scope, pattern: &'a BindingPattern<'a>, whole: &dyn Fn() -> Type, name: &str) -> Option<Type> {
        match pattern {
            BindingPattern::BindingIdentifier(identifier) => (identifier.name == name).then(|| self.guarded(scope.at(&identifier.node_id), whole)),
            BindingPattern::AssignmentPattern(assignment) => {
                let with_default = || {
                    union(vec![whole().filter(|part| *part != Type::Undefined), self.expression(scope, &assignment.right)], true)
                };
                self.bound(scope, &assignment.left, &with_default, name)
            }
            BindingPattern::ObjectPattern(object) => {
                let found = object.properties.iter().find_map(|property| {
                    let member = || key_name(&property.key, property.computed).map_or(Type::Any, |key| self.member(whole(), &key));
                    self.bound(scope, &property.value, &member, name)
                });
                found.or_else(|| self.bound(scope, &object.rest.as_ref()?.argument, whole, name))
            }
            BindingPattern::ArrayPattern(array) => {
                let found = array.elements.iter().enumerate().find_map(|(index, element)| {
                    self.bound(scope, element.as_ref()?, &|| self.member(whole(), &index.to_string()), name)
                });
                found.or_else(|| self.bound(scope, &array.rest.as_ref()?.argument, &|| Type::Any, name))
            }
        }
    }

    fn variable(&self, scope: Scope, variable: &'a VariableDeclaration<'a>, name: &str) -> Option<Type> {
        variable.declarations.iter().find_map(|declarator| {
            let declared = || match (&declarator.type_annotation, &declarator.init) {
                (Some(annotation), _) => self.type_of_node(scope, &annotation.type_annotation),
                (None, Some(init)) => self.expression(scope, init),
                (None, None) => Type::Any,
            };
            self.bound(scope, &declarator.id, &declared, name)
        })
    }

    /// Type of a name that a statement list declares.
    fn declared(&self, scope: Scope, statements: &'a [Statement<'a>], name: &str, meaning: Meaning) -> Option<Type> {
        statements.iter().find_map(|statement| match statement {
            Statement::ImportDeclaration(import) => self.imported(scope, import, name, meaning),
            Statement::ExportDefaultDeclaration(export) => {
                declared_names(statement).contains(&name).then(|| self.default_export(scope, export, meaning)).flatten()
            }
            other => self.declaration(scope, declaration_of(other)?, name, meaning),
        })
    }

    fn class_type(&self, scope: Scope, class: &'a Class<'a>, meaning: Meaning) -> Type {
        match meaning {
            Meaning::Value => Type::Node(scope.at(&class.node_id)),
            Meaning::Type(arguments) => Type::Instance(self.with_arguments(scope, &class.type_parameters, arguments).at(&class.node_id)),
        }
    }

    fn interface_type(&self, scope: Scope, interface: &'a TSInterfaceDeclaration<'a>, arguments: &[Type]) -> Type {
        Type::Node(self.with_arguments(scope, &interface.type_parameters, arguments).at(&interface.node_id))
    }

    fn declaration(&self, scope: Scope, declaration: &'a Declaration<'a>, name: &str, meaning: Meaning) -> Option<Type> {
        let at = |id: &Cell<NodeId>| Type::Node(scope.at(id));
        match (declaration, meaning) {
            (Declaration::VariableDeclaration(variable), Meaning::Value) => self.variable(scope, variable, name),
            (Declaration::FunctionDeclaration(function), Meaning::Value) => (function.id.as_ref()?.name == name).then(|| at(&function.node_id)),
            (Declaration::ClassDeclaration(class), _) => (class.id.as_ref()?.name == name).then(|| self.class_type(scope, class, meaning)),
            (Declaration::TSEnumDeclaration(item), Meaning::Value) => (item.id.name == name).then_some(Type::Solid),
            (Declaration::TSEnumDeclaration(item), Meaning::Type(_)) => (item.id.name == name).then_some(Type::Scalar),
            (Declaration::TSModuleDeclaration(module), Meaning::Value) => match &module.id {
                TSModuleDeclarationName::Identifier(id) if id.name == name => Some(at(&module.node_id)),
                _ => None,
            },
            (Declaration::TSInterfaceDeclaration(interface), Meaning::Type(arguments)) => {
                (interface.id.name == name).then(|| self.interface_type(scope, interface, arguments))
            }
            (Declaration::TSTypeAliasDeclaration(alias), Meaning::Type(arguments)) => (alias.id.name == name).then(|| {
                let inside = self.with_arguments(scope, &alias.type_parameters, arguments);
                self.guarded(inside.at(&alias.node_id), || self.type_of_node(inside, &alias.type_annotation))
            }),
            (Declaration::TSImportEqualsDeclaration(import), _) => (import.id.name == name).then_some(Type::Any),
            _ => None,
        }
    }

    /// Program node of a loaded module.
    fn module(&self, from: usize, specifier: &str) -> Option<NodeRef> {
        let candidates = import_candidates(&self.files[from].path, specifier);
        let file = candidates.iter().find_map(|path| *self.by_path.get(path)?)?;
        Some(NodeRef { scope: Scope::of_file(file), index: 0 })
    }

    fn imported(&self, scope: Scope, import: &'a ImportDeclaration<'a>, name: &str, meaning: Meaning) -> Option<Type> {
        let specifier = import.specifiers.iter().flatten().find(|specifier| specifier.local().name == name)?;
        let Some(module) = self.module(scope.file, &import.source.value) else { return Some(Type::Any) };
        let found = match specifier {
            ImportDeclarationSpecifier::ImportSpecifier(item) => self.exported(module, &item.imported.name(), meaning),
            ImportDeclarationSpecifier::ImportDefaultSpecifier(_) => self.exported(module, "default", meaning),
            ImportDeclarationSpecifier::ImportNamespaceSpecifier(_) => Some(Type::Node(module)),
        };
        Some(found.unwrap_or(Type::Any))
    }

    fn default_export(&self, scope: Scope, export: &'a ExportDefaultDeclaration<'a>, meaning: Meaning) -> Option<Type> {
        match (&export.declaration, meaning) {
            (ExportDefaultDeclarationKind::FunctionDeclaration(function), Meaning::Value) => Some(Type::Node(scope.at(&function.node_id))),
            (ExportDefaultDeclarationKind::ClassDeclaration(class), _) => Some(self.class_type(scope, class, meaning)),
            (ExportDefaultDeclarationKind::TSInterfaceDeclaration(interface), Meaning::Type(arguments)) => {
                Some(self.interface_type(scope, interface, arguments))
            }
            (ExportDefaultDeclarationKind::Identifier(name), _) => self.find(scope.at(&name.node_id), &name.name, meaning),
            (declaration, Meaning::Value) => declaration.as_expression().map(|expression| self.expression(scope, expression)),
            _ => None,
        }
    }

    /// Type of an exported name of a module or namespace.
    pub(super) fn exported(&self, container: NodeRef, name: &str, meaning: Meaning) -> Option<Type> {
        let scope = container.scope;
        let statements: &'a [Statement<'a>] = match self.kind(container) {
            AstKind::Program(program) => &program.body,
            AstKind::TSModuleDeclaration(TSModuleDeclaration { body: Some(TSModuleDeclarationBody::TSModuleBlock(block)), .. }) => &block.body,
            _ => return None,
        };
        let exports_all = is_declaration_file(&self.files[scope.file].path);
        let own = statements.iter().find_map(|statement| match statement {
            Statement::ExportNamedDeclaration(export) => {
                if let Some(declaration) = &export.declaration {
                    return self.declaration(scope, declaration, name, meaning);
                }
                let specifier = export.specifiers.iter().find(|specifier| specifier.exported.name() == name)?;
                let local = specifier.local.name();
                match &export.source {
                    Some(source) => self.once(container, name, || self.exported(self.module(scope.file, &source.value)?, &local, meaning)),
                    None => self.declared(scope, statements, &local, meaning),
                }
            }
            Statement::ExportDefaultDeclaration(export) if name == "default" => self.default_export(scope, export, meaning),
            other if exports_all => self.declaration(scope, other.as_declaration()?, name, meaning),
            _ => None,
        });
        if own.is_some() || name == "default" {
            return own;
        }
        self.once(container, name, || {
            statements.iter().find_map(|statement| {
                let Statement::ExportAllDeclaration(export) = statement else { return None };
                let module = self.module(scope.file, &export.source.value);
                match &export.exported {
                    Some(alias) => (alias.name() == name).then(|| module.map_or(Type::Any, Type::Node)),
                    None => self.exported(module?, name, meaning),
                }
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::import_candidates;

    #[test]
    fn resolves_only_relative_specifiers() {
        assert!(import_candidates("/p/a.ts", "react").is_empty());
        assert_eq!(import_candidates("/p/a.ts", "./b")[..3], ["/p/b.ts", "/p/b.tsx", "/p/b.d.ts"]);
        assert!(import_candidates("/p/a.ts", "./b.js").contains(&"/p/b.ts".to_string()));
    }
}
