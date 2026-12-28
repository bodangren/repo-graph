//! Types and the members of object types.

use super::*;

impl<'a> Converter<'_, 'a> {
    /// A type that holds an expression.
    pub(super) fn carrier(&self, expression: Expression<'a>) -> TSType<'a> {
        let span = expression.span();
        let property = TSPropertySignature::boxed(span, true, false, false, expression.into(), NONE, &self.ast);
        TSType::TSTypeLiteral(TSTypeLiteral::boxed(span, self.list([TSSignature::TSPropertySignature(property)]), &self.ast))
    }

    /// A type with expressions that TypeScript has at other places of the same node.
    fn with_carriers(&self, span: Span, kept: Option<TSType<'a>>, expressions: Vec<Expression<'a>>) -> TSType<'a> {
        let types = kept.into_iter().chain(expressions.into_iter().map(|expression| self.carrier(expression)));
        TSType::TSIntersectionType(TSIntersectionType::boxed(span, self.list(types), &self.ast))
    }

    pub(super) fn child_type(&self, id: Id, slot: usize) -> TSType<'a> {
        self.optional_type(id, slot).unwrap_or_else(|| {
            let end = self.span(id).end;
            TSType::TSAnyKeyword(TSAnyKeyword::boxed(Span::new(end, end), &self.ast))
        })
    }

    pub(super) fn optional_type(&self, id: Id, slot: usize) -> Option<TSType<'a>> {
        self.tree.child(id, slot).map(|child| self.ts_type(child))
    }

    pub(super) fn annotation(&self, id: Id, slot: usize) -> Option<ArenaBox<'a, TSTypeAnnotation<'a>>> {
        self.optional_type(id, slot).map(|annotation| TSTypeAnnotation::boxed(annotation.span(), annotation, &self.ast))
    }

    fn required_annotation(&self, id: Id, slot: usize) -> ArenaBox<'a, TSTypeAnnotation<'a>> {
        let annotation = self.child_type(id, slot);
        TSTypeAnnotation::boxed(annotation.span(), annotation, &self.ast)
    }

    fn list_span(&self, list: List) -> Span {
        let (start, end) = self.tree.list_range(list);
        Span::new(start as u32, end as u32)
    }

    pub(super) fn type_arguments(&self, id: Id, slot: usize) -> Option<ArenaBox<'a, TSTypeParameterInstantiation<'a>>> {
        self.type_arguments_with(id, slot, Vec::new())
    }

    /// Type arguments and expressions without a place of their own.
    pub(super) fn type_arguments_with(
        &self,
        id: Id,
        slot: usize,
        expressions: Vec<Expression<'a>>,
    ) -> Option<ArenaBox<'a, TSTypeParameterInstantiation<'a>>> {
        let list = self.tree.list(id, slot);
        if list.is_none() && expressions.is_empty() {
            return None;
        }
        let span = list.map_or(self.span(id), |list| self.list_span(list));
        let types = self.tree.children(id, slot).iter().map(|id| self.ts_type(*id));
        let types = self.list(types.chain(expressions.into_iter().map(|expression| self.carrier(expression))));
        Some(TSTypeParameterInstantiation::boxed(span, types, &self.ast))
    }

    pub(super) fn type_parameters(&self, id: Id, slot: usize) -> Option<ArenaBox<'a, TSTypeParameterDeclaration<'a>>> {
        let list = self.tree.list(id, slot)?;
        let parameters = self.list(self.tree.items(list).iter().map(|id| self.type_parameter(*id)));
        Some(TSTypeParameterDeclaration::boxed(self.list_span(list), parameters, &self.ast))
    }

    fn type_parameter(&self, id: Id) -> TSTypeParameter<'a> {
        let modifiers = self.tree.children(id, 0);
        let name = self.tree.child(id, 1).map_or_else(|| BindingIdentifier::new(Span::default(), "", &self.ast), |name| self.binding(name));
        let constraint = self.optional_type(id, 2).or_else(|| Some(self.carrier(self.optional_expression(id, 4)?)));
        let (is_in, is_out, is_const) =
            (self.has(modifiers, Kind::InKeyword), self.has(modifiers, Kind::OutKeyword), self.has(modifiers, Kind::ConstKeyword));
        TSTypeParameter::new(self.span(id), name, constraint, self.optional_type(id, 3), is_in, is_out, is_const, &self.ast)
    }

    /// A dotted name in a type, or the empty name in place of any other expression.
    pub(super) fn type_name(&self, id: Id) -> Option<TSTypeName<'a>> {
        let ast = &self.ast;
        Some(match self.kind(id) {
            Kind::Identifier => TSTypeName::IdentifierReference(self.reference(id)),
            Kind::ThisKeyword => TSTypeName::ThisExpression(ThisExpression::boxed(self.span(id), ast)),
            Kind::QualifiedName => {
                let left = self.type_name(self.tree.child(id, 0)?)?;
                TSTypeName::QualifiedName(TSQualifiedName::boxed(self.span(id), left, self.identifier_name(self.tree.child(id, 1)?), ast))
            }
            Kind::PropertyAccessExpression => {
                let left = self.type_name(self.tree.child(id, 0)?)?;
                TSTypeName::QualifiedName(TSQualifiedName::boxed(self.span(id), left, self.identifier_name(self.tree.child(id, 2)?), ast))
            }
            _ => return None,
        })
    }

    fn child_type_name(&self, id: Id, slot: usize) -> TSTypeName<'a> {
        let name = self.tree.child(id, slot).and_then(|name| self.type_name(name));
        name.unwrap_or_else(|| TSTypeName::IdentifierReference(IdentifierReference::boxed(self.span(id), "", &self.ast)))
    }

    fn import_qualifier(&self, id: Id) -> Option<TSImportTypeQualifier<'a>> {
        let ast = &self.ast;
        if self.kind(id) != Kind::QualifiedName {
            return Some(TSImportTypeQualifier::Identifier(ArenaBox::new_in(self.identifier_name(id), ast)));
        }
        let left = self.import_qualifier(self.tree.child(id, 0)?)?;
        let right = self.identifier_name(self.tree.child(id, 1)?);
        Some(TSImportTypeQualifier::QualifiedName(TSImportTypeQualifiedName::boxed(self.span(id), left, right, ast)))
    }

    fn import_type(&self, id: Id) -> TSType<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let argument = self.tree.child(id, 0);
        let literal = argument
            .filter(|argument| self.kind(*argument) == Kind::LiteralType)
            .and_then(|argument| self.tree.child(argument, 0))
            .filter(|literal| self.kind(*literal) == Kind::StringLiteral);
        let source = literal.map_or_else(|| StringLiteral::new(span, "", None, ast), |literal| self.string(literal));
        let qualifier = self.tree.child(id, 2).and_then(|qualifier| self.import_qualifier(qualifier));
        let is_query = self.tree.node(id).flags & tree::TYPE_OF != 0;
        let start = if is_query { skip_trivia(self.tree.source, span.start as usize + "typeof".len()) as u32 } else { span.start };
        let import = TSImportType::boxed(Span::new(start, span.end), source, NONE, qualifier, self.type_arguments(id, 3), ast);
        let mut result = if is_query {
            TSType::TSTypeQuery(TSTypeQuery::boxed(span, TSTypeQueryExprName::TSImportType(import), NONE, ast))
        } else {
            TSType::TSImportType(import)
        };
        if let Some(argument) = argument.filter(|_| literal.is_none()) {
            let types = self.list([result, self.ts_type(argument)]);
            result = TSType::TSIntersectionType(TSIntersectionType::boxed(span, types, ast));
        }
        result
    }

    fn literal_type(&self, id: Id) -> TSType<'a> {
        let span = self.span(id);
        let literal = match self.child_expression(id, 0) {
            Expression::NullLiteral(_) => return TSType::TSNullKeyword(TSNullKeyword::boxed(span, &self.ast)),
            Expression::BooleanLiteral(literal) => TSLiteral::BooleanLiteral(literal),
            Expression::NumericLiteral(literal) => TSLiteral::NumericLiteral(literal),
            Expression::BigIntLiteral(literal) => TSLiteral::BigIntLiteral(literal),
            Expression::StringLiteral(literal) => TSLiteral::StringLiteral(literal),
            Expression::TemplateLiteral(literal) => TSLiteral::TemplateLiteral(literal),
            Expression::UnaryExpression(literal) => TSLiteral::UnaryExpression(literal),
            other => return self.carrier(other),
        };
        TSType::TSLiteralType(TSLiteralType::boxed(span, literal, &self.ast))
    }

    fn mapped_type(&self, id: Id) -> TSType<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let modifier = |slot: usize| {
            self.tree.child(id, slot).map(|token| match self.kind(token) {
                Kind::PlusToken => TSMappedTypeModifierOperator::Plus,
                Kind::MinusToken => TSMappedTypeModifierOperator::Minus,
                _ => TSMappedTypeModifierOperator::True,
            })
        };
        let parameter = self.tree.child(id, 1);
        let name = parameter.and_then(|parameter| self.tree.child(parameter, 1));
        let key = name.map_or_else(|| BindingIdentifier::new(Span::default(), "", ast), |name| self.binding(name));
        let constraint = self.child_type(parameter.unwrap_or(id), if parameter.is_some() { 2 } else { usize::MAX });
        let (name_type, annotation) = (self.optional_type(id, 2), self.optional_type(id, 4));
        let mapped = TSMappedType::boxed(span, key, constraint, name_type, annotation, modifier(3), modifier(0), ast);
        let members = self.members(id, 5);
        if members.is_empty() {
            return TSType::TSMappedType(mapped);
        }
        // oxc has no members after the mapped property, which TypeScript reports as an error.
        let members = TSType::TSTypeLiteral(TSTypeLiteral::boxed(span, members, ast));
        TSType::TSIntersectionType(TSIntersectionType::boxed(span, self.list([TSType::TSMappedType(mapped), members]), ast))
    }

    fn tuple_element(&self, id: Id) -> TSTupleElement<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        match self.kind(id) {
            Kind::RestType => TSTupleElement::TSRestType(TSRestType::boxed(span, self.child_type(id, 0), ast)),
            Kind::OptionalType => TSTupleElement::TSOptionalType(TSOptionalType::boxed(span, self.child_type(id, 0), ast)),
            Kind::NamedTupleMember => {
                let member = self.named_tuple_member(id);
                if self.tree.child(id, 0).is_some() {
                    TSTupleElement::TSRestType(TSRestType::boxed(span, member, ast))
                } else {
                    member.into()
                }
            }
            _ => self.ts_type(id).into(),
        }
    }

    fn named_tuple_member(&self, id: Id) -> TSType<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let label = self.tree.child(id, 1).map_or_else(|| IdentifierName::new(span, "", ast), |name| self.identifier_name(name));
        let element = self.tree.child(id, 3).map_or_else(|| self.child_type(id, 3).into(), |element| self.tuple_element(element));
        TSType::TSNamedTupleMember(TSNamedTupleMember::boxed(span, label, element, self.tree.child(id, 2).is_some(), ast))
    }

    fn function_type(&self, id: Id, modifiers: &[Id], first_slot: usize) -> TSType<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let parameters = self.tree.list(id, first_slot + 1);
        let type_parameters = self.type_parameters(id, first_slot);
        let return_type = self.required_annotation(id, first_slot + 2);
        if self.kind(id) == Kind::ConstructorType {
            let (_, parameters) = self.parameters(parameters, FormalParameterKind::Signature, false);
            let is_abstract = self.has(modifiers, Kind::AbstractKeyword);
            return TSType::TSConstructorType(TSConstructorType::boxed(span, is_abstract, type_parameters, parameters, return_type, ast));
        }
        let (this, parameters) = self.parameters(parameters, FormalParameterKind::Signature, true);
        TSType::TSFunctionType(TSFunctionType::boxed(span, type_parameters, this, parameters, return_type, ast))
    }

    fn keyword_type(&self, id: Id) -> Option<TSType<'a>> {
        let ast = &self.ast;
        let span = self.span(id);
        Some(match self.kind(id) {
            Kind::AnyKeyword => TSType::TSAnyKeyword(TSAnyKeyword::boxed(span, ast)),
            Kind::UnknownKeyword => TSType::TSUnknownKeyword(TSUnknownKeyword::boxed(span, ast)),
            Kind::StringKeyword => TSType::TSStringKeyword(TSStringKeyword::boxed(span, ast)),
            Kind::NumberKeyword => TSType::TSNumberKeyword(TSNumberKeyword::boxed(span, ast)),
            Kind::BigIntKeyword => TSType::TSBigIntKeyword(TSBigIntKeyword::boxed(span, ast)),
            Kind::SymbolKeyword => TSType::TSSymbolKeyword(TSSymbolKeyword::boxed(span, ast)),
            Kind::BooleanKeyword => TSType::TSBooleanKeyword(TSBooleanKeyword::boxed(span, ast)),
            Kind::UndefinedKeyword => TSType::TSUndefinedKeyword(TSUndefinedKeyword::boxed(span, ast)),
            Kind::NeverKeyword => TSType::TSNeverKeyword(TSNeverKeyword::boxed(span, ast)),
            Kind::ObjectKeyword => TSType::TSObjectKeyword(TSObjectKeyword::boxed(span, ast)),
            Kind::VoidKeyword => TSType::TSVoidKeyword(TSVoidKeyword::boxed(span, ast)),
            Kind::IntrinsicKeyword => TSType::TSIntrinsicKeyword(TSIntrinsicKeyword::boxed(span, ast)),
            Kind::ThisType => TSType::TSThisType(TSThisType::boxed(span, ast)),
            Kind::JSDocAllType | Kind::JSDocUnknownType | Kind::JSDocNamepathType => {
                TSType::JSDocUnknownType(JSDocUnknownType::boxed(span, ast))
            }
            _ => return None,
        })
    }

    pub(super) fn ts_type(&self, id: Id) -> TSType<'a> {
        if let Some(keyword) = self.keyword_type(id) {
            return keyword;
        }
        let ast = &self.ast;
        let span = self.span(id);
        let postfix = self.tree.node(id).flags & tree::POSTFIX != 0;
        let types = |slot: usize| self.list(self.tree.children(id, slot).iter().map(|id| self.ts_type(*id)));
        match self.kind(id) {
            Kind::TypeReference => {
                TSType::TSTypeReference(TSTypeReference::boxed(span, self.child_type_name(id, 0), self.type_arguments(id, 1), ast))
            }
            Kind::FunctionType | Kind::ConstructorType => self.function_type(id, self.tree.children(id, 0), 1),
            Kind::JSDocFunctionType => {
                let (this, parameters) = self.parameters(self.tree.list(id, 0), FormalParameterKind::Signature, true);
                TSType::TSFunctionType(TSFunctionType::boxed(span, NONE, this, parameters, self.required_annotation(id, 1), ast))
            }
            Kind::TypePredicate => {
                let name = match self.tree.child(id, 1) {
                    Some(name) if self.kind(name) != Kind::ThisType => {
                        TSTypePredicateName::Identifier(ArenaBox::new_in(self.identifier_name(name), ast))
                    }
                    _ => TSTypePredicateName::This(TSThisType::boxed(span, ast)),
                };
                let asserts = self.tree.child(id, 0).is_some();
                TSType::TSTypePredicate(TSTypePredicate::boxed(span, name, asserts, self.annotation(id, 2), ast))
            }
            Kind::TypeQuery => {
                let name = self.child_type_name(id, 0).into();
                TSType::TSTypeQuery(TSTypeQuery::boxed(span, name, self.type_arguments(id, 1), ast))
            }
            Kind::TypeLiteral => TSType::TSTypeLiteral(TSTypeLiteral::boxed(span, self.members(id, 0), ast)),
            Kind::ArrayType => TSType::TSArrayType(TSArrayType::boxed(span, self.child_type(id, 0), ast)),
            Kind::TupleType => {
                let elements = self.list(self.tree.children(id, 0).iter().map(|id| self.tuple_element(*id)));
                TSType::TSTupleType(TSTupleType::boxed(span, elements, ast))
            }
            Kind::UnionType => TSType::TSUnionType(TSUnionType::boxed(span, types(0), ast)),
            Kind::IntersectionType => TSType::TSIntersectionType(TSIntersectionType::boxed(span, types(0), ast)),
            Kind::ConditionalType => {
                let [check, extends, when_true, when_false] = [0, 1, 2, 3].map(|slot| self.child_type(id, slot));
                TSType::TSConditionalType(TSConditionalType::boxed(span, check, extends, when_true, when_false, ast))
            }
            Kind::InferType if self.tree.child(id, 0).is_some() => {
                let parameter = self.tree.child(id, 0).map(|parameter| self.type_parameter(parameter));
                parameter.map_or_else(
                    || self.child_type(id, 0),
                    |parameter| TSType::TSInferType(TSInferType::boxed(span, ArenaBox::new_in(parameter, ast), ast)),
                )
            }
            // JSDoc wrappers have no counterpart. Parentheses hold any type.
            Kind::ParenthesizedType | Kind::JSDocVariadicType | Kind::JSDocOptionalType | Kind::RestType | Kind::OptionalType => {
                TSType::TSParenthesizedType(TSParenthesizedType::boxed(span, self.child_type(id, 0), ast))
            }
            Kind::TypeOperator => {
                let operator = match self.tree.node(id).operator {
                    Kind::KeyOfKeyword => TSTypeOperatorOperator::Keyof,
                    Kind::UniqueKeyword => TSTypeOperatorOperator::Unique,
                    _ => TSTypeOperatorOperator::Readonly,
                };
                TSType::TSTypeOperatorType(TSTypeOperator::boxed(span, operator, self.child_type(id, 0), ast))
            }
            Kind::IndexedAccessType => {
                TSType::TSIndexedAccessType(TSIndexedAccessType::boxed(span, self.child_type(id, 0), self.child_type(id, 1), ast))
            }
            Kind::MappedType => self.mapped_type(id),
            Kind::LiteralType => self.literal_type(id),
            Kind::NamedTupleMember => self.named_tuple_member(id),
            Kind::TemplateLiteralType => {
                let spans = self.tree.children(id, 1);
                let quasis = self.quasis(self.tree.child(id, 0), spans);
                let types = self.list(spans.iter().map(|span| self.child_type(*span, 0)));
                TSType::TSTemplateLiteralType(TSTemplateLiteralType::boxed(span, quasis, types, ast))
            }
            Kind::ImportType => self.import_type(id),
            Kind::JSDocNullableType => TSType::JSDocNullableType(JSDocNullableType::boxed(span, self.child_type(id, 0), postfix, ast)),
            Kind::JSDocNonNullableType => {
                TSType::JSDocNonNullableType(JSDocNonNullableType::boxed(span, self.child_type(id, 0), postfix, ast))
            }
            _ => self.carrier(self.expression(id)),
        }
    }

    pub(super) fn index_signature(&self, id: Id) -> ArenaBox<'a, TSIndexSignature<'a>> {
        let ast = &self.ast;
        let modifiers = self.tree.children(id, 0);
        self.stray_decorators(modifiers);
        let parameters = self.list(self.tree.children(id, 2).iter().map(|id| {
            let name = self.tree.child(*id, 2).map_or(Span::default(), |name| self.span(name));
            TSIndexSignatureName::new(self.span(*id), self.raw(name), self.required_annotation(*id, 4), ast)
        }));
        let (readonly, is_static) = (self.has(modifiers, Kind::ReadonlyKeyword), self.has(modifiers, Kind::StaticKeyword));
        TSIndexSignature::boxed(self.span(id), parameters, self.required_annotation(id, 3), readonly, is_static, ast)
    }

    /// Members of an interface or object type.
    pub(super) fn members(&self, id: Id, slot: usize) -> ArenaVec<'a, TSSignature<'a>> {
        self.list(self.tree.children(id, slot).iter().map(|id| self.member(*id)))
    }

    fn member(&self, id: Id) -> TSSignature<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let modifiers = self.tree.children(id, 0);
        let signature = |slot: usize| {
            let (this, parameters) = self.parameters(self.tree.list(id, slot + 1), FormalParameterKind::Signature, true);
            (self.type_parameters(id, slot), this, parameters, self.annotation(id, slot + 2))
        };
        match self.kind(id) {
            Kind::CallSignature => {
                let (type_parameters, this, parameters, return_type) = signature(0);
                let member = TSCallSignatureDeclaration::boxed(span, type_parameters, this, parameters, return_type, ast);
                TSSignature::TSCallSignatureDeclaration(member)
            }
            Kind::ConstructSignature => {
                let (_, parameters) = self.parameters(self.tree.list(id, 1), FormalParameterKind::Signature, false);
                let (type_parameters, return_type) = (self.type_parameters(id, 0), self.annotation(id, 2));
                let member = TSConstructSignatureDeclaration::boxed(span, type_parameters, parameters, return_type, ast);
                TSSignature::TSConstructSignatureDeclaration(member)
            }
            Kind::IndexSignature => TSSignature::TSIndexSignature(self.index_signature(id)),
            kind @ (Kind::MethodSignature | Kind::GetAccessor | Kind::SetAccessor) => {
                self.stray_decorators(modifiers);
                let (key, computed) = self.child_key(id, 1);
                let (kind, first_slot) = match kind {
                    Kind::GetAccessor => (TSMethodSignatureKind::Get, 2),
                    Kind::SetAccessor => (TSMethodSignatureKind::Set, 2),
                    _ => (TSMethodSignatureKind::Method, 3),
                };
                let optional = first_slot == 3 && self.tree.child(id, 2).is_some();
                let (type_parameters, this, parameters, mut return_type) = signature(first_slot);
                if first_slot == 2 && self.tree.child(id, 5).is_some() {
                    // The invalid body of an accessor in a type.
                    let body = Expression::FunctionExpression(self.method_function(id, modifiers, false, 2));
                    let kept = return_type.map(|annotation| annotation.unbox().type_annotation);
                    return_type = Some(TSTypeAnnotation::boxed(span, self.with_carriers(span, kept, vec![body]), ast));
                }
                let member =
                    TSMethodSignature::boxed(span, key, computed, optional, kind, type_parameters, this, parameters, return_type, ast);
                TSSignature::TSMethodSignature(member)
            }
            _ => {
                let (key, computed) = self.child_key(id, 1);
                let mut annotation = self.annotation(id, 3);
                if let Some(value) = self.optional_expression(id, 4) {
                    let kept = annotation.map(|annotation| annotation.unbox().type_annotation);
                    annotation = Some(TSTypeAnnotation::boxed(span, self.with_carriers(span, kept, vec![value]), ast));
                }
                let (optional, readonly) = (self.tree.child(id, 2).is_some(), self.has(modifiers, Kind::ReadonlyKeyword));
                TSSignature::TSPropertySignature(TSPropertySignature::boxed(span, computed, optional, readonly, key, annotation, ast))
            }
        }
    }
}
