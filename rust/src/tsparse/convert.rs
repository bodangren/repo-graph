//! Conversion of the TypeScript tree to the oxc AST that the rest of the program reads.
//!
//! Spans are TypeScript's `getStart()` and `getEnd()`. A few recovered shapes have no counterpart in oxc. Their calls, JSX elements, and
//! literals still count for a file, so they are kept in a node that no consumer looks at by its kind:
//!
//! - several expressions in place of one: a [`SequenceExpression`];
//! - an assignment to something that cannot be assigned: a computed member access of it, without a key;
//! - an expression inside a type: an object type with a computed property ([`Converter::carrier`]);
//! - an expression anywhere else, such as a decorator on an enum: a statement after the statement it belongs to (`extra`).

mod expressions;
mod statements;
mod types;

use std::borrow::Cow;
use std::cell::RefCell;

use oxc_allocator::{Allocator, ArenaBox, ArenaVec, GetAllocator};
use oxc_ast::ast::*;
use oxc_ast::builder::{AstBuilder, NONE};
use oxc_span::{GetSpan, SourceType, Span};
use rustc_hash::FxHashMap;

use super::kind::Kind;
use super::parser::Parsed;
use super::tree::{self, Id, List, Tree};
use crate::text::skip_trivia;

/// Positions before the leading trivia of statements and class members, by their start.
pub type FullStarts = FxHashMap<u32, u32>;

struct Converter<'t, 'a> {
    tree: &'t Tree<'a>,
    ast: AstBuilder<'a>,
    full_starts: RefCell<FullStarts>,
    /// Expressions without a place in the current statement.
    extra: RefCell<Vec<Expression<'a>>>,
}

/// Build an oxc program from a parsed text.
pub fn convert<'a>(allocator: &'a Allocator, parsed: &Parsed<'a>, source_type: SourceType) -> (Program<'a>, FullStarts) {
    let converter = Converter { tree: &parsed.tree, ast: AstBuilder::new(allocator), full_starts: RefCell::default(), extra: RefCell::default() };
    let statements = parsed.tree.children(parsed.root, 0);
    for id in statements {
        converter.note_full_start(*id);
    }
    let (directives, body) = converter.body(statements);
    let source = parsed.tree.source;
    let span = Span::new(0, source.len() as u32);
    let comments = ArenaVec::new_in(&converter.ast);
    let program = Program::new(span, source_type, source, comments, None, directives, body, &converter.ast);
    (program, converter.full_starts.into_inner())
}

