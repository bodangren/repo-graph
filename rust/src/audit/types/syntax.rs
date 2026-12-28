//! Types of type annotations and expressions.

use super::lattice::{Type, union};
use super::names::Meaning;
use super::{NodeRef, Project, Scope};
use crate::js;
use oxc_ast::AstKind;
use oxc_ast::ast::*;

fn literal(is_truthy: bool) -> Type {
    if is_truthy { Type::Solid } else { Type::Falsy }
}

impl<'a> Project<'a> {
    /// Type of a type annotation.
    pub(super) fn type_of_node(&self, scope: Scope, node: &'a TSType<'a>) -> Type {
        match node {
            TSType::TSVoidKeyword(_) => Type::Void,
            TSType::TSUndefinedKeyword(_) => Type::Undefined,
            TSType::TSNullKeyword(_) => Type::Null,
            TSType::TSNeverKeyword(_) => Type::Never,
            TSType::TSBooleanKeyword(_)
            | TSType::TSNumberKeyword(_)
            | TSType::TSStringKeyword(_)
            | TSType::TSBigIntKeyword(_)
            | TSType::TSTemplateLiteralType(_) => Type::Scalar,
            TSType::TSSymbolKeyword(_)
            | TSType::TSObjectKeyword(_)
            | TSType::TSConstructorType(_)
            | TSType::TSArrayType(_)
            | TSType::TSMappedType(_) => Type::Solid,
            TSType::TSLiteralType(value) => literal(match &value.literal {
                TSLiteral::BooleanLiteral(value) => value.value,
                TSLiteral::StringLiteral(value) => !value.value.is_empty(),
                TSLiteral::NumericLiteral(value) => value.value != 0.0,
                _ => true,
            }),
            TSType::TSParenthesizedType(inner) => self.type_of_node(scope, &inner.type_annotation),
            TSType::TSUnionType(parts) => union(parts.types.iter().map(|part| self.type_of_node(scope, part)).collect(), false),
            TSType::TSIntersectionType(parts) => {
                let parts: Vec<Type> = parts.types.iter().map(|part| self.type_of_node(scope, part)).collect();
                if parts.contains(&Type::Never) {
                    Type::Never
                } else if parts.iter().any(|part| matches!(part, Type::Any | Type::PromiseVoid)) {
                    Type::Any
                } else {
                    Type::Intersection(parts)
                }
            }
            TSType::TSFunctionType(function) => Type::Node(scope.at(&function.node_id)),
            TSType::TSTypeLiteral(literal) => Type::Node(scope.at(&literal.node_id)),
            TSType::TSTupleType(tuple) => Type::Node(scope.at(&tuple.node_id)),
            TSType::TSTypePredicate(predicate) => {
                if predicate.asserts { Type::Void } else { Type::Scalar }
            }
            TSType::TSTypeOperatorType(operator) => match operator.operator {
                TSTypeOperatorOperator::Readonly => self.type_of_node(scope, &operator.type_annotation),
                _ => Type::Scalar,
            },
            TSType::TSIndexedAccessType(access) => {
                let TSType::TSLiteralType(index) = &access.index_type else { return Type::Any };
                let object = || self.type_of_node(scope, &access.object_type);
                match &index.literal {
                    TSLiteral::StringLiteral(name) => self.member(object(), &name.value),
                    TSLiteral::NumericLiteral(position) => self.member(object(), &js::number_to_string(position.value)),
                    _ => Type::Any,
                }
            }
            TSType::TSTypeQuery(query) => match &query.expr_name {
                TSTypeQueryExprName::IdentifierReference(name) => self.lookup(scope.at(&name.node_id), &name.name, Meaning::Value),
                TSTypeQueryExprName::QualifiedName(name) => self.member(self.entity(scope, &name.left), &name.right.name),
                _ => Type::Any,
            },
            TSType::TSTypeReference(reference) => self.type_reference(scope, reference),
            _ => Type::Any,
        }
    }

    /// Value of the left side of a qualified name.
    fn entity(&self, scope: Scope, name: &'a TSTypeName<'a>) -> Type {
        match name {
            TSTypeName::IdentifierReference(name) => self.lookup(scope.at(&name.node_id), &name.name, Meaning::Value),
            TSTypeName::QualifiedName(name) => self.member(self.entity(scope, &name.left), &name.right.name),
            TSTypeName::ThisExpression(_) => Type::Any,
        }
    }

