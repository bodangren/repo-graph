//! Static evaluation of the `env` object that a `next.config` file exports.
//!
//! The rules are a whitelist: a form that cannot be proven gives no keys.

use crate::text::SourceText;
use crate::tree::{Tree, index_of};
use crate::tsparse::{self, Script};
use oxc_allocator::Allocator;
use oxc_ast::AstKind;
use oxc_ast::ast::*;
use oxc_span::GetSpan;
use rustc_hash::{FxHashMap, FxHashSet};

/// An env key and its source line.
type Key = (String, u32);

#[derive(Clone)]
enum EnvState {
    Ambiguous,
    Opaque,
    Keys(Vec<Key>),
}

#[derive(Default)]
struct Info {
    keys: Vec<Key>,
    env: Option<EnvState>,
}

/// Index into the evaluator's object table, or `None` for an unknown value.
type Object = Option<usize>;

struct Evaluator<'s, 'a> {
    source: &'s SourceText<'a>,
    infos: Vec<Info>,
    literals: FxHashMap<u32, usize>,
    bindings: FxHashMap<&'a str, Object>,
    object_names: FxHashSet<&'a str>,
    local_functions: FxHashSet<&'a str>,
    handled: FxHashSet<u32>,
    wrappers: FxHashSet<u32>,
    module_exports: Option<Object>,
    final_export: Option<Object>,
}

/// Read the env keys of a config file and its line count.
pub fn env_keys(text: &str, path: &str) -> Option<(Vec<Key>, u32)> {
    let is_typescript = path.ends_with(".ts") || path.ends_with(".mts") || path.ends_with(".cts");
    let allocator = Allocator::default();
    let parsed = tsparse::parse(&allocator, text, if is_typescript { Script::TS } else { Script::JS });
    if parsed.has_errors {
        return None;
    }
    let tree = Tree::new(&parsed.program);
    if !is_typescript && tree.entries.iter().any(|entry| is_type_syntax(entry.kind)) {
        return None;
    }
    let source = SourceText::new(text);
    let keys = evaluate(&parsed.program, &tree, &source)?;
    Some((keys, source.line(text.len() as u32)))
}

fn is_type_syntax(kind: AstKind) -> bool {
    match kind {
        AstKind::ImportDeclaration(import) => import.import_kind.is_type(),
        AstKind::ExportNamedDeclaration(export) => export.export_kind.is_type(),
        AstKind::ExportAllDeclaration(export) => export.export_kind.is_type(),
        AstKind::ImportSpecifier(specifier) => specifier.import_kind.is_type(),
        AstKind::ExportSpecifier(specifier) => specifier.export_kind.is_type(),
        AstKind::Class(class) => class.declare || class.r#abstract,
        AstKind::Function(function) => function.declare,
        AstKind::VariableDeclaration(declaration) => declaration.declare,
        AstKind::VariableDeclarator(declarator) => declarator.definite,
        AstKind::FormalParameter(parameter) => parameter.optional || parameter.readonly || parameter.r#override || parameter.accessibility.is_some(),
        AstKind::MethodDefinition(method) => method.accessibility.is_some() || method.r#override || method.r#type == MethodDefinitionType::TSAbstractMethodDefinition,
        AstKind::PropertyDefinition(property) => {
            property.accessibility.is_some() || property.readonly || property.r#override || property.declare || property.definite
        }
        other => is_type_kind(other),
    }
}

fn is_type_kind(kind: AstKind) -> bool {
    matches!(
        kind,
        AstKind::TSAsExpression(_)
            | AstKind::TSSatisfiesExpression(_)
            | AstKind::TSNonNullExpression(_)
            | AstKind::TSTypeAssertion(_)
            | AstKind::TSTypeAliasDeclaration(_)
            | AstKind::TSInterfaceDeclaration(_)
            | AstKind::TSEnumDeclaration(_)
            | AstKind::TSModuleDeclaration(_)
            | AstKind::TSGlobalDeclaration(_)
            | AstKind::TSImportEqualsDeclaration(_)
            | AstKind::TSImportType(_)
            | AstKind::TSNamespaceExportDeclaration(_)
            | AstKind::TSExportAssignment(_)
            | AstKind::TSClassImplements(_)
            | AstKind::TSTypeAnnotation(_)
            | AstKind::TSTypeParameterDeclaration(_)
            | AstKind::TSTypeParameterInstantiation(_)
            | AstKind::TSThisParameter(_)
    )
}