impl<'a> Converter<'_, 'a> {
    fn kind(&self, id: Id) -> Kind {
        self.tree.kind(id)
    }

    fn span(&self, id: Id) -> Span {
        let node = self.tree.node(id);
        if node.pos == usize::MAX {
            // A node that TypeScript never finished has no position.
            return self.tree.child(id, 0).map_or(Span::default(), |child| self.span(child));
        }
        let start = if node.pos == node.end || node.kind == Kind::JsxText { node.pos } else { skip_trivia(self.tree.source, node.pos) };
        Span::new(start as u32, node.end as u32)
    }

    fn note_full_start(&self, id: Id) {
        self.full_starts.borrow_mut().insert(self.span(id).start, self.tree.node(id).pos as u32);
    }

    /// Span of a declaration without its `export` and `default` modifiers.
    fn span_after_export(&self, id: Id, modifiers: &[Id]) -> Span {
        let mut span = self.span(id);
        let is_export = |modifier: &&Id| matches!(self.kind(**modifier), Kind::ExportKeyword | Kind::DefaultKeyword);
        if let Some(last) = modifiers.iter().rfind(is_export) {
            span.start = skip_trivia(self.tree.source, self.tree.node(*last).end) as u32;
        }
        span
    }

    /// Text of an identifier or literal.
    fn text(&self, id: Id) -> &'a str {
        match self.tree.text(id) {
            Cow::Borrowed(text) => text,
            Cow::Owned(text) => self.ast.allocator().alloc_str(text),
        }
    }

    fn raw(&self, span: Span) -> &'a str {
        &self.tree.source[span.start as usize..span.end as usize]
    }

    fn list<T>(&self, items: impl IntoIterator<Item = T>) -> ArenaVec<'a, T> {
        ArenaVec::from_iter_in(items, &self.ast)
    }

    fn has(&self, modifiers: &[Id], kind: Kind) -> bool {
        modifiers.iter().any(|modifier| self.kind(*modifier) == kind)
    }

    fn accessibility(&self, modifiers: &[Id]) -> Option<TSAccessibility> {
        modifiers.iter().find_map(|modifier| match self.kind(*modifier) {
            Kind::PrivateKeyword => Some(TSAccessibility::Private),
            Kind::ProtectedKeyword => Some(TSAccessibility::Protected),
            Kind::PublicKeyword => Some(TSAccessibility::Public),
            _ => None,
        })
    }

    fn decorators(&self, modifiers: &[Id]) -> ArenaVec<'a, Decorator<'a>> {
        let decorators = modifiers.iter().filter(|modifier| self.kind(**modifier) == Kind::Decorator);
        self.list(decorators.map(|id| Decorator::new(self.span(*id), self.child_expression(*id, 0), &self.ast)))
    }

    /// Keep the decorators of a node that has none in oxc.
    fn stray_decorators(&self, modifiers: &[Id]) {
        let decorators = self.decorators(modifiers).into_iter().map(|decorator| decorator.expression);
        self.extra.borrow_mut().extend(decorators);
    }

    fn keep(&self, expression: Expression<'a>) {
        self.extra.borrow_mut().push(expression);
    }

    /// Several expressions in place of one.
    fn group(&self, span: Span, expressions: impl IntoIterator<Item = Expression<'a>>) -> Expression<'a> {
        Expression::SequenceExpression(SequenceExpression::boxed(span, self.list(expressions), &self.ast))
    }

    fn missing(&self, offset: u32) -> Expression<'a> {
        Expression::Identifier(IdentifierReference::boxed(Span::new(offset, offset), "", &self.ast))
    }

    fn identifier_name(&self, id: Id) -> IdentifierName<'a> {
        IdentifierName::new(self.span(id), self.text(id), &self.ast)
    }

    fn reference(&self, id: Id) -> ArenaBox<'a, IdentifierReference<'a>> {
        IdentifierReference::boxed(self.span(id), self.text(id), &self.ast)
    }

    fn binding(&self, id: Id) -> BindingIdentifier<'a> {
        BindingIdentifier::new(self.span(id), self.text(id), &self.ast)
    }

    fn private(&self, id: Id) -> PrivateIdentifier<'a> {
        let text = self.text(id);
        PrivateIdentifier::new(self.span(id), text.strip_prefix('#').unwrap_or(text), &self.ast)
    }

    fn string(&self, id: Id) -> StringLiteral<'a> {
        let span = self.span(id);
        let lone_surrogates = self.tree.node(id).flags & tree::LONE_SURROGATES != 0;
        StringLiteral::new_with_lone_surrogates(span, self.text(id), Some(self.raw(span).into()), lone_surrogates, &self.ast)
    }

    /// A string literal, or an empty one in place of any other expression, which is kept.
    fn string_or_empty(&self, id: Id) -> StringLiteral<'a> {
        if self.kind(id) == Kind::StringLiteral {
            return self.string(id);
        }
        self.keep(self.expression(id));
        StringLiteral::new(self.span(id), "", None, &self.ast)
    }

    fn child_expression(&self, id: Id, slot: usize) -> Expression<'a> {
        self.tree.child(id, slot).map_or_else(|| self.missing(self.span(id).end), |child| self.expression(child))
    }

    fn optional_expression(&self, id: Id, slot: usize) -> Option<Expression<'a>> {
        self.tree.child(id, slot).map(|child| self.expression(child))
    }

    /// A property name and whether it is computed.
    fn property_key(&self, id: Id) -> (PropertyKey<'a>, bool) {
        match self.kind(id) {
            Kind::PrivateIdentifier => (PropertyKey::PrivateIdentifier(ArenaBox::new_in(self.private(id), &self.ast)), false),
            Kind::ComputedPropertyName => (self.child_expression(id, 0).into(), true),
            Kind::StringLiteral | Kind::NumericLiteral | Kind::BigIntLiteral => (self.expression(id).into(), false),
            _ => (PropertyKey::StaticIdentifier(ArenaBox::new_in(self.identifier_name(id), &self.ast)), false),
        }
    }

    fn child_key(&self, id: Id, slot: usize) -> (PropertyKey<'a>, bool) {
        self.tree.child(id, slot).map_or_else(|| (self.missing(self.span(id).start).into(), false), |name| self.property_key(name))
    }

    fn pattern(&self, id: Id) -> BindingPattern<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let elements = self.tree.children(id, 0);
        let is_rest = |id: &Id| self.tree.child(*id, 0).is_some() && self.tree.child(*id, 3).is_none();
        // oxc allows only a last `...` element without a default value. All others become normal elements.
        let rest = elements.last().filter(|last| self.kind(**last) == Kind::BindingElement && is_rest(last));
        let named = &elements[..elements.len() - usize::from(rest.is_some())];
        let rest = rest.map(|id| BindingRestElement::boxed(self.span(*id), self.child_pattern(*id, 2), ast));
        match self.kind(id) {
            Kind::ObjectBindingPattern => {
                let properties = self.list(named.iter().map(|id| {
                    let property = self.tree.child(*id, 1);
                    let (key, computed) = property.map_or_else(|| self.child_key(*id, 2), |property| self.property_key(property));
                    BindingProperty::new(self.span(*id), key, self.element_pattern(*id), property.is_none(), computed, ast)
                }));
                BindingPattern::ObjectPattern(ObjectPattern::boxed(span, properties, rest, ast))
            }
            Kind::ArrayBindingPattern => {
                let is_element = |id: &Id| self.kind(*id) == Kind::BindingElement;
                let elements = self.list(named.iter().map(|id| is_element(id).then(|| self.element_pattern(*id))));
                BindingPattern::ArrayPattern(ArrayPattern::boxed(span, elements, rest, ast))
            }
            _ => BindingPattern::BindingIdentifier(ArenaBox::new_in(self.binding(id), ast)),
        }
    }

    fn child_pattern(&self, id: Id, slot: usize) -> BindingPattern<'a> {
        self.tree.child(id, slot).map_or_else(
            || {
                let end = self.span(id).end;
                BindingPattern::BindingIdentifier(BindingIdentifier::boxed(Span::new(end, end), "", &self.ast))
            },
            |child| self.pattern(child),
        )
    }

    /// Name and default value of a binding element.
    fn element_pattern(&self, id: Id) -> BindingPattern<'a> {
        let name = self.child_pattern(id, 2);
        match self.optional_expression(id, 3) {
            Some(value) => {
                let span = Span::new(name.span().start, value.span().end);
                BindingPattern::AssignmentPattern(AssignmentPattern::boxed(span, name, value, &self.ast))
            }
            None => name,
        }
    }

    /// The `this` parameter and all others. Only a first `this` parameter is separate in oxc, and not in every kind of signature.
    fn parameters(
        &self,
        list: Option<List>,
        kind: FormalParameterKind,
        separate_this: bool,
    ) -> (Option<ArenaBox<'a, TSThisParameter<'a>>>, ArenaBox<'a, FormalParameters<'a>>) {
        let ast = &self.ast;
        let mut items = list.map_or(&[][..], |list| self.tree.items(list));
        let is_this = |id: &Id| self.tree.child(*id, 2).is_some_and(|name| self.kind(name) == Kind::Identifier && self.text(name) == "this");
        let mut this = None;
        if separate_this
            && let Some((first, others)) = items.split_first()
            && is_this(first)
        {
            items = others;
            let name = self.tree.child(*first, 2).map_or(Span::default(), |name| self.span(name));
            this = Some(TSThisParameter::boxed(self.span(*first), name, self.annotation(*first, 4), ast));
        }
        // A rest parameter that is not the last one or has more parts than oxc can hold becomes a normal parameter.
        let is_rest = |id: &Id| self.tree.child(*id, 1).is_some() && [3, 5].iter().all(|slot| self.tree.child(*id, *slot).is_none());
        let rest = items.last().filter(|last| is_rest(last));
        let named = &items[..items.len() - usize::from(rest.is_some())];
        let rest = rest.map(|id| {
            let start = self.tree.child(*id, 1).map_or(0, |dots| self.span(dots).start);
            let name = self.child_pattern(*id, 2);
            let element = BindingRestElement::new(Span::new(start, name.span().end), name, ast);
            let decorators = self.decorators(self.tree.children(*id, 0));
            FormalParameterRest::boxed(self.span(*id), decorators, element, self.annotation(*id, 4), ast)
        });
        let named = self.list(named.iter().map(|id| self.parameter(*id)));
        let (start, end) = list.map_or((0, 0), |list| self.tree.list_range(list));
        (this, FormalParameters::boxed(Span::new(start as u32, end as u32), kind, named, rest, ast))
    }

    fn parameter(&self, id: Id) -> FormalParameter<'a> {
        let modifiers = self.tree.children(id, 0);
        FormalParameter::new(
            self.span(id),
            self.decorators(modifiers),
            self.child_pattern(id, 2),
            self.annotation(id, 4),
            self.optional_expression(id, 5).map(|value| ArenaBox::new_in(value, &self.ast)),
            self.tree.child(id, 3).is_some(),
            self.accessibility(modifiers),
            self.has(modifiers, Kind::ReadonlyKeyword),
            self.has(modifiers, Kind::OverrideKeyword),
            &self.ast,
        )
    }

    /// A function whose type parameters, parameters, return type, and body are in four slots after each other.
    fn function(&self, id: Id, head: FunctionHead<'a>, first_slot: usize) -> ArenaBox<'a, Function<'a>> {
        let (this, parameters) = self.parameters(self.tree.list(id, first_slot + 1), FormalParameterKind::FormalParameter, true);
        Function::boxed(
            head.span,
            head.kind,
            head.name,
            head.generator,
            head.is_async,
            head.declare,
            self.type_parameters(id, first_slot),
            this,
            parameters,
            self.annotation(id, first_slot + 2),
            self.tree.child(id, first_slot + 3).map(|body| self.function_body(body)),
            &self.ast,
        )
    }

    fn function_body(&self, block: Id) -> ArenaBox<'a, FunctionBody<'a>> {
        let (directives, statements) = self.body(self.tree.children(block, 0));
        FunctionBody::boxed(self.span(block), directives, statements, &self.ast)
    }

    /// Function of a method, constructor, or accessor.
    fn method_function(&self, id: Id, modifiers: &[Id], generator: bool, first_slot: usize) -> ArenaBox<'a, Function<'a>> {
        let start = self.tree.list(id, first_slot + 1).map_or(0, |list| self.tree.list_range(list).0) as u32;
        let has_body = self.tree.child(id, first_slot + 3).is_some();
        let kind = if has_body { FunctionType::FunctionExpression } else { FunctionType::TSEmptyBodyFunctionExpression };
        let is_async = self.has(modifiers, Kind::AsyncKeyword);
        let span = Span::new(start, self.span(id).end);
        self.function(id, FunctionHead { span, kind, name: None, generator, is_async, declare: false }, first_slot)
    }
}

/// Parts of a function that are at different places for each kind of declaration.
struct FunctionHead<'a> {
    span: Span,
    kind: FunctionType,
    name: Option<BindingIdentifier<'a>>,
    generator: bool,
    is_async: bool,
    declare: bool,
}
