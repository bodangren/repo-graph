//! Expressions.

use super::*;

/// Whether a parenthesis starts an arrow function.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Tristate {
    False,
    True,
    Unknown,
}

impl Parser<'_> {
    pub(super) fn is_start_of_left_hand_side_expression(&mut self) -> bool {
        match { self.token } {
            Kind::ThisKeyword
            | Kind::SuperKeyword
            | Kind::NullKeyword
            | Kind::TrueKeyword
            | Kind::FalseKeyword
            | Kind::NumericLiteral
            | Kind::BigIntLiteral
            | Kind::StringLiteral
            | Kind::NoSubstitutionTemplateLiteral
            | Kind::TemplateHead
            | Kind::OpenParenToken
            | Kind::OpenBracketToken
            | Kind::OpenBraceToken
            | Kind::FunctionKeyword
            | Kind::ClassKeyword
            | Kind::NewKeyword
            | Kind::SlashToken
            | Kind::SlashEqualsToken
            | Kind::Identifier => true,
            Kind::ImportKeyword => self.next_is_any(&[Kind::OpenParenToken, Kind::LessThanToken, Kind::DotToken]),
            _ => self.is_identifier(),
        }
    }

    pub(super) fn is_start_of_expression(&mut self) -> bool {
        self.is_start_of_left_hand_side_expression()
            || matches!(
                self.token,
                Kind::PlusToken
                    | Kind::MinusToken
                    | Kind::TildeToken
                    | Kind::ExclamationToken
                    | Kind::DeleteKeyword
                    | Kind::TypeOfKeyword
                    | Kind::VoidKeyword
                    | Kind::PlusPlusToken
                    | Kind::MinusMinusToken
                    | Kind::LessThanToken
                    | Kind::AwaitKeyword
                    | Kind::YieldKeyword
                    | Kind::PrivateIdentifier
                    | Kind::AtToken
            )
            || self.is_binary_operator()
            || self.is_identifier()
    }

    fn is_start_of_expression_statement(&mut self) -> bool {
        !self.at_any(&[Kind::OpenBraceToken, Kind::FunctionKeyword, Kind::ClassKeyword, Kind::AtToken]) && self.is_start_of_expression()
    }

    pub(super) fn parse_expression(&mut self) -> Id {
        self.outside(DECORATOR_CONTEXT, |parser| {
            let pos = parser.pos();
            let mut expression = parser.parse_assignment();
            while let Some(operator) = parser.optional_token(Kind::CommaToken) {
                let right = parser.parse_assignment();
                expression = parser.finish(Kind::BinaryExpression, pos, &[expression.into(), operator.into(), right.into()]);
            }
            expression
        })
    }

    /// Parse an expression where `in` is an operator again.
    pub(super) fn parse_expression_with_in(&mut self) -> Id {
        self.outside(DISALLOW_IN, Self::parse_expression)
    }

    pub(super) fn parse_assignment_with_in(&mut self) -> Id {
        self.outside(DISALLOW_IN, Self::parse_assignment)
    }

    pub(super) fn parse_initializer(&mut self) -> Option<Id> {
        self.optional(Kind::EqualsToken).then(|| self.parse_assignment())
    }

    pub(super) fn parse_assignment(&mut self) -> Id {
        self.parse_assignment_or_arrow(true)
    }

    /// `parseAssignmentExpressionOrHigher(allowReturnTypeInArrowFunction)`.
    fn parse_assignment_or_arrow(&mut self, allow_return_type: bool) -> Id {
        if self.is_yield_expression() {
            return self.parse_yield_expression();
        }
        if let Some(arrow) = self.try_parse_parenthesized_arrow(allow_return_type) {
            return arrow;
        }
        if let Some(arrow) = self.try_parse_async_simple_arrow(allow_return_type) {
            return arrow;
        }
        let pos = self.pos();
        let expression = self.parse_binary(0);
        if self.tree.kind(expression) == Kind::Identifier && self.at(Kind::EqualsGreaterThanToken) {
            return self.parse_simple_arrow(pos, expression, allow_return_type, None);
        }
        if self.is_left_hand_side(expression) {
            self.token = self.scanner.rescan_greater();
            if (Kind::EqualsToken..=Kind::CaretEqualsToken).contains(&self.token) {
                let operator = self.parse_token_node();
                let right = self.parse_assignment_or_arrow(allow_return_type);
                return self.finish(Kind::BinaryExpression, pos, &[expression.into(), operator.into(), right.into()]);
            }
        }
        self.parse_conditional_rest(expression, pos, allow_return_type)
    }

    fn is_left_hand_side(&self, id: Id) -> bool {
        matches!(
            self.tree.kind(id),
            Kind::PropertyAccessExpression
                | Kind::ElementAccessExpression
                | Kind::NewExpression
                | Kind::CallExpression
                | Kind::JsxElement
                | Kind::JsxSelfClosingElement
                | Kind::JsxFragment
                | Kind::TaggedTemplateExpression
                | Kind::ArrayLiteralExpression
                | Kind::ParenthesizedExpression
                | Kind::ObjectLiteralExpression
                | Kind::ClassExpression
                | Kind::FunctionExpression
                | Kind::Identifier
                | Kind::PrivateIdentifier
                | Kind::RegularExpressionLiteral
                | Kind::NumericLiteral
                | Kind::BigIntLiteral
                | Kind::StringLiteral
                | Kind::NoSubstitutionTemplateLiteral
                | Kind::TemplateExpression
                | Kind::FalseKeyword
                | Kind::NullKeyword
                | Kind::ThisKeyword
                | Kind::TrueKeyword
                | Kind::SuperKeyword
                | Kind::NonNullExpression
                | Kind::ExpressionWithTypeArguments
                | Kind::MetaProperty
                | Kind::ImportKeyword
                | Kind::MissingDeclaration
        )
    }

    fn next_is_identifier_keyword_or_literal_on_same_line(&mut self) -> bool {
        self.look_ahead(|parser| {
            parser.next_token();
            parser.is_literal_property_name() && !parser.after_line_break()
        })
    }

    fn is_yield_expression(&mut self) -> bool {
        self.at(Kind::YieldKeyword) && (self.in_context(YIELD_CONTEXT) || self.next_is_identifier_keyword_or_literal_on_same_line())
    }

    fn parse_yield_expression(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        if self.after_line_break() || !self.at(Kind::AsteriskToken) && !self.is_start_of_expression() {
            return self.finish(Kind::YieldExpression, pos, &[Slot::None, Slot::None]);
        }
        let asterisk = self.optional_token(Kind::AsteriskToken);
        let expression = self.parse_assignment();
        self.finish(Kind::YieldExpression, pos, &[asterisk.into(), expression.into()])
    }

    fn parse_simple_arrow(&mut self, pos: usize, name: Id, allow_return_type: bool, modifiers: Option<List>) -> Id {
        let name_pos = self.tree.node(name).pos;
        let parameter = self.finish(Kind::Parameter, name_pos, &[Slot::None, Slot::None, name.into(), Slot::None, Slot::None, Slot::None]);
        let parameters = self.finish_list(&[parameter], name_pos);
        let arrow = self.expect_token(Kind::EqualsGreaterThanToken);
        let body = self.parse_arrow_body(modifiers.is_some(), allow_return_type);
        self.finish(Kind::ArrowFunction, pos, &[modifiers.into(), Slot::None, parameters.into(), Slot::None, arrow.into(), body.into()])
    }

    fn try_parse_parenthesized_arrow(&mut self, allow_return_type: bool) -> Option<Id> {
        let start = match { self.token } {
            Kind::OpenParenToken | Kind::LessThanToken | Kind::AsyncKeyword => self.look_ahead(Self::is_parenthesized_arrow),
            Kind::EqualsGreaterThanToken => Tristate::True,
            _ => Tristate::False,
        };
        match start {
            Tristate::False => None,
            Tristate::True => self.parse_parenthesized_arrow(true, true),
            Tristate::Unknown => self.try_parse(|parser| {
                let start = parser.scanner.start();
                if parser.not_arrows.contains(&start) {
                    return None;
                }
                let arrow = parser.parse_parenthesized_arrow(false, allow_return_type);
                if arrow.is_none() {
                    parser.not_arrows.insert(start);
                }
                arrow
            }),
        }
    }

    fn is_parenthesized_arrow(&mut self) -> Tristate {
        if self.at(Kind::AsyncKeyword) {
            self.next_token();
            if self.after_line_break() || !self.at_any(&[Kind::OpenParenToken, Kind::LessThanToken]) {
                return Tristate::False;
            }
        }
        let first = self.token;
        let second = self.next_token();
        if first != Kind::OpenParenToken {
            return self.is_generic_arrow();
        }
        match second {
            Kind::CloseParenToken => {
                return match self.next_token() {
                    Kind::EqualsGreaterThanToken | Kind::ColonToken | Kind::OpenBraceToken => Tristate::True,
                    _ => Tristate::False,
                };
            }
            Kind::OpenBracketToken | Kind::OpenBraceToken => return Tristate::Unknown,
            Kind::DotDotDotToken => return Tristate::True,
            _ => {}
        }
        if is_modifier(second)
            && second != Kind::AsyncKeyword
            && self.look_ahead(|parser| {
                parser.next_token();
                parser.is_identifier()
            })
        {
            return if self.next_token() == Kind::AsKeyword { Tristate::False } else { Tristate::True };
        }
        if !self.is_identifier() && second != Kind::ThisKeyword {
            return Tristate::False;
        }
        match self.next_token() {
            Kind::ColonToken => Tristate::True,
            Kind::QuestionToken => match self.next_token() {
                Kind::ColonToken | Kind::CommaToken | Kind::EqualsToken | Kind::CloseParenToken => Tristate::True,
                _ => Tristate::False,
            },
            Kind::CommaToken | Kind::EqualsToken | Kind::CloseParenToken => Tristate::Unknown,
            _ => Tristate::False,
        }
    }

    /// Decide at the token after `<`.
    fn is_generic_arrow(&mut self) -> Tristate {
        if !self.is_identifier() && !self.at(Kind::ConstKeyword) {
            return Tristate::False;
        }
        if !self.script.jsx {
            return Tristate::Unknown;
        }
        let arrow = self.look_ahead(|parser| {
            parser.optional(Kind::ConstKeyword);
            match parser.next_token() {
                Kind::ExtendsKeyword => !matches!(parser.next_token(), Kind::EqualsToken | Kind::GreaterThanToken | Kind::SlashToken),
                third => matches!(third, Kind::CommaToken | Kind::EqualsToken),
            }
        });
        if arrow { Tristate::True } else { Tristate::False }
    }

    fn try_parse_async_simple_arrow(&mut self, allow_return_type: bool) -> Option<Id> {
        let is_arrow = self.at(Kind::AsyncKeyword)
            && self.look_ahead(|parser| {
                parser.next_token();
                if parser.after_line_break() || parser.at(Kind::EqualsGreaterThanToken) {
                    return false;
                }
                let expression = parser.parse_binary(0);
                !parser.after_line_break() && parser.tree.kind(expression) == Kind::Identifier && parser.at(Kind::EqualsGreaterThanToken)
            });
        if !is_arrow {
            return None;
        }
        let pos = self.pos();
        let modifiers = self.parse_leading_modifier(Kind::AsyncKeyword);
        let name = self.parse_binary(0);
        Some(self.parse_simple_arrow(pos, name, allow_return_type, modifiers))
    }

    fn parse_parenthesized_arrow(&mut self, allow_ambiguity: bool, allow_return_type: bool) -> Option<Id> {
        let pos = self.pos();
        let modifiers = self.parse_leading_modifier(Kind::AsyncKeyword);
        let is_async = modifiers.is_some();
        let type_parameters = self.parse_type_parameters();
        let parameters = if self.expect(Kind::OpenParenToken) {
            let parameters = self.parse_parameter_list(if is_async { AWAIT } else { 0 }, allow_ambiguity)?;
            if !self.expect(Kind::CloseParenToken) && !allow_ambiguity {
                return None;
            }
            parameters
        } else if allow_ambiguity {
            self.missing_list()
        } else {
            return None;
        };
        let has_return_colon = self.at(Kind::ColonToken);
        let return_type = self.parse_return_type(Kind::ColonToken, false);
        if !allow_ambiguity {
            if return_type.is_some_and(|id| self.blocks_arrow_function(id)) {
                return None;
            }
            let mut unwrapped = return_type;
            while let Some(id) = unwrapped.filter(|id| self.tree.kind(*id) == Kind::ParenthesizedType) {
                unwrapped = self.tree.child(id, 0);
            }
            let is_jsdoc_function = unwrapped.is_some_and(|id| self.tree.kind(id) == Kind::JSDocFunctionType);
            if !self.at(Kind::EqualsGreaterThanToken) && (is_jsdoc_function || !self.at(Kind::OpenBraceToken)) {
                return None;
            }
        }
        let has_body = self.at_any(&[Kind::EqualsGreaterThanToken, Kind::OpenBraceToken]);
        let arrow = self.expect_token(Kind::EqualsGreaterThanToken);
        let body = if has_body { self.parse_arrow_body(is_async, allow_return_type) } else { self.parse_identifier() };
        if !allow_return_type && has_return_colon && !self.at(Kind::ColonToken) {
            return None;
        }
        let slots = [modifiers.into(), type_parameters.into(), parameters.into(), return_type.into(), arrow.into(), body.into()];
        Some(self.finish(Kind::ArrowFunction, pos, &slots))
    }

    fn parse_arrow_body(&mut self, is_async: bool, allow_return_type: bool) -> Id {
        let flags = if is_async { AWAIT } else { 0 };
        if self.at(Kind::OpenBraceToken) {
            return self.parse_function_block(flags, None);
        }
        if !self.at_any(&[Kind::SemicolonToken, Kind::FunctionKeyword, Kind::ClassKeyword])
            && self.is_start_of_statement()
            && !self.is_start_of_expression_statement()
        {
            return self.parse_function_block(flags | IGNORE_MISSING_OPEN_BRACE, None);
        }
        self.outside(YIELD_CONTEXT, |parser| {
            parser.set_context(AWAIT_CONTEXT, is_async);
            parser.parse_assignment_or_arrow(allow_return_type)
        })
    }

    fn parse_conditional_rest(&mut self, condition: Id, pos: usize, allow_return_type: bool) -> Id {
        let Some(question) = self.optional_token(Kind::QuestionToken) else { return condition };
        let when_true = self.outside(DISALLOW_IN | DECORATOR_CONTEXT, |parser| parser.parse_assignment_or_arrow(false));
        let colon = self.expect_token(Kind::ColonToken);
        let when_false =
            if self.tree.is_missing(colon) { self.missing_identifier() } else { self.parse_assignment_or_arrow(allow_return_type) };
        let slots = [condition.into(), question.into(), when_true.into(), colon.into(), when_false.into()];
        self.finish(Kind::ConditionalExpression, pos, &slots)
    }

    fn parse_binary(&mut self, precedence: i8) -> Id {
        let pos = self.pos();
        let left = self.parse_unary_or_higher();
        self.parse_binary_rest(precedence, left, pos)
    }

    fn parse_binary_rest(&mut self, precedence: i8, mut left: Id, pos: usize) -> Id {
        loop {
            self.token = self.scanner.rescan_greater();
            let new_precedence = binary_precedence(self.token);
            let consume = new_precedence > precedence || new_precedence == precedence && self.at(Kind::AsteriskAsteriskToken);
            if !consume || self.at(Kind::InKeyword) && self.in_context(DISALLOW_IN) {
                return left;
            }
            if self.at_any(&[Kind::AsKeyword, Kind::SatisfiesKeyword]) {
                if self.after_line_break() {
                    return left;
                }
                let kind = if self.at(Kind::AsKeyword) { Kind::AsExpression } else { Kind::SatisfiesExpression };
                self.next_token();
                let right = self.parse_type();
                left = self.finish(kind, self.tree.node(left).pos, &[left.into(), right.into()]);
            } else {
                let operator = self.parse_token_node();
                let right = self.parse_binary(new_precedence);
                left = self.finish(Kind::BinaryExpression, pos, &[left.into(), operator.into(), right.into()]);
            }
        }
    }

    pub(super) fn is_binary_operator(&self) -> bool {
        !(self.in_context(DISALLOW_IN) && self.at(Kind::InKeyword)) && binary_precedence(self.token) > 0
    }

    pub(super) fn parse_unary_or_higher(&mut self) -> Id {
        let is_update = match { self.token } {
            Kind::PlusToken
            | Kind::MinusToken
            | Kind::TildeToken
            | Kind::ExclamationToken
            | Kind::DeleteKeyword
            | Kind::TypeOfKeyword
            | Kind::VoidKeyword
            | Kind::AwaitKeyword => false,
            Kind::LessThanToken => self.script.jsx,
            _ => true,
        };
        if is_update {
            let pos = self.pos();
            let update = self.parse_update();
            return if self.at(Kind::AsteriskAsteriskToken) {
                self.parse_binary_rest(binary_precedence(Kind::AsteriskAsteriskToken), update, pos)
            } else {
                update
            };
        }
        let operator = self.token;
        let unary = self.parse_simple_unary();
        if self.at(Kind::AsteriskAsteriskToken) {
            let text = if self.tree.kind(unary) == Kind::TypeAssertionExpression {
                "A type assertion expression is not allowed in the left-hand side of an exponentiation expression. \
                 Consider enclosing the expression in parentheses."
            } else {
                "An unary expression with the '{0}' operator is not allowed in the left-hand side of an exponentiation expression. \
                 Consider enclosing the expression in parentheses."
            };
            self.scanner.error_with(skip_trivia(self.tree.source, self.tree.node(unary).pos), text, Argument::Token(operator));
        }
        unary
    }

    pub(super) fn parse_simple_unary(&mut self) -> Id {
        let kind = match { self.token } {
            Kind::PlusToken | Kind::MinusToken | Kind::TildeToken | Kind::ExclamationToken => Kind::PrefixUnaryExpression,
            Kind::DeleteKeyword => Kind::DeleteExpression,
            Kind::TypeOfKeyword => Kind::TypeOfExpression,
            Kind::VoidKeyword => Kind::VoidExpression,
            Kind::LessThanToken if self.script.jsx => return self.parse_jsx_element(true, None, true),
            Kind::LessThanToken => return self.parse_type_assertion(),
            Kind::AwaitKeyword if self.in_context(AWAIT_CONTEXT) || self.next_is_identifier_keyword_or_literal_on_same_line() => {
                Kind::AwaitExpression
            }
            _ => return self.parse_update(),
        };
        let pos = self.pos();
        let operator = if kind == Kind::PrefixUnaryExpression { self.token } else { Kind::Unknown };
        self.next_token();
        let operand = self.parse_simple_unary();
        self.finish_with(kind, operator, pos, &[operand.into()])
    }

    fn parse_type_assertion(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        let target = self.parse_type();
        self.expect(Kind::GreaterThanToken);
        let expression = self.parse_simple_unary();
        self.finish(Kind::TypeAssertionExpression, pos, &[target.into(), expression.into()])
    }

    fn parse_update(&mut self) -> Id {
        let pos = self.pos();
        if self.at_any(&[Kind::PlusPlusToken, Kind::MinusMinusToken]) {
            let operator = self.token;
            self.next_token();
            let operand = self.parse_left_hand_side();
            return self.finish_with(Kind::PrefixUnaryExpression, operator, pos, &[operand.into()]);
        }
        let is_element = |parser: &mut Self| {
            parser.next_token();
            parser.is_identifier_or_keyword() || parser.at(Kind::GreaterThanToken)
        };
        if self.script.jsx && self.at(Kind::LessThanToken) && self.look_ahead(is_element) {
            return self.parse_jsx_element(true, None, false);
        }
        let expression = self.parse_left_hand_side();
        if self.at_any(&[Kind::PlusPlusToken, Kind::MinusMinusToken]) && !self.after_line_break() {
            let operator = self.token;
            self.next_token();
            let pos = self.tree.node(expression).pos;
            return self.finish_with(Kind::PostfixUnaryExpression, operator, pos, &[expression.into()]);
        }
        expression
    }

    pub(super) fn parse_left_hand_side(&mut self) -> Id {
        let pos = self.pos();
        let expression = if self.at(Kind::ImportKeyword) && self.next_is_any(&[Kind::OpenParenToken, Kind::LessThanToken]) {
            self.parse_token_node()
        } else if self.at(Kind::ImportKeyword) && self.next_is(Kind::DotToken) {
            self.next_token();
            self.next_token();
            let name = self.parse_identifier_name();
            self.finish_with(Kind::MetaProperty, Kind::ImportKeyword, pos, &[name.into()])
        } else if self.at(Kind::SuperKeyword) {
            self.parse_super()
        } else {
            let primary = self.parse_primary();
            self.parse_member_rest(pos, primary, true)
        };
        self.parse_call_rest(pos, expression)
    }

    fn parse_super(&mut self) -> Id {
        let pos = self.pos();
        let mut expression = self.parse_token_node();
        if self.at(Kind::LessThanToken) {
            let start = self.pos();
            if let Some(type_arguments) = self.try_parse(Self::parse_type_arguments_in_expression) {
                self.scanner.error(start, "'super' may not use type arguments.");
                if !self.is_template_start() {
                    // TypeScript does not finish this node, so it has no position of its own.
                    let slots = [expression.into(), type_arguments.into()];
                    expression = self.tree.add(Kind::ExpressionWithTypeArguments, usize::MAX, usize::MAX, &slots);
                }
            }
        }
        if self.at_any(&[Kind::OpenParenToken, Kind::DotToken, Kind::OpenBracketToken]) {
            return expression;
        }
        let text = "'super' must be followed by an argument list or member access.";
        self.expect_token_or(Kind::DotToken, text, Kind::DotToken);
        let name = self.parse_right_side_of_dot(true, true, true);
        self.finish(Kind::PropertyAccessExpression, pos, &[expression.into(), Slot::None, name.into()])
    }

    /// `parseRightSideOfDot`. A name on the next line that starts a statement is not part of the access.
    pub(super) fn parse_right_side_of_dot(&mut self, allow_keywords: bool, allow_private: bool, allow_escapes: bool) -> Id {
        if self.after_line_break() && self.is_identifier_or_keyword() && self.next_is_identifier_or_keyword_on_same_line() {
            return self.missing_identifier_at_full_start(IDENTIFIER_EXPECTED);
        }
        if self.at(Kind::PrivateIdentifier) {
            let name = self.parse_private_identifier();
            return if allow_private { name } else { self.missing_identifier_at_full_start(IDENTIFIER_EXPECTED) };
        }
        match (allow_keywords, allow_escapes) {
            (true, true) => self.parse_identifier_name(),
            (true, false) => self.parse_identifier_name_without_escapes(),
            (false, _) => self.parse_identifier(),
        }
    }

    fn is_optional_chain(&mut self, id: Id) -> bool {
        let is_chain = |tree: &Tree, id: Id| tree.node(id).flags & tree::OPTIONAL_CHAIN != 0;
        if is_chain(&self.tree, id) {
            return true;
        }
        let mut inner = id;
        while self.tree.kind(inner) == Kind::NonNullExpression && !is_chain(&self.tree, inner) {
            let Some(child) = self.tree.child(inner, 0) else { return false };
            inner = child;
        }
        if inner == id || !is_chain(&self.tree, inner) {
            return false;
        }
        let mut node = id;
        while self.tree.kind(node) == Kind::NonNullExpression {
            self.add_flags(node, tree::OPTIONAL_CHAIN);
            let Some(child) = self.tree.child(node, 0) else { break };
            node = child;
        }
        true
    }

    fn finish_access(&mut self, kind: Kind, pos: usize, expression: Id, question_dot: Option<Id>, name: Id) -> Id {
        let is_chain = question_dot.is_some() || self.is_optional_chain(expression);
        let access = self.finish(kind, pos, &[expression.into(), question_dot.into(), name.into()]);
        self.add_flags(access, if is_chain { tree::OPTIONAL_CHAIN } else { 0 })
    }

    fn parse_property_access_rest(&mut self, pos: usize, expression: Id, question_dot: Option<Id>) -> Id {
        let name = self.parse_right_side_of_dot(true, true, true);
        let access = self.finish_access(Kind::PropertyAccessExpression, pos, expression, question_dot, name);
        if self.tree.node(access).flags & tree::OPTIONAL_CHAIN != 0 && self.tree.kind(name) == Kind::PrivateIdentifier {
            self.scanner.error(self.tree.node(name).pos, "An optional chain cannot contain private identifiers.");
        }
        if self.tree.kind(expression) == Kind::ExpressionWithTypeArguments
            && let Some(arguments) = self.tree.list(expression, 1)
        {
            let text = "An instantiation expression cannot be followed by a property access.";
            self.scanner.error(self.tree.list_range(arguments).0 - 1, text);
        }
        access
    }

    fn parse_element_access_rest(&mut self, pos: usize, expression: Id, question_dot: Option<Id>) -> Id {
        let argument = if self.at(Kind::CloseBracketToken) {
            self.missing_identifier_at_full_start("An element access expression should take an argument.")
        } else {
            self.parse_expression_with_in()
        };
        self.expect(Kind::CloseBracketToken);
        self.finish_access(Kind::ElementAccessExpression, pos, expression, question_dot, argument)
    }

    pub(super) fn parse_member_rest(&mut self, pos: usize, mut expression: Id, allow_optional_chain: bool) -> Id {
        loop {
            let starts_chain = |parser: &mut Self| {
                parser.next_token();
                parser.is_identifier_or_keyword() || parser.at(Kind::OpenBracketToken) || parser.is_template_start()
            };
            let mut question_dot = None;
            let is_property = if allow_optional_chain && self.at(Kind::QuestionDotToken) && self.look_ahead(starts_chain) {
                question_dot = Some(self.parse_token_node());
                self.is_identifier_or_keyword()
            } else {
                self.optional(Kind::DotToken)
            };
            if is_property {
                expression = self.parse_property_access_rest(pos, expression, question_dot);
            } else if (question_dot.is_some() || !self.in_context(DECORATOR_CONTEXT)) && self.optional(Kind::OpenBracketToken) {
                expression = self.parse_element_access_rest(pos, expression, question_dot);
            } else if self.is_template_start() {
                let (tag, type_arguments) = match question_dot {
                    None => self.split_type_arguments(expression),
                    Some(_) => (expression, None),
                };
                expression = self.parse_tagged_template_rest(pos, tag, question_dot, type_arguments);
            } else if question_dot.is_some() {
                return expression;
            } else if self.at(Kind::ExclamationToken) && !self.after_line_break() {
                self.next_token();
                expression = self.finish(Kind::NonNullExpression, pos, &[expression.into()]);
            } else if let Some(type_arguments) = self.try_parse(Self::parse_type_arguments_in_expression) {
                expression = self.finish(Kind::ExpressionWithTypeArguments, pos, &[expression.into(), type_arguments.into()]);
            } else {
                return expression;
            }
        }
    }

    /// Take the type arguments off an instantiation expression, because the call or tag around it gets them.
    fn split_type_arguments(&self, id: Id) -> (Id, Option<List>) {
        match self.tree.child(id, 0) {
            Some(expression) if self.tree.kind(id) == Kind::ExpressionWithTypeArguments => (expression, self.tree.list(id, 1)),
            _ => (id, None),
        }
    }

    fn is_template_start(&self) -> bool {
        self.at_any(&[Kind::NoSubstitutionTemplateLiteral, Kind::TemplateHead])
    }

    fn parse_tagged_template_rest(&mut self, pos: usize, tag: Id, question_dot: Option<Id>, type_arguments: Option<List>) -> Id {
        let template = if self.at(Kind::NoSubstitutionTemplateLiteral) {
            self.token = self.scanner.rescan_template(true);
            self.parse_literal_node()
        } else {
            self.parse_template_expression(true)
        };
        let is_chain = question_dot.is_some() || self.tree.node(tag).flags & tree::OPTIONAL_CHAIN != 0;
        let slots = [tag.into(), question_dot.into(), type_arguments.into(), template.into()];
        let id = self.finish(Kind::TaggedTemplateExpression, pos, &slots);
        self.add_flags(id, if is_chain { tree::OPTIONAL_CHAIN } else { 0 })
    }

    pub(super) fn parse_call_rest(&mut self, pos: usize, mut expression: Id) -> Id {
        loop {
            expression = self.parse_member_rest(pos, expression, true);
            let mut type_arguments = None;
            let question_dot = self.optional_token(Kind::QuestionDotToken);
            if question_dot.is_some() {
                type_arguments = self.try_parse(Self::parse_type_arguments_in_expression);
                if self.is_template_start() {
                    expression = self.parse_tagged_template_rest(pos, expression, question_dot, type_arguments);
                    continue;
                }
            }
            if type_arguments.is_some() || self.at(Kind::OpenParenToken) {
                if question_dot.is_none() {
                    (expression, type_arguments) = self.split_type_arguments(expression);
                }
                let arguments = self.parse_arguments();
                let is_chain = question_dot.is_some() || self.is_optional_chain(expression);
                let slots = [expression.into(), question_dot.into(), type_arguments.into(), arguments.into()];
                expression = self.finish(Kind::CallExpression, pos, &slots);
                self.add_flags(expression, if is_chain { tree::OPTIONAL_CHAIN } else { 0 });
                continue;
            }
            if question_dot.is_some() {
                let name = self.missing_identifier();
                expression = self.finish_access(Kind::PropertyAccessExpression, pos, expression, question_dot, name);
            }
            return expression;
        }
    }

    fn parse_arguments(&mut self) -> List {
        self.expect(Kind::OpenParenToken);
        let arguments = self.parse_delimited_list(Context::ArgumentExpressions, |parser| {
            parser.outside(DISALLOW_IN | DECORATOR_CONTEXT, Self::parse_argument_or_element)
        });
        self.expect(Kind::CloseParenToken);
        arguments
    }

    fn parse_argument_or_element(&mut self) -> Id {
        let pos = self.pos();
        match { self.token } {
            Kind::DotDotDotToken => {
                self.next_token();
                let expression = self.parse_assignment();
                self.finish(Kind::SpreadElement, pos, &[expression.into()])
            }
            Kind::CommaToken => self.finish(Kind::OmittedExpression, pos, &[]),
            _ => self.parse_assignment(),
        }
    }

    fn parse_type_arguments_in_expression(&mut self) -> Option<List> {
        if self.script.javascript || !self.rescan_less_than() {
            return None;
        }
        self.next_token();
        let type_arguments = self.parse_delimited_list(Context::TypeArguments, Self::parse_type);
        self.token = self.scanner.rescan_greater();
        if !self.at(Kind::GreaterThanToken) {
            return None;
        }
        self.next_token();
        let can_follow = match { self.token } {
            Kind::OpenParenToken | Kind::NoSubstitutionTemplateLiteral | Kind::TemplateHead => true,
            Kind::LessThanToken | Kind::GreaterThanToken | Kind::PlusToken | Kind::MinusToken => false,
            _ => self.after_line_break() || self.is_binary_operator() || !self.is_start_of_expression(),
        };
        can_follow.then_some(type_arguments)
    }

    fn parse_primary(&mut self) -> Id {
        match { self.token } {
            Kind::NoSubstitutionTemplateLiteral => {
                if self.scanner.has_invalid_escape() {
                    self.token = self.scanner.rescan_template(false);
                }
                self.parse_literal_node()
            }
            Kind::NumericLiteral | Kind::BigIntLiteral | Kind::StringLiteral => self.parse_literal_node(),
            Kind::ThisKeyword | Kind::SuperKeyword | Kind::NullKeyword | Kind::TrueKeyword | Kind::FalseKeyword => self.parse_token_node(),
            Kind::OpenParenToken => {
                let pos = self.pos();
                self.next_token();
                let expression = self.parse_expression_with_in();
                self.expect(Kind::CloseParenToken);
                self.finish(Kind::ParenthesizedExpression, pos, &[expression.into()])
            }
            Kind::OpenBracketToken => self.parse_array_literal(),
            Kind::OpenBraceToken => self.parse_object_literal(),
            Kind::AsyncKeyword if self.next_is_on_same_line(Kind::FunctionKeyword) => self.parse_function_expression(),
            Kind::FunctionKeyword => self.parse_function_expression(),
            Kind::AtToken => self.parse_decorated_expression(),
            Kind::ClassKeyword => self.parse_class(self.pos(), None, Kind::ClassExpression),
            Kind::NewKeyword => self.parse_new(),
            Kind::SlashToken | Kind::SlashEqualsToken => {
                self.token = self.scanner.rescan_slash();
                self.parse_literal_node()
            }
            Kind::TemplateHead => self.parse_template_expression(false),
            Kind::PrivateIdentifier => self.parse_private_identifier(),
            _ => self.parse_identifier_or(EXPRESSION_EXPECTED),
        }
    }

    /// Parse one value of a JSON text. A token that starts no value starts an object without its brace.
    pub(super) fn parse_json_value(&mut self) -> Id {
        match { self.token } {
            Kind::OpenBracketToken => self.parse_array_literal(),
            Kind::TrueKeyword | Kind::FalseKeyword | Kind::NullKeyword => self.parse_token_node(),
            Kind::MinusToken
                if self.look_ahead(|parser| parser.next_token() == Kind::NumericLiteral && parser.next_token() != Kind::ColonToken) =>
            {
                self.parse_simple_unary()
            }
            Kind::NumericLiteral | Kind::StringLiteral if !self.next_is(Kind::ColonToken) => self.parse_literal_node(),
            _ => self.parse_object_literal(),
        }
    }

    fn parse_array_literal(&mut self) -> Id {
        let pos = self.pos();
        self.expect(Kind::OpenBracketToken);
        let elements = self.parse_delimited_list(Context::ArrayLiteralMembers, Self::parse_argument_or_element);
        self.expect(Kind::CloseBracketToken);
        self.finish(Kind::ArrayLiteralExpression, pos, &[elements.into()])
    }

    fn parse_object_literal(&mut self) -> Id {
        let pos = self.pos();
        self.expect(Kind::OpenBraceToken);
        let properties = self.parse_delimited_list(Context::ObjectLiteralMembers, Self::parse_object_literal_element);
        self.expect(Kind::CloseBraceToken);
        self.finish(Kind::ObjectLiteralExpression, pos, &[properties.into()])
    }

    fn parse_object_literal_element(&mut self) -> Id {
        let pos = self.pos();
        if self.optional(Kind::DotDotDotToken) {
            let expression = self.parse_assignment();
            return self.finish(Kind::SpreadAssignment, pos, &[expression.into()]);
        }
        let modifiers = self.parse_modifiers(true, false, false);
        if self.parse_contextual_modifier(Kind::GetKeyword) {
            return self.parse_accessor(pos, modifiers, Kind::GetAccessor, 0);
        }
        if self.parse_contextual_modifier(Kind::SetKeyword) {
            return self.parse_accessor(pos, modifiers, Kind::SetAccessor, 0);
        }
        let asterisk = self.optional_token(Kind::AsteriskToken);
        let is_identifier = self.is_identifier();
        let name = self.parse_property_name();
        let question = self.optional_token(Kind::QuestionToken);
        let exclamation = self.optional_token(Kind::ExclamationToken);
        if asterisk.is_some() || self.at_any(&[Kind::OpenParenToken, Kind::LessThanToken]) {
            return self.parse_method(pos, [modifiers.into(), asterisk.into(), name.into(), question.into(), exclamation.into()], None);
        }
        if is_identifier && !self.at(Kind::ColonToken) {
            let equals = self.optional_token(Kind::EqualsToken);
            let initializer = equals.map(|_| self.parse_assignment_with_in());
            let slots = [modifiers.into(), name.into(), question.into(), exclamation.into(), equals.into(), initializer.into()];
            return self.finish(Kind::ShorthandPropertyAssignment, pos, &slots);
        }
        self.expect(Kind::ColonToken);
        let initializer = self.parse_assignment_with_in();
        let slots = [modifiers.into(), name.into(), question.into(), exclamation.into(), initializer.into()];
        self.finish(Kind::PropertyAssignment, pos, &slots)
    }

    fn parse_function_expression(&mut self) -> Id {
        self.outside(DECORATOR_CONTEXT, |parser| {
            let pos = parser.pos();
            let modifiers = parser.parse_modifiers(false, false, false);
            parser.expect(Kind::FunctionKeyword);
            let asterisk = parser.optional_token(Kind::AsteriskToken);
            let is_async = parser.has_modifier(modifiers, Kind::AsyncKeyword);
            let flags = if asterisk.is_some() { YIELD } else { 0 } | if is_async { AWAIT } else { 0 };
            // `yield` and `await` are accepted as names in every context.
            let name = parser.is_binding_identifier().then(|| parser.parse_binding_identifier());
            let type_parameters = parser.parse_type_parameters();
            let parameters = parser.parse_parameters(flags);
            let return_type = parser.parse_return_type(Kind::ColonToken, false);
            let body = parser.parse_function_block(flags, None);
            let slots = [
                modifiers.into(),
                asterisk.into(),
                name.into(),
                type_parameters.into(),
                parameters.into(),
                return_type.into(),
                body.into(),
            ];
            parser.finish(Kind::FunctionExpression, pos, &slots)
        })
    }

    fn parse_new(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        if self.optional(Kind::DotToken) {
            let name = self.parse_identifier_name();
            return self.finish_with(Kind::MetaProperty, Kind::NewKeyword, pos, &[name.into()]);
        }
        let expression_pos = self.pos();
        let primary = self.parse_primary();
        let member = self.parse_member_rest(expression_pos, primary, false);
        let (expression, type_arguments) = self.split_type_arguments(member);
        if self.at(Kind::QuestionDotToken) {
            let text = "Invalid optional chain from new expression. Did you mean to call '{0}()'?";
            self.error_at_token_with(text, self.source_text(expression));
        }
        let arguments = self.at(Kind::OpenParenToken).then(|| self.parse_arguments());
        self.finish(Kind::NewExpression, pos, &[expression.into(), Slot::None, type_arguments.into(), arguments.into()])
    }

    fn parse_template_expression(&mut self, tagged: bool) -> Id {
        let pos = self.pos();
        let head = self.parse_template_head(tagged);
        let spans_pos = self.pos();
        let mut spans = Vec::new();
        loop {
            let span_pos = self.pos();
            let expression = self.parse_expression_with_in();
            let literal = self.parse_literal_of_template_span(tagged);
            spans.push(self.finish(Kind::TemplateSpan, span_pos, &[expression.into(), literal.into()]));
            if self.tree.kind(literal) != Kind::TemplateMiddle {
                break;
            }
        }
        let spans = self.finish_list(&spans, spans_pos);
        self.finish(Kind::TemplateExpression, pos, &[head.into(), spans.into()])
    }

    pub(super) fn parse_template_head(&mut self, tagged: bool) -> Id {
        if !tagged && self.scanner.has_invalid_escape() {
            self.token = self.scanner.rescan_template(false);
        }
        self.parse_literal_node()
    }

    pub(super) fn parse_literal_of_template_span(&mut self, tagged: bool) -> Id {
        if self.at(Kind::CloseBraceToken) {
            self.token = self.scanner.rescan_template(tagged);
            self.parse_literal_node()
        } else {
            self.expect_token_or(Kind::TemplateTail, EXPECTED, Kind::CloseBraceToken)
        }
    }
}

fn binary_precedence(kind: Kind) -> i8 {
    match kind {
        Kind::QuestionQuestionToken | Kind::BarBarToken => 5,
        Kind::AmpersandAmpersandToken => 6,
        Kind::BarToken => 7,
        Kind::CaretToken => 8,
        Kind::AmpersandToken => 9,
        Kind::EqualsEqualsToken | Kind::ExclamationEqualsToken | Kind::EqualsEqualsEqualsToken | Kind::ExclamationEqualsEqualsToken => 10,
        Kind::LessThanToken
        | Kind::GreaterThanToken
        | Kind::LessThanEqualsToken
        | Kind::GreaterThanEqualsToken
        | Kind::InstanceOfKeyword
        | Kind::InKeyword
        | Kind::AsKeyword
        | Kind::SatisfiesKeyword => 11,
        Kind::LessThanLessThanToken | Kind::GreaterThanGreaterThanToken | Kind::GreaterThanGreaterThanGreaterThanToken => 12,
        Kind::PlusToken | Kind::MinusToken => 13,
        Kind::AsteriskToken | Kind::SlashToken | Kind::PercentToken => 14,
        Kind::AsteriskAsteriskToken => 15,
        _ => -1,
    }
}