fn unwrap<'e, 'a>(expression: &'e Expression<'a>) -> &'e Expression<'a> {
    let mut current = expression;
    loop {
        current = match current {
            Expression::ParenthesizedExpression(inner) => &inner.expression,
            Expression::TSAsExpression(inner) => &inner.expression,
            Expression::TSSatisfiesExpression(inner) => &inner.expression,
            Expression::TSNonNullExpression(inner) => &inner.expression,
            Expression::TSTypeAssertion(inner) => &inner.expression,
            _ => return current,
        };
    }
}

fn is_wrapper_kind(kind: AstKind) -> bool {
    matches!(
        kind,
        AstKind::ParenthesizedExpression(_)
            | AstKind::TSAsExpression(_)
            | AstKind::TSSatisfiesExpression(_)
            | AstKind::TSNonNullExpression(_)
            | AstKind::TSTypeAssertion(_)
    )
}

fn literal_text(expression: &Expression) -> Option<String> {
    match expression {
        Expression::StringLiteral(literal) => Some(literal.value.to_string()),
        Expression::NumericLiteral(literal) => Some(crate::js::number_to_string(literal.value)),
        Expression::TemplateLiteral(template) if template.expressions.is_empty() => {
            template.quasis.first().and_then(|quasi| quasi.value.cooked.as_ref()).map(ToString::to_string)
        }
        _ => None,
    }
}

/// Static property name; `Err` marks a computed name that is not a literal.
fn property_name(property: &ObjectProperty) -> Result<Option<String>, ()> {
    if property.computed {
        let inner = property.key.as_expression().map(unwrap).and_then(literal_text);
        return inner.map(Some).ok_or(());
    }
    Ok(match &property.key {
        PropertyKey::StaticIdentifier(identifier) => Some(identifier.name.to_string()),
        key => key.as_expression().and_then(literal_text),
    })
}

fn key_is(expression: &Expression, name: &str) -> bool {
    matches!(expression, Expression::StringLiteral(literal) if literal.value == name)
        || crate::tree::plain_template_value(expression) == Some(name)
}

fn is_module_exports(expression: &Expression) -> bool {
    match expression {
        Expression::StaticMemberExpression(member) => member.property.name == "exports" && member.object.is_specific_id("module"),
        Expression::ComputedMemberExpression(member) => member.object.is_specific_id("module") && key_is(&member.expression, "exports"),
        _ => false,
    }
}

fn is_module_exports_kind(kind: AstKind) -> bool {
    match kind {
        AstKind::StaticMemberExpression(member) => member.property.name == "exports" && member.object.is_specific_id("module"),
        AstKind::ComputedMemberExpression(member) => member.object.is_specific_id("module") && key_is(&member.expression, "exports"),
        _ => false,
    }
}

fn pattern_names<'a>(pattern: &BindingPattern<'a>) -> Vec<&'a str> {
    pattern.get_binding_identifiers().into_iter().map(|identifier| identifier.name.as_str()).collect()
}

fn evaluate<'a>(program: &Program<'a>, tree: &Tree<'a>, source: &SourceText<'a>) -> Option<Vec<Key>> {
    let mut state = Evaluator {
        source,
        infos: Vec::new(),
        literals: FxHashMap::default(),
        bindings: FxHashMap::default(),
        object_names: FxHashSet::default(),
        local_functions: FxHashSet::default(),
        handled: FxHashSet::default(),
        wrappers: FxHashSet::default(),
        module_exports: None,
        final_export: None,
    };
    if state.declares_module(program) {
        return None;
    }
    for statement in &program.body {
        match statement {
            Statement::VariableDeclaration(declaration) => state.bind_declarations(declaration),
            Statement::ExportNamedDeclaration(export) => {
                if let Some(Declaration::VariableDeclaration(declaration)) = &export.declaration {
                    state.bind_declarations(declaration);
                }
            }
            Statement::ExportDefaultDeclaration(export) => {
                if let Some(expression) = export.declaration.as_expression() {
                    let value = state.resolve(expression, true);
                    state.final_export = Some(value);
                }
            }
            Statement::TSExportAssignment(export) => {
                let value = state.resolve(&export.expression, true);
                state.final_export = Some(value);
            }
            Statement::ExpressionStatement(statement) => state.assign(&statement.expression),
            _ => {}
        }
    }
    if !references_are_safe(&state, tree) {
        return None;
    }
    match state.final_export.flatten().map(|object| &state.infos[object].env) {
        Some(Some(EnvState::Keys(keys))) => Some(keys.clone()),
        _ => None,
    }
}

