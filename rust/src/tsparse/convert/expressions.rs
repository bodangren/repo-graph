//! Expressions, assignment targets, templates, and JSX.

use super::*;
use oxc_syntax::number::{BigintBase, NumberBase};
use oxc_syntax::operator::{AssignmentOperator, BinaryOperator, LogicalOperator, UnaryOperator, UpdateOperator};

/// What a binary operator token means in oxc.
enum Operator {
    Binary(BinaryOperator),
    Logical(LogicalOperator),
    Assignment(AssignmentOperator),
    Comma,
}

fn operator(kind: Kind) -> Operator {
    use Operator::{Assignment, Binary, Logical};
    match kind {
        Kind::EqualsEqualsToken => Binary(BinaryOperator::Equality),
        Kind::ExclamationEqualsToken => Binary(BinaryOperator::Inequality),
        Kind::EqualsEqualsEqualsToken => Binary(BinaryOperator::StrictEquality),
        Kind::ExclamationEqualsEqualsToken => Binary(BinaryOperator::StrictInequality),
        Kind::LessThanToken => Binary(BinaryOperator::LessThan),
        Kind::LessThanEqualsToken => Binary(BinaryOperator::LessEqualThan),
        Kind::GreaterThanToken => Binary(BinaryOperator::GreaterThan),
        Kind::GreaterThanEqualsToken => Binary(BinaryOperator::GreaterEqualThan),
        Kind::PlusToken => Binary(BinaryOperator::Addition),
        Kind::MinusToken => Binary(BinaryOperator::Subtraction),
        Kind::AsteriskToken => Binary(BinaryOperator::Multiplication),
        Kind::SlashToken => Binary(BinaryOperator::Division),
        Kind::PercentToken => Binary(BinaryOperator::Remainder),
        Kind::AsteriskAsteriskToken => Binary(BinaryOperator::Exponential),
        Kind::LessThanLessThanToken => Binary(BinaryOperator::ShiftLeft),
        Kind::GreaterThanGreaterThanToken => Binary(BinaryOperator::ShiftRight),
        Kind::GreaterThanGreaterThanGreaterThanToken => Binary(BinaryOperator::ShiftRightZeroFill),
        Kind::BarToken => Binary(BinaryOperator::BitwiseOR),
        Kind::CaretToken => Binary(BinaryOperator::BitwiseXOR),
        Kind::AmpersandToken => Binary(BinaryOperator::BitwiseAnd),
        Kind::InKeyword => Binary(BinaryOperator::In),
        Kind::InstanceOfKeyword => Binary(BinaryOperator::Instanceof),
        Kind::BarBarToken => Logical(LogicalOperator::Or),
        Kind::AmpersandAmpersandToken => Logical(LogicalOperator::And),
        Kind::QuestionQuestionToken => Logical(LogicalOperator::Coalesce),
        Kind::EqualsToken => Assignment(AssignmentOperator::Assign),
        Kind::PlusEqualsToken => Assignment(AssignmentOperator::Addition),
        Kind::MinusEqualsToken => Assignment(AssignmentOperator::Subtraction),
        Kind::AsteriskEqualsToken => Assignment(AssignmentOperator::Multiplication),
        Kind::SlashEqualsToken => Assignment(AssignmentOperator::Division),
        Kind::PercentEqualsToken => Assignment(AssignmentOperator::Remainder),
        Kind::AsteriskAsteriskEqualsToken => Assignment(AssignmentOperator::Exponential),
        Kind::LessThanLessThanEqualsToken => Assignment(AssignmentOperator::ShiftLeft),
        Kind::GreaterThanGreaterThanEqualsToken => Assignment(AssignmentOperator::ShiftRight),
        Kind::GreaterThanGreaterThanGreaterThanEqualsToken => Assignment(AssignmentOperator::ShiftRightZeroFill),
        Kind::BarEqualsToken => Assignment(AssignmentOperator::BitwiseOR),
        Kind::CaretEqualsToken => Assignment(AssignmentOperator::BitwiseXOR),
        Kind::AmpersandEqualsToken => Assignment(AssignmentOperator::BitwiseAnd),
        Kind::BarBarEqualsToken => Assignment(AssignmentOperator::LogicalOr),
        Kind::AmpersandAmpersandEqualsToken => Assignment(AssignmentOperator::LogicalAnd),
        Kind::QuestionQuestionEqualsToken => Assignment(AssignmentOperator::LogicalNullish),
        _ => Operator::Comma,
    }
}