    fn type_reference(&self, scope: Scope, reference: &'a TSTypeReference<'a>) -> Type {
        let arguments = self.type_arguments(scope, &reference.type_arguments);
        let meaning = Meaning::Type(&arguments);
        match &reference.type_name {
            TSTypeName::IdentifierReference(name) => self.find(scope.at(&reference.node_id), &name.name, meaning).unwrap_or_else(|| {
                if name.name == "Promise" && arguments == [Type::Void] { Type::PromiseVoid } else { Type::Any }
            }),
            TSTypeName::QualifiedName(name) => match self.entity(scope, &name.left) {
                Type::Node(container) => self.exported(container, &name.right.name, meaning).unwrap_or(Type::Any),
                _ => Type::Any,
            },
            TSTypeName::ThisExpression(_) => Type::Any,
        }
    }

    /// Type of `this` at a node.
    fn this(&self, from: NodeRef) -> Type {
        let tree = &self.files[from.scope.file].tree;
        let parent = |index: u32| tree.entries[index as usize].parent;
        let mut current = from.index;
        while current != 0 {
            current = parent(current);
            let is_static = match tree.kind(current) {
                AstKind::MethodDefinition(method) => method.r#static,
                AstKind::PropertyDefinition(property) => property.r#static,
                AstKind::StaticBlock(_) => true,
                AstKind::ObjectProperty(property) if property.method || property.kind != PropertyKind::Init => {
                    return Type::Node(from.sibling(parent(current)));
                }
                AstKind::Function(function) => {
                    if let Some(this) = &function.this_param {
                        return this.type_annotation.as_ref().map_or(Type::Any, |annotation| self.type_of_node(from.scope, &annotation.type_annotation));
                    }
                    if matches!(tree.kind(parent(current)), AstKind::MethodDefinition(_) | AstKind::ObjectProperty(_)) {
                        continue;
                    }
                    return Type::Any;
                }
                _ => continue,
            };
            while !matches!(tree.kind(current), AstKind::Class(_)) {
                current = parent(current);
            }
            let class = from.sibling(current);
            return if is_static { Type::Node(class) } else { Type::Instance(class) };
        }
        Type::Any
    }

    /// Type of an expression.
    pub(super) fn expression(&self, scope: Scope, expression: &'a Expression<'a>) -> Type {
        match expression {
            Expression::Identifier(name) if name.name == "undefined" => Type::Undefined,
            Expression::Identifier(name) => self.lookup(scope.at(&name.node_id), &name.name, Meaning::Value),
            Expression::ThisExpression(this) => self.this(scope.at(&this.node_id)),
            Expression::NullLiteral(_) => Type::Null,
            Expression::BooleanLiteral(value) => literal(value.value),
            Expression::StringLiteral(value) => literal(!value.value.is_empty()),
            Expression::NumericLiteral(value) => literal(value.value != 0.0),
            Expression::BigIntLiteral(_) | Expression::RegExpLiteral(_) | Expression::ArrayExpression(_) => Type::Solid,
            Expression::ObjectExpression(object) => Type::Node(scope.at(&object.node_id)),
            Expression::FunctionExpression(function) => Type::Node(scope.at(&function.node_id)),
            Expression::ArrowFunctionExpression(arrow) => Type::Node(scope.at(&arrow.node_id)),
            Expression::ClassExpression(class) => Type::Node(scope.at(&class.node_id)),
            Expression::ParenthesizedExpression(inner) => self.expression(scope, &inner.expression),
            Expression::TSSatisfiesExpression(inner) => self.expression(scope, &inner.expression),
            Expression::TSInstantiationExpression(inner) => self.expression(scope, &inner.expression),
            Expression::TSAsExpression(cast) => self.cast(scope, &cast.type_annotation, &cast.expression),
            Expression::TSTypeAssertion(cast) => self.cast(scope, &cast.type_annotation, &cast.expression),
            Expression::SequenceExpression(sequence) => sequence.expressions.last().map_or(Type::Any, |last| self.expression(scope, last)),
            Expression::AwaitExpression(wait) => match self.expression(scope, &wait.argument) {
                Type::PromiseVoid => Type::Any,
                other => other,
            },
            Expression::AssignmentExpression(assignment) if assignment.operator.is_assign() => self.expression(scope, &assignment.right),
            Expression::ConditionalExpression(choice) => {
                union(vec![self.expression(scope, &choice.consequent), self.expression(scope, &choice.alternate)], true)
            }
            Expression::LogicalExpression(logical) => self.logical(scope, logical),
            Expression::UnaryExpression(unary) => self.unary(scope, unary),
            Expression::AssignmentExpression(_)
            | Expression::BinaryExpression(_)
            | Expression::UpdateExpression(_)
            | Expression::TemplateLiteral(_)
            | Expression::PrivateInExpression(_) => Type::Scalar,
            Expression::NewExpression(creation) => self.construct(scope, creation),
            Expression::TaggedTemplateExpression(tagged) => self.call(self.expression(scope, &tagged.tag), scope, &[], &tagged.type_arguments),
            Expression::Super(base) => match self.this(scope.at(&base.node_id)) {
                Type::Instance(class) => self.base_class(class).map_or(Type::Any, Type::Instance),
                Type::Node(class) => self.base_class(class).map_or(Type::Any, Type::Node),
                _ => Type::Any,
            },
            Expression::ChainExpression(chain) => {
                let mut stops = false;
                let found = match &chain.expression {
                    ChainElement::CallExpression(call) => self.call_link(scope, call, &mut stops),
                    ChainElement::TSNonNullExpression(inner) => self.link(scope, &inner.expression, &mut stops).without_nullish(),
                    element => element.as_member_expression().map_or(Type::Any, |member| self.member_link(scope, member, &mut stops)),
                };
                found.or_undefined(stops)
            }
            Expression::CallExpression(_)
            | Expression::TSNonNullExpression(_)
            | Expression::StaticMemberExpression(_)
            | Expression::ComputedMemberExpression(_)
            | Expression::PrivateFieldExpression(_) => self.link(scope, expression, &mut false),
            _ => Type::Any,
        }
    }