impl<'a> Evaluator<'_, 'a> {
    /// Record local functions; true when the file declares `module` or `exports`.
    fn declares_module(&mut self, program: &Program<'a>) -> bool {
        let mut declared: Vec<&'a str> = Vec::new();
        for statement in &program.body {
            let declaration = match statement {
                Statement::ExportNamedDeclaration(export) => export.declaration.as_ref(),
                other => other.as_declaration(),
            };
            let named = match declaration {
                Some(Declaration::FunctionDeclaration(function)) => function.id.as_ref(),
                Some(Declaration::ClassDeclaration(class)) => class.id.as_ref(),
                Some(Declaration::VariableDeclaration(variable)) => {
                    for declarator in &variable.declarations {
                        declared.extend(pattern_names(&declarator.id));
                        if let (BindingPattern::BindingIdentifier(id), Some(init)) = (&declarator.id, &declarator.init)
                            && matches!(
                                unwrap(init),
                                Expression::FunctionExpression(_) | Expression::ArrowFunctionExpression(_) | Expression::ClassExpression(_)
                            )
                        {
                            self.local_functions.insert(id.name.as_str());
                        }
                    }
                    None
                }
                _ => match statement {
                    Statement::ExportDefaultDeclaration(export) => match &export.declaration {
                        ExportDefaultDeclarationKind::FunctionDeclaration(function) => function.id.as_ref(),
                        ExportDefaultDeclarationKind::ClassDeclaration(class) => class.id.as_ref(),
                        _ => None,
                    },
                    Statement::ImportDeclaration(import) => {
                        declared.extend(import.specifiers.iter().flatten().filter_map(|specifier| match specifier {
                            ImportDeclarationSpecifier::ImportDefaultSpecifier(specifier) => Some(specifier.local.name.as_str()),
                            _ => None,
                        }));
                        None
                    }
                    _ => None,
                },
            };
            if let Some(id) = named {
                self.local_functions.insert(id.name.as_str());
                declared.push(id.name.as_str());
            }
        }
        declared.iter().any(|name| matches!(*name, "module" | "exports"))
    }

    fn new_object(&mut self) -> usize {
        self.infos.push(Info::default());
        self.infos.len() - 1
    }

    fn current_exports(&mut self) -> Object {
        if self.module_exports.is_none() {
            let object = self.new_object();
            self.module_exports = Some(Some(object));
        }
        self.module_exports.flatten()
    }

    fn bind(&mut self, name: &'a str, value: Object) {
        self.bindings.insert(name, value);
        if value.is_some() {
            self.object_names.insert(name);
        }
    }

    fn bind_declarations(&mut self, declaration: &VariableDeclaration<'a>) {
        for declarator in &declaration.declarations {
            match (&declarator.id, &declarator.init) {
                (BindingPattern::BindingIdentifier(id), Some(init)) => {
                    let value = self.resolve(init, true);
                    self.bind(id.name.as_str(), value);
                }
                (BindingPattern::BindingIdentifier(id), None) => {
                    if !(declaration.kind.is_var() && self.bindings.contains_key(id.name.as_str())) {
                        self.bindings.insert(id.name.as_str(), None);
                    }
                }
                (pattern, _) => {
                    for name in pattern_names(pattern) {
                        self.bindings.insert(name, None);
                    }
                }
            }
        }
    }

    fn is_transparent(&self, call: &CallExpression<'a>) -> bool {
        let mut callee = unwrap(&call.callee);
        while let Expression::CallExpression(inner) = callee {
            callee = unwrap(&inner.callee);
        }
        matches!(callee, Expression::Identifier(identifier) if !self.local_functions.contains(identifier.name.as_str()))
    }

    fn resolve(&mut self, expression: &Expression<'a>, allow_calls: bool) -> Object {
        let mut current = unwrap(expression);
        while allow_calls && let Expression::CallExpression(call) = current {
            let first = call.arguments.first().and_then(Argument::as_expression)?;
            if !self.is_transparent(call) {
                return None;
            }
            self.wrappers.insert(index_of(&call.node_id));
            current = unwrap(first);
        }
        match current {
            Expression::ObjectExpression(object) => Some(self.info_of(object)),
            Expression::Identifier(identifier) => self.bindings.get(identifier.name.as_str()).copied().flatten(),
            other if is_module_exports(other) => self.current_exports(),
            _ => None,
        }
    }

    fn env_state(&mut self, expression: &Expression<'a>) -> EnvState {
        match unwrap(expression) {
            Expression::ObjectExpression(object) => {
                let object = self.info_of(object);
                EnvState::Keys(self.infos[object].keys.clone())
            }
            Expression::Identifier(identifier) => self.bound_env(identifier.name.as_str()),
            _ => EnvState::Opaque,
        }
    }

    fn bound_env(&self, name: &str) -> EnvState {
        match self.bindings.get(name).copied().flatten() {
            Some(object) => EnvState::Keys(self.infos[object].keys.clone()),
            None => EnvState::Opaque,
        }
    }

    fn info_of(&mut self, literal: &ObjectExpression<'a>) -> usize {
        let index = index_of(&literal.node_id);
        if let Some(object) = self.literals.get(&index) {
            return *object;
        }
        let object = self.new_object();
        self.literals.insert(index, object);
        let mut keys: Vec<Key> = Vec::new();
        let add = |keys: &mut Vec<Key>, key: Key| {
            keys.retain(|existing| existing.0 != key.0);
            keys.push(key);
        };
        for property in &literal.properties {
            let property = match property {
                ObjectPropertyKind::SpreadProperty(spread) => {
                    match self.resolve(&spread.argument, false) {
                        None => self.infos[object].env = Some(EnvState::Ambiguous),
                        Some(source) => {
                            for key in self.infos[source].keys.clone() {
                                add(&mut keys, key);
                            }
                            if let Some(env) = self.infos[source].env.clone() {
                                self.infos[object].env = Some(env);
                            }
                        }
                    }
                    continue;
                }
                ObjectPropertyKind::ObjectProperty(property) => property,
            };
            let name = match property_name(property) {
                Ok(Some(name)) => name,
                Ok(None) => continue,
                Err(()) => {
                    self.infos[object].env = Some(EnvState::Ambiguous);
                    continue;
                }
            };
            let is_plain = property.kind == PropertyKind::Init && !property.method;
            if name == "env" {
                let state = if property.shorthand {
                    self.bound_env("env")
                } else if is_plain {
                    self.env_state(&property.value)
                } else {
                    EnvState::Opaque
                };
                self.infos[object].env = Some(state);
            }
            if is_plain && crate::contracts::is_env_name(&name) {
                let start = if property.computed { property.span.start } else { property.key.span().start };
                add(&mut keys, (name, self.source.line(start)));
            }
        }
        self.infos[object].keys = keys;
        object
    }

    /// Apply a definite top-level `=` statement.
    fn assign(&mut self, expression: &Expression<'a>) {
        let Expression::AssignmentExpression(assignment) = unwrap(expression) else { return };
        if !assignment.operator.is_assign() {
            return;
        }
        let index = index_of(&assignment.node_id);
        // A cast target holds an ordinary expression inside.
        let cast = match &assignment.left {
            AssignmentTarget::TSAsExpression(inner) => Some(&inner.expression),
            AssignmentTarget::TSSatisfiesExpression(inner) => Some(&inner.expression),
            AssignmentTarget::TSNonNullExpression(inner) => Some(&inner.expression),
            AssignmentTarget::TSTypeAssertion(inner) => Some(&inner.expression),
            _ => None,
        };
        if let Some(target) = cast.map(unwrap) {
            match target {
                Expression::Identifier(identifier) => self.assign_name(identifier.name.as_str(), assignment, index),
                _ => self.assign_member(target, assignment, index),
            }
            return;
        }
        match &assignment.left {
            AssignmentTarget::AssignmentTargetIdentifier(identifier) => self.assign_name(identifier.name.as_str(), assignment, index),
            AssignmentTarget::StaticMemberExpression(member) => {
                if member.property.name == "exports" && member.object.is_specific_id("module") {
                    self.assign_exports(assignment, index);
                } else if member.property.name == "env" {
                    self.assign_env(&member.object, assignment, index);
                }
            }
            AssignmentTarget::ComputedMemberExpression(member) => {
                if member.object.is_specific_id("module") && key_is(&member.expression, "exports") {
                    self.assign_exports(assignment, index);
                } else if key_is(unwrap(&member.expression), "env") {
                    self.assign_env(&member.object, assignment, index);
                }
            }
            _ => {}
        }
    }

    fn assign_name(&mut self, name: &'a str, assignment: &AssignmentExpression<'a>, index: u32) {
        let value = self.resolve(&assignment.right, true);
        self.bind(name, value);
        self.handled.insert(index);
    }

    fn assign_member(&mut self, target: &Expression<'a>, assignment: &AssignmentExpression<'a>, index: u32) {
        if is_module_exports(target) {
            self.assign_exports(assignment, index);
            return;
        }
        match target {
            Expression::StaticMemberExpression(member) if member.property.name == "env" => self.assign_env(&member.object, assignment, index),
            Expression::ComputedMemberExpression(member) if key_is(unwrap(&member.expression), "env") => {
                self.assign_env(&member.object, assignment, index);
            }
            _ => {}
        }
    }

    fn assign_exports(&mut self, assignment: &AssignmentExpression<'a>, index: u32) {
        let value = self.resolve(&assignment.right, true);
        self.module_exports = Some(value);
        self.final_export = Some(value);
        self.handled.insert(index);
    }

    /// Apply `X.env = value` for a known binding or `module.exports`.
    fn assign_env(&mut self, base: &Expression<'a>, assignment: &AssignmentExpression<'a>, index: u32) {
        let target = match base {
            Expression::Identifier(identifier) => match self.bindings.get(identifier.name.as_str()) {
                Some(value) => *value,
                None => return,
            },
            other if is_module_exports(other) => self.current_exports(),
            _ => return,
        };
        self.handled.insert(index);
        if let Some(object) = target {
            let state = self.env_state(&assignment.right);
            self.infos[object].env = Some(state);
            if self.final_export.is_none() && self.module_exports == Some(target) {
                self.final_export = self.module_exports;
            }
        }
    }
}

