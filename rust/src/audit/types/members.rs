//! Members of objects, classes, interfaces, tuples, and namespaces.

use super::lattice::{Type, union};
use super::names::{Meaning, key_name};
use super::{NodeRef, Project, Scope};
use oxc_ast::AstKind;
use oxc_ast::ast::*;

/// Element of a tuple without its label, with whether it can be missing.
fn tuple_element<'a>(element: &'a TSTupleElement<'a>) -> Option<(&'a TSType<'a>, bool)> {
    match element {
        TSTupleElement::TSOptionalType(inner) => Some((&inner.type_annotation, true)),
        TSTupleElement::TSRestType(_) => None,
        other => match other.as_ts_type()? {
            TSType::TSNamedTupleMember(named) => {
                let (inner, is_optional) = tuple_element(&named.element_type)?;
                Some((inner, is_optional || named.optional))
            }
            inner => Some((inner, false)),
        },
    }
}

impl<'a> Project<'a> {
    /// Type of a property; a property that does not exist is an error and has the type `any`.
    pub(super) fn member(&self, object: Type, name: &str) -> Type {
        self.find_member(object, name).unwrap_or(Type::Any)
    }

    /// Run an inherited or forwarded lookup unless the same one is running already.
    pub(super) fn once(&self, node: NodeRef, name: &str, search: impl FnOnce() -> Option<Type>) -> Option<Type> {
        let lookup = (node.key(), name.to_string());
        if self.state.borrow().lookups.contains(&lookup) {
            return None;
        }
        self.state.borrow_mut().lookups.push(lookup);
        let found = search();
        self.state.borrow_mut().lookups.pop();
        found
    }

    fn find_member(&self, object: Type, name: &str) -> Option<Type> {
        match object.without_nullish() {
            Type::Union(parts) => {
                let members: Option<Vec<Type>> = parts.into_iter().map(|part| self.find_member(part, name)).collect();
                members.map(|members| union(members, false))
            }
            Type::Intersection(parts) => parts.into_iter().find_map(|part| self.find_member(part, name)),
            Type::Instance(class) => self.class_member(class, name, false),
            Type::Node(node) => match self.kind(node) {
                AstKind::TSInterfaceDeclaration(interface) => self.signature_member(node.scope, &interface.body.body, name).or_else(|| {
                    self.once(node, name, || {
                        interface.extends.iter().find_map(|heritage| {
                            let Expression::Identifier(base) = &heritage.expression else { return None };
                            let arguments = self.type_arguments(node.scope, &heritage.type_arguments);
                            self.find_member(self.find(node.scope.at(&base.node_id), &base.name, Meaning::Type(&arguments))?, name)
                        })
                    })
                }),
                AstKind::TSTypeLiteral(literal) => self.signature_member(node.scope, &literal.members, name),
                AstKind::TSTupleType(tuple) => {
                    let (element, is_optional) = tuple_element(tuple.element_types.get(name.parse::<usize>().ok()?)?)?;
                    Some(self.type_of_node(node.scope, element).or_undefined(is_optional))
                }
                AstKind::ObjectExpression(object) => self.object_member(node.scope, object, name),
                AstKind::Class(_) => self.class_member(node, name, true),
                AstKind::Program(_) | AstKind::TSModuleDeclaration(_) => self.exported(node, name, Meaning::Value),
                _ => None,
            },
            _ => None,
        }
    }

