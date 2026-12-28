//! Statements, declarations, classes, imports, and exports.

use super::*;

impl<'a> Converter<'_, 'a> {
    /// The directives at the start of a body and all other statements.
    pub(super) fn body(&self, ids: &[Id]) -> (ArenaVec<'a, Directive<'a>>, ArenaVec<'a, Statement<'a>>) {
        let literal = |id: &Id| self.tree.child(*id, 0).filter(|child| self.kind(*id) == Kind::ExpressionStatement && self.kind(*child) == Kind::StringLiteral);
        let count = ids.iter().take_while(|id| literal(id).is_some()).count();
        let directives = self.list(ids[..count].iter().filter_map(|id| {
            let literal = literal(id)?;
            let raw = self.raw(self.span(literal));
            Some(Directive::new(self.span(*id), self.string(literal), raw.trim_matches(['"', '\'']), &self.ast))
        }));
        (directives, self.statements(&ids[count..]))
    }

    fn statements(&self, ids: &[Id]) -> ArenaVec<'a, Statement<'a>> {
        let outer = self.extra.take();
        let mut statements = ArenaVec::new_in(&self.ast);
        for id in ids {
            statements.push(self.statement(*id));
            for expression in self.extra.take() {
                statements.push(self.expression_statement(expression));
            }
        }
        self.extra.replace(outer);
        statements
    }

    fn expression_statement(&self, expression: Expression<'a>) -> Statement<'a> {
        Statement::ExpressionStatement(ExpressionStatement::boxed(expression.span(), expression, &self.ast))
    }

    fn child_statement(&self, id: Id, slot: usize) -> Statement<'a> {
        let empty = || Statement::EmptyStatement(EmptyStatement::boxed(Span::default(), &self.ast));
        self.tree.child(id, slot).map_or_else(empty, |child| self.statement(child))
    }

    fn block(&self, id: Id) -> ArenaBox<'a, BlockStatement<'a>> {
        BlockStatement::boxed(self.span(id), self.statements(self.tree.children(id, 0)), &self.ast)
    }

    fn child_block(&self, id: Id, slot: usize) -> Option<ArenaBox<'a, BlockStatement<'a>>> {
        self.tree.child(id, slot).map(|child| self.block(child))
    }

    fn label(&self, id: Id) -> Option<LabelIdentifier<'a>> {
        self.tree.child(id, 0).map(|name| LabelIdentifier::new(self.span(name), self.text(name), &self.ast))
    }

    fn statement(&self, id: Id) -> Statement<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let child = |slot: usize| self.child_expression(id, slot);
        match self.kind(id) {
            Kind::EmptyStatement => Statement::EmptyStatement(EmptyStatement::boxed(span, ast)),
            Kind::Block => Statement::BlockStatement(self.block(id)),
            Kind::ExpressionStatement => Statement::ExpressionStatement(ExpressionStatement::boxed(span, child(0), ast)),
            Kind::IfStatement => {
                let otherwise = self.tree.child(id, 2).map(|otherwise| self.statement(otherwise));
                Statement::IfStatement(IfStatement::boxed(span, child(0), self.child_statement(id, 1), otherwise, ast))
            }
            Kind::DoStatement => Statement::DoWhileStatement(DoWhileStatement::boxed(span, self.child_statement(id, 0), child(1), ast)),
            Kind::WhileStatement => Statement::WhileStatement(WhileStatement::boxed(span, child(0), self.child_statement(id, 1), ast)),
            Kind::WithStatement => Statement::WithStatement(WithStatement::boxed(span, child(0), self.child_statement(id, 1), ast)),
            Kind::ForStatement => {
                let initializer = self.tree.child(id, 0).map(|init| match self.kind(init) {
                    Kind::VariableDeclarationList => ForStatementInit::VariableDeclaration(self.variables(init, self.span(init), &[])),
                    _ => self.expression(init).into(),
                });
                let (test, update) = (self.optional_expression(id, 1), self.optional_expression(id, 2));
                Statement::ForStatement(ForStatement::boxed(span, initializer, test, update, self.child_statement(id, 3), ast))
            }
            Kind::ForInStatement => {
                Statement::ForInStatement(ForInStatement::boxed(span, self.loop_target(id, 0), child(1), self.child_statement(id, 2), ast))
            }
            Kind::ForOfStatement => {
                let (is_await, target) = (self.tree.child(id, 0).is_some(), self.loop_target(id, 1));
                Statement::ForOfStatement(ForOfStatement::boxed(span, is_await, target, child(2), self.child_statement(id, 3), ast))
            }
            Kind::ContinueStatement => Statement::ContinueStatement(ContinueStatement::boxed(span, self.label(id), ast)),
            Kind::BreakStatement => Statement::BreakStatement(BreakStatement::boxed(span, self.label(id), ast)),
            Kind::ReturnStatement => Statement::ReturnStatement(ReturnStatement::boxed(span, self.optional_expression(id, 0), ast)),
            Kind::ThrowStatement => Statement::ThrowStatement(ThrowStatement::boxed(span, child(0), ast)),
            Kind::DebuggerStatement => Statement::DebuggerStatement(DebuggerStatement::boxed(span, ast)),
            Kind::LabeledStatement => {
                let label = self.label(id).unwrap_or_else(|| LabelIdentifier::new(span, "", ast));
                Statement::LabeledStatement(LabeledStatement::boxed(span, label, self.child_statement(id, 1), ast))
            }
            Kind::SwitchStatement => {
                let clauses = self.tree.child(id, 1).map_or(&[][..], |block| self.tree.children(block, 0));
                let clauses = self.list(clauses.iter().map(|id| {
                    let (test, slot) =
                        if self.kind(*id) == Kind::CaseClause { (self.optional_expression(*id, 0), 1) } else { (None, 0) };
                    SwitchCase::new(self.span(*id), test, self.statements(self.tree.children(*id, slot)), ast)
                }));
                Statement::SwitchStatement(SwitchStatement::boxed(span, child(0), clauses, ast))
            }
            Kind::TryStatement => {
                let block = self.child_block(id, 0).unwrap_or_else(|| BlockStatement::boxed(span, self.list([]), ast));
                let handler = self.tree.child(id, 1).map(|handler| self.catch_clause(handler));
                Statement::TryStatement(TryStatement::boxed(span, block, handler, self.child_block(id, 2), ast))
            }
            Kind::ImportDeclaration => self.import(id),
            Kind::ExportDeclaration => self.export(id),
            Kind::ExportAssignment => {
                self.stray_decorators(self.tree.children(id, 0));
                if self.tree.node(id).flags & tree::EXPORT_EQUALS != 0 {
                    Statement::TSExportAssignment(TSExportAssignment::boxed(span, child(1), ast))
                } else {
                    Statement::ExportDefaultDeclaration(ExportDefaultDeclaration::boxed(span, child(1).into(), ast))
                }
            }
            Kind::NamespaceExportDeclaration => {
                self.stray_decorators(self.tree.children(id, 0));
                let name = self.tree.child(id, 1).map_or_else(|| IdentifierName::new(span, "", ast), |name| self.identifier_name(name));
                Statement::TSNamespaceExportDeclaration(TSNamespaceExportDeclaration::boxed(span, name, ast))
            }
            _ => self.declaration_statement(id),
        }
    }

    fn catch_clause(&self, id: Id) -> ArenaBox<'a, CatchClause<'a>> {
        let ast = &self.ast;
        let span = self.span(id);
        let parameter = self.tree.child(id, 0).map(|declaration| {
            let mut pattern = self.child_pattern(declaration, 0);
            if let Some(value) = self.optional_expression(declaration, 3) {
                pattern = BindingPattern::AssignmentPattern(AssignmentPattern::boxed(self.span(declaration), pattern, value, ast));
            }
            CatchParameter::new(self.span(declaration), pattern, self.annotation(declaration, 2), ast)
        });
        let body = self.child_block(id, 1).unwrap_or_else(|| BlockStatement::boxed(span, self.list([]), ast));
        CatchClause::boxed(span, parameter, body, ast)
    }

    fn loop_target(&self, id: Id, slot: usize) -> ForStatementLeft<'a> {
        match self.tree.child(id, slot) {
            Some(target) if self.kind(target) == Kind::VariableDeclarationList => {
                ForStatementLeft::VariableDeclaration(self.variables(target, self.span(target), &[]))
            }
            Some(target) => self.target(target).into(),
            None => {
                let start = self.span(id).start;
                let name = IdentifierReference::boxed(Span::new(start, start), "", &self.ast);
                ForStatementLeft::AssignmentTargetIdentifier(name)
            }
        }
    }

    /// Convert a declaration list. The span and modifiers are those of the statement around it.
    fn variables(&self, id: Id, span: Span, modifiers: &[Id]) -> ArenaBox<'a, VariableDeclaration<'a>> {
        let ast = &self.ast;
        let kind = match self.tree.node(id).flags & (tree::LET | tree::CONST | tree::USING) {
            tree::LET => VariableDeclarationKind::Let,
            tree::CONST => VariableDeclarationKind::Const,
            tree::USING => VariableDeclarationKind::Using,
            0 => VariableDeclarationKind::Var,
            _ => VariableDeclarationKind::AwaitUsing,
        };
        let declarators = self.list(self.tree.children(id, 0).iter().map(|id| {
            let (name, annotation) = (self.child_pattern(*id, 0), self.annotation(*id, 2));
            let definite = self.tree.child(*id, 1).is_some();
            VariableDeclarator::new(self.span(*id), kind, name, annotation, self.optional_expression(*id, 3), definite, ast)
        }));
        VariableDeclaration::boxed(span, kind, declarators, self.has(modifiers, Kind::DeclareKeyword), ast)
    }

    /// Convert a declaration and wrap it if it has an `export` modifier.
    fn declaration_statement(&self, id: Id) -> Statement<'a> {
        let ast = &self.ast;
        let modifiers = self.tree.children(id, 0);
        let is_exported = self.has(modifiers, Kind::ExportKeyword);
        let span = if is_exported { self.span_after_export(id, modifiers) } else { self.span(id) };
        let Some(declaration) = self.declaration(id, span, modifiers) else {
            // Modifiers without a declaration.
            self.stray_decorators(modifiers);
            return Statement::EmptyStatement(EmptyStatement::boxed(span, ast));
        };
        if !is_exported {
            return declaration.into();
        }
        let span = self.span(id);
        if self.has(modifiers, Kind::DefaultKeyword) {
            let default = match declaration {
                Declaration::FunctionDeclaration(function) => ExportDefaultDeclarationKind::FunctionDeclaration(function),
                Declaration::ClassDeclaration(class) => ExportDefaultDeclarationKind::ClassDeclaration(class),
                Declaration::TSInterfaceDeclaration(interface) => ExportDefaultDeclarationKind::TSInterfaceDeclaration(interface),
                other => return self.named_export(span, other),
            };
            return Statement::ExportDefaultDeclaration(ExportDefaultDeclaration::boxed(span, default, ast));
        }
        self.named_export(span, declaration)
    }

    fn named_export(&self, span: Span, declaration: Declaration<'a>) -> Statement<'a> {
        let kind = ImportOrExportKind::Value;
        let export = ExportNamedDeclaration::boxed(span, Some(declaration), self.list([]), None, kind, NONE, &self.ast);
        Statement::ExportNamedDeclaration(export)
    }

    fn declaration(&self, id: Id, span: Span, modifiers: &[Id]) -> Option<Declaration<'a>> {
        let ast = &self.ast;
        let declare = self.has(modifiers, Kind::DeclareKeyword);
        let kind = self.kind(id);
        if !matches!(kind, Kind::ClassDeclaration | Kind::MissingDeclaration) {
            self.stray_decorators(modifiers);
        }
        let name = |slot: usize| {
            self.tree.child(id, slot).map_or_else(|| BindingIdentifier::new(Span::new(span.end, span.end), "", ast), |name| self.binding(name))
        };
        Some(match kind {
            Kind::VariableStatement => Declaration::VariableDeclaration(self.variables(self.tree.child(id, 1)?, span, modifiers)),
            Kind::FunctionDeclaration => {
                let has_body = self.tree.child(id, 6).is_some();
                let head = FunctionHead {
                    span,
                    kind: if has_body { FunctionType::FunctionDeclaration } else { FunctionType::TSDeclareFunction },
                    name: self.tree.child(id, 2).map(|name| self.binding(name)),
                    generator: self.tree.child(id, 1).is_some(),
                    is_async: self.has(modifiers, Kind::AsyncKeyword),
                    declare,
                };
                Declaration::FunctionDeclaration(self.function(id, head, 3))
            }
            Kind::ClassDeclaration => Declaration::ClassDeclaration(self.class(id, span, ClassType::ClassDeclaration)),
            Kind::InterfaceDeclaration => {
                let clauses = self.tree.children(id, 3);
                let extends = clauses.iter().find(|clause| self.tree.node(**clause).operator == Kind::ExtendsKeyword);
                self.other_heritage(clauses, &[extends]).into_iter().for_each(|expression| self.keep(expression));
                let extends = extends.map_or(&[][..], |clause| self.tree.children(*clause, 0));
                let extends = self.list(extends.iter().map(|id| {
                    TSInterfaceHeritage::new(self.span(*id), self.child_expression(*id, 0), self.type_arguments(*id, 1), ast)
                }));
                let body = TSInterfaceBody::boxed(self.members_span(id, 4), self.members(id, 4), ast);
                let interface = TSInterfaceDeclaration::boxed(span, name(1), self.type_parameters(id, 2), extends, body, declare, ast);
                Declaration::TSInterfaceDeclaration(interface)
            }
            Kind::TypeAliasDeclaration => {
                let alias =
                    TSTypeAliasDeclaration::boxed(span, name(1), self.type_parameters(id, 2), self.child_type(id, 3), declare, ast);
                Declaration::TSTypeAliasDeclaration(alias)
            }
            Kind::EnumDeclaration => {
                let members = self.list(self.tree.children(id, 2).iter().map(|id| {
                    TSEnumMember::new(self.span(*id), self.enum_member_name(*id), self.optional_expression(*id, 1), ast)
                }));
                let body = TSEnumBody::new(self.members_span(id, 2), members, ast);
                let is_const = self.has(modifiers, Kind::ConstKeyword);
                Declaration::TSEnumDeclaration(TSEnumDeclaration::boxed(span, name(1), body, is_const, declare, ast))
            }
            Kind::ModuleDeclaration => self.module(id, span, declare),
            Kind::ImportEqualsDeclaration => {
                let reference = self.tree.child(id, 2)?;
                let reference = match self.kind(reference) {
                    Kind::ExternalModuleReference => {
                        let specifier = self.tree.child(reference, 0)?;
                        let specifier = TSExternalModuleReference::boxed(self.span(reference), self.string_or_empty(specifier), ast);
                        TSModuleReference::ExternalModuleReference(specifier)
                    }
                    _ => match self.type_name(reference)? {
                        TSTypeName::QualifiedName(name) => TSModuleReference::QualifiedName(name),
                        _ => TSModuleReference::IdentifierReference(self.reference(reference)),
                    },
                };
                Declaration::TSImportEqualsDeclaration(TSImportEqualsDeclaration::boxed(span, name(1), reference, self.import_kind(id), ast))
            }
            _ => return None,
        })
    }

    fn enum_member_name(&self, id: Id) -> TSEnumMemberName<'a> {
        let ast = &self.ast;
        let Some(name) = self.tree.child(id, 0) else {
            return TSEnumMemberName::Identifier(IdentifierName::boxed(self.span(id), "", ast));
        };
        if self.kind(name) == Kind::StringLiteral {
            return TSEnumMemberName::String(ArenaBox::new_in(self.string(name), ast));
        }
        if self.kind(name) == Kind::ComputedPropertyName {
            match self.child_expression(name, 0) {
                Expression::StringLiteral(name) => return TSEnumMemberName::ComputedString(name),
                other => self.keep(other),
            }
        }
        TSEnumMemberName::Identifier(IdentifierName::boxed(self.span(name), self.raw(self.span(name)), ast))
    }

    fn module(&self, id: Id, span: Span, declare: bool) -> Declaration<'a> {
        let ast = &self.ast;
        let node = self.tree.node(id);
        let name = self.tree.child(id, 1);
        let name_span = name.map_or(Span::default(), |name| self.span(name));
        let body = self.tree.child(id, 2);
        let block = |body: Id| {
            let (directives, statements) = self.body(self.tree.children(body, 0));
            TSModuleBlock::new(self.span(body), directives, statements, ast)
        };
        if let Some(body) = body.filter(|_| node.flags & tree::GLOBAL != 0) {
            return Declaration::TSGlobalDeclaration(TSGlobalDeclaration::boxed(span, name_span, block(body), declare, ast));
        }
        let name = match name {
            Some(name) if self.kind(name) == Kind::StringLiteral => TSModuleDeclarationName::StringLiteral(self.string(name)),
            Some(name) => TSModuleDeclarationName::Identifier(self.binding(name)),
            None => TSModuleDeclarationName::Identifier(BindingIdentifier::new(name_span, "", ast)),
        };
        let body = body.map(|body| {
            if self.kind(body) == Kind::ModuleDeclaration
                && let Declaration::TSModuleDeclaration(inner) = self.module(body, self.span(body), false)
            {
                return TSModuleDeclarationBody::TSModuleDeclaration(inner);
            }
            TSModuleDeclarationBody::TSModuleBlock(ArenaBox::new_in(block(body), ast))
        });
        let is_namespace = node.flags & tree::NAMESPACE != 0;
        let kind = if is_namespace { TSModuleDeclarationKind::Namespace } else { TSModuleDeclarationKind::Module };
        Declaration::TSModuleDeclaration(TSModuleDeclaration::boxed(span, name, body, kind, declare, ast))
    }

    /// Span from the opening brace of a member list, or from where it is missing, to the end of its declaration.
    fn members_span(&self, id: Id, slot: usize) -> Span {
        let end = self.span(id).end;
        let start = self.tree.list(id, slot).map_or(end, |list| {
            (self.tree.list_range(list).0 as u32).saturating_sub(1)
        });
        Span::new(start, end.max(start))
    }

    /// Expressions of the heritage clauses that TypeScript reports as errors.
    fn other_heritage(&self, clauses: &[Id], used: &[Option<&Id>]) -> Vec<Expression<'a>> {
        let others = clauses.iter().filter(|clause| !used.contains(&Some(clause)));
        others.flat_map(|clause| self.tree.children(*clause, 0)).map(|id| self.expression(*id)).collect()
    }

    pub(super) fn class(&self, id: Id, span: Span, kind: ClassType) -> ArenaBox<'a, Class<'a>> {
        let ast = &self.ast;
        let modifiers = self.tree.children(id, 0);
        let clauses = self.tree.children(id, 3);
        let first = |token: Kind| clauses.iter().find(|clause| self.tree.node(**clause).operator == token);
        let (extends, implements) = (first(Kind::ExtendsKeyword), first(Kind::ImplementsKeyword));
        // Expressions of further clauses and of further parent classes.
        let mut others = self.other_heritage(clauses, &[extends, implements]);
        let mut parents = extends.map_or(&[][..], |clause| self.tree.children(*clause, 0)).iter();
        let parent = parents.next();
        others.extend(parents.map(|parent| self.expression(*parent)));
        let implements = implements.map_or(&[][..], |clause| self.tree.children(*clause, 0));
        let implements = self.list(implements.iter().map(|id| {
            let mut kept = Vec::new();
            let expression = self.tree.child(*id, 0);
            let name = expression.and_then(|expression| self.type_name(expression)).unwrap_or_else(|| {
                // An invalid interface keeps its text in the span and its calls in the type arguments.
                kept.extend(expression.map(|expression| self.expression(expression)));
                let span = expression.map_or(Span::default(), |expression| self.span(expression));
                TSTypeName::IdentifierReference(IdentifierReference::boxed(span, "", ast))
            });
            TSClassImplements::new(self.span(*id), name, self.type_arguments_with(*id, 1, kept), ast)
        }));
        let members = self.tree.children(id, 4);
        members.iter().for_each(|member| self.note_full_start(*member));
        let is_element = |id: &&Id| self.kind(**id) != Kind::SemicolonClassElement;
        let body = ClassBody::boxed(self.members_span(id, 4), self.list(members.iter().filter(is_element).map(|id| self.class_element(*id))), ast);
        let type_arguments = match parent {
            Some(parent) => self.type_arguments_with(*parent, 1, others),
            None => self.type_arguments_with(id, usize::MAX, others),
        };
        Class::boxed(
            span,
            kind,
            self.decorators(modifiers),
            self.tree.child(id, 1).map(|name| self.binding(name)),
            self.type_parameters(id, 2),
            parent.map(|parent| self.child_expression(*parent, 0)),
            type_arguments,
            implements,
            body,
            self.has(modifiers, Kind::AbstractKeyword),
            self.has(modifiers, Kind::DeclareKeyword),
            ast,
        )
    }

    fn class_element(&self, id: Id) -> ClassElement<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        let modifiers = self.tree.children(id, 0);
        let is_abstract = self.has(modifiers, Kind::AbstractKeyword);
        let (is_static, is_override) = (self.has(modifiers, Kind::StaticKeyword), self.has(modifiers, Kind::OverrideKeyword));
        let accessibility = self.accessibility(modifiers);
        let (kind, first_slot) = match self.kind(id) {
            Kind::IndexSignature => return ClassElement::TSIndexSignature(self.index_signature(id)),
            Kind::ClassStaticBlockDeclaration => {
                self.stray_decorators(modifiers);
                let statements = self.tree.child(id, 1).map_or(&[][..], |block| self.tree.children(block, 0));
                return ClassElement::StaticBlock(StaticBlock::boxed(span, self.statements(statements), ast));
            }
            Kind::PropertyDeclaration => {
                let (key, computed) = self.child_key(id, 1);
                let (annotation, value) = (self.annotation(id, 4), self.optional_expression(id, 5));
                let definite = self.tree.child(id, 3).is_some();
                let decorators = self.decorators(modifiers);
                if self.has(modifiers, Kind::AccessorKeyword) {
                    let kind = if is_abstract { AccessorPropertyType::TSAbstractAccessorProperty } else { AccessorPropertyType::AccessorProperty };
                    return ClassElement::AccessorProperty(AccessorProperty::boxed(
                        span, kind, decorators, key, annotation, value, computed, is_static, is_override, definite, accessibility, ast,
                    ));
                }
                let kind =
                    if is_abstract { PropertyDefinitionType::TSAbstractPropertyDefinition } else { PropertyDefinitionType::PropertyDefinition };
                return ClassElement::PropertyDefinition(PropertyDefinition::boxed(
                    span,
                    kind,
                    decorators,
                    key,
                    annotation,
                    value,
                    computed,
                    is_static,
                    self.has(modifiers, Kind::DeclareKeyword),
                    is_override,
                    self.tree.child(id, 2).is_some(),
                    definite,
                    self.has(modifiers, Kind::ReadonlyKeyword),
                    accessibility,
                    ast,
                ));
            }
            Kind::Constructor => (MethodDefinitionKind::Constructor, 2),
            Kind::GetAccessor => (MethodDefinitionKind::Get, 2),
            Kind::SetAccessor => (MethodDefinitionKind::Set, 2),
            _ => (MethodDefinitionKind::Method, 5),
        };
        let (key, computed) = match kind {
            MethodDefinitionKind::Constructor => (self.constructor_key(id, modifiers), false),
            _ => self.child_key(id, if first_slot == 5 { 2 } else { 1 }),
        };
        let is_method = kind == MethodDefinitionKind::Method;
        let generator = is_method && self.tree.child(id, 1).is_some();
        let definition = if is_abstract { MethodDefinitionType::TSAbstractMethodDefinition } else { MethodDefinitionType::MethodDefinition };
        ClassElement::MethodDefinition(MethodDefinition::boxed(
            span,
            definition,
            self.decorators(modifiers),
            key,
            self.method_function(id, modifiers, generator, first_slot),
            kind,
            computed,
            is_static,
            is_override,
            is_method && self.tree.child(id, 3).is_some(),
            accessibility,
            ast,
        ))
    }

    /// The word `constructor`, for which TypeScript has no node.
    fn constructor_key(&self, id: Id, modifiers: &[Id]) -> PropertyKey<'a> {
        let from = modifiers.last().map_or(self.tree.node(id).pos, |modifier| self.tree.node(*modifier).end);
        let start = skip_trivia(self.tree.source, from);
        let is_quoted = self.tree.source[start..].starts_with(['"', '\'']);
        let len = "constructor".len() + if is_quoted { 2 } else { 0 };
        let end = (start + len).min(self.span(id).end as usize).max(start);
        PropertyKey::StaticIdentifier(IdentifierName::boxed(Span::new(start as u32, end as u32), "constructor", &self.ast))
    }

    fn import_kind(&self, id: Id) -> ImportOrExportKind {
        if self.tree.node(id).flags & tree::TYPE_ONLY != 0 { ImportOrExportKind::Type } else { ImportOrExportKind::Value }
    }

    fn with_clause(&self, id: Id, slot: usize) -> Option<ArenaBox<'a, WithClause<'a>>> {
        let ast = &self.ast;
        let attributes = self.tree.child(id, slot)?;
        let entries = self.list(self.tree.children(attributes, 0).iter().map(|id| {
            let span = self.span(*id);
            let key = match self.tree.child(*id, 0) {
                Some(name) if self.kind(name) == Kind::StringLiteral => ImportAttributeKey::StringLiteral(self.string(name)),
                Some(name) => ImportAttributeKey::Identifier(self.identifier_name(name)),
                None => ImportAttributeKey::Identifier(IdentifierName::new(span, "", ast)),
            };
            let value = self.tree.child(*id, 1).map_or_else(|| StringLiteral::new(span, "", None, ast), |value| self.string_or_empty(value));
            ImportAttribute::new(span, key, value, ast)
        }));
        Some(WithClause::boxed(self.span(attributes), WithClauseKeyword::With, entries, ast))
    }

    fn specifier(&self, id: Id, slot: usize) -> StringLiteral<'a> {
        let missing = || StringLiteral::new(self.span(id), "", None, &self.ast);
        self.tree.child(id, slot).map_or_else(missing, |specifier| self.string_or_empty(specifier))
    }

    fn export_name(&self, id: Id) -> ModuleExportName<'a> {
        if self.kind(id) == Kind::StringLiteral {
            ModuleExportName::StringLiteral(self.string(id))
        } else {
            ModuleExportName::IdentifierName(self.identifier_name(id))
        }
    }

    fn import(&self, id: Id) -> Statement<'a> {
        let ast = &self.ast;
        self.stray_decorators(self.tree.children(id, 0));
        let clause = self.tree.child(id, 1);
        let specifiers = clause.map(|clause| {
            let mut specifiers = ArenaVec::new_in(ast);
            if let Some(name) = self.tree.child(clause, 0) {
                let specifier = ImportDefaultSpecifier::boxed(self.span(name), self.binding(name), ast);
                specifiers.push(ImportDeclarationSpecifier::ImportDefaultSpecifier(specifier));
            }
            let Some(bindings) = self.tree.child(clause, 1) else { return specifiers };
            if self.kind(bindings) == Kind::NamespaceImport {
                specifiers.extend(self.tree.child(bindings, 0).map(|name| {
                    let specifier = ImportNamespaceSpecifier::boxed(self.span(bindings), self.binding(name), ast);
                    ImportDeclarationSpecifier::ImportNamespaceSpecifier(specifier)
                }));
            }
            specifiers.extend(self.tree.children(bindings, 0).iter().filter_map(|id| {
                let name = self.tree.child(*id, 1)?;
                let imported = self.export_name(self.tree.child(*id, 0).unwrap_or(name));
                let specifier = ImportSpecifier::boxed(self.span(*id), imported, self.binding(name), self.import_kind(*id), ast);
                Some(ImportDeclarationSpecifier::ImportSpecifier(specifier))
            }));
            specifiers
        });
        let kind = clause.map_or(ImportOrExportKind::Value, |clause| self.import_kind(clause));
        let import = ImportDeclaration::boxed(self.span(id), specifiers, self.specifier(id, 2), None, self.with_clause(id, 3), kind, ast);
        Statement::ImportDeclaration(import)
    }

    fn export(&self, id: Id) -> Statement<'a> {
        let ast = &self.ast;
        let span = self.span(id);
        self.stray_decorators(self.tree.children(id, 0));
        let clause = self.tree.child(id, 1);
        let kind = self.import_kind(id);
        let named = clause.filter(|clause| self.kind(*clause) == Kind::NamedExports);
        if let Some(clause) = named {
            let is_local = self.tree.child(id, 2).is_none();
            let specifiers = self.list(self.tree.children(clause, 0).iter().filter_map(|id| {
                let name = self.tree.child(*id, 1)?;
                let local = self.tree.child(*id, 0).unwrap_or(name);
                let local = if is_local && self.kind(local) != Kind::StringLiteral {
                    ModuleExportName::IdentifierReference(self.reference(local).unbox())
                } else {
                    self.export_name(local)
                };
                Some(ExportSpecifier::new(self.span(*id), local, self.export_name(name), self.import_kind(*id), ast))
            }));
            let source = self.tree.child(id, 2).map(|specifier| self.string_or_empty(specifier));
            let export = ExportNamedDeclaration::boxed(span, None, specifiers, source, kind, self.with_clause(id, 3), ast);
            return Statement::ExportNamedDeclaration(export);
        }
        let exported = clause.and_then(|clause| self.tree.child(clause, 0)).map(|name| self.export_name(name));
        let export = ExportAllDeclaration::boxed(span, exported, self.specifier(id, 2), self.with_clause(id, 3), kind, ast);
        Statement::ExportAllDeclaration(export)
    }
}