    fn cast(&self, scope: Scope, target: &'a TSType<'a>, inner: &'a Expression<'a>) -> Type {
        if target.is_const_type_reference() { self.expression(scope, inner) } else { self.type_of_node(scope, target) }
    }

    /// Type of a link in a chain; `stops` records an optional link whose object can be nullish.
    fn link(&self, scope: Scope, expression: &'a Expression<'a>, stops: &mut bool) -> Type {
        match expression {
            Expression::CallExpression(call) => self.call_link(scope, call, stops),
            Expression::TSNonNullExpression(inner) => self.link(scope, &inner.expression, stops).without_nullish(),
            other => match other.as_member_expression() {
                Some(member) => self.member_link(scope, member, stops),
                None => self.expression(scope, other),
            },
        }
    }

    fn call_link(&self, scope: Scope, call: &'a CallExpression<'a>, stops: &mut bool) -> Type {
        let callee = optional_link(self.link(scope, &call.callee, stops), call.optional, stops);
        self.call(callee, scope, &call.arguments, &call.type_arguments)
    }

    fn member_link(&self, scope: Scope, member: &'a MemberExpression<'a>, stops: &mut bool) -> Type {
        let object = optional_link(self.link(scope, member.object(), stops), member.optional(), stops);
        let name = match member {
            MemberExpression::PrivateFieldExpression(field) => Some(format!("#{}", field.field.name)),
            MemberExpression::StaticMemberExpression(member) => Some(member.property.name.to_string()),
            MemberExpression::ComputedMemberExpression(member) => match &member.expression {
                Expression::NumericLiteral(index) => Some(js::number_to_string(index.value)),
                _ => member.static_property_name().map(|name| name.to_string()),
            },
        };
        name.map_or(Type::Any, |name| self.member(object, &name))
    }

    fn logical(&self, scope: Scope, logical: &'a LogicalExpression<'a>) -> Type {
        let left = self.expression(scope, &logical.left);
        let right = || self.expression(scope, &logical.right);
        let is_nullish = |part: &Type| matches!(part, Type::Undefined | Type::Null | Type::Void);
        match logical.operator {
            LogicalOperator::And if left.can_be_truthy() => union(vec![left.falsy_part(), right()], false),
            LogicalOperator::Or if left.clone().falsy_part() != Type::Never => union(vec![left.filter(Type::can_be_truthy), right()], true),
            LogicalOperator::Coalesce if left == Type::Any || left.clone().filter(is_nullish) != Type::Never => {
                union(vec![left.filter(|part| !is_nullish(part)), right()], true)
            }
            _ => left,
        }
    }

    fn unary(&self, scope: Scope, unary: &'a UnaryExpression<'a>) -> Type {
        match unary.operator {
            UnaryOperator::Void => Type::Undefined,
            UnaryOperator::Typeof => Type::Solid,
            UnaryOperator::LogicalNot => {
                let operand = self.expression(scope, &unary.argument);
                match (operand.can_be_truthy(), operand.falsy_part() != Type::Never) {
                    (true, false) => Type::Falsy,
                    (false, true) => Type::Solid,
                    _ => Type::Scalar,
                }
            }
            _ => Type::Scalar,
        }
    }
}

/// Object of a link; an optional link continues without `null` and `undefined`.
fn optional_link(object: Type, is_optional: bool, stops: &mut bool) -> Type {
    if !is_optional {
        return object;
    }
    let found = object.clone().without_nullish();
    *stops |= found != object;
    found
}
