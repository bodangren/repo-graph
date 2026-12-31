//! Return types of functions, as far as the documentation audit needs them.
//!
//! The TypeScript version asks the compiler whether a function returns `void` or `Promise<void>`. Its
//! project has no standard library and holds only the files that the audit has loaded so far, so most
//! library values have the type `any`. This module infers types with the same rules but tracks only what
//! can change that answer.

mod calls;
mod flow;
mod lattice;
mod members;
mod names;
mod script;
mod syntax;

use crate::js;
use crate::text::SourceText;
use crate::tree::{self, Item, Tree};
use lattice::{Type, union};
use names::Globals;
use oxc_allocator::Allocator;
use oxc_ast::AstKind;
use oxc_ast::ast::*;
use oxc_span::Span;
use oxc_syntax::node::NodeId;
use rustc_hash::FxHashMap;
use std::cell::{Cell, RefCell};

/// A parsed file that stays loaded for the whole audit.
pub struct SourceFile<'a> {
    pub path: String,
    pub source: SourceText<'a>,
    pub items: Vec<Item<'a, 'a>>,
    tree: Tree<'a>,
    /// Indexes of the top-level statements that declare a name.
    names: FxHashMap<&'a str, Vec<usize>>,
}

impl<'a> SourceFile<'a> {
    /// Source text of a span.
    pub fn text(&self, span: Span) -> &'a str {
        self.source.slice(span.start, span.end)
    }
}

/// Every file that the audit has loaded; imports between them resolve.
pub struct Project<'a> {
    allocator: &'a Allocator,
    files: Vec<SourceFile<'a>>,
    by_path: FxHashMap<String, Option<usize>>,
    globals: Globals<'a>,
    state: RefCell<State>,
}

/// What the inference has found since the last file was loaded; a new file can change any of it.
#[derive(Default)]
struct State {
    /// Declarations whose type is being computed, and whether they turned out to depend on themselves.
    active: Vec<(Key, bool)>,
    known: FxHashMap<Key, Type>,
    /// Arguments of the type parameters in scope, by `Scope::arguments`.
    arguments: Vec<Vec<(Key, Type)>>,
    /// Inherited or forwarded members that are being looked up.
    lookups: Vec<(Key, String)>,
}

/// File and tree index of a syntax node.
type Key = (usize, u32);

/// Where syntax is read: its file, and the arguments that the type parameters around it have.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Scope {
    file: usize,
    /// Position in `State::arguments` plus one; zero without arguments.
    arguments: usize,
}

impl Scope {
    fn of_file(file: usize) -> Self {
        Self { file, arguments: 0 }
    }

    fn at(self, id: &Cell<NodeId>) -> NodeRef {
        NodeRef { scope: self, index: tree::index_of(id) }
    }
}

/// A syntax node of a loaded file.
#[derive(Clone, Copy, PartialEq, Debug)]
struct NodeRef {
    scope: Scope,
    index: u32,
}

impl NodeRef {
    fn key(self) -> Key {
        (self.scope.file, self.index)
    }

    fn sibling(self, index: u32) -> Self {
        Self { index, ..self }
    }
}

/// How many declarations a type may lead through before it counts as unresolved.
const MAX_DEPTH: usize = 60;

impl<'a> Project<'a> {
    /// Start without any file.
    pub fn new(allocator: &'a Allocator) -> Self {
        Self { allocator, files: Vec::new(), by_path: FxHashMap::default(), globals: Globals::default(), state: RefCell::default() }
    }

    /// Load a file once; `None` when it cannot be read.
    pub fn load(&mut self, path: &str) -> Option<usize> {
        let absolute = js::resolve_from("/", path);
        if let Some(known) = self.by_path.get(&absolute) {
            return *known;
        }
        let loaded = crate::files::read(path).ok().map(|bytes| {
            let content = String::from_utf8_lossy(&bytes);
            let content: &'a str = self.allocator.alloc_str(content.strip_prefix('\u{feff}').unwrap_or(&content));
            let (parsed, tree) = tree::parse_tree(self.allocator, path, content);
            let program = parsed.program;
            let index = self.files.len();
            if !script::is_script(&absolute) {
                self.globals.add(index, program);
            }
            self.files.push(SourceFile {
                path: absolute.clone(),
                source: SourceText::new(content),
                items: tree::recovered_top_level(&parsed),
                tree,
                names: names::index(program),
            });
            *self.state.get_mut() = State::default();
            index
        });
        self.by_path.insert(absolute, loaded);
        loaded
    }