#[derive(PartialEq)]
enum Use {
    Flow,
    Target,
    Member,
    Unsafe,
}

/// Check every reference to a tracked object, `module`, and `exports`.
fn references_are_safe<'a>(state: &Evaluator<'_, 'a>, tree: &Tree<'a>) -> bool {
    let mut flowed: FxHashSet<&str> = FxHashSet::from_iter(["module.exports"]);
    let mut members: FxHashSet<&str> = FxHashSet::default();
    for (index, entry) in tree.entries.iter().enumerate() {
        let index = index as u32;
        let root = match entry.kind {
            AstKind::IdentifierReference(identifier) => {
                let name = identifier.name.as_str();
                if !matches!(name, "exports" | "module") && !state.object_names.contains(name) || is_shadowed(tree, index, name) {
                    continue;
                }
                if name == "exports" {
                    return false;
                }
                let parent = tree.parent(index);
                if name == "module" {
                    if !parent.is_some_and(|parent| is_module_exports_kind(tree.kind(parent))) {
                        return false;
                    }
                    continue;
                }
                let is_callee = parent.is_some_and(|parent| matches!(tree.kind(parent), AstKind::CallExpression(call) if call.callee.span() == identifier.span));
                if is_callee {
                    continue;
                }
                name
            }
            kind if is_module_exports_kind(kind) && !is_shadowed(tree, index, "module") => "module.exports",
            _ => continue,
        };
        match classify(state, tree, index) {
            Use::Unsafe => return false,
            Use::Flow => {
                flowed.insert(root);
            }
            Use::Member => {
                members.insert(root);
            }
            Use::Target => {}
        }
    }
    members.is_disjoint(&flowed)
}

