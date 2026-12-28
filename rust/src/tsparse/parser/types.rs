//! Types, parameters, and the members of interfaces.

use super::*;

/// Words that are types of their own unless a dot follows.
const TYPE_KEYWORDS: [Kind; 10] = [
    Kind::AnyKeyword,
    Kind::UnknownKeyword,
    Kind::StringKeyword,
    Kind::NumberKeyword,
    Kind::BigIntKeyword,
    Kind::SymbolKeyword,
    Kind::BooleanKeyword,
    Kind::UndefinedKeyword,
    Kind::NeverKeyword,
    Kind::ObjectKeyword,
];

impl Parser<'_> {
    /// Parse a dotted name. A `<` after a dot ends it, so that `a.<b>` keeps its type arguments.
    pub(super) fn parse_entity_name(&mut self, allow_keywords: bool, expected: Option<&'static str>) -> Id {
        let pos = self.pos();
        let valid = if allow_keywords { self.is_identifier_or_keyword() } else { self.is_identifier() };
        let mut entity = self.create_identifier_or(valid, expected, "Private identifiers are not allowed outside class bodies.");
        while self.optional(Kind::DotToken) && !self.at(Kind::LessThanToken) {
            let right = self.parse_right_side_of_dot(allow_keywords, false, true);
            entity = self.finish(Kind::QualifiedName, pos, &[entity.into(), right.into()]);
        }
        entity
    }

    /// Split `<<` so that the first `<` can open type arguments.
    pub(super) fn rescan_less_than(&mut self) -> bool {
        self.token = self.scanner.rescan_first(Kind::LessThanLessThanToken, Kind::LessThanToken);
        self.at(Kind::LessThanToken)
    }

    fn parse_type_argument_list(&mut self) -> List {
        self.parse_bracketed_list(Context::TypeArguments, Self::parse_type, Kind::LessThanToken, Kind::GreaterThanToken)
    }

    pub(super) fn try_parse_type_arguments(&mut self) -> Option<List> {
        self.at(Kind::LessThanToken).then(|| self.parse_type_argument_list())
    }

    fn parse_type_arguments_of_reference(&mut self) -> Option<List> {
        (!self.after_line_break() && self.rescan_less_than()).then(|| self.parse_type_argument_list())
    }

    fn parse_type_reference(&mut self) -> Id {
        let pos = self.pos();
        let name = self.parse_entity_name(true, Some("Type expected."));
        let type_arguments = self.parse_type_arguments_of_reference();
        self.finish(Kind::TypeReference, pos, &[name.into(), type_arguments.into()])
    }

    /// `typeHasArrowFunctionBlockingParseError`.
    pub(super) fn blocks_arrow_function(&self, id: Id) -> bool {
        let child_blocks = |slot: usize| self.tree.child(id, slot).is_some_and(|child| self.blocks_arrow_function(child));
        match self.tree.kind(id) {
            Kind::TypeReference => self.tree.child(id, 0).is_some_and(|name| self.tree.is_missing(name)),
            Kind::FunctionType | Kind::ConstructorType => {
                self.tree.list(id, 2).is_some_and(|parameters| self.tree.is_missing_list(parameters)) || child_blocks(3)
            }
            Kind::ParenthesizedType => child_blocks(0),
            _ => false,
        }
    }

    fn parse_this_type(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        self.finish(Kind::ThisType, pos, &[])
    }

    fn parse_jsdoc_unknown_or_nullable_type(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        if self.at_any(&[
            Kind::CommaToken,
            Kind::CloseBraceToken,
            Kind::CloseParenToken,
            Kind::GreaterThanToken,
            Kind::EqualsToken,
            Kind::BarToken,
        ]) {
            return self.finish(Kind::JSDocUnknownType, pos, &[]);
        }
        let inner = self.parse_type();
        self.finish(Kind::JSDocNullableType, pos, &[inner.into()])
    }

    fn parse_jsdoc_function_type(&mut self) -> Id {
        let pos = self.pos();
        if self.try_parse(|parser| (parser.next_token() == Kind::OpenParenToken).then_some(())).is_none() {
            let name = self.parse_identifier_name();
            return self.finish(Kind::TypeReference, pos, &[name.into(), Slot::None]);
        }
        self.next_token();
        let saved = self.set_context(YIELD_CONTEXT | AWAIT_CONTEXT, false);
        let parameters = self.parse_delimited_list(Context::JsDocParameters, Self::parse_jsdoc_parameter);
        self.context = saved;
        self.expect(Kind::CloseParenToken);
        let return_type = self.parse_return_type(Kind::ColonToken, false);
        self.finish(Kind::JSDocFunctionType, pos, &[parameters.into(), return_type.into()])
    }

    fn parse_jsdoc_parameter(&mut self) -> Id {
        let pos = self.pos();
        let mut name = None;
        if self.at_any(&[Kind::ThisKeyword, Kind::NewKeyword]) {
            name = Some(self.parse_identifier_name());
            self.expect(Kind::ColonToken);
        }
        let annotation = self.parse_jsdoc_type();
        self.finish(Kind::Parameter, pos, &[Slot::None, Slot::None, name.into(), Slot::None, annotation.into(), Slot::None])
    }

    fn parse_jsdoc_type(&mut self) -> Id {
        self.scanner.skip_asterisks += 1;
        let pos = self.pos();
        if self.optional(Kind::ModuleKeyword) {
            while !self.at_any(&[Kind::CloseBraceToken, Kind::EndOfFileToken, Kind::CommaToken, Kind::WhitespaceTrivia]) {
                self.token = self.scanner.scan_jsdoc_token();
            }
            self.scanner.skip_asterisks -= 1;
            return self.finish(Kind::JSDocNamepathType, pos, &[]);
        }
        let is_variadic = self.optional(Kind::DotDotDotToken);
        let mut inner = self.parse_type_or_type_predicate();
        self.scanner.skip_asterisks -= 1;
        if is_variadic {
            inner = self.finish(Kind::JSDocVariadicType, pos, &[inner.into()]);
        }
        if self.optional(Kind::EqualsToken) {
            inner = self.finish(Kind::JSDocOptionalType, pos, &[inner.into()]);
        }
        inner
    }

    fn parse_type_parameter(&mut self) -> Id {
        let pos = self.pos();
        let modifiers = self.parse_modifiers(false, true, false);
        let name = self.parse_identifier();
        let (mut constraint, mut expression) = (None, None);
        if self.optional(Kind::ExtendsKeyword) {
            if self.is_start_of_type(false) || !self.is_start_of_expression() {
                constraint = Some(self.parse_type());
            } else {
                expression = Some(self.parse_unary_or_higher());
            }
        }
        let default = self.optional(Kind::EqualsToken).then(|| self.parse_type());
        let slots = [modifiers.into(), name.into(), constraint.into(), default.into(), expression.into()];
        self.finish(Kind::TypeParameter, pos, &slots)
    }

    pub(super) fn parse_type_parameters(&mut self) -> Option<List> {
        let (open, close) = (Kind::LessThanToken, Kind::GreaterThanToken);
        self.at(open).then(|| self.parse_bracketed_list(Context::TypeParameters, Self::parse_type_parameter, open, close))
    }

    pub(super) fn is_start_of_parameter(&mut self, jsdoc: bool) -> bool {
        self.at_any(&[Kind::DotDotDotToken, Kind::AtToken])
            || self.is_binding_name()
            || is_modifier(self.token)
            || self.is_start_of_type(!jsdoc)
    }

    /// Parse a parameter. In a speculative list it gives nothing at a token that cannot start a name.
    fn parse_parameter(&mut self, outer_await: bool, allow_ambiguity: bool) -> Option<Id> {
        let pos = self.pos();
        let saved = self.set_context(AWAIT_CONTEXT, outer_await);
        let modifiers = self.parse_modifiers(true, false, false);
        self.context = saved;
        if self.at(Kind::ThisKeyword) {
            let name = self.create_identifier(true);
            let annotation = self.parse_type_annotation();
            if let Some(modifiers) = modifiers {
                self.scanner.error(self.tree.list_range(modifiers).0, "Neither decorators nor modifiers may be applied to 'this' parameters.");
            }
            let slots = [modifiers.into(), Slot::None, name.into(), Slot::None, annotation.into(), Slot::None];
            return Some(self.finish(Kind::Parameter, pos, &slots));
        }
        let rest = self.optional_token(Kind::DotDotDotToken);
        if !allow_ambiguity && !self.is_binding_identifier() && !self.at_any(&[Kind::OpenBracketToken, Kind::OpenBraceToken]) {
            return None;
        }
        let name = self.parse_identifier_or_pattern_or("Private identifiers cannot be used as parameters.");
        let node = self.tree.node(name);
        if node.pos == node.end && modifiers.is_none() && is_modifier(self.token) {
            // A keyword like `export` in place of a name is skipped.
            self.next_token();
        }
        let question = self.optional_token(Kind::QuestionToken);
        let annotation = self.parse_type_annotation();
        let initializer = self.parse_initializer();
        let slots = [modifiers.into(), rest.into(), name.into(), question.into(), annotation.into(), initializer.into()];
        Some(self.finish(Kind::Parameter, pos, &slots))
    }

    /// Parse parameters after the opening parenthesis (`parseParametersWorker`).
    pub(super) fn parse_parameter_list(&mut self, flags: SignatureFlags, allow_ambiguity: bool) -> Option<List> {
        let saved = self.context;
        let outer_await = self.in_context(AWAIT_CONTEXT);
        self.set_context(YIELD_CONTEXT, flags & YIELD != 0);
        self.set_context(AWAIT_CONTEXT, flags & AWAIT != 0);
        let parameters = self.try_parse_delimited_list(Context::Parameters, false, &mut |parser| {
            parser.parse_parameter(outer_await, allow_ambiguity)
        });
        self.context = saved;
        parameters
    }

    pub(super) fn parse_parameters(&mut self, flags: SignatureFlags) -> List {
        if !self.expect(Kind::OpenParenToken) {
            return self.missing_list();
        }
        let parameters = self.parse_parameter_list(flags, true);
        self.expect(Kind::CloseParenToken);
        parameters.unwrap_or_else(|| self.missing_list())
    }

    /// Parse a return type. In a type member `=>` is accepted, with an error, in place of the colon.
    pub(super) fn parse_return_type(&mut self, token: Kind, is_type: bool) -> Option<Id> {
        let found = if token == Kind::EqualsGreaterThanToken {
            self.expect(token);
            true
        } else if self.optional(Kind::ColonToken) {
            true
        } else if is_type && self.at(Kind::EqualsGreaterThanToken) {
            self.error_expected(Kind::ColonToken);
            self.next_token();
            true
        } else {
            false
        };
        found.then(|| self.outside(DISALLOW_CONDITIONAL_TYPES, Self::parse_type_or_type_predicate))
    }

    pub(super) fn parse_type_member_semicolon(&mut self) {
        if !self.optional(Kind::CommaToken) {
            self.parse_semicolon();
        }
    }

    fn parse_signature_member(&mut self, kind: Kind) -> Id {
        let pos = self.pos();
        if kind == Kind::ConstructSignature {
            self.next_token();
        }
        let type_parameters = self.parse_type_parameters();
        let parameters = self.parse_parameters(TYPE);
        let return_type = self.parse_return_type(Kind::ColonToken, true);
        self.parse_type_member_semicolon();
        self.finish(kind, pos, &[type_parameters.into(), parameters.into(), return_type.into()])
    }

    pub(super) fn is_index_signature(&mut self) -> bool {
        self.at(Kind::OpenBracketToken) && self.look_ahead(Self::is_unambiguously_index_signature)
    }

    fn is_unambiguously_index_signature(&mut self) -> bool {
        self.next_token();
        if self.at_any(&[Kind::DotDotDotToken, Kind::CloseBracketToken]) {
            return true;
        }
        if is_modifier(self.token) {
            self.next_token();
            if self.is_identifier() {
                return true;
            }
        } else if self.is_identifier() {
            self.next_token();
        } else {
            return false;
        }
        match { self.token } {
            Kind::ColonToken | Kind::CommaToken => true,
            Kind::QuestionToken => matches!(self.next_token(), Kind::ColonToken | Kind::CommaToken | Kind::CloseBracketToken),
            _ => false,
        }
    }

    pub(super) fn parse_index_signature(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        self.expect(Kind::OpenBracketToken);
        let parameters = self.try_parse_delimited_list(Context::Parameters, false, &mut |parser| parser.parse_parameter(false, true));
        self.expect(Kind::CloseBracketToken);
        let annotation = self.parse_type_annotation();
        self.parse_type_member_semicolon();
        self.finish(Kind::IndexSignature, pos, &[modifiers.into(), Slot::None, parameters.into(), annotation.into()])
    }

    fn parse_property_or_method_signature(&mut self, pos: usize, modifiers: Option<List>) -> Id {
        let name = self.parse_property_name();
        let question = self.optional_token(Kind::QuestionToken);
        if self.at_any(&[Kind::OpenParenToken, Kind::LessThanToken]) {
            let type_parameters = self.parse_type_parameters();
            let parameters = self.parse_parameters(TYPE);
            let return_type = self.parse_return_type(Kind::ColonToken, true);
            self.parse_type_member_semicolon();
            let slots =
                [modifiers.into(), name.into(), question.into(), type_parameters.into(), parameters.into(), return_type.into()];
            return self.finish(Kind::MethodSignature, pos, &slots);
        }
        let annotation = self.parse_type_annotation();
        let initializer = self.parse_initializer();
        self.parse_type_member_semicolon();
        let slots = [modifiers.into(), name.into(), question.into(), annotation.into(), initializer.into()];
        self.finish(Kind::PropertySignature, pos, &slots)
    }

    pub(super) fn is_type_member_start(&mut self) -> bool {
        if self.at_any(&[Kind::OpenParenToken, Kind::LessThanToken, Kind::GetKeyword, Kind::SetKeyword]) {
            return true;
        }
        let mut is_name = false;
        while is_modifier(self.token) {
            is_name = true;
            self.next_token();
        }
        if self.at(Kind::OpenBracketToken) {
            return true;
        }
        if self.is_literal_property_name() {
            is_name = true;
            self.next_token();
        }
        let follows =
            [Kind::OpenParenToken, Kind::LessThanToken, Kind::QuestionToken, Kind::ColonToken, Kind::CommaToken];
        is_name && (self.at_any(&follows) || self.can_parse_semicolon())
    }

    fn parse_type_member(&mut self) -> Id {
        if self.at_any(&[Kind::OpenParenToken, Kind::LessThanToken]) {
            return self.parse_signature_member(Kind::CallSignature);
        }
        if self.at(Kind::NewKeyword) && self.next_is_any(&[Kind::OpenParenToken, Kind::LessThanToken]) {
            return self.parse_signature_member(Kind::ConstructSignature);
        }
        let pos = self.pos();
        let modifiers = self.parse_modifiers(false, false, false);
        if self.parse_contextual_modifier(Kind::GetKeyword) {
            return self.parse_accessor(pos, modifiers, Kind::GetAccessor, TYPE);
        }
        if self.parse_contextual_modifier(Kind::SetKeyword) {
            return self.parse_accessor(pos, modifiers, Kind::SetAccessor, TYPE);
        }
        if self.is_index_signature() {
            return self.parse_index_signature(pos, modifiers);
        }
        self.parse_property_or_method_signature(pos, modifiers)
    }

    pub(super) fn parse_object_type_members(&mut self) -> List {
        if !self.expect(Kind::OpenBraceToken) {
            return self.missing_list();
        }
        let members = self.parse_list(Context::TypeMembers, Self::parse_type_member);
        self.expect(Kind::CloseBraceToken);
        members
    }

    fn is_start_of_mapped_type(&mut self) -> bool {
        self.next_token();
        if self.at_any(&[Kind::PlusToken, Kind::MinusToken]) {
            return self.next_token() == Kind::ReadonlyKeyword;
        }
        self.optional(Kind::ReadonlyKeyword);
        if !self.at(Kind::OpenBracketToken) {
            return false;
        }
        self.next_token();
        self.is_identifier() && self.next_token() == Kind::InKeyword
    }

    fn parse_mapped_type(&mut self) -> Id {
        let pos = self.pos();
        self.next_token();
        let modifier = |parser: &mut Self, word: Kind| {
            let token = parser.at_any(&[word, Kind::PlusToken, Kind::MinusToken]).then(|| parser.parse_token_node())?;
            if parser.tree.kind(token) != word {
                parser.expect(word);
            }
            Some(token)
        };
        let readonly = modifier(self, Kind::ReadonlyKeyword);
        self.expect(Kind::OpenBracketToken);
        let parameter_pos = self.pos();
        let name = self.parse_identifier_name();
        self.expect(Kind::InKeyword);
        let constraint = self.parse_type();
        let parameter =
            self.finish(Kind::TypeParameter, parameter_pos, &[Slot::None, name.into(), constraint.into(), Slot::None, Slot::None]);
        let name_type = self.optional(Kind::AsKeyword).then(|| self.parse_type());
        self.expect(Kind::CloseBracketToken);
        let question = modifier(self, Kind::QuestionToken);
        let annotation = self.parse_type_annotation();
        self.parse_semicolon();
        let members = self.parse_list(Context::TypeMembers, Self::parse_type_member);
        self.expect(Kind::CloseBraceToken);
        let slots = [readonly.into(), parameter.into(), name_type.into(), question.into(), annotation.into(), members.into()];
        self.finish(Kind::MappedType, pos, &slots)
    }

    fn parse_tuple_element_type(&mut self) -> Id {
        let pos = self.pos();
        if self.optional(Kind::DotDotDotToken) {
            let inner = self.parse_type();
            return self.finish(Kind::RestType, pos, &[inner.into()]);
        }
        let element = self.parse_type();
        // `T?` was read as a JSDoc type.
        if self.tree.kind(element) == Kind::JSDocNullableType && self.tree.node(element).flags & tree::POSTFIX != 0 {
            let node = self.tree.node_mut(element);
            node.kind = Kind::OptionalType;
            node.flags = 0;
        }
        element
    }

    fn is_tuple_element_name(&mut self) -> bool {
        self.optional(Kind::DotDotDotToken);
        if !self.is_identifier_or_keyword() {
            return false;
        }
        self.next_token();
        self.optional(Kind::QuestionToken);
        self.at(Kind::ColonToken)
    }

    fn parse_tuple_element(&mut self) -> Id {
        if !self.look_ahead(Self::is_tuple_element_name) {
            return self.parse_tuple_element_type();
        }
        let pos = self.pos();
        let rest = self.optional_token(Kind::DotDotDotToken);
        let name = self.parse_identifier_name();
        let question = self.optional_token(Kind::QuestionToken);
        self.expect(Kind::ColonToken);
        let element = self.parse_tuple_element_type();
        self.finish(Kind::NamedTupleMember, pos, &[rest.into(), name.into(), question.into(), element.into()])
    }

    fn parse_function_or_constructor_type(&mut self) -> Id {
        let pos = self.pos();
        let modifiers = self.parse_leading_modifier(Kind::AbstractKeyword);
        let kind = if self.optional(Kind::NewKeyword) { Kind::ConstructorType } else { Kind::FunctionType };
        let type_parameters = self.parse_type_parameters();
        let parameters = self.parse_parameters(TYPE);
        let return_type = self.parse_return_type(Kind::EqualsGreaterThanToken, false);
        self.finish(kind, pos, &[modifiers.into(), type_parameters.into(), parameters.into(), return_type.into()])
    }

    pub(super) fn parse_keyword_and_no_dot(&mut self) -> Option<Id> {
        self.try_parse(|parser| {
            let node = parser.parse_token_node();
            (!parser.at(Kind::DotToken)).then_some(node)
        })
    }

    fn parse_literal_type(&mut self, negative: bool) -> Id {
        let pos = self.pos();
        if negative {
            self.next_token();
        }
        let mut literal = if self.at_any(&[Kind::TrueKeyword, Kind::FalseKeyword, Kind::NullKeyword]) {
            self.parse_token_node()
        } else {
            self.parse_literal_node()
        };
        if negative {
            literal = self.finish_with(Kind::PrefixUnaryExpression, Kind::MinusToken, pos, &[literal.into()]);
        }
        self.finish(Kind::LiteralType, pos, &[literal.into()])
    }

    fn parse_import_type(&mut self) -> Id {
        let pos = self.pos();
        let is_type_of = self.optional(Kind::TypeOfKeyword);
        self.expect(Kind::ImportKeyword);
        self.expect(Kind::OpenParenToken);
        let argument = self.parse_type();
        let mut attributes = None;
        if self.optional(Kind::CommaToken) {
            self.expect(Kind::OpenBraceToken);
            if self.at_any(&[Kind::WithKeyword, Kind::AssertKeyword]) {
                self.next_token();
            } else {
                self.error_expected(Kind::WithKeyword);
            }
            self.expect(Kind::ColonToken);
            attributes = Some(self.parse_import_attributes(true));
            self.optional(Kind::CommaToken);
            self.expect(Kind::CloseBraceToken);
        }
        self.expect(Kind::CloseParenToken);
        let qualifier = self.optional(Kind::DotToken).then(|| self.parse_entity_name(true, Some("Type expected.")));
        let type_arguments = self.parse_type_arguments_of_reference();
        let id = self.finish(Kind::ImportType, pos, &[argument.into(), attributes.into(), qualifier.into(), type_arguments.into()]);
        self.add_flags(id, if is_type_of { tree::TYPE_OF } else { 0 })
    }

    fn parse_non_array_type(&mut self) -> Id {
        let pos = self.pos();
        match { self.token } {
            kind if TYPE_KEYWORDS.contains(&kind) => {
                let keyword = self.parse_keyword_and_no_dot();
                keyword.unwrap_or_else(|| self.parse_type_reference())
            }
            Kind::AsteriskEqualsToken | Kind::AsteriskToken => {
                self.scanner.rescan_first(Kind::AsteriskEqualsToken, Kind::EqualsToken);
                self.next_token();
                self.finish(Kind::JSDocAllType, pos, &[])
            }
            Kind::QuestionQuestionToken | Kind::QuestionToken => {
                self.scanner.rescan_first(Kind::QuestionQuestionToken, Kind::QuestionToken);
                self.parse_jsdoc_unknown_or_nullable_type()
            }
            Kind::FunctionKeyword => self.parse_jsdoc_function_type(),
            Kind::ExclamationToken => {
                self.next_token();
                let inner = self.parse_non_array_type();
                self.finish(Kind::JSDocNonNullableType, pos, &[inner.into()])
            }
            Kind::NoSubstitutionTemplateLiteral
            | Kind::StringLiteral
            | Kind::NumericLiteral
            | Kind::BigIntLiteral
            | Kind::TrueKeyword
            | Kind::FalseKeyword
            | Kind::NullKeyword => self.parse_literal_type(false),
            Kind::MinusToken if self.next_is_any(&[Kind::NumericLiteral, Kind::BigIntLiteral]) => self.parse_literal_type(true),
            Kind::VoidKeyword => self.parse_token_node(),
            Kind::ThisKeyword => {
                let this = self.parse_this_type();
                if !self.at(Kind::IsKeyword) || self.after_line_break() {
                    return this;
                }
                self.next_token();
                let target = self.parse_type();
                self.finish(Kind::TypePredicate, pos, &[Slot::None, this.into(), target.into()])
            }
            Kind::TypeOfKeyword if self.next_is(Kind::ImportKeyword) => self.parse_import_type(),
            Kind::TypeOfKeyword => {
                self.next_token();
                let name = self.parse_entity_name(true, None);
                let type_arguments = if self.after_line_break() { None } else { self.try_parse_type_arguments() };
                self.finish(Kind::TypeQuery, pos, &[name.into(), type_arguments.into()])
            }
            Kind::OpenBraceToken if self.look_ahead(Self::is_start_of_mapped_type) => self.parse_mapped_type(),
            Kind::OpenBraceToken => {
                let members = self.parse_object_type_members();
                self.finish(Kind::TypeLiteral, pos, &[members.into()])
            }
            Kind::OpenBracketToken => {
                let (open, close) = (Kind::OpenBracketToken, Kind::CloseBracketToken);
                let elements = self.parse_bracketed_list(Context::TupleElementTypes, Self::parse_tuple_element, open, close);
                self.finish(Kind::TupleType, pos, &[elements.into()])
            }
            Kind::OpenParenToken => {
                self.next_token();
                let inner = self.parse_type();
                self.expect(Kind::CloseParenToken);
                self.finish(Kind::ParenthesizedType, pos, &[inner.into()])
            }
            Kind::ImportKeyword => self.parse_import_type(),
            Kind::AssertsKeyword if self.next_is_identifier_or_keyword_on_same_line() => {
                let asserts = self.parse_token_node();
                let name = if self.at(Kind::ThisKeyword) { self.parse_this_type() } else { self.parse_identifier() };
                let target = self.optional(Kind::IsKeyword).then(|| self.parse_type());
                self.finish(Kind::TypePredicate, pos, &[asserts.into(), name.into(), target.into()])
            }
            Kind::TemplateHead => self.parse_template_type(),
            _ => self.parse_type_reference(),
        }
    }

    fn parse_template_type(&mut self) -> Id {
        let pos = self.pos();
        let head = self.parse_template_head(false);
        let spans_pos = self.pos();
        let mut spans = Vec::new();
        loop {
            let span_pos = self.pos();
            let inner = self.parse_type();
            let literal = self.parse_literal_of_template_span(false);
            spans.push(self.finish(Kind::TemplateLiteralTypeSpan, span_pos, &[inner.into(), literal.into()]));
            if self.tree.kind(literal) != Kind::TemplateMiddle {
                break;
            }
        }
        let spans = self.finish_list(&spans, spans_pos);
        self.finish(Kind::TemplateLiteralType, pos, &[head.into(), spans.into()])
    }

    pub(super) fn is_start_of_type(&mut self, in_start_of_parameter: bool) -> bool {
        match { self.token } {
            kind if TYPE_KEYWORDS.contains(&kind) => true,
            Kind::ReadonlyKeyword
            | Kind::UniqueKeyword
            | Kind::VoidKeyword
            | Kind::NullKeyword
            | Kind::ThisKeyword
            | Kind::TypeOfKeyword
            | Kind::OpenBraceToken
            | Kind::OpenBracketToken
            | Kind::LessThanToken
            | Kind::BarToken
            | Kind::AmpersandToken
            | Kind::NewKeyword
            | Kind::StringLiteral
            | Kind::NumericLiteral
            | Kind::BigIntLiteral
            | Kind::TrueKeyword
            | Kind::FalseKeyword
            | Kind::AsteriskToken
            | Kind::QuestionToken
            | Kind::ExclamationToken
            | Kind::DotDotDotToken
            | Kind::InferKeyword
            | Kind::ImportKeyword
            | Kind::AssertsKeyword
            | Kind::NoSubstitutionTemplateLiteral
            | Kind::TemplateHead => true,
            Kind::FunctionKeyword => !in_start_of_parameter,
            Kind::MinusToken => !in_start_of_parameter && self.next_is_any(&[Kind::NumericLiteral, Kind::BigIntLiteral]),
            Kind::OpenParenToken => {
                !in_start_of_parameter
                    && self.look_ahead(|parser| {
                        parser.next_token();
                        parser.at(Kind::CloseParenToken) || parser.is_start_of_parameter(false) || parser.is_start_of_type(false)
                    })
            }
            _ => self.is_identifier(),
        }
    }

    fn parse_postfix_type(&mut self) -> Id {
        let pos = self.pos();
        let mut inner = self.parse_non_array_type();
        while !self.after_line_break() {
            match { self.token } {
                Kind::ExclamationToken => {
                    self.next_token();
                    inner = self.finish(Kind::JSDocNonNullableType, pos, &[inner.into()]);
                    self.add_flags(inner, tree::POSTFIX);
                }
                Kind::QuestionToken => {
                    let starts_type = |parser: &mut Self| {
                        parser.next_token();
                        parser.is_start_of_type(false)
                    };
                    if self.look_ahead(starts_type) {
                        return inner;
                    }
                    self.next_token();
                    inner = self.finish(Kind::JSDocNullableType, pos, &[inner.into()]);
                    self.add_flags(inner, tree::POSTFIX);
                }
                Kind::OpenBracketToken => {
                    self.next_token();
                    let index = self.is_start_of_type(false).then(|| self.parse_type());
                    self.expect(Kind::CloseBracketToken);
                    inner = match index {
                        Some(index) => self.finish(Kind::IndexedAccessType, pos, &[inner.into(), index.into()]),
                        None => self.finish(Kind::ArrayType, pos, &[inner.into()]),
                    };
                }
                _ => return inner,
            }
        }
        inner
    }

    fn parse_type_operator(&mut self) -> Id {
        let pos = self.pos();
        match { self.token } {
            operator @ (Kind::KeyOfKeyword | Kind::UniqueKeyword | Kind::ReadonlyKeyword) => {
                self.next_token();
                let inner = self.parse_type_operator();
                self.finish_with(Kind::TypeOperator, operator, pos, &[inner.into()])
            }
            Kind::InferKeyword => {
                self.next_token();
                let parameter_pos = self.pos();
                let name = self.parse_identifier();
                let constraint = self.try_parse(|parser| {
                    if !parser.optional(Kind::ExtendsKeyword) {
                        return None;
                    }
                    let constraint = parser.inside(DISALLOW_CONDITIONAL_TYPES, Self::parse_type);
                    (parser.in_context(DISALLOW_CONDITIONAL_TYPES) || !parser.at(Kind::QuestionToken)).then_some(constraint)
                });
                let slots = [Slot::None, name.into(), constraint.into(), Slot::None, Slot::None];
                let parameter = self.finish(Kind::TypeParameter, parameter_pos, &slots);
                self.finish(Kind::InferType, pos, &[parameter.into()])
            }
            _ => self.outside(DISALLOW_CONDITIONAL_TYPES, Self::parse_postfix_type),
        }
    }

    fn parse_union_or_intersection(&mut self, operator: Kind) -> Id {
        let pos = self.pos();
        let is_union = operator == Kind::BarToken;
        let constituent = |parser: &mut Self| if is_union { parser.parse_union_or_intersection(Kind::AmpersandToken) } else { parser.parse_type_operator() };
        // A function type has to be in parentheses here. It is parsed anyway and reported.
        let function = |parser: &mut Self| {
            if !parser.is_start_of_function_or_constructor_type() {
                return None;
            }
            let id = parser.parse_function_or_constructor_type();
            let text = match (parser.tree.kind(id), is_union) {
                (Kind::FunctionType, true) => "Function type notation must be parenthesized when used in a union type.",
                (Kind::FunctionType, false) => "Function type notation must be parenthesized when used in an intersection type.",
                (_, true) => "Constructor type notation must be parenthesized when used in a union type.",
                (_, false) => "Constructor type notation must be parenthesized when used in an intersection type.",
            };
            parser.scanner.error(parser.tree.node(id).pos, text);
            Some(id)
        };
        let has_leading_operator = self.optional(operator);
        let first = if has_leading_operator { function(self) } else { None };
        let first = first.unwrap_or_else(|| constituent(self));
        if !has_leading_operator && !self.at(operator) {
            return first;
        }
        let mut types = vec![first];
        while self.optional(operator) {
            let next = function(self).unwrap_or_else(|| constituent(self));
            types.push(next);
        }
        let types = self.finish_list(&types, pos);
        self.finish(if is_union { Kind::UnionType } else { Kind::IntersectionType }, pos, &[types.into()])
    }

    fn is_start_of_function_or_constructor_type(&mut self) -> bool {
        match { self.token } {
            Kind::LessThanToken | Kind::NewKeyword => true,
            Kind::OpenParenToken => self.look_ahead(Self::is_unambiguously_start_of_function_type),
            Kind::AbstractKeyword => self.next_is(Kind::NewKeyword),
            _ => false,
        }
    }

    fn skip_parameter_start(&mut self) -> bool {
        if is_modifier(self.token) {
            self.parse_modifiers(false, false, false);
        }
        if self.is_identifier() || self.at(Kind::ThisKeyword) {
            self.next_token();
            return true;
        }
        if self.at_any(&[Kind::OpenBracketToken, Kind::OpenBraceToken]) {
            let errors = self.scanner.errors.len();
            self.parse_identifier_or_pattern();
            return errors == self.scanner.errors.len();
        }
        false
    }

    fn is_unambiguously_start_of_function_type(&mut self) -> bool {
        self.next_token();
        if self.at_any(&[Kind::CloseParenToken, Kind::DotDotDotToken]) {
            return true;
        }
        if !self.skip_parameter_start() {
            return false;
        }
        match { self.token } {
            Kind::ColonToken | Kind::CommaToken | Kind::QuestionToken | Kind::EqualsToken => true,
            Kind::CloseParenToken => self.next_token() == Kind::EqualsGreaterThanToken,
            _ => false,
        }
    }

    fn parse_type_or_type_predicate(&mut self) -> Id {
        let pos = self.pos();
        let name = if self.is_identifier() {
            self.try_parse(|parser| {
                let name = parser.parse_identifier();
                if !parser.at(Kind::IsKeyword) || parser.after_line_break() {
                    return None;
                }
                parser.next_token();
                Some(name)
            })
        } else {
            None
        };
        let target = self.parse_type();
        match name {
            Some(name) => self.finish(Kind::TypePredicate, pos, &[Slot::None, name.into(), target.into()]),
            None => target,
        }
    }

    pub(super) fn parse_type(&mut self) -> Id {
        if self.in_context(YIELD_CONTEXT | AWAIT_CONTEXT) {
            return self.outside(YIELD_CONTEXT | AWAIT_CONTEXT, Self::parse_type);
        }
        if self.is_start_of_function_or_constructor_type() {
            return self.parse_function_or_constructor_type();
        }
        let pos = self.pos();
        let check = self.parse_union_or_intersection(Kind::BarToken);
        if self.in_context(DISALLOW_CONDITIONAL_TYPES) || self.after_line_break() || !self.optional(Kind::ExtendsKeyword) {
            return check;
        }
        let extends = self.inside(DISALLOW_CONDITIONAL_TYPES, Self::parse_type);
        self.expect(Kind::QuestionToken);
        let when_true = self.outside(DISALLOW_CONDITIONAL_TYPES, Self::parse_type);
        self.expect(Kind::ColonToken);
        let when_false = self.outside(DISALLOW_CONDITIONAL_TYPES, Self::parse_type);
        self.finish(Kind::ConditionalType, pos, &[check.into(), extends.into(), when_true.into(), when_false.into()])
    }

    pub(super) fn parse_type_annotation(&mut self) -> Option<Id> {
        self.optional(Kind::ColonToken).then(|| self.parse_type())
    }
}
