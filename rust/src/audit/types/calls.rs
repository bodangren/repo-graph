//! Signatures, overloads, and type arguments.

use super::lattice::{Type, union};
use super::{Key, NodeRef, Project, Scope};
use crate::tree;
use oxc_allocator::Box;
use oxc_ast::AstKind;
use oxc_ast::ast::*;

type Parameters<'a> = Option<Box<'a, TSTypeParameterDeclaration<'a>>>;
type Arguments<'a> = Option<Box<'a, TSTypeParameterInstantiation<'a>>>;

/// The parts of a function that decide its return type.
pub struct Signature<'a> {
    pub annotation: Option<&'a TSType<'a>>,
    pub body: Option<&'a FunctionBody<'a>>,
    pub params: &'a FormalParameters<'a>,
    pub is_expression: bool,
    /// Async functions and generators never return `void`.
    pub is_wrapped: bool,
    type_parameters: &'a Parameters<'a>,
}

impl Signature<'_> {
    fn accepts(&self, arguments: &[Argument]) -> bool {
        let required = self.params.items.iter().filter(|param| !param.optional && param.initializer.is_none()).count();
        let has_spread = arguments.iter().any(Argument::is_spread);
        has_spread || (required <= arguments.len() && (self.params.rest.is_some() || arguments.len() <= self.params.items.len()))
    }
}