    fn signature_member(&self, scope: Scope, members: &'a [TSSignature<'a>], name: &str) -> Option<Type> {
        let is_named = |key: &PropertyKey<'a>, computed| key_name(key, computed).is_some_and(|key| key == name);
        let named = members.iter().find_map(|member| match member {
            TSSignature::TSPropertySignature(property) if is_named(&property.key, property.computed) => {
                let declared = property.type_annotation.as_ref().map_or(Type::Any, |annotation| self.type_of_node(scope, &annotation.type_annotation));
                Some(declared.or_undefined(property.optional))
            }
            TSSignature::TSMethodSignature(method) if is_named(&method.key, method.computed) => {
                let node = scope.at(&method.node_id);
                Some(match method.kind {
                    TSMethodSignatureKind::Method => Type::Node(node).or_undefined(method.optional),
                    TSMethodSignatureKind::Get => self.return_type(node),
                    TSMethodSignatureKind::Set => Type::Any,
                })
            }
            _ => None,
        });
        named.or_else(|| {
            members.iter().find_map(|member| match member {
                TSSignature::TSIndexSignature(index) => Some(self.type_of_node(scope, &index.type_annotation.type_annotation)),
                _ => None,
            })
        })
    }

    fn object_member(&self, scope: Scope, object: &'a ObjectExpression<'a>, name: &str) -> Option<Type> {
        object.properties.iter().rev().find_map(|property| match property {
            ObjectPropertyKind::ObjectProperty(property) => {
                if key_name(&property.key, property.computed)? != name {
                    return None;
                }
                match (property.kind, self.expression(scope, &property.value)) {
                    (PropertyKind::Get, Type::Node(getter)) => Some(self.return_type(getter)),
                    (PropertyKind::Set, _) => None,
                    (_, value) => Some(value),
                }
            }
            ObjectPropertyKind::SpreadProperty(spread) => match self.expression(scope, &spread.argument) {
                Type::Any | Type::PromiseVoid => Some(Type::Any),
                other => self.find_member(other, name),
            },
        })
    }

    fn class_member(&self, class: NodeRef, name: &str, is_static: bool) -> Option<Type> {
        let AstKind::Class(definition) = self.kind(class) else { return None };
        let scope = class.scope;
        let written = |annotation: &'a Option<oxc_allocator::Box<'a, TSTypeAnnotation<'a>>>, value: Option<&'a Expression<'a>>| match (annotation, value) {
            (Some(annotation), _) => self.type_of_node(scope, &annotation.type_annotation),
            (None, Some(value)) => self.expression(scope, value),
            (None, None) => Type::Any,
        };
        let own = definition.body.body.iter().find_map(|element| match element {
            ClassElement::MethodDefinition(method) if method.kind == MethodDefinitionKind::Constructor => {
                let properties = method.value.params.items.iter().filter(|param| !is_static && (param.accessibility.is_some() || param.readonly));
                properties.into_iter().find_map(|param| {
                    let declared = || written(&param.type_annotation, param.initializer.as_deref()).or_undefined(param.optional);
                    self.bound(scope, &param.pattern, &declared, name)
                })
            }
            ClassElement::MethodDefinition(method) if method.r#static == is_static && key_name(&method.key, method.computed)? == name => {
                let node = scope.at(&method.value.node_id);
                match method.kind {
                    MethodDefinitionKind::Get => Some(self.return_type(node)),
                    MethodDefinitionKind::Set => None,
                    _ => Some(Type::Node(node).or_undefined(method.optional)),
                }
            }
            ClassElement::PropertyDefinition(property) if property.r#static == is_static && key_name(&property.key, property.computed)? == name => {
                Some(written(&property.type_annotation, property.value.as_ref()).or_undefined(property.optional))
            }
            _ => None,
        });
        own.or_else(|| self.once(class, name, || self.class_member(self.base_class(class)?, name, is_static)))
    }

    /// The class that a class extends, inside the type arguments it gives.
    pub(super) fn base_class(&self, class: NodeRef) -> Option<NodeRef> {
        let AstKind::Class(definition) = self.kind(class) else { return None };
        let Type::Node(base) = self.expression(class.scope, definition.super_class.as_ref()?) else { return None };
        let AstKind::Class(declared) = self.kind(base) else { return None };
        let arguments = self.type_arguments(class.scope, &definition.super_type_arguments);
        Some(NodeRef { scope: self.with_arguments(base.scope, &declared.type_parameters, &arguments), ..base })
    }
}