fn classify(state: &Evaluator, tree: &Tree, reference: u32) -> Use {
    let mut current = reference;
    while let Some(parent) = tree.parent(current)
        && is_wrapper_kind(tree.kind(parent))
    {
        current = parent;
    }
    let span = tree.kind(current).span();
    let Some(parent) = tree.parent(current) else { return Use::Unsafe };
    let mut start = parent;
    let use_kind = match tree.kind(parent) {
        AstKind::ExportDefaultDeclaration(_) | AstKind::TSExportAssignment(_) => Use::Flow,
        AstKind::SpreadElement(_) if tree.parent(parent).is_some_and(|outer| matches!(tree.kind(outer), AstKind::ObjectExpression(_))) => Use::Flow,
        AstKind::ObjectProperty(property) => {
            let is_value = property.value.span() == span && property.kind == PropertyKind::Init && !property.method;
            if is_value && matches!(property_name(property), Ok(Some(name)) if name == "env") { Use::Flow } else { Use::Unsafe }
        }
        AstKind::VariableDeclarator(declarator) => {
            let is_init = declarator.init.as_ref().is_some_and(|init| init.span() == span);
            if is_init && declarator.id.is_binding_identifier() { Use::Flow } else { Use::Unsafe }
        }
        AstKind::AssignmentExpression(assignment) if assignment.operator.is_assign() && state.handled.contains(&parent) => {
            if assignment.right.span() == span { Use::Flow } else { Use::Target }
        }
        AstKind::CallExpression(call) => {
            let is_first = call.arguments.first().is_some_and(|argument| argument.span() == span);
            if is_first && state.wrappers.contains(&parent) { Use::Flow } else { Use::Unsafe }
        }
        AstKind::StaticMemberExpression(_) | AstKind::ComputedMemberExpression(_) => {
            let is_object = match tree.kind(parent) {
                AstKind::StaticMemberExpression(member) => member.object.span() == span,
                AstKind::ComputedMemberExpression(member) => member.object.span() == span,
                _ => false,
            };
            if !is_object {
                return Use::Unsafe;
            }
            let member = tree.kind(parent).span();
            match tree.parent(parent) {
                Some(outer) if state.handled.contains(&outer) && matches!(tree.kind(outer), AstKind::AssignmentExpression(assignment) if assignment.left.span() == member) => {
                    start = outer;
                    Use::Target
                }
                _ => return Use::Member,
            }
        }
        _ => Use::Unsafe,
    };
    if use_kind == Use::Unsafe {
        return use_kind;
    }
    let mut ancestor = start;
    while ancestor != 0 {
        if !is_pure_ancestor(state, tree, ancestor) {
            return Use::Unsafe;
        }
        ancestor = tree.entries[ancestor as usize].parent;
    }
    use_kind
}

