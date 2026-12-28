//! Statements, declarations, modifiers, and class members.

use super::*;

impl Parser<'_> {
    fn next_is_identifier_on_same_line(&mut self) -> bool {
        self.next_token();
        !self.after_line_break() && self.is_identifier()
    }

    /// `isDeclaration`, called inside a lookahead.
    fn is_declaration(&mut self) -> bool {
        loop {
            match { self.token } {
                Kind::VarKeyword | Kind::LetKeyword | Kind::ConstKeyword | Kind::FunctionKeyword | Kind::ClassKeyword | Kind::EnumKeyword => {
                    return true;
                }
                Kind::UsingKeyword => return self.is_using_declaration(),
                Kind::AwaitKeyword => return self.is_await_using_declaration(),
                Kind::InterfaceKeyword | Kind::TypeKeyword | Kind::DeferKeyword => return self.next_is_identifier_on_same_line(),
                Kind::ModuleKeyword | Kind::NamespaceKeyword => {
                    return self.next_is_identifier_on_same_line() || self.at(Kind::StringLiteral) && !self.after_line_break();
                }
                Kind::AbstractKeyword
                | Kind::AccessorKeyword
                | Kind::AsyncKeyword
                | Kind::DeclareKeyword
                | Kind::PrivateKeyword
                | Kind::ProtectedKeyword
                | Kind::PublicKeyword
                | Kind::ReadonlyKeyword => {
                    let previous = self.token;
                    self.next_token();
                    if self.after_line_break() {
                        return false;
                    }
                    if previous == Kind::DeclareKeyword && self.at(Kind::TypeKeyword) {
                        return true;
                    }
                }
                Kind::GlobalKeyword => {
                    self.next_token();
                    return self.at_any(&[Kind::OpenBraceToken, Kind::Identifier, Kind::ExportKeyword]);
                }
                Kind::ImportKeyword => {
                    self.next_token();
                    return self.at_any(&[Kind::StringLiteral, Kind::AsteriskToken, Kind::OpenBraceToken]) || self.is_identifier_or_keyword();
                }
                Kind::ExportKeyword => {
                    let mut next = self.next_token();
                    if next == Kind::TypeKeyword {
                        next = self.look_ahead(Self::next_token);
                    }
                    if matches!(
                        next,
                        Kind::EqualsToken | Kind::AsteriskToken | Kind::OpenBraceToken | Kind::DefaultKeyword | Kind::AsKeyword | Kind::AtToken
                    ) {
                        return true;
                    }
                }
                Kind::StaticKeyword => {
                    self.next_token();
                }
                _ => return false,
            }
        }
    }

    fn is_start_of_declaration(&mut self) -> bool {
        self.look_ahead(Self::is_declaration)
    }

    pub(super) fn is_start_of_statement(&mut self) -> bool {
        match { self.token } {
            Kind::AtToken
            | Kind::SemicolonToken
            | Kind::OpenBraceToken
            | Kind::VarKeyword
            | Kind::LetKeyword
            | Kind::UsingKeyword
            | Kind::FunctionKeyword
            | Kind::ClassKeyword
            | Kind::EnumKeyword
            | Kind::IfKeyword
            | Kind::DoKeyword
            | Kind::WhileKeyword
            | Kind::ForKeyword
            | Kind::ContinueKeyword
            | Kind::BreakKeyword
            | Kind::ReturnKeyword
            | Kind::WithKeyword
            | Kind::SwitchKeyword
            | Kind::ThrowKeyword
            | Kind::TryKeyword
            | Kind::DebuggerKeyword
            | Kind::CatchKeyword
            | Kind::FinallyKeyword
            | Kind::AsyncKeyword
            | Kind::DeclareKeyword
            | Kind::InterfaceKeyword
            | Kind::ModuleKeyword
            | Kind::NamespaceKeyword
            | Kind::TypeKeyword
            | Kind::GlobalKeyword
            | Kind::DeferKeyword => true,
            Kind::ImportKeyword => {
                self.is_start_of_declaration() || self.next_is_any(&[Kind::OpenParenToken, Kind::LessThanToken, Kind::DotToken])
            }
            Kind::ConstKeyword | Kind::ExportKeyword => self.is_start_of_declaration(),
            Kind::AccessorKeyword
            | Kind::PublicKeyword
            | Kind::PrivateKeyword
            | Kind::ProtectedKeyword
            | Kind::StaticKeyword
            | Kind::ReadonlyKeyword => self.is_start_of_declaration() || !self.next_is_identifier_or_keyword_on_same_line(),
            _ => self.is_start_of_expression(),
        }
    }

    fn is_let_declaration(&mut self) -> bool {
        self.look_ahead(|parser| {
            parser.next_token();
            parser.is_binding_identifier() || parser.at_any(&[Kind::OpenBraceToken, Kind::OpenBracketToken])
        })
    }

    /// `nextTokenIsBindingIdentifierOrStartOfDestructuringOnSameLine`.
    fn next_is_using_name(&mut self, disallow_of: bool) -> bool {
        self.next_token();
        if disallow_of && self.at(Kind::OfKeyword) {
            return self.next_is_any(&[Kind::EqualsToken, Kind::SemicolonToken, Kind::ColonToken]);
        }
        (self.is_binding_identifier() || self.at(Kind::OpenBraceToken)) && !self.after_line_break()
    }

    fn is_using_declaration(&mut self) -> bool {
        self.look_ahead(|parser| parser.next_is_using_name(false))
    }

    fn is_await_using_declaration(&mut self) -> bool {
        self.look_ahead(|parser| parser.next_token() == Kind::UsingKeyword && parser.next_is_using_name(false))
    }

    pub(super) fn parse_statement(&mut self) -> Id {
        let pos = self.pos();
        match { self.token } {
            Kind::SemicolonToken => {
                self.next_token();
                self.finish(Kind::EmptyStatement, pos, &[])
            }
            Kind::OpenBraceToken => self.parse_block(false, None),
            Kind::VarKeyword => self.parse_variable_statement(pos, None),
            Kind::LetKeyword if self.is_let_declaration() => self.parse_variable_statement(pos, None),
            Kind::AwaitKeyword if self.is_await_using_declaration() => self.parse_variable_statement(pos, None),
            Kind::UsingKeyword if self.is_using_declaration() => self.parse_variable_statement(pos, None),
            Kind::FunctionKeyword => self.parse_function_declaration(pos, None),
            Kind::ClassKeyword => self.parse_class(pos, None, Kind::ClassDeclaration),
            Kind::IfKeyword => self.parse_if_statement(),
            Kind::DoKeyword => self.parse_do_statement(),
            Kind::WhileKeyword => {
                self.next_token();
                let condition = self.parse_condition();
                let body = self.parse_statement();
                self.finish(Kind::WhileStatement, pos, &[condition.into(), body.into()])
            }
            Kind::ForKeyword => self.parse_for_statement(),
            Kind::ContinueKeyword => self.parse_break_or_continue(Kind::ContinueStatement),
            Kind::BreakKeyword => self.parse_break_or_continue(Kind::BreakStatement),
            Kind::ReturnKeyword => {
                self.next_token();
                let value = if self.can_parse_semicolon() { None } else { Some(self.parse_expression_with_in()) };
                self.parse_semicolon();
                self.finish(Kind::ReturnStatement, pos, &[value.into()])
            }
            Kind::WithKeyword => {
                self.next_token();
                let object = self.parse_condition();
                let body = self.parse_statement();
                self.finish(Kind::WithStatement, pos, &[object.into(), body.into()])
            }
            Kind::SwitchKeyword => self.parse_switch_statement(),
            Kind::ThrowKeyword => self.parse_throw_statement(),
            Kind::TryKeyword | Kind::CatchKeyword | Kind::FinallyKeyword => self.parse_try_statement(),
            Kind::DebuggerKeyword => {
                self.next_token();
                self.parse_semicolon();
                self.finish(Kind::DebuggerStatement, pos, &[])
            }
            Kind::AtToken => self.parse_declaration(),
            Kind::AsyncKeyword
            | Kind::InterfaceKeyword
            | Kind::TypeKeyword
            | Kind::ModuleKeyword
            | Kind::NamespaceKeyword
            | Kind::DeclareKeyword
            | Kind::ConstKeyword
            | Kind::EnumKeyword
            | Kind::ExportKeyword
            | Kind::ImportKeyword
            | Kind::PrivateKeyword
            | Kind::ProtectedKeyword
            | Kind::PublicKeyword
            | Kind::AbstractKeyword
            | Kind::AccessorKeyword
            | Kind::StaticKeyword
            | Kind::ReadonlyKeyword
            | Kind::GlobalKeyword
                if self.is_start_of_declaration() =>
            {
                self.parse_declaration()
            }
            _ => self.parse_expression_or_labeled_statement(),
        }
    }

    fn parse_expression_or_labeled_statement(&mut self) -> Id {
        let pos = self.pos();
        let expression = self.parse_expression_with_in();
        if self.tree.kind(expression) == Kind::Identifier && self.optional(Kind::ColonToken) {
            let body = self.parse_statement();
            return self.finish(Kind::LabeledStatement, pos, &[expression.into(), body.into()]);
        }
        if !self.try_parse_semicolon() {
            self.error_for_missing_semicolon(expression);
        }
        self.finish(Kind::ExpressionStatement, pos, &[expression.into()])
    }

    /// Parse an expression in parentheses that belongs to a statement.
    fn parse_condition(&mut self) -> Id {
        self.expect(Kind::OpenParenToken);
        let condition = self.parse_expression_with_in();
        self.expect(Kind::CloseParenToken);
        condition
    }

    /// Parse a block (`parseBlock`). An `=` after it is skipped, because that is usually a mistyped destructuring assignment.
    fn parse_block(&mut self, ignore_missing_open_brace: bool, expected: Option<&'static str>) -> Id {
        let pos = self.pos();
        let has_open_brace = self.optional(Kind::OpenBraceToken);
        if !has_open_brace {
            self.error_at_token_with(expected.unwrap_or(EXPECTED), Argument::Token(Kind::OpenBraceToken));
        }
        if !has_open_brace && !ignore_missing_open_brace {
            let statements = self.missing_list();
            return self.finish(Kind::Block, pos, &[statements.into()]);
        }
        let statements = self.parse_list(Context::BlockStatements, Self::parse_statement);
        self.expect(Kind::CloseBraceToken);
        let block = self.finish(Kind::Block, pos, &[statements.into()]);
        if self.at(Kind::EqualsToken) {
            self.error_at_token(
                "Declaration or statement expected. This '=' follows a block of statements, so if you intended to write a \
                 destructuring assignment, you might need to wrap the whole assignment in parentheses.",
            );
            self.next_token();
        }
        block
    }

    pub(super) fn parse_function_block(&mut self, flags: SignatureFlags, expected: Option<&'static str>) -> Id {
        self.outside(YIELD_CONTEXT | AWAIT_CONTEXT | DECORATOR_CONTEXT, |parser| {
            parser.set_context(YIELD_CONTEXT, flags & YIELD != 0);
            parser.set_context(AWAIT_CONTEXT, flags & AWAIT != 0);
            parser.parse_block(flags & IGNORE_MISSING_OPEN_BRACE != 0, expected)
        })
    }

    fn parse_function_block_or_semicolon(&mut self, flags: SignatureFlags, expected: Option<&'static str>) -> Option<Id> {
        if !self.at(Kind::OpenBraceToken) {
            if flags & TYPE != 0 {
                self.parse_type_member_semicolon();
                return None;
            }
            if self.try_parse_semicolon() {
                return None;
            }
        }
        Some(self.parse_function_block(flags, expected))
    }

    fn parse_if_statement(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        let condition = self.parse_condition();
        let then = self.parse_statement();
        let otherwise = self.optional(Kind::ElseKeyword).then(|| self.parse_statement());
        self.finish(Kind::IfStatement, pos, &[condition.into(), then.into(), otherwise.into()])
    }

    fn parse_do_statement(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        let body = self.parse_statement();
        self.expect(Kind::WhileKeyword);
        let condition = self.parse_condition();
        self.optional(Kind::SemicolonToken);
        self.finish(Kind::DoStatement, pos, &[body.into(), condition.into()])
    }

    fn parse_for_statement(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        let await_token = self.optional_token(Kind::AwaitKeyword);
        self.expect(Kind::OpenParenToken);
        let is_declaration = match { self.token } {
            Kind::VarKeyword | Kind::LetKeyword | Kind::ConstKeyword => true,
            Kind::UsingKeyword => self.look_ahead(|parser| parser.next_is_using_name(true)),
            Kind::AwaitKeyword => self.is_await_using_declaration(),
            _ => false,
        };
        let initializer = if self.at(Kind::SemicolonToken) {
            None
        } else if is_declaration {
            Some(self.parse_variable_declaration_list(true))
        } else {
            Some(self.inside(DISALLOW_IN, Self::parse_expression))
        };
        let is_for_of = if await_token.is_some() { self.expect(Kind::OfKeyword) } else { self.optional(Kind::OfKeyword) };
        if is_for_of {
            let expression = self.parse_assignment_with_in();
            self.expect(Kind::CloseParenToken);
            let body = self.parse_statement();
            return self.finish(Kind::ForOfStatement, pos, &[await_token.into(), initializer.into(), expression.into(), body.into()]);
        }
        if self.optional(Kind::InKeyword) {
            let expression = self.parse_expression_with_in();
            self.expect(Kind::CloseParenToken);
            let body = self.parse_statement();
            return self.finish(Kind::ForInStatement, pos, &[initializer.into(), expression.into(), body.into()]);
        }
        self.expect(Kind::SemicolonToken);
        let has_condition = !self.at_any(&[Kind::SemicolonToken, Kind::CloseParenToken]);
        let condition = has_condition.then(|| self.parse_expression_with_in());
        self.expect(Kind::SemicolonToken);
        let incrementor = (!self.at(Kind::CloseParenToken)).then(|| self.parse_expression_with_in());
        self.expect(Kind::CloseParenToken);
        let body = self.parse_statement();
        self.finish(Kind::ForStatement, pos, &[initializer.into(), condition.into(), incrementor.into(), body.into()])
    }

    fn parse_break_or_continue(&mut self, kind: Kind) -> Id {
        let pos = self.pos();
        self.next_token();
        let label = if self.can_parse_semicolon() { None } else { Some(self.parse_identifier()) };
        self.parse_semicolon();
        self.finish(kind, pos, &[label.into()])
    }

    fn parse_switch_statement(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        let discriminant = self.parse_condition();
        let block_pos = self.pos();
        self.expect(Kind::OpenBraceToken);
        let clauses = self.parse_list(Context::SwitchClauses, Self::parse_switch_clause);
        self.expect(Kind::CloseBraceToken);
        let block = self.finish(Kind::CaseBlock, block_pos, &[clauses.into()]);
        self.finish(Kind::SwitchStatement, pos, &[discriminant.into(), block.into()])
    }

    fn parse_switch_clause(&mut self) -> Id {
        let pos = self.pos();
        let test = if self.optional(Kind::CaseKeyword) {
            Some(self.parse_expression_with_in())
        } else {
            self.expect(Kind::DefaultKeyword);
            None
        };
        self.expect(Kind::ColonToken);
        let statements = self.parse_list(Context::SwitchClauseStatements, Self::parse_statement);
        match test {
            Some(test) => self.finish(Kind::CaseClause, pos, &[test.into(), statements.into()]),
            None => self.finish(Kind::DefaultClause, pos, &[statements.into()]),
        }
    }

    fn parse_throw_statement(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        let value = if self.after_line_break() { self.missing_node(Kind::Identifier) } else { self.parse_expression_with_in() };
        if !self.try_parse_semicolon() {
            self.error_for_missing_semicolon(value);
        }
        self.finish(Kind::ThrowStatement, pos, &[value.into()])
    }

    fn parse_try_statement(&mut self) -> Id {
        let pos = self.pos();
        self.expect(Kind::TryKeyword);
        let block = self.parse_block(false, None);
        let handler = self.at(Kind::CatchKeyword).then(|| {
            let pos = self.pos();
            self.next_token();
            let mut parameter = None;
            if self.optional(Kind::OpenParenToken) {
                parameter = Some(self.parse_variable_declaration(false));
                self.expect(Kind::CloseParenToken);
            }
            let body = self.parse_block(false, None);
            self.finish(Kind::CatchClause, pos, &[parameter.into(), body.into()])
        });
        let mut finalizer = None;
        if handler.is_none() || self.at(Kind::FinallyKeyword) {
            if !self.optional(Kind::FinallyKeyword) {
                self.error_at_token("'catch' or 'finally' expected.");
            }
            finalizer = Some(self.parse_block(false, None));
        }
        self.finish(Kind::TryStatement, pos, &[block.into(), handler.into(), finalizer.into()])
    }

    fn parse_declaration(&mut self) -> Id {
        let pos = self.pos();
        let modifiers = self.parse_modifiers(true, false, false);
        match { self.token } {
            Kind::VarKeyword | Kind::LetKeyword | Kind::ConstKeyword | Kind::UsingKeyword => self.parse_variable_statement(pos, modifiers),
            Kind::AwaitKeyword if self.is_await_using_declaration() => self.parse_variable_statement(pos, modifiers),
            Kind::FunctionKeyword => self.parse_function_declaration(pos, modifiers),
            Kind::ClassKeyword => self.parse_class(pos, modifiers, Kind::ClassDeclaration),
            Kind::InterfaceKeyword => self.parse_interface(pos, modifiers),
            Kind::TypeKeyword => self.parse_type_alias(pos, modifiers),
            Kind::EnumKeyword => self.parse_enum(pos, modifiers),
            Kind::GlobalKeyword | Kind::ModuleKeyword | Kind::NamespaceKeyword => self.parse_module(pos, modifiers),
            Kind::ImportKeyword => self.parse_import(pos, modifiers),
            Kind::ExportKeyword => {
                self.next_token();
                match { self.token } {
                    Kind::DefaultKeyword | Kind::EqualsToken => self.parse_export_assignment(pos, modifiers),
                    Kind::AsKeyword => {
                        self.next_token();
                        self.expect(Kind::NamespaceKeyword);
                        let name = self.parse_identifier();
                        self.parse_semicolon();
                        self.finish(Kind::NamespaceExportDeclaration, pos, &[modifiers.into(), name.into()])
                    }
                    _ => self.parse_export(pos, modifiers),
                }
            }
            _ => self.missing_declaration(pos, modifiers, "Declaration expected."),
        }
    }

    /// Modifiers without a declaration after them.
    fn missing_declaration(&mut self, pos: usize, modifiers: Option<List>, text: &'static str) -> Id {
        self.scanner.error(self.pos(), text);
        self.finish(Kind::MissingDeclaration, pos, &[modifiers.into()])
    }

    pub(super) fn parse_decorated_expression(&mut self) -> Id {
        let pos = self.pos();
        let modifiers = self.parse_modifiers(true, false, false);
        if self.at(Kind::ClassKeyword) {
            self.parse_class(pos, modifiers, Kind::ClassExpression)
        } else {
            self.missing_declaration(pos, modifiers, EXPRESSION_EXPECTED)
        }
    }

    pub(super) fn is_binding_name(&self) -> bool {
        self.at_any(&[Kind::OpenBraceToken, Kind::OpenBracketToken, Kind::PrivateIdentifier]) || self.is_binding_identifier()
    }

    pub(super) fn parse_identifier_or_pattern(&mut self) -> Id {
        self.parse_identifier_or_pattern_or("Private identifiers are not allowed outside class bodies.")
    }

    /// The same with an own message for a private name.
    pub(super) fn parse_identifier_or_pattern_or(&mut self, private: &'static str) -> Id {
        let pos = self.pos();
        let (kind, context, close, element): (_, _, _, fn(&mut Self) -> Id) = match { self.token } {
            Kind::OpenBracketToken => {
                (Kind::ArrayBindingPattern, Context::ArrayBindingElements, Kind::CloseBracketToken, Self::parse_array_binding_element)
            }
            Kind::OpenBraceToken => {
                (Kind::ObjectBindingPattern, Context::ObjectBindingElements, Kind::CloseBraceToken, Self::parse_object_binding_element)
            }
            _ => return self.create_identifier_or(self.is_binding_identifier(), None, private),
        };
        self.next_token();
        let elements = self.outside(DISALLOW_IN, |parser| parser.parse_delimited_list(context, element));
        self.expect(close);
        self.finish(kind, pos, &[elements.into()])
    }

    fn parse_array_binding_element(&mut self) -> Id {
        let pos = self.pos();
        if self.at(Kind::CommaToken) {
            return self.finish(Kind::OmittedExpression, pos, &[]);
        }
        let rest = self.optional_token(Kind::DotDotDotToken);
        let name = self.parse_identifier_or_pattern();
        let initializer = self.parse_initializer();
        self.finish(Kind::BindingElement, pos, &[rest.into(), Slot::None, name.into(), initializer.into()])
    }

    fn parse_object_binding_element(&mut self) -> Id {
        let pos = self.pos();
        let rest = self.optional_token(Kind::DotDotDotToken);
        let is_identifier = self.is_binding_identifier();
        let mut name = self.parse_property_name();
        let mut property = None;
        if !is_identifier || self.at(Kind::ColonToken) {
            self.expect(Kind::ColonToken);
            property = Some(name);
            name = self.parse_identifier_or_pattern();
        }
        let initializer = self.parse_initializer();
        self.finish(Kind::BindingElement, pos, &[rest.into(), property.into(), name.into(), initializer.into()])
    }

    fn parse_variable_declaration(&mut self, allow_exclamation: bool) -> Id {
        let pos = self.pos();
        let name = self.parse_identifier_or_pattern_or("Private identifiers are not allowed in variable declarations.");
        let exclamation = if allow_exclamation && self.tree.kind(name) == Kind::Identifier && !self.after_line_break() {
            self.optional_token(Kind::ExclamationToken)
        } else {
            None
        };
        let annotation = self.parse_type_annotation();
        let initializer = if self.at_any(&[Kind::InKeyword, Kind::OfKeyword]) { None } else { self.parse_initializer() };
        self.finish(Kind::VariableDeclaration, pos, &[name.into(), exclamation.into(), annotation.into(), initializer.into()])
    }

    fn parse_variable_declaration_list(&mut self, in_for: bool) -> Id {
        let pos = self.pos();
        let flags = match { self.token } {
            Kind::LetKeyword => tree::LET,
            Kind::ConstKeyword => tree::CONST,
            Kind::UsingKeyword => tree::USING,
            Kind::AwaitKeyword if self.is_await_using_declaration() => {
                self.next_token();
                tree::USING | tree::CONST
            }
            _ => 0,
        };
        self.next_token();
        let is_missing = self.at(Kind::OfKeyword)
            && self.look_ahead(|parser| {
                parser.next_token();
                parser.is_identifier() && parser.next_token() == Kind::CloseParenToken
            });
        let declarations = if is_missing {
            self.missing_list()
        } else {
            let saved = self.set_context(DISALLOW_IN, in_for);
            let parse: fn(&mut Self) -> Id =
                if in_for { |parser| parser.parse_variable_declaration(false) } else { |parser| parser.parse_variable_declaration(true) };
            let declarations = self.parse_delimited_list(Context::VariableDeclarations, parse);
            self.context = saved;
            declarations
        };
        let id = self.finish(Kind::VariableDeclarationList, pos, &[declarations.into()]);
        self.add_flags(id, flags)
    }

    fn parse_variable_statement(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        let declarations = self.parse_variable_declaration_list(false);
        self.parse_semicolon();
        self.finish(Kind::VariableStatement, pos, &[modifiers.into(), declarations.into()])
    }

    fn parse_function_declaration(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        let saved = self.context;
        self.next_token();
        let asterisk = self.optional_token(Kind::AsteriskToken);
        let is_default = self.has_modifier(modifiers, Kind::DefaultKeyword);
        let name = (!is_default || self.is_binding_identifier()).then(|| self.parse_binding_identifier());
        let is_async = self.has_modifier(modifiers, Kind::AsyncKeyword);
        let flags = if asterisk.is_some() { YIELD } else { 0 } | if is_async { AWAIT } else { 0 };
        let type_parameters = self.parse_type_parameters();
        if self.has_modifier(modifiers, Kind::ExportKeyword) {
            self.set_context(AWAIT_CONTEXT, true);
        }
        let parameters = self.parse_parameters(flags);
        let return_type = self.parse_return_type(Kind::ColonToken, false);
        let body = self.parse_function_block_or_semicolon(flags, Some(BODY_EXPECTED));
        self.context = saved;
        let slots =
            [modifiers.into(), asterisk.into(), name.into(), type_parameters.into(), parameters.into(), return_type.into(), body.into()];
        self.finish(Kind::FunctionDeclaration, pos, &slots)
    }

    fn try_parse_constructor(&mut self, pos: usize, modifiers: Option<List>) -> Option<Id> {
        self.try_parse(|parser| {
            if parser.at(Kind::StringLiteral) {
                if !parser.next_is(Kind::OpenParenToken) || parser.scanner.value() != "constructor" {
                    return None;
                }
            } else if !parser.at(Kind::ConstructorKeyword) {
                return None;
            }
            parser.next_token();
            let type_parameters = parser.parse_type_parameters();
            let parameters = parser.parse_parameters(0);
            let return_type = parser.parse_return_type(Kind::ColonToken, false);
            let body = parser.parse_function_block_or_semicolon(0, Some(BODY_EXPECTED));
            let slots =
                [modifiers.into(), Slot::None, type_parameters.into(), parameters.into(), return_type.into(), body.into()];
            Some(parser.finish(Kind::Constructor, pos, &slots))
        })
    }

    /// Parse a method after its name. `head` has the modifiers, `*`, name, `?`, and `!`.
    pub(super) fn parse_method(&mut self, pos: usize, head: [Slot; 5], expected: Option<&'static str>) -> Id {
        let is_async = matches!(head[0], Slot::List(modifiers) if self.has_modifier(Some(modifiers), Kind::AsyncKeyword));
        let flags = if head[1] == Slot::None { 0 } else { YIELD } | if is_async { AWAIT } else { 0 };
        let type_parameters = self.parse_type_parameters();
        let parameters = self.parse_parameters(flags);
        let return_type = self.parse_return_type(Kind::ColonToken, false);
        let body = self.parse_function_block_or_semicolon(flags, expected);
        let [modifiers, asterisk, name, question, exclamation] = head;
        let slots = [
            modifiers,
            asterisk,
            name,
            question,
            exclamation,
            type_parameters.into(),
            parameters.into(),
            return_type.into(),
            body.into(),
        ];
        self.finish(Kind::MethodDeclaration, pos, &slots)
    }

    fn parse_property_declaration(&mut self, pos: usize, modifiers: Option<List>, name: Id, question: Option<Id>) -> Id {
        let exclamation = if question.is_none() && !self.after_line_break() { self.optional_token(Kind::ExclamationToken) } else { None };
        let annotation = self.parse_type_annotation();
        let initializer = self.outside(YIELD_CONTEXT | AWAIT_CONTEXT | DISALLOW_IN, Self::parse_initializer);
        self.parse_semicolon_after_property(name, annotation.is_some(), initializer.is_some());
        let slots = [modifiers.into(), name.into(), question.into(), exclamation.into(), annotation.into(), initializer.into()];
        self.finish(Kind::PropertyDeclaration, pos, &slots)
    }

    fn parse_semicolon_after_property(&mut self, name: Id, has_type: bool, has_initializer: bool) {
        if self.at(Kind::AtToken) && !self.after_line_break() {
            self.error_at_token("Decorators must precede the name and all keywords of property declarations.");
        } else if self.at(Kind::OpenParenToken) {
            self.error_at_token("Cannot start a function call in a type annotation.");
            self.next_token();
        } else if !self.try_parse_semicolon() {
            if has_initializer {
                self.error_expected(Kind::SemicolonToken);
            } else if has_type {
                self.error_at_token("Expected '=' for property initializer.");
            } else {
                self.error_for_missing_semicolon(name);
            }
        }
    }

    fn parse_property_or_method(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        let asterisk = self.optional_token(Kind::AsteriskToken);
        let name = self.parse_property_name();
        let question = self.optional_token(Kind::QuestionToken);
        if asterisk.is_some() || self.at_any(&[Kind::OpenParenToken, Kind::LessThanToken]) {
            let head = [modifiers.into(), asterisk.into(), name.into(), question.into(), Slot::None];
            return self.parse_method(pos, head, Some(BODY_EXPECTED));
        }
        self.parse_property_declaration(pos, modifiers, name, question)
    }

    pub(super) fn parse_accessor(&mut self, pos: usize, modifiers: Option<List>, kind: Kind, flags: SignatureFlags) -> Id {
        let name = self.parse_property_name();
        let type_parameters = self.parse_type_parameters();
        let parameters = self.parse_parameters(0);
        let return_type = self.parse_return_type(Kind::ColonToken, false);
        let body = self.parse_function_block_or_semicolon(flags, None);
        let slots =
            [modifiers.into(), name.into(), type_parameters.into(), parameters.into(), return_type.into(), body.into()];
        self.finish(kind, pos, &slots)
    }

    pub(super) fn is_class_member_start(&mut self) -> bool {
        if self.at(Kind::AtToken) {
            return true;
        }
        let mut name = None;
        while is_modifier(self.token) {
            name = Some(self.token);
            if matches!(
                self.token,
                Kind::PublicKeyword
                    | Kind::PrivateKeyword
                    | Kind::ProtectedKeyword
                    | Kind::ReadonlyKeyword
                    | Kind::OverrideKeyword
                    | Kind::StaticKeyword
                    | Kind::AccessorKeyword
            ) {
                return true;
            }
            self.next_token();
        }
        if self.at(Kind::AsteriskToken) {
            return true;
        }
        if self.is_literal_property_name() {
            name = Some(self.token);
            self.next_token();
        }
        if self.at(Kind::OpenBracketToken) {
            return true;
        }
        let follows = [
            Kind::OpenParenToken,
            Kind::LessThanToken,
            Kind::ExclamationToken,
            Kind::ColonToken,
            Kind::EqualsToken,
            Kind::QuestionToken,
        ];
        name.is_some_and(|name| {
            !is_keyword(name)
                || matches!(name, Kind::SetKeyword | Kind::GetKeyword)
                || self.at_any(&follows)
                || self.can_parse_semicolon()
        })
    }

    fn try_parse_decorator(&mut self) -> Option<Id> {
        let pos = self.pos();
        if !self.optional(Kind::AtToken) {
            return None;
        }
        let expression = self.inside(DECORATOR_CONTEXT, |parser| {
            if !parser.in_context(AWAIT_CONTEXT) || !parser.at(Kind::AwaitKeyword) {
                return parser.parse_left_hand_side();
            }
            let pos = parser.pos();
            let name = parser.parse_identifier_or(EXPRESSION_EXPECTED);
            parser.next_token();
            let member = parser.parse_member_rest(pos, name, true);
            parser.parse_call_rest(pos, member)
        });
        Some(self.finish(Kind::Decorator, pos, &[expression.into()]))
    }

    fn try_parse_modifier(&mut self, seen_static: bool, permit_const: bool, stop_at_static_block: bool) -> Option<Id> {
        let pos = self.pos();
        let kind = self.token;
        if kind == Kind::ConstKeyword && permit_const {
            self.try_parse(|parser| parser.next_token_is_on_same_line_and_can_follow_modifier().then_some(()))?;
        } else if kind == Kind::StaticKeyword && (seen_static || stop_at_static_block && self.next_is(Kind::OpenBraceToken))
            || !is_modifier(kind)
            || !self.parse_contextual_modifier(kind)
        {
            return None;
        }
        Some(self.finish(kind, pos, &[]))
    }

    /// Parse decorators and modifiers: decorators, modifiers, and once more both.
    pub(super) fn parse_modifiers(&mut self, allow_decorators: bool, permit_const: bool, stop_at_static_block: bool) -> Option<List> {
        let pos = self.pos();
        let mut items = Vec::new();
        let mut seen_static = false;
        for _ in 0..2 {
            let decorators = items.len();
            while allow_decorators && let Some(decorator) = self.try_parse_decorator() {
                items.push(decorator);
            }
            let modifiers = items.len();
            if decorators > 0 && modifiers == decorators {
                break;
            }
            while let Some(modifier) = self.try_parse_modifier(seen_static, permit_const, stop_at_static_block) {
                seen_static |= self.tree.kind(modifier) == Kind::StaticKeyword;
                items.push(modifier);
            }
            if items.len() == modifiers {
                break;
            }
        }
        (!items.is_empty()).then(|| self.finish_list(&items, pos))
    }

    /// Parse one modifier without looking at what follows it.
    pub(super) fn parse_leading_modifier(&mut self, kind: Kind) -> Option<List> {
        let pos = self.pos();
        let modifier = self.optional_token(kind)?;
        Some(self.finish_list(&[modifier], pos))
    }

    fn parse_class_element(&mut self) -> Id {
        let pos = self.pos();
        if self.optional(Kind::SemicolonToken) {
            return self.finish(Kind::SemicolonClassElement, pos, &[]);
        }
        let modifiers = self.parse_modifiers(true, true, true);
        if self.at(Kind::StaticKeyword) && self.next_is(Kind::OpenBraceToken) {
            self.next_token();
            let body = self.outside(YIELD_CONTEXT, |parser| parser.inside(AWAIT_CONTEXT, |parser| parser.parse_block(false, None)));
            return self.finish(Kind::ClassStaticBlockDeclaration, pos, &[modifiers.into(), body.into()]);
        }
        if self.parse_contextual_modifier(Kind::GetKeyword) {
            return self.parse_accessor(pos, modifiers, Kind::GetAccessor, 0);
        }
        if self.parse_contextual_modifier(Kind::SetKeyword) {
            return self.parse_accessor(pos, modifiers, Kind::SetAccessor, 0);
        }
        if let Some(constructor) = self.try_parse_constructor(pos, modifiers) {
            return constructor;
        }
        if self.is_index_signature() {
            return self.parse_index_signature(pos, modifiers);
        }
        if self.is_literal_property_name() || self.at_any(&[Kind::AsteriskToken, Kind::OpenBracketToken]) {
            return self.parse_property_or_method(pos, modifiers);
        }
        let name = self.missing_identifier_at_full_start("Declaration expected.");
        self.parse_property_declaration(pos, modifiers, name, None)
    }

    pub(super) fn parse_class(&mut self, pos: usize, modifiers: Option<List>, kind: Kind) -> Id {
        let saved = self.context;
        self.expect(Kind::ClassKeyword);
        let is_implements = |parser: &mut Self| {
            parser.next_token();
            parser.is_identifier_or_keyword()
        };
        let has_name = self.is_binding_identifier() && !(self.at(Kind::ImplementsKeyword) && self.look_ahead(is_implements));
        let name = has_name.then(|| self.create_identifier(true));
        let type_parameters = self.parse_type_parameters();
        if self.has_modifier(modifiers, Kind::ExportKeyword) {
            self.set_context(AWAIT_CONTEXT, true);
        }
        let heritage = self.parse_heritage_clauses();
        let members = if self.expect(Kind::OpenBraceToken) {
            let members = self.parse_list(Context::ClassMembers, Self::parse_class_element);
            self.expect(Kind::CloseBraceToken);
            members
        } else {
            self.missing_list()
        };
        self.context = saved;
        self.finish(kind, pos, &[modifiers.into(), name.into(), type_parameters.into(), heritage.into(), members.into()])
    }

    pub(super) fn is_heritage_clause(&self) -> bool {
        self.at_any(&[Kind::ExtendsKeyword, Kind::ImplementsKeyword])
    }

    fn parse_heritage_clauses(&mut self) -> Option<List> {
        self.is_heritage_clause().then(|| self.parse_list(Context::HeritageClauses, Self::parse_heritage_clause))
    }

    fn parse_heritage_clause(&mut self) -> Id {
        let pos = self.pos();
        let token = self.token;
        self.next_token();
        let types = self.parse_delimited_list(Context::HeritageClauseElement, |parser| {
            let pos = parser.pos();
            let expression = parser.parse_left_hand_side();
            if parser.tree.kind(expression) == Kind::ExpressionWithTypeArguments {
                return expression;
            }
            let type_arguments = parser.try_parse_type_arguments();
            parser.finish(Kind::ExpressionWithTypeArguments, pos, &[expression.into(), type_arguments.into()])
        });
        self.finish_with(Kind::HeritageClause, token, pos, &[types.into()])
    }

    fn parse_interface(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        self.next_token();
        let name = self.parse_identifier();
        let type_parameters = self.parse_type_parameters();
        let heritage = self.parse_heritage_clauses();
        let members = self.parse_object_type_members();
        let slots = [modifiers.into(), name.into(), type_parameters.into(), heritage.into(), members.into()];
        self.finish(Kind::InterfaceDeclaration, pos, &slots)
    }

    fn parse_type_alias(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        self.next_token();
        if self.after_line_break() {
            self.error_at_token("Line break not permitted here.");
        }
        let name = self.parse_identifier();
        let type_parameters = self.parse_type_parameters();
        self.expect(Kind::EqualsToken);
        let intrinsic = if self.at(Kind::IntrinsicKeyword) { self.parse_keyword_and_no_dot() } else { None };
        let target = intrinsic.unwrap_or_else(|| self.parse_type());
        self.parse_semicolon();
        self.finish(Kind::TypeAliasDeclaration, pos, &[modifiers.into(), name.into(), type_parameters.into(), target.into()])
    }

    fn parse_enum(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        self.next_token();
        let name = self.parse_identifier();
        let members = if self.expect(Kind::OpenBraceToken) {
            let members = self.outside(YIELD_CONTEXT | AWAIT_CONTEXT, |parser| {
                parser.parse_delimited_list(Context::EnumMembers, |parser| {
                    let pos = parser.pos();
                    let name = parser.parse_property_name();
                    let initializer = parser.outside(DISALLOW_IN, Self::parse_initializer);
                    parser.finish(Kind::EnumMember, pos, &[name.into(), initializer.into()])
                })
            });
            self.expect(Kind::CloseBraceToken);
            members
        } else {
            self.missing_list()
        };
        self.finish(Kind::EnumDeclaration, pos, &[modifiers.into(), name.into(), members.into()])
    }

    fn parse_module_block(&mut self) -> Id {
        let pos = self.pos();
        let statements = if self.expect(Kind::OpenBraceToken) {
            let statements = self.parse_list(Context::BlockStatements, Self::parse_statement);
            self.expect(Kind::CloseBraceToken);
            statements
        } else {
            self.missing_list()
        };
        self.finish(Kind::ModuleBlock, pos, &[statements.into()])
    }

    fn parse_module(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        let is_global = self.at(Kind::GlobalKeyword);
        let is_namespace = self.at(Kind::NamespaceKeyword);
        if !is_global {
            self.next_token();
        }
        if !is_global && (is_namespace || !self.at(Kind::StringLiteral)) {
            return self.parse_namespace(pos, modifiers, if is_namespace { tree::NAMESPACE } else { 0 });
        }
        let name = if is_global { self.parse_identifier() } else { self.parse_literal_node() };
        let mut body = None;
        if self.at(Kind::OpenBraceToken) {
            body = Some(self.parse_module_block());
        } else {
            self.parse_semicolon();
        }
        let id = self.finish(Kind::ModuleDeclaration, pos, &[modifiers.into(), name.into(), body.into()]);
        self.add_flags(id, if is_global { tree::GLOBAL } else { 0 })
    }

    /// Parse a namespace after its keyword. Every further part of a dotted name is a namespace inside.
    fn parse_namespace(&mut self, pos: usize, modifiers: Option<List>, flags: u16) -> Id {
        let name = if flags & tree::NESTED_NAMESPACE != 0 { self.parse_identifier_name() } else { self.parse_identifier() };
        let body = if self.optional(Kind::DotToken) {
            self.parse_namespace(self.pos(), None, tree::NESTED_NAMESPACE | flags & tree::NAMESPACE)
        } else {
            self.parse_module_block()
        };
        let id = self.finish(Kind::ModuleDeclaration, pos, &[modifiers.into(), name.into(), body.into()]);
        self.add_flags(id, flags)
    }

    fn parse_import(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        self.next_token();
        let clause_pos = self.pos();
        let mut name = self.is_identifier().then(|| self.parse_identifier());
        let word = name.map(|name| self.tree.text(name).to_string()).unwrap_or_default();
        let next_is_from_or_equals = |parser: &mut Self| parser.next_is_any(&[Kind::FromKeyword, Kind::EqualsToken]);
        let is_type = word == "type"
            && (!self.at(Kind::FromKeyword) || self.is_identifier() && next_is_from_or_equals(self))
            && (self.is_identifier() || self.at_any(&[Kind::AsteriskToken, Kind::OpenBraceToken]));
        let is_defer = word == "defer"
            && if self.at(Kind::FromKeyword) {
                !self.next_is(Kind::StringLiteral)
            } else {
                !self.at_any(&[Kind::CommaToken, Kind::EqualsToken])
            };
        if is_type || is_defer {
            name = self.is_identifier().then(|| self.parse_identifier());
        }
        let flags = if is_type { tree::TYPE_ONLY } else { 0 };
        if let Some(name) = name
            && !self.at_any(&[Kind::CommaToken, Kind::FromKeyword])
            && !is_defer
        {
            return self.parse_import_equals(pos, modifiers, name, flags);
        }
        let clause = (name.is_some() || self.at_any(&[Kind::AsteriskToken, Kind::OpenBraceToken])).then(|| {
            let mut bindings = None;
            if name.is_none() || self.optional(Kind::CommaToken) {
                bindings = Some(if self.at(Kind::AsteriskToken) {
                    let pos = self.pos();
                    self.next_token();
                    self.expect(Kind::AsKeyword);
                    let name = self.parse_identifier();
                    self.finish(Kind::NamespaceImport, pos, &[name.into()])
                } else {
                    self.parse_named_bindings(Kind::NamedImports)
                });
            }
            let clause = self.finish(Kind::ImportClause, clause_pos, &[name.into(), bindings.into()]);
            self.expect(Kind::FromKeyword);
            self.add_flags(clause, flags)
        });
        let specifier = self.parse_module_specifier();
        let attributes = if self.at(Kind::WithKeyword) || self.at(Kind::AssertKeyword) && !self.after_line_break() {
            Some(self.parse_import_attributes(false))
        } else {
            None
        };
        self.parse_semicolon();
        self.finish(Kind::ImportDeclaration, pos, &[modifiers.into(), clause.into(), specifier.into(), attributes.into()])
    }

    fn parse_import_equals(&mut self, pos: usize, modifiers: Option<List>, name: Id, flags: u16) -> Id {
        self.expect(Kind::EqualsToken);
        let reference_pos = self.pos();
        let reference = if self.at(Kind::RequireKeyword) && self.next_is(Kind::OpenParenToken) {
            self.next_token();
            self.next_token();
            let specifier = self.parse_module_specifier();
            self.expect(Kind::CloseParenToken);
            self.finish(Kind::ExternalModuleReference, reference_pos, &[specifier.into()])
        } else {
            self.parse_entity_name(false, None)
        };
        self.parse_semicolon();
        let id = self.finish(Kind::ImportEqualsDeclaration, pos, &[modifiers.into(), name.into(), reference.into()]);
        self.add_flags(id, flags)
    }

    fn parse_module_specifier(&mut self) -> Id {
        if self.at(Kind::StringLiteral) { self.parse_literal_node() } else { self.parse_expression() }
    }

    /// Parse import attributes. The keyword before them can be parsed already.
    pub(super) fn parse_import_attributes(&mut self, skip_keyword: bool) -> Id {
        let pos = self.pos();
        if !skip_keyword {
            self.next_token();
        }
        let elements = if self.expect(Kind::OpenBraceToken) {
            let elements = self.parse_delimited_list(Context::ImportAttributes, |parser| {
                let pos = parser.pos();
                let name = if parser.at(Kind::StringLiteral) { parser.parse_literal_node() } else { parser.parse_identifier_name() };
                parser.expect(Kind::ColonToken);
                let value = parser.parse_assignment();
                parser.finish(Kind::ImportAttribute, pos, &[name.into(), value.into()])
            });
            self.expect(Kind::CloseBraceToken);
            elements
        } else {
            self.finish_list(&[], self.pos())
        };
        self.finish(Kind::ImportAttributes, pos, &[elements.into()])
    }

    fn parse_module_export_name(&mut self) -> Id {
        if self.at(Kind::StringLiteral) { self.parse_literal_node() } else { self.parse_identifier_name() }
    }

    fn parse_named_bindings(&mut self, kind: Kind) -> Id {
        let pos = self.pos();
        let parse: fn(&mut Self) -> Id = if kind == Kind::NamedImports {
            |parser| parser.parse_specifier(Kind::ImportSpecifier)
        } else {
            |parser| parser.parse_specifier(Kind::ExportSpecifier)
        };
        let elements = self.parse_bracketed_list(Context::ImportOrExportSpecifiers, parse, Kind::OpenBraceToken, Kind::CloseBraceToken);
        self.finish(kind, pos, &[elements.into()])
    }

    /// Parse an import or export specifier, where `type` and `as` can be names.
    fn parse_specifier(&mut self, kind: Kind) -> Id {
        let pos = self.pos();
        // Start of the last name if it is a keyword, which cannot be imported.
        let keyword_start = |parser: &Self| (is_keyword(parser.token) && !parser.is_identifier()).then(|| parser.scanner.start());
        let can_parse_name = |parser: &Self| parser.is_identifier_or_keyword() || parser.at(Kind::StringLiteral);
        let mut keyword = keyword_start(self);
        let mut name = self.parse_module_export_name();
        let mut checked_name = |parser: &mut Self| {
            if !parser.at(Kind::StringLiteral) {
                keyword = keyword_start(parser);
            }
            parser.parse_module_export_name()
        };
        let mut is_type = false;
        let mut can_parse_as = true;
        let mut property = None;
        if self.tree.kind(name) == Kind::Identifier && self.tree.text(name) == "type" {
            if self.at(Kind::AsKeyword) {
                let first_as = self.parse_identifier_name();
                if self.at(Kind::AsKeyword) {
                    let second_as = self.parse_identifier_name();
                    can_parse_as = false;
                    if can_parse_name(self) {
                        is_type = true;
                        property = Some(first_as);
                        name = checked_name(self);
                    } else {
                        property = Some(name);
                        name = second_as;
                    }
                } else if can_parse_name(self) {
                    property = Some(name);
                    can_parse_as = false;
                    name = checked_name(self);
                } else {
                    is_type = true;
                    name = first_as;
                }
            } else if can_parse_name(self) {
                is_type = true;
                name = checked_name(self);
            }
        }
        if can_parse_as && self.optional(Kind::AsKeyword) {
            property = Some(name);
            name = checked_name(self);
        }
        if kind == Kind::ImportSpecifier {
            let name_pos = self.tree.node(name).pos;
            if self.tree.kind(name) != Kind::Identifier {
                self.scanner.error(skip_trivia(self.tree.source, name_pos), IDENTIFIER_EXPECTED);
                name = self.tree.add(Kind::Identifier, name_pos, name_pos, &[]);
            } else if let Some(start) = keyword {
                self.scanner.error(start, IDENTIFIER_EXPECTED);
            }
        }
        let id = self.finish(kind, pos, &[property.into(), name.into()]);
        self.add_flags(id, if is_type { tree::TYPE_ONLY } else { 0 })
    }

    fn parse_export(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        let saved = self.set_context(AWAIT_CONTEXT, true);
        let is_type = self.optional(Kind::TypeKeyword);
        let namespace_pos = self.pos();
        let mut clause = None;
        let mut specifier = None;
        if self.optional(Kind::AsteriskToken) {
            if self.optional(Kind::AsKeyword) {
                let name = self.parse_module_export_name();
                clause = Some(self.finish(Kind::NamespaceExport, namespace_pos, &[name.into()]));
            }
            self.expect(Kind::FromKeyword);
            specifier = Some(self.parse_module_specifier());
        } else {
            clause = Some(self.parse_named_bindings(Kind::NamedExports));
            if self.at(Kind::FromKeyword) || self.at(Kind::StringLiteral) && !self.after_line_break() {
                self.expect(Kind::FromKeyword);
                specifier = Some(self.parse_module_specifier());
            }
        }
        let has_attributes = specifier.is_some() && self.at_any(&[Kind::WithKeyword, Kind::AssertKeyword]) && !self.after_line_break();
        let attributes = has_attributes.then(|| self.parse_import_attributes(false));
        self.parse_semicolon();
        self.context = saved;
        let id = self.finish(Kind::ExportDeclaration, pos, &[modifiers.into(), clause.into(), specifier.into(), attributes.into()]);
        self.add_flags(id, if is_type { tree::TYPE_ONLY } else { 0 })
    }

    fn parse_export_assignment(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        let saved = self.set_context(AWAIT_CONTEXT, true);
        let is_equals = self.at(Kind::EqualsToken);
        self.next_token();
        let expression = self.parse_assignment();
        self.parse_semicolon();
        self.context = saved;
        let id = self.finish(Kind::ExportAssignment, pos, &[modifiers.into(), expression.into()]);
        self.add_flags(id, if is_equals { tree::EXPORT_EQUALS } else { 0 })
    }
}