impl<'a> Project<'a> {
    pub(super) fn signature(&self, node: NodeRef) -> Option<Signature<'a>> {
        let annotation = |annotation: &'a Option<Box<'a, TSTypeAnnotation<'a>>>| annotation.as_ref().map(|annotation| &annotation.type_annotation);
        let declared = |annotation, params, type_parameters| Signature {
            annotation,
            body: None,
            params,
            is_expression: false,
            is_wrapped: false,
            type_parameters,
        };
        Some(match self.kind(node) {
            AstKind::Function(function) => Signature {
                body: function.body.as_deref(),
                is_wrapped: function.r#async || function.generator,
                ..declared(annotation(&function.return_type), &function.params, &function.type_parameters)
            },
            AstKind::ArrowFunctionExpression(arrow) => Signature {
                body: Some(&arrow.body),
                is_expression: arrow.expression,
                is_wrapped: arrow.r#async,
                ..declared(annotation(&arrow.return_type), &arrow.params, &arrow.type_parameters)
            },
            AstKind::TSFunctionType(function) => declared(Some(&function.return_type.type_annotation), &function.params, &function.type_parameters),
            AstKind::TSMethodSignature(method) => declared(annotation(&method.return_type), &method.params, &method.type_parameters),
            AstKind::TSCallSignatureDeclaration(call) => declared(annotation(&call.return_type), &call.params, &call.type_parameters),
            _ => return None,
        })
    }

    /// The call signatures of a node; the overloads of a function hide its implementation.
    pub(super) fn call_signatures(&self, node: NodeRef) -> Vec<NodeRef> {
        let of_members = |members: &'a [TSSignature<'a>]| {
            let calls = members.iter().filter_map(|member| match member {
                TSSignature::TSCallSignatureDeclaration(call) => Some(node.scope.at(&call.node_id)),
                _ => None,
            });
            calls.collect()
        };
        match self.kind(node) {
            AstKind::TSInterfaceDeclaration(interface) => of_members(&interface.body.body),
            AstKind::TSTypeLiteral(literal) => of_members(&literal.members),
            AstKind::TSMethodSignature(method) => self.overloads(node, |kind| match kind {
                AstKind::TSMethodSignature(other) if other.key.static_name() == method.key.static_name() => Some((&other.node_id, false)),
                _ => None,
            }),
            AstKind::Function(function) => {
                let Some(name) = function.id.as_ref().filter(|_| !function.is_expression()) else { return vec![node] };
                self.overloads(node, |kind| {
                    let other = match kind {
                        AstKind::Function(other) => other,
                        AstKind::ExportNamedDeclaration(ExportNamedDeclaration { declaration: Some(Declaration::FunctionDeclaration(other)), .. }) => other,
                        _ => return None,
                    };
                    (other.id.as_ref()?.name == name.name).then_some((&other.node_id, other.body.is_some()))
                })
            }
            AstKind::ArrowFunctionExpression(_) | AstKind::TSFunctionType(_) | AstKind::TSCallSignatureDeclaration(_) => vec![node],
            _ => Vec::new(),
        }
    }

    /// Nodes next to `node` that `same` accepts, with bodies only when no other form exists.
    fn overloads(&self, node: NodeRef, same: impl Fn(AstKind<'a>) -> Option<(&'a std::cell::Cell<oxc_syntax::node::NodeId>, bool)>) -> Vec<NodeRef> {
        let tree = &self.files[node.scope.file].tree;
        let mut list = tree.entries[node.index as usize].parent;
        if matches!(tree.kind(list), AstKind::ExportNamedDeclaration(_)) {
            list = tree.entries[list as usize].parent;
        }
        let mut index = list + 1;
        let mut found = Vec::new();
        while index < tree.entries[list as usize].end {
            found.extend(same(tree.kind(index)));
            index = tree.entries[index as usize].end;
        }
        let has_overloads = found.iter().any(|(_, has_body)| !has_body);
        found.into_iter().filter(|(_, has_body)| !(has_overloads && *has_body)).map(|(id, _)| node.scope.at(id)).collect()
    }

    /// Result of a call; a value that cannot be called gives `any`.
    pub(super) fn call(&self, callee: Type, scope: Scope, arguments: &'a [Argument<'a>], explicit: &'a Arguments<'a>) -> Type {
        match callee.without_nullish() {
            Type::Union(parts) => union(parts.into_iter().map(|part| self.call(part, scope, arguments, explicit)).collect(), true),
            Type::Intersection(parts) => {
                let callable = parts.into_iter().find(|part| matches!(part, Type::Node(node) if !self.call_signatures(*node).is_empty()));
                callable.map_or(Type::Any, |part| self.call(part, scope, arguments, explicit))
            }
            Type::Node(node) => {
                let signatures = self.call_signatures(node);
                let accepted = signatures.iter().find(|node| self.signature(**node).is_some_and(|signature| signature.accepts(arguments)));
                let Some(node) = accepted.or(signatures.first()).copied() else { return Type::Any };
                let Some(signature) = self.signature(node) else { return Type::Any };
                let inside = self.with_inferred(node.scope, signature.type_parameters, signature.params, scope, arguments, explicit);
                self.return_type(NodeRef { scope: inside, ..node })
            }
            _ => Type::Any,
        }
    }

    /// Instance that `new` creates.
    pub(super) fn construct(&self, scope: Scope, creation: &'a NewExpression<'a>) -> Type {
        let Type::Node(node) = self.expression(scope, &creation.callee) else { return Type::Any };
        let AstKind::Class(class) = self.kind(node) else { return Type::Any };
        let constructor = class.body.body.iter().find_map(|element| match element {
            ClassElement::MethodDefinition(method) if method.kind == MethodDefinitionKind::Constructor => Some(&*method.value.params),
            _ => None,
        });
        let inside = match constructor {
            Some(params) => self.with_inferred(node.scope, &class.type_parameters, params, scope, &creation.arguments, &creation.type_arguments),
            None => self.with_arguments(node.scope, &class.type_parameters, &self.type_arguments(scope, &creation.type_arguments)),
        };
        Type::Instance(NodeRef { scope: inside, ..node })
    }

    /// Types of written type arguments.
    pub(super) fn type_arguments(&self, scope: Scope, arguments: &'a Arguments<'a>) -> Vec<Type> {
        arguments.iter().flat_map(|arguments| &arguments.params).map(|argument| self.type_of_node(scope, argument)).collect()
    }

    /// The scope inside a generic declaration. A parameter without an argument has its default.
    pub(super) fn with_arguments(&self, scope: Scope, parameters: &'a Parameters<'a>, arguments: &[Type]) -> Scope {
        let Some(parameters) = parameters else { return scope };
        let mut arguments = arguments.iter().cloned();
        let bind = |parameter: &'a TSTypeParameter<'a>| {
            let argument = arguments.next().or_else(|| parameter.default.as_ref().map(|default| self.type_of_node(scope, default)));
            ((scope.file, tree::index_of(&parameter.node_id)), argument.unwrap_or(Type::Any))
        };
        let mut bound: Vec<(Key, Type)> = parameters.params.iter().map(bind).collect();
        let state = &mut self.state.borrow_mut().arguments;
        if scope.arguments > 0 {
            bound.extend(state[scope.arguments - 1].iter().cloned());
        }
        state.push(bound);
        Scope { arguments: state.len(), ..scope }
    }

    /// The argument that a type parameter has in a scope.
    pub(super) fn argument_of(&self, scope: Scope, parameter: Key) -> Option<Type> {
        let state = self.state.borrow();
        let bound = state.arguments.get(scope.arguments.checked_sub(1)?)?;
        bound.iter().find(|(key, _)| *key == parameter).map(|(_, argument)| argument.clone())
    }

    fn with_inferred(
        &self,
        declared: Scope,
        parameters: &'a Parameters<'a>,
        params: &'a FormalParameters<'a>,
        scope: Scope,
        arguments: &'a [Argument<'a>],
        explicit: &'a Arguments<'a>,
    ) -> Scope {
        let Some(list) = parameters else { return declared };
        if explicit.is_some() {
            return self.with_arguments(declared, parameters, &self.type_arguments(scope, explicit));
        }
        let pairs = || params.items.iter().zip(arguments);
        let inferred = list.params.iter().map(|parameter| {
            let found = pairs().find_map(|(param, argument)| {
                let target = &param.type_annotation.as_ref()?.type_annotation;
                self.infer(&parameter.name.name, declared, target, &|| argument.as_expression().map_or(Type::Any, |value| self.expression(scope, value)))
            });
            found.unwrap_or(Type::Any)
        });
        self.with_arguments(declared, parameters, &inferred.collect::<Vec<_>>())
    }

    /// Match an argument against a parameter type that mentions a type parameter directly or as a callback result.
    fn infer(&self, name: &str, declared: Scope, target: &'a TSType<'a>, source: &dyn Fn() -> Type) -> Option<Type> {
        match target {
            TSType::TSParenthesizedType(inner) => self.infer(name, declared, &inner.type_annotation, source),
            TSType::TSTypeReference(reference) => {
                let is_parameter = matches!(&reference.type_name, TSTypeName::IdentifierReference(target) if target.name == name);
                is_parameter.then(source)
            }
            TSType::TSUnionType(parts) => parts.types.iter().find_map(|part| {
                let found = self.infer(name, declared, part, source)?;
                let others = parts.types.iter().filter(|other| !std::ptr::eq(*other, part)).map(|other| self.type_of_node(declared, other));
                let others = union(others.collect(), false);
                Some(found.filter(|part| !others.has(part)))
            }),
            TSType::TSFunctionType(function) => self.infer(name, declared, &function.return_type.type_annotation, &|| match source().without_nullish() {
                Type::Node(node) => self.call_signatures(node).first().map_or(Type::Any, |signature| self.return_type(*signature)),
                _ => Type::Any,
            }),
            _ => None,
        }
    }
}