/// Kinds that evaluate once, in order, at the top level.
fn is_pure_ancestor(state: &Evaluator, tree: &Tree, index: u32) -> bool {
    match tree.kind(index) {
        AstKind::VariableDeclaration(_)
        | AstKind::VariableDeclarator(_)
        | AstKind::ExportDefaultDeclaration(_)
        | AstKind::ExportNamedDeclaration(_)
        | AstKind::TSExportAssignment(_)
        | AstKind::ExpressionStatement(_)
        | AstKind::ObjectExpression(_)
        | AstKind::ChainExpression(_) => true,
        AstKind::SpreadElement(_) => tree.parent(index).is_some_and(|parent| matches!(tree.kind(parent), AstKind::ObjectExpression(_))),
        AstKind::ObjectProperty(property) => property.kind == PropertyKind::Init && !property.method,
        AstKind::AssignmentExpression(_) => state.handled.contains(&index),
        AstKind::CallExpression(_) => state.wrappers.contains(&index),
        kind => is_wrapper_kind(kind),
    }
}

fn declares(declaration: &VariableDeclaration, name: &str) -> bool {
    declaration.declarations.iter().any(|declarator| pattern_names(&declarator.id).contains(&name))
}

fn block_declares(statements: &[Statement], name: &str, is_function_body: bool) -> bool {
    statements.iter().any(|statement| match statement {
        Statement::VariableDeclaration(declaration) => (is_function_body || declaration.kind.is_lexical()) && declares(declaration, name),
        Statement::ClassDeclaration(class) => class.id.as_ref().is_some_and(|id| id.name == name),
        Statement::FunctionDeclaration(function) => is_function_body && function.id.as_ref().is_some_and(|id| id.name == name),
        _ => false,
    })
}