    /// A loaded file.
    pub fn file(&self, index: usize) -> &SourceFile<'a> {
        &self.files[index]
    }

    /// Whether the compiler prints the return type of a function as `void` or `Promise<void>`.
    pub fn returns_nothing(&self, file: usize, function: &Cell<NodeId>) -> bool {
        let node = Scope::of_file(file).at(function);
        if script::is_script(&self.files[file].path)
            && let Some(declared) = self.documented_return(node)
        {
            return matches!(declared.as_str(), "void" | "Promise<void>");
        }
        matches!(self.return_type(node), Type::Void | Type::PromiseVoid)
    }

    fn kind(&self, node: NodeRef) -> AstKind<'a> {
        self.files[node.scope.file].tree.kind(node.index)
    }

    /// The closest parent that is not a pair of parentheses.
    fn parent(&self, node: NodeRef) -> Option<NodeRef> {
        self.files[node.scope.file].tree.parent(node.index).map(|index| node.sibling(index))
    }

    /// Compute the type of a declaration once. Every declaration on a circular path has the type `any`.
    fn guarded(&self, node: NodeRef, compute: impl FnOnce() -> Type) -> Type {
        let key = node.key();
        let is_plain = node.scope.arguments == 0;
        {
            let mut state = self.state.borrow_mut();
            if let Some(known) = state.known.get(&key).filter(|_| is_plain) {
                return known.clone();
            }
            if let Some(start) = state.active.iter().position(|(active, _)| *active == key) {
                state.active[start..].iter_mut().for_each(|(_, is_circular)| *is_circular = true);
                return Type::Any;
            }
            if state.active.len() >= MAX_DEPTH {
                return Type::Any;
            }
            state.active.push((key, false));
        }
        let found = compute();
        let mut state = self.state.borrow_mut();
        let is_circular = state.active.pop().is_some_and(|(_, is_circular)| is_circular);
        let found = if is_circular { Type::Any } else { found };
        if is_plain {
            state.known.insert(key, found.clone());
        }
        found
    }

    /// Return type of a function-like node.
    fn return_type(&self, node: NodeRef) -> Type {
        let Some(signature) = self.signature(node) else { return Type::Any };
        let is_constructor = |parent| matches!(self.kind(parent), AstKind::MethodDefinition(method) if method.kind == MethodDefinitionKind::Constructor);
        if self.parent(node).is_some_and(is_constructor) {
            return Type::Solid;
        }
        self.guarded(node, || match (signature.annotation, signature.body) {
            (Some(annotation), _) => self.type_of_node(node.scope, annotation),
            (None, Some(body)) if !signature.is_wrapped => self.inferred_return(node, body, signature.is_expression),
            _ => Type::Any,
        })
    }

    fn inferred_return(&self, node: NodeRef, body: &'a FunctionBody<'a>, is_expression: bool) -> Type {
        if is_expression && let Some(Statement::ExpressionStatement(statement)) = body.statements.first() {
            return self.expression(node.scope, &statement.expression);
        }
        let mut types: Vec<Type> = Vec::new();
        let mut returns_empty = self.reaches_end(node.scope, body);
        let mut never = false;
        for statement in self.returns(node.scope.file, body) {
            match &statement.argument {
                Some(argument) if self.calls_itself(node, argument.get_inner_expression()) => never = true,
                Some(argument) => {
                    let part = self.expression(node.scope, argument);
                    never |= part == Type::Never;
                    if !types.contains(&part) {
                        types.push(part);
                    }
                }
                None => returns_empty = true,
            }
        }
        if types.is_empty() {
            if !returns_empty && (never || self.may_be_never(node)) {
                return Type::Never;
            }
            return if self.expects_undefined(node) { Type::Undefined } else { Type::Void };
        }
        if returns_empty && !types.contains(&Type::Undefined) {
            types.push(Type::Undefined);
        }
        union(types, true)
    }

    /// The return statements of a function body without those of nested functions.
    fn returns(&self, file: usize, body: &FunctionBody<'a>) -> impl Iterator<Item = &'a ReturnStatement<'a>> {
        let entries = &self.files[file].tree.entries;
        let mut index = tree::index_of(&body.node_id);
        let end = entries[index as usize].end;
        std::iter::from_fn(move || {
            index += 1;
            while index < end {
                match entries[index as usize].kind {
                    AstKind::Function(_) | AstKind::ArrowFunctionExpression(_) | AstKind::Class(_) => index = entries[index as usize].end,
                    AstKind::ReturnStatement(statement) => return Some(statement),
                    _ => index += 1,
                }
            }
            None
        })
    }

    /// A plain recursive call does not contribute to the return type. The compiler misses this for exported variables.
    fn calls_itself(&self, node: NodeRef, argument: &'a Expression<'a>) -> bool {
        let Expression::CallExpression(call) = argument else { return false };
        let Expression::Identifier(callee) = &call.callee else { return false };
        let is_constant = match self.kind(node) {
            AstKind::Function(function) if !function.is_expression() => true,
            _ => self.parent(node).is_some_and(|variable| match self.kind(variable) {
                AstKind::VariableDeclarator(declarator) => {
                    let exported = self.parent(variable).and_then(|list| self.parent(list)).map(|statement| self.kind(statement));
                    declarator.id.get_identifier_name().is_some_and(|name| name == callee.name)
                        && !matches!(exported, Some(AstKind::ExportNamedDeclaration(_)))
                }
                _ => false,
            }),
        };
        is_constant && !call.optional && self.expression(node.scope, &call.callee) == Type::Node(node)
    }

    /// Function expressions and object methods without a reachable end return `never`; declarations return `void`.
    fn may_be_never(&self, node: NodeRef) -> bool {
        match self.kind(node) {
            AstKind::ArrowFunctionExpression(_) => true,
            AstKind::Function(function) => {
                function.is_expression() && !self.parent(node).is_some_and(|parent| matches!(self.kind(parent), AstKind::MethodDefinition(_)))
            }
            _ => false,
        }
    }

    /// The signature that the annotation of the surrounding variable gives a function expression.
    fn contextual_signature(&self, node: NodeRef) -> Option<NodeRef> {
        let AstKind::VariableDeclarator(declarator) = self.kind(self.parent(node)?) else { return None };
        match self.type_of_node(node.scope, &declarator.type_annotation.as_ref()?.type_annotation).without_nullish() {
            Type::Node(target) => self.call_signatures(target).first().copied(),
            _ => None,
        }
    }

    fn expects_undefined(&self, node: NodeRef) -> bool {
        self.contextual_signature(node).is_some_and(|signature| self.return_type(signature).has(&Type::Undefined))
    }
}