impl<'a> Converter<'_, 'a> {
    pub(super) fn expression(&self, id: Id) -> Expression<'a> {
        let expression = self.unwrapped(id);
        if !self.is_chain(id) {
            return expression;
        }
        let element = match expression {
            Expression::CallExpression(call) => ChainElement::CallExpression(call),
            Expression::TSNonNullExpression(inner) => ChainElement::TSNonNullExpression(inner),
            Expression::ComputedMemberExpression(member) => ChainElement::ComputedMemberExpression(member),
            Expression::StaticMemberExpression(member) => ChainElement::StaticMemberExpression(member),
            Expression::PrivateFieldExpression(member) => ChainElement::PrivateFieldExpression(member),
            other => return other,
        };
        Expression::ChainExpression(ChainExpression::boxed(self.span(id), element, &self.ast))
    }

    /// True for a node of an optional chain. In oxc, that includes a `!` at the end of the chain.
    fn is_chain(&self, id: Id) -> bool {
        let has_flag = |id: Id| self.tree.node(id).flags & tree::OPTIONAL_CHAIN != 0;
        has_flag(id) || self.kind(id) == Kind::NonNullExpression && self.tree.child(id, 0).is_some_and(has_flag)
    }

    /// The object or callee of a node, without a wrapper of its own if both are in one optional chain.
    fn chained(&self, id: Id) -> Expression<'a> {
        match self.tree.child(id, 0) {
            Some(child) if self.is_chain(id) && self.is_chain(child) => self.unwrapped(child),
            _ => self.child_expression(id, 0),
        }
    }

    /// An expression without the wrapper around an optional chain.
    fn unwrapped(&self, id: Id) -> Expression<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let child = |slot: usize| self.child_expression(id, slot);
        let has = |slot: usize| self.tree.child(id, slot).is_some();
        match self.kind(id) {
            Kind::Identifier | Kind::PrivateIdentifier => Expression::Identifier(self.reference(id)),
            Kind::ThisKeyword => Expression::ThisExpression(ThisExpression::boxed(span, ast)),
            Kind::SuperKeyword => Expression::Super(Super::boxed(span, ast)),
            Kind::NullKeyword => Expression::NullLiteral(NullLiteral::boxed(span, ast)),
            kind @ (Kind::TrueKeyword | Kind::FalseKeyword) => {
                Expression::BooleanLiteral(BooleanLiteral::boxed(span, kind == Kind::TrueKeyword, ast))
            }
            Kind::StringLiteral => Expression::StringLiteral(ArenaBox::new_in(self.string(id), ast)),
            Kind::NumericLiteral => {
                let value = self.text(id).parse().unwrap_or(f64::NAN);
                Expression::NumericLiteral(NumericLiteral::boxed(span, value, Some(self.raw(span).into()), NumberBase::Decimal, ast))
            }
            Kind::BigIntLiteral => {
                let value = self.text(id).trim_end_matches('n');
                Expression::BigIntLiteral(BigIntLiteral::boxed(span, value, Some(self.raw(span).into()), BigintBase::Decimal, ast))
            }
            Kind::RegularExpressionLiteral => {
                let raw = self.raw(span);
                let text = raw.rfind('/').and_then(|end| raw.get(1..end)).unwrap_or_default();
                let regex = RegExp { pattern: RegExpPattern { text: text.into(), pattern: None }, flags: RegExpFlags::empty() };
                Expression::RegExpLiteral(RegExpLiteral::boxed(span, regex, Some(raw.into()), ast))
            }
            Kind::NoSubstitutionTemplateLiteral | Kind::TemplateExpression => {
                Expression::TemplateLiteral(ArenaBox::new_in(self.template(id), ast))
            }
            Kind::ArrayLiteralExpression => {
                let elements = self.list(self.tree.children(id, 0).iter().map(|id| match self.kind(*id) {
                    Kind::OmittedExpression => ArrayExpressionElement::Elision(Elision::boxed(self.span(*id), ast)),
                    Kind::SpreadElement => ArrayExpressionElement::SpreadElement(self.spread(*id)),
                    _ => self.expression(*id).into(),
                }));
                Expression::ArrayExpression(ArrayExpression::boxed(span, elements, ast))
            }
            Kind::ObjectLiteralExpression => {
                let properties = self.list(self.tree.children(id, 0).iter().map(|id| self.object_member(*id)));
                Expression::ObjectExpression(ObjectExpression::boxed(span, properties, ast))
            }
            Kind::PropertyAccessExpression => {
                let (object, optional) = (self.chained(id), has(1));
                match self.tree.child(id, 2) {
                    Some(name) if self.kind(name) == Kind::PrivateIdentifier => {
                        Expression::PrivateFieldExpression(PrivateFieldExpression::boxed(span, object, self.private(name), optional, ast))
                    }
                    name => {
                        let end = Span::new(span.end, span.end);
                        let name = name.map_or_else(|| IdentifierName::new(end, "", ast), |name| self.identifier_name(name));
                        Expression::StaticMemberExpression(StaticMemberExpression::boxed(span, object, name, optional, ast))
                    }
                }
            }
            Kind::ElementAccessExpression => {
                Expression::ComputedMemberExpression(ComputedMemberExpression::boxed(span, self.chained(id), child(2), has(1), ast))
            }
            Kind::CallExpression => self.call(id),
            Kind::NewExpression => {
                let arguments = self.arguments(self.tree.children(id, 3));
                Expression::NewExpression(NewExpression::boxed(span, child(0), self.type_arguments(id, 2), arguments, ast))
            }
            Kind::TaggedTemplateExpression => {
                let template = self.tree.child(id, 3).map_or_else(
                    || TemplateLiteral::new(span, self.list([]), self.list([]), ast),
                    |template| self.template(template),
                );
                let tagged = TaggedTemplateExpression::boxed(span, child(0), self.type_arguments(id, 2), template, ast);
                Expression::TaggedTemplateExpression(tagged)
            }
            Kind::TypeAssertionExpression => {
                Expression::TSTypeAssertion(TSTypeAssertion::boxed(span, self.child_type(id, 0), child(1), ast))
            }
            Kind::ParenthesizedExpression => {
                Expression::ParenthesizedExpression(ParenthesizedExpression::boxed(span, child(0), ast))
            }
            Kind::FunctionExpression => {
                let modifiers = self.tree.children(id, 0);
                self.stray_decorators(modifiers);
                let head = FunctionHead {
                    span,
                    kind: FunctionType::FunctionExpression,
                    name: self.tree.child(id, 2).map(|name| self.binding(name)),
                    generator: has(1),
                    is_async: self.has(modifiers, Kind::AsyncKeyword),
                    declare: false,
                };
                Expression::FunctionExpression(self.function(id, head, 3))
            }
            Kind::ArrowFunction => self.arrow(id),
            Kind::DeleteExpression => self.unary(span, UnaryOperator::Delete, child(0)),
            Kind::TypeOfExpression => self.unary(span, UnaryOperator::Typeof, child(0)),
            Kind::VoidExpression => self.unary(span, UnaryOperator::Void, child(0)),
            Kind::AwaitExpression => Expression::AwaitExpression(AwaitExpression::boxed(span, child(0), ast)),
            kind @ (Kind::PrefixUnaryExpression | Kind::PostfixUnaryExpression) => {
                let update = match self.tree.node(id).operator {
                    Kind::PlusPlusToken => UpdateOperator::Increment,
                    Kind::MinusMinusToken => UpdateOperator::Decrement,
                    Kind::PlusToken => return self.unary(span, UnaryOperator::UnaryPlus, child(0)),
                    Kind::MinusToken => return self.unary(span, UnaryOperator::UnaryNegation, child(0)),
                    Kind::TildeToken => return self.unary(span, UnaryOperator::BitwiseNot, child(0)),
                    _ => return self.unary(span, UnaryOperator::LogicalNot, child(0)),
                };
                let target = self.simple_target(child(0));
                Expression::UpdateExpression(UpdateExpression::boxed(span, update, kind == Kind::PrefixUnaryExpression, target, ast))
            }
            Kind::BinaryExpression => self.binary(id),
            Kind::ConditionalExpression => {
                Expression::ConditionalExpression(ConditionalExpression::boxed(span, child(0), child(2), child(4), ast))
            }
            Kind::YieldExpression => {
                Expression::YieldExpression(YieldExpression::boxed(span, has(0), self.optional_expression(id, 1), ast))
            }
            Kind::ClassExpression => Expression::ClassExpression(self.class(id, span, ClassType::ClassExpression)),
            Kind::OmittedExpression => self.missing(span.start),
            Kind::ExpressionWithTypeArguments => match self.type_arguments(id, 1) {
                Some(arguments) => {
                    Expression::TSInstantiationExpression(TSInstantiationExpression::boxed(span, child(0), arguments, ast))
                }
                None => child(0),
            },
            Kind::AsExpression => Expression::TSAsExpression(TSAsExpression::boxed(span, child(0), self.child_type(id, 1), ast)),
            Kind::SatisfiesExpression => {
                Expression::TSSatisfiesExpression(TSSatisfiesExpression::boxed(span, child(0), self.child_type(id, 1), ast))
            }
            Kind::NonNullExpression => {
                Expression::TSNonNullExpression(TSNonNullExpression::boxed(span, self.chained(id), ast))
            }
            Kind::MetaProperty => self.meta_property(id),
            Kind::MissingDeclaration => {
                let decorators = self.decorators(self.tree.children(id, 0)).into_iter().map(|decorator| decorator.expression);
                self.group(span, decorators)
            }
            Kind::JsxElement | Kind::JsxSelfClosingElement => Expression::JSXElement(self.jsx_element(id)),
            Kind::JsxFragment => Expression::JSXFragment(self.jsx_fragment(id)),
            // No other kind is an expression. Its children stay reachable.
            _ => {
                let mut children = Vec::new();
                self.tree.for_each_child(id, &mut |child| children.push(self.expression(child)));
                self.group(span, children)
            }
        }
    }

    fn unary(&self, span: Span, operator: UnaryOperator, argument: Expression<'a>) -> Expression<'a> {
        Expression::UnaryExpression(UnaryExpression::boxed(span, operator, argument, &self.ast))
    }

    fn meta_property(&self, id: Id) -> Expression<'a> {
        let span = self.span(id);
        let word = if self.tree.node(id).operator == Kind::NewKeyword { "new" } else { "import" };
        let meta = IdentifierName::new(Span::new(span.start, span.start + word.len() as u32), word, &self.ast);
        let end = Span::new(span.end, span.end);
        let name = self.tree.child(id, 0).map_or_else(|| IdentifierName::new(end, "", &self.ast), |name| self.identifier_name(name));
        Expression::MetaProperty(MetaProperty::boxed(span, meta, name, &self.ast))
    }

    fn binary(&self, id: Id) -> Expression<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let kind = self.tree.child(id, 1).map_or(Kind::CommaToken, |token| self.kind(token));
        let operator = operator(kind);
        if let Operator::Assignment(operator) = operator {
            let target = self.tree.child(id, 0).map_or_else(|| self.invalid_target(self.missing(span.start)), |target| self.target(target));
            return Expression::AssignmentExpression(AssignmentExpression::boxed(span, operator, target, self.child_expression(id, 2), ast));
        }
        let left = self.tree.child(id, 0);
        if let Operator::Comma = operator {
            // `a, b, c` is one list in oxc and nested to the left in TypeScript.
            let mut items: Vec<Id> = self.tree.child(id, 2).into_iter().collect();
            let mut current = left;
            while let Some(inner) = current.filter(|inner| self.is_comma(*inner)) {
                items.extend(self.tree.child(inner, 2));
                current = self.tree.child(inner, 0);
            }
            items.extend(current);
            return self.group(span, items.into_iter().rev().map(|item| self.expression(item)));
        }
        if let Some(name) = left.filter(|left| kind == Kind::InKeyword && self.kind(*left) == Kind::PrivateIdentifier) {
            let right = self.child_expression(id, 2);
            return Expression::PrivateInExpression(PrivateInExpression::boxed(span, self.private(name), right, ast));
        }
        let (left, right) = (self.child_expression(id, 0), self.child_expression(id, 2));
        match operator {
            Operator::Logical(operator) => Expression::LogicalExpression(LogicalExpression::boxed(span, left, operator, right, ast)),
            Operator::Binary(operator) => Expression::BinaryExpression(BinaryExpression::boxed(span, left, operator, right, ast)),
            Operator::Assignment(_) | Operator::Comma => self.group(span, [left, right]),
        }
    }

    fn is_comma(&self, id: Id) -> bool {
        self.kind(id) == Kind::BinaryExpression && self.tree.child(id, 1).is_some_and(|token| self.kind(token) == Kind::CommaToken)
    }

    fn spread(&self, id: Id) -> ArenaBox<'a, SpreadElement<'a>> {
        SpreadElement::boxed(self.span(id), self.child_expression(id, 0), &self.ast)
    }

    fn arguments(&self, ids: &[Id]) -> ArenaVec<'a, Argument<'a>> {
        self.list(ids.iter().map(|id| match self.kind(*id) {
            Kind::SpreadElement => Argument::SpreadElement(self.spread(*id)),
            _ => self.expression(*id).into(),
        }))
    }

    fn call(&self, id: Id) -> Expression<'a> {
        let span = self.span(id);
        let arguments = self.tree.children(id, 3);
        if self.tree.child(id, 0).is_some_and(|callee| self.kind(callee) == Kind::ImportKeyword) {
            let (source, options) = arguments.split_first().map_or((None, arguments), |(source, options)| (Some(source), options));
            let source = source.map_or_else(|| self.missing(span.end), |source| self.expression(*source));
            let options = match options {
                [] => None,
                [only] => Some(self.expression(*only)),
                many => Some(self.group(span, many.iter().map(|option| self.expression(*option)))),
            };
            return Expression::ImportExpression(ImportExpression::boxed(span, source, options, None, &self.ast));
        }
        let (callee, optional) = (self.chained(id), self.tree.child(id, 1).is_some());
        let call = CallExpression::boxed(span, callee, self.type_arguments(id, 2), self.arguments(arguments), optional, &self.ast);
        Expression::CallExpression(call)
    }

    fn arrow(&self, id: Id) -> Expression<'a> {
        let ast = &self.ast;
        let modifiers = self.tree.children(id, 0);
        self.stray_decorators(modifiers);
        let (_, parameters) = self.parameters(self.tree.list(id, 2), FormalParameterKind::ArrowFormalParameters, false);
        let body = self.tree.child(id, 5);
        let block = body.filter(|body| self.kind(*body) == Kind::Block);
        let converted = match block {
            Some(block) => self.function_body(block),
            None => {
                let value = self.child_expression(id, 5);
                let span = value.span();
                let statement = Statement::ExpressionStatement(ExpressionStatement::boxed(span, value, ast));
                FunctionBody::boxed(span, self.list([]), self.list([statement]), ast)
            }
        };
        let is_async = self.has(modifiers, Kind::AsyncKeyword);
        Expression::ArrowFunctionExpression(ArrowFunctionExpression::boxed(
            self.span(id),
            block.is_none(),
            is_async,
            self.type_parameters(id, 1),
            parameters,
            self.annotation(id, 3),
            converted,
            ast,
        ))
    }

    fn object_member(&self, id: Id) -> ObjectPropertyKind<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        if self.kind(id) == Kind::SpreadAssignment {
            return ObjectPropertyKind::SpreadProperty(self.spread(id));
        }
        let modifiers = self.tree.children(id, 0);
        self.stray_decorators(modifiers);
        let function = |generator: bool, slot: usize| Expression::FunctionExpression(self.method_function(id, modifiers, generator, slot));
        let name_slot = if self.kind(id) == Kind::MethodDeclaration { 2 } else { 1 };
        let (key, computed) = self.child_key(id, name_slot);
        let (kind, value, method, shorthand) = match self.kind(id) {
            Kind::MethodDeclaration => (PropertyKind::Init, function(self.tree.child(id, 1).is_some(), 5), true, false),
            Kind::GetAccessor => (PropertyKind::Get, function(false, 2), false, false),
            Kind::SetAccessor => (PropertyKind::Set, function(false, 2), false, false),
            Kind::ShorthandPropertyAssignment => {
                let name = self.child_expression(id, 1);
                // `{ a = 1 }` is valid only as an assignment target. The value stays reachable in all other places.
                let value = match (name, self.optional_expression(id, 5)) {
                    (Expression::Identifier(name), Some(value)) => {
                        let target = AssignmentTarget::AssignmentTargetIdentifier(name);
                        Expression::AssignmentExpression(AssignmentExpression::boxed(span, AssignmentOperator::Assign, target, value, ast))
                    }
                    (name, _) => name,
                };
                (PropertyKind::Init, value, false, true)
            }
            _ => (PropertyKind::Init, self.child_expression(id, 4), false, false),
        };
        ObjectPropertyKind::ObjectProperty(ObjectProperty::boxed(span, kind, key, value, method, shorthand, computed, ast))
    }

    fn invalid_target(&self, expression: Expression<'a>) -> AssignmentTarget<'a> {
        self.simple_target(expression).into()
    }

    /// An expression as the target of `=` or `++`.
    fn simple_target(&self, expression: Expression<'a>) -> SimpleAssignmentTarget<'a> {
        match expression {
            Expression::Identifier(name) => SimpleAssignmentTarget::AssignmentTargetIdentifier(name),
            Expression::TSAsExpression(inner) => SimpleAssignmentTarget::TSAsExpression(inner),
            Expression::TSSatisfiesExpression(inner) => SimpleAssignmentTarget::TSSatisfiesExpression(inner),
            Expression::TSNonNullExpression(inner) => SimpleAssignmentTarget::TSNonNullExpression(inner),
            Expression::TSTypeAssertion(inner) => SimpleAssignmentTarget::TSTypeAssertion(inner),
            Expression::ComputedMemberExpression(member) => SimpleAssignmentTarget::ComputedMemberExpression(member),
            Expression::StaticMemberExpression(member) => SimpleAssignmentTarget::StaticMemberExpression(member),
            Expression::PrivateFieldExpression(member) => SimpleAssignmentTarget::PrivateFieldExpression(member),
            Expression::ParenthesizedExpression(inner) => self.simple_target(inner.unbox().expression),
            other => {
                let span = other.span();
                let member = ComputedMemberExpression::boxed(span, other, self.missing(span.end), false, &self.ast);
                SimpleAssignmentTarget::ComputedMemberExpression(member)
            }
        }
    }

    /// True if an array or object literal can be written as a pattern.
    fn is_pattern(&self, id: Id) -> bool {
        let is_target = |id: Id| match self.kind(id) {
            Kind::ArrayLiteralExpression | Kind::ObjectLiteralExpression => self.is_pattern(id),
            _ => true,
        };
        let is_element = |id: Id| match self.split_default(id) {
            Some((target, _)) => is_target(target),
            None => is_target(id),
        };
        let items = self.tree.children(id, 0);
        items.iter().enumerate().all(|(index, item)| match self.kind(*item) {
            Kind::SpreadElement | Kind::SpreadAssignment => {
                index + 1 == items.len() && self.tree.child(*item, 0).is_some_and(|target| self.split_default(target).is_none() && is_target(target))
            }
            Kind::PropertyAssignment => self.tree.children(*item, 0).is_empty() && self.tree.child(*item, 4).is_some_and(is_element),
            Kind::ShorthandPropertyAssignment => self.tree.children(*item, 0).is_empty(),
            Kind::MethodDeclaration | Kind::GetAccessor | Kind::SetAccessor => false,
            Kind::OmittedExpression => true,
            _ => is_element(*item),
        })
    }

    /// Target and default value of `target = value`.
    fn split_default(&self, id: Id) -> Option<(Id, Id)> {
        let is_assignment = self.kind(id) == Kind::BinaryExpression && self.tree.child(id, 1).is_some_and(|token| self.kind(token) == Kind::EqualsToken);
        if is_assignment { Some((self.tree.child(id, 0)?, self.tree.child(id, 2)?)) } else { None }
    }

    pub(super) fn target(&self, id: Id) -> AssignmentTarget<'a> {
        match self.kind(id) {
            Kind::ArrayLiteralExpression | Kind::ObjectLiteralExpression if self.is_pattern(id) => self.target_pattern(id),
            _ => self.invalid_target(self.expression(id)),
        }
    }

    fn target_pattern(&self, id: Id) -> AssignmentTarget<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let target = |id: Id| match self.kind(id) {
            Kind::ArrayLiteralExpression | Kind::ObjectLiteralExpression => self.target_pattern(id),
            _ => self.invalid_target(self.expression(id)),
        };
        let element = |id: Id| match self.split_default(id) {
            Some((name, value)) => {
                let default = AssignmentTargetWithDefault::boxed(self.span(id), target(name), self.expression(value), ast);
                AssignmentTargetMaybeDefault::AssignmentTargetWithDefault(default)
            }
            None => target(id).into(),
        };
        let items = self.tree.children(id, 0);
        let is_spread = |id: &Id| matches!(self.kind(*id), Kind::SpreadElement | Kind::SpreadAssignment);
        let (rest, items) = match items.split_last() {
            Some((last, items)) if is_spread(last) => (self.tree.child(*last, 0).map(|inner| (*last, inner)), items),
            _ => (None, items),
        };
        let rest = rest.map(|(spread, inner)| AssignmentTargetRest::boxed(self.span(spread), target(inner), ast));
        if self.kind(id) == Kind::ArrayLiteralExpression {
            let elements = self.list(items.iter().map(|id| (self.kind(*id) != Kind::OmittedExpression).then(|| element(*id))));
            return AssignmentTarget::ArrayAssignmentTarget(ArrayAssignmentTarget::boxed(span, elements, rest, ast));
        }
        let properties = self.list(items.iter().map(|id| {
            let span = self.span(*id);
            if self.kind(*id) == Kind::ShorthandPropertyAssignment {
                let name = self.tree.child(*id, 1).map_or(Span::default(), |name| self.span(name));
                let text = self.tree.child(*id, 1).map_or("", |name| self.text(name));
                let name = IdentifierReference::new(name, text, ast);
                let property = AssignmentTargetPropertyIdentifier::boxed(span, name, self.optional_expression(*id, 5), ast);
                return AssignmentTargetProperty::AssignmentTargetPropertyIdentifier(property);
            }
            let (key, computed) = self.child_key(*id, 1);
            let value = self.tree.child(*id, 4).map_or_else(|| self.invalid_target(self.missing(span.end)).into(), element);
            let property = AssignmentTargetPropertyProperty::boxed(span, key, value, computed, ast);
            AssignmentTargetProperty::AssignmentTargetPropertyProperty(property)
        }));
        AssignmentTarget::ObjectAssignmentTarget(ObjectAssignmentTarget::boxed(span, properties, rest, ast))
    }

    fn template(&self, id: Id) -> TemplateLiteral<'a> {
        let is_plain = self.kind(id) != Kind::TemplateExpression;
        let spans = self.tree.children(id, 1);
        let quasis = self.quasis(if is_plain { Some(id) } else { self.tree.child(id, 0) }, spans);
        let expressions = self.list(spans.iter().map(|span| self.child_expression(*span, 0)));
        TemplateLiteral::new(self.span(id), quasis, expressions, &self.ast)
    }

    /// Text parts of a template: the head, and the second child of each span.
    pub(super) fn quasis(&self, head: Option<Id>, spans: &[Id]) -> ArenaVec<'a, TemplateElement<'a>> {
        let parts = head.into_iter().chain(spans.iter().filter_map(|span| self.tree.child(*span, 1)));
        self.list(parts.map(|id| {
            let node = self.tree.node(id);
            let kind = node.kind;
            let is_tail = matches!(kind, Kind::TemplateTail | Kind::NoSubstitutionTemplateLiteral);
            // One character opens a part. The last part ends with a backtick, the others with `${`.
            let closing = if node.flags & tree::UNTERMINATED != 0 { 0 } else if is_tail { 1 } else { 2 };
            let mut span = self.span(id);
            if span.size() > closing {
                span = Span::new(span.start + 1, span.end - closing);
            }
            let value = TemplateElementValue { raw: self.raw(span).into(), cooked: Some(self.text(id).into()) };
            TemplateElement::new_with_lone_surrogates(span, value, is_tail, node.flags & tree::LONE_SURROGATES != 0, &self.ast)
        }))
    }

    fn jsx_identifier(&self, id: Id) -> JSXIdentifier<'a> {
        JSXIdentifier::new(self.span(id), self.text(id), &self.ast)
    }

    fn jsx_namespaced_name(&self, id: Id) -> ArenaBox<'a, JSXNamespacedName<'a>> {
        let part = |slot: usize| {
            self.tree.child(id, slot).map_or_else(|| JSXIdentifier::new(self.span(id), "", &self.ast), |name| self.jsx_identifier(name))
        };
        JSXNamespacedName::boxed(self.span(id), part(0), part(1), &self.ast)
    }

    fn jsx_member(&self, id: Id) -> ArenaBox<'a, JSXMemberExpression<'a>> {
        let ast = &self.ast;
        let span = self.span(id);
        let object = match self.tree.child(id, 0) {
            Some(object) if self.kind(object) == Kind::PropertyAccessExpression => {
                JSXMemberExpressionObject::MemberExpression(self.jsx_member(object))
            }
            Some(object) if self.kind(object) == Kind::ThisKeyword => {
                JSXMemberExpressionObject::ThisExpression(ThisExpression::boxed(self.span(object), ast))
            }
            Some(object) => JSXMemberExpressionObject::IdentifierReference(self.reference(object)),
            None => JSXMemberExpressionObject::IdentifierReference(IdentifierReference::boxed(span, "", ast)),
        };
        let property = self.tree.child(id, 2).map_or_else(|| JSXIdentifier::new(span, "", ast), |name| self.jsx_identifier(name));
        JSXMemberExpression::boxed(span, object, property, ast)
    }

    /// Name of the tag that is the first child of an opening or closing element.
    fn tag_name(&self, id: Id) -> JSXElementName<'a> {
        let ast = &self.ast;
        let Some(name) = self.tree.child(id, 0) else {
            return JSXElementName::Identifier(JSXIdentifier::boxed(self.span(id), "", ast));
        };
        match self.kind(name) {
            Kind::JsxNamespacedName => JSXElementName::NamespacedName(self.jsx_namespaced_name(name)),
            Kind::PropertyAccessExpression => JSXElementName::MemberExpression(self.jsx_member(name)),
            Kind::ThisKeyword => JSXElementName::ThisExpression(ThisExpression::boxed(self.span(name), ast)),
            _ if self.text(name).starts_with(|ch: char| ch.is_ascii_lowercase()) || self.text(name).contains('-') => {
                JSXElementName::Identifier(ArenaBox::new_in(self.jsx_identifier(name), ast))
            }
            _ => JSXElementName::IdentifierReference(self.reference(name)),
        }
    }

    fn jsx_opening(&self, id: Id) -> ArenaBox<'a, JSXOpeningElement<'a>> {
        let attributes = self.tree.child(id, 2).map_or(&[][..], |attributes| self.tree.children(attributes, 0));
        let attributes = self.list(attributes.iter().map(|id| self.jsx_attribute(*id)));
        JSXOpeningElement::boxed(self.span(id), self.tag_name(id), self.type_arguments(id, 1), attributes, &self.ast)
    }

    fn jsx_attribute(&self, id: Id) -> JSXAttributeItem<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        if self.kind(id) == Kind::JsxSpreadAttribute {
            return JSXAttributeItem::SpreadAttribute(JSXSpreadAttribute::boxed(span, self.child_expression(id, 0), ast));
        }
        let name = match self.tree.child(id, 0) {
            Some(name) if self.kind(name) == Kind::JsxNamespacedName => JSXAttributeName::NamespacedName(self.jsx_namespaced_name(name)),
            Some(name) => JSXAttributeName::Identifier(ArenaBox::new_in(self.jsx_identifier(name), ast)),
            None => JSXAttributeName::Identifier(JSXIdentifier::boxed(span, "", ast)),
        };
        let value = self.tree.child(id, 1).map(|value| match self.kind(value) {
            Kind::StringLiteral => JSXAttributeValue::StringLiteral(ArenaBox::new_in(self.string(value), ast)),
            Kind::JsxExpression => JSXAttributeValue::ExpressionContainer(self.jsx_expression(value)),
            Kind::JsxElement | Kind::JsxSelfClosingElement => JSXAttributeValue::Element(self.jsx_element(value)),
            Kind::JsxFragment => JSXAttributeValue::Fragment(self.jsx_fragment(value)),
            // Several elements without braces.
            _ => {
                let container = JSXExpressionContainer::boxed(self.span(value), self.expression(value).into(), ast);
                JSXAttributeValue::ExpressionContainer(container)
            }
        });
        JSXAttributeItem::Attribute(JSXAttribute::boxed(span, name, value, ast))
    }

    fn jsx_expression(&self, id: Id) -> ArenaBox<'a, JSXExpressionContainer<'a>> {
        let span = self.span(id);
        let empty = || JSXExpression::EmptyExpression(JSXEmptyExpression::boxed(span, &self.ast));
        let expression = self.optional_expression(id, 1).map_or_else(empty, Into::into);
        JSXExpressionContainer::boxed(span, expression, &self.ast)
    }

    fn jsx_element(&self, id: Id) -> ArenaBox<'a, JSXElement<'a>> {
        let ast = &self.ast;
        let span = self.span(id);
        match self.tree.child(id, 0) {
            Some(opening) if self.kind(id) == Kind::JsxElement => {
                let opening = self.jsx_opening(opening);
                let children = self.jsx_children(id);
                let closing = self.tree.child(id, 2).map(|closing| JSXClosingElement::boxed(self.span(closing), self.tag_name(closing), ast));
                JSXElement::boxed(span, opening, children, closing, ast)
            }
            _ => JSXElement::boxed(span, self.jsx_opening(id), self.list([]), NONE, ast),
        }
    }

    fn jsx_fragment(&self, id: Id) -> ArenaBox<'a, JSXFragment<'a>> {
        let part = |slot: usize| self.tree.child(id, slot).map_or(Span::default(), |part| self.span(part));
        let (opening, closing) = (JSXOpeningFragment::new(part(0), &self.ast), JSXClosingFragment::new(part(2), &self.ast));
        JSXFragment::boxed(self.span(id), opening, self.jsx_children(id), closing, &self.ast)
    }

    fn jsx_children(&self, id: Id) -> ArenaVec<'a, JSXChild<'a>> {
        let ast = &self.ast;
        self.list(self.tree.children(id, 1).iter().map(|id| {
            let span = self.span(*id);
            match self.kind(*id) {
                Kind::JsxText => JSXChild::Text(JSXText::boxed(span, self.text(*id), Some(self.raw(span).into()), ast)),
                Kind::JsxExpression if self.tree.child(*id, 0).is_some() => {
                    JSXChild::Spread(JSXSpreadChild::boxed(span, self.child_expression(*id, 1), ast))
                }
                Kind::JsxExpression => JSXChild::ExpressionContainer(self.jsx_expression(*id)),
                Kind::JsxFragment => JSXChild::Fragment(self.jsx_fragment(*id)),
                _ => JSXChild::Element(self.jsx_element(*id)),
            }
        }))
    }
}