fn parameters_declare(params: &FormalParameters, name: &str) -> bool {
    params.items.iter().any(|param| pattern_names(&param.pattern).contains(&name))
        || params.rest.as_ref().is_some_and(|rest| pattern_names(&rest.rest.argument).contains(&name))
}

/// Whether a scope below the top level declares the referenced name.
fn is_shadowed(tree: &Tree, index: u32, name: &str) -> bool {
    let mut current = index;
    while current != 0 {
        current = tree.entries[current as usize].parent;
        let found = match tree.kind(current) {
            AstKind::Function(function) => {
                parameters_declare(&function.params, name)
                    || (function.is_expression() && function.id.as_ref().is_some_and(|id| id.name == name))
            }
            AstKind::ArrowFunctionExpression(arrow) => parameters_declare(&arrow.params, name),
            AstKind::FunctionBody(body) => block_declares(&body.statements, name, true),
            AstKind::BlockStatement(block) => block_declares(&block.body, name, false),
            AstKind::ForStatement(statement) => {
                matches!(&statement.init, Some(ForStatementInit::VariableDeclaration(declaration)) if declaration.kind.is_lexical() && declares(declaration, name))
            }
            AstKind::ForInStatement(statement) => {
                matches!(&statement.left, ForStatementLeft::VariableDeclaration(declaration) if declaration.kind.is_lexical() && declares(declaration, name))
            }
            AstKind::ForOfStatement(statement) => {
                matches!(&statement.left, ForStatementLeft::VariableDeclaration(declaration) if declaration.kind.is_lexical() && declares(declaration, name))
            }
            AstKind::CatchClause(clause) => clause.param.as_ref().is_some_and(|param| pattern_names(&param.pattern).contains(&name)),
            _ => false,
        };
        if found {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::env_keys;

    fn names(text: &str, path: &str) -> Option<Vec<String>> {
        env_keys(text, path).map(|(keys, _)| keys.into_iter().map(|key| key.0).collect())
    }

    #[test]
    fn reads_provable_env_objects() {
        assert_eq!(names("export default { env: { A: '1', 'B': x } }", "/n.mjs").unwrap(), ["A", "B"]);
        assert_eq!(names("const c = { env: { A: 1 } }; module.exports = withX(c);", "/n.js").unwrap(), ["A"]);
        assert_eq!(names("const c = {}; c.env = { K: 1 }; module.exports = c;", "/n.js").unwrap(), ["K"]);
        assert_eq!(names("const base = { X: 1 }; export default { env: { ...base, Y: 2 } } satisfies C;", "/n.ts").unwrap(), ["X", "Y"]);
    }

    #[test]
    fn rejects_unprovable_forms() {
        assert_eq!(names("const c = { env: { A: 1 } }; mutate(c); module.exports = c;", "/n.js"), None);
        assert_eq!(names("function withX(c) { return c } module.exports = withX({ env: { A: 1 } });", "/n.js"), None);
        assert_eq!(names("export default () => ({ env: { A: 1 } })", "/n.mjs"), None);
        assert_eq!(names("const c: X = { env: { A: 1 } }; module.exports = c;", "/n.js"), None);
    }
}
