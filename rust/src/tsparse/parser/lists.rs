//! Lists of statements, members, parameters, and so on, with the rules that decide which tokens an error skips.

use super::*;

/// The kind of a list (`ParsingContext`). TypeScript tests the enclosing lists in this order.
#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Context {
    SourceElements,
    BlockStatements,
    SwitchClauses,
    SwitchClauseStatements,
    TypeMembers,
    ClassMembers,
    EnumMembers,
    HeritageClauseElement,
    VariableDeclarations,
    ObjectBindingElements,
    ArrayBindingElements,
    ArgumentExpressions,
    ObjectLiteralMembers,
    JsxAttributes,
    JsxChildren,
    ArrayLiteralMembers,
    Parameters,
    JsDocParameters,
    TypeParameters,
    TypeArguments,
    TupleElementTypes,
    HeritageClauses,
    ImportOrExportSpecifiers,
    ImportAttributes,
}

const CONTEXTS: [Context; 24] = [
    Context::SourceElements,
    Context::BlockStatements,
    Context::SwitchClauses,
    Context::SwitchClauseStatements,
    Context::TypeMembers,
    Context::ClassMembers,
    Context::EnumMembers,
    Context::HeritageClauseElement,
    Context::VariableDeclarations,
    Context::ObjectBindingElements,
    Context::ArrayBindingElements,
    Context::ArgumentExpressions,
    Context::ObjectLiteralMembers,
    Context::JsxAttributes,
    Context::JsxChildren,
    Context::ArrayLiteralMembers,
    Context::Parameters,
    Context::JsDocParameters,
    Context::TypeParameters,
    Context::TypeArguments,
    Context::TupleElementTypes,
    Context::HeritageClauses,
    Context::ImportOrExportSpecifiers,
    Context::ImportAttributes,
];

impl Parser<'_> {
    fn is_list_element(&mut self, context: Context, recovering: bool) -> bool {
        match context {
            Context::SourceElements | Context::BlockStatements | Context::SwitchClauseStatements => {
                !(self.at(Kind::SemicolonToken) && recovering) && self.is_start_of_statement()
            }
            Context::SwitchClauses => self.at_any(&[Kind::CaseKeyword, Kind::DefaultKeyword]),
            Context::TypeMembers => self.look_ahead(Self::is_type_member_start),
            Context::ClassMembers => self.look_ahead(Self::is_class_member_start) || self.at(Kind::SemicolonToken) && !recovering,
            Context::EnumMembers => self.at(Kind::OpenBracketToken) || self.is_literal_property_name(),
            Context::ObjectLiteralMembers => {
                self.at_any(&[Kind::OpenBracketToken, Kind::AsteriskToken, Kind::DotDotDotToken, Kind::DotToken]) || self.is_literal_property_name()
            }
            Context::ObjectBindingElements => {
                self.at_any(&[Kind::OpenBracketToken, Kind::DotDotDotToken]) || self.is_literal_property_name()
            }
            Context::ImportAttributes => self.is_identifier_or_keyword() || self.at(Kind::StringLiteral),
            Context::HeritageClauseElement => {
                if self.at(Kind::OpenBraceToken) {
                    self.look_ahead(Self::is_valid_heritage_clause_object_literal)
                } else if recovering {
                    self.is_identifier() && !self.is_heritage_keyword_before_expression()
                } else {
                    self.is_start_of_left_hand_side_expression() && !self.is_heritage_keyword_before_expression()
                }
            }
            Context::VariableDeclarations => self.is_binding_name(),
            Context::ArrayBindingElements => self.at_any(&[Kind::CommaToken, Kind::DotDotDotToken]) || self.is_binding_name(),
            Context::TypeParameters => self.at_any(&[Kind::InKeyword, Kind::ConstKeyword]) || self.is_identifier(),
            Context::ArrayLiteralMembers if self.at_any(&[Kind::CommaToken, Kind::DotToken]) => true,
            Context::ArrayLiteralMembers | Context::ArgumentExpressions => self.at(Kind::DotDotDotToken) || self.is_start_of_expression(),
            Context::Parameters => self.is_start_of_parameter(false),
            Context::JsDocParameters => self.is_start_of_parameter(true),
            Context::TypeArguments | Context::TupleElementTypes => self.at(Kind::CommaToken) || self.is_start_of_type(false),
            Context::HeritageClauses => self.is_heritage_clause(),
            Context::ImportOrExportSpecifiers => {
                !(self.at(Kind::FromKeyword) && self.next_is(Kind::StringLiteral)) && (self.at(Kind::StringLiteral) || self.is_identifier_or_keyword())
            }
            Context::JsxAttributes => self.is_identifier_or_keyword() || self.at(Kind::OpenBraceToken),
            Context::JsxChildren => true,
        }
    }

    fn is_valid_heritage_clause_object_literal(&mut self) -> bool {
        self.next_token() != Kind::CloseBraceToken
            || matches!(self.next_token(), Kind::CommaToken | Kind::OpenBraceToken | Kind::ExtendsKeyword | Kind::ImplementsKeyword)
    }

    fn is_heritage_keyword_before_expression(&mut self) -> bool {
        self.is_heritage_clause()
            && self.look_ahead(|parser| {
                parser.next_token();
                parser.is_start_of_expression()
            })
    }

    fn is_list_terminator(&mut self, context: Context) -> bool {
        if self.at(Kind::EndOfFileToken) {
            return true;
        }
        match context {
            Context::SourceElements => false,
            Context::BlockStatements
            | Context::SwitchClauses
            | Context::TypeMembers
            | Context::ClassMembers
            | Context::EnumMembers
            | Context::ObjectLiteralMembers
            | Context::ObjectBindingElements
            | Context::ImportOrExportSpecifiers
            | Context::ImportAttributes => self.at(Kind::CloseBraceToken),
            Context::SwitchClauseStatements => self.at_any(&[Kind::CloseBraceToken, Kind::CaseKeyword, Kind::DefaultKeyword]),
            Context::HeritageClauseElement => self.at(Kind::OpenBraceToken) || self.is_heritage_clause(),
            Context::VariableDeclarations => {
                self.can_parse_semicolon() || self.at_any(&[Kind::InKeyword, Kind::OfKeyword, Kind::EqualsGreaterThanToken])
            }
            Context::TypeParameters => {
                self.at_any(&[Kind::GreaterThanToken, Kind::OpenParenToken, Kind::OpenBraceToken]) || self.is_heritage_clause()
            }
            Context::ArgumentExpressions => self.at_any(&[Kind::CloseParenToken, Kind::SemicolonToken]),
            Context::ArrayLiteralMembers | Context::TupleElementTypes | Context::ArrayBindingElements => self.at(Kind::CloseBracketToken),
            Context::JsDocParameters | Context::Parameters => self.at_any(&[Kind::CloseParenToken, Kind::CloseBracketToken]),
            Context::TypeArguments => !self.at(Kind::CommaToken),
            Context::HeritageClauses => self.at_any(&[Kind::OpenBraceToken, Kind::CloseBraceToken]),
            Context::JsxAttributes => self.at_any(&[Kind::GreaterThanToken, Kind::SlashToken]),
            Context::JsxChildren => self.at(Kind::LessThanToken) && self.next_is(Kind::SlashToken),
        }
    }

    fn is_in_some_parsing_context(&mut self) -> bool {
        CONTEXTS.into_iter().any(|context| {
            self.lists & (1 << context as u32) != 0 && (self.is_list_element(context, true) || self.is_list_terminator(context))
        })
    }

    /// `parsingContextErrors`.
    fn report_no_element(&mut self, context: Context) {
        let text = match context {
            Context::SourceElements if self.at(Kind::DefaultKeyword) => return self.error_expected(Kind::ExportKeyword),
            Context::SourceElements | Context::BlockStatements => "Declaration or statement expected.",
            Context::SwitchClauses => "'case' or 'default' expected.",
            Context::SwitchClauseStatements => "Statement expected.",
            Context::TypeMembers => "Property or signature expected.",
            Context::ClassMembers => "Unexpected token. A constructor, method, accessor, or property was expected.",
            Context::EnumMembers => "Enum member expected.",
            Context::HeritageClauseElement => EXPRESSION_EXPECTED,
            Context::VariableDeclarations if is_keyword(self.token) => "'{0}' is not allowed as a variable declaration name.",
            Context::VariableDeclarations => "Variable declaration expected.",
            Context::ObjectBindingElements => "Property destructuring pattern expected.",
            Context::ArrayBindingElements => "Array element destructuring pattern expected.",
            Context::ArgumentExpressions => "Argument expression expected.",
            Context::ObjectLiteralMembers => "Property assignment expected.",
            Context::ArrayLiteralMembers => "Expression or comma expected.",
            Context::Parameters if is_keyword(self.token) => "'{0}' is not allowed as a parameter name.",
            Context::Parameters | Context::JsDocParameters => "Parameter declaration expected.",
            Context::TypeParameters => "Type parameter declaration expected.",
            Context::TypeArguments => "Type argument expected.",
            Context::TupleElementTypes => "Type expected.",
            Context::HeritageClauses => "Unexpected token. '{' expected.",
            Context::ImportOrExportSpecifiers if self.at(Kind::FromKeyword) => return self.error_expected(Kind::CloseBraceToken),
            Context::ImportOrExportSpecifiers | Context::JsxAttributes | Context::JsxChildren => IDENTIFIER_EXPECTED,
            Context::ImportAttributes => "Identifier or string literal expected.",
        };
        self.error_at_token_with(text, Argument::Token(self.token));
    }

    /// Report a token that no element starts with. Returns true if an enclosing list can use it, and skips it otherwise.
    fn abort_or_skip_token(&mut self, context: Context) -> bool {
        self.report_no_element(context);
        let abort = self.is_in_some_parsing_context();
        if !abort {
            self.next_token();
        }
        abort
    }

    pub(super) fn enter_list(&mut self, context: Context) -> u32 {
        let saved = self.lists;
        self.lists |= 1 << context as u32;
        saved
    }

    pub(super) fn leave_list(&mut self, saved: u32) {
        self.lists = saved;
    }

    pub(super) fn parse_list(&mut self, context: Context, parse_element: fn(&mut Self) -> Id) -> List {
        let saved = self.enter_list(context);
        let pos = self.pos();
        let mut items = Vec::new();
        while !self.is_list_terminator(context) {
            if self.is_list_element(context, false) {
                items.push(parse_element(self));
            } else if self.abort_or_skip_token(context) {
                break;
            }
        }
        self.leave_list(saved);
        self.finish_list(&items, pos)
    }

    /// Parse a list with commas. `None` if an element gives nothing, which only happens in speculative parameter lists.
    pub(super) fn try_parse_delimited_list(
        &mut self,
        context: Context,
        semicolons: bool,
        parse_element: &mut dyn FnMut(&mut Self) -> Option<Id>,
    ) -> Option<List> {
        let saved = self.enter_list(context);
        let pos = self.pos();
        let mut items = Vec::new();
        loop {
            if self.is_list_element(context, false) {
                let start = self.pos();
                let Some(item) = parse_element(self) else {
                    self.leave_list(saved);
                    return None;
                };
                items.push(item);
                if self.optional(Kind::CommaToken) {
                    continue;
                }
                if self.is_list_terminator(context) {
                    break;
                }
                if context == Context::EnumMembers {
                    self.error_at_token("An enum member name must be followed by a ',', '=', or '}'.");
                } else {
                    self.error_expected(Kind::CommaToken);
                }
                if semicolons && self.at(Kind::SemicolonToken) && !self.after_line_break() {
                    self.next_token();
                }
                if start == self.pos() {
                    self.next_token();
                }
            } else if self.is_list_terminator(context) || self.abort_or_skip_token(context) {
                break;
            }
        }
        self.leave_list(saved);
        Some(self.finish_list(&items, pos))
    }

    pub(super) fn parse_delimited_list(&mut self, context: Context, parse_element: fn(&mut Self) -> Id) -> List {
        let semicolons = matches!(context, Context::ObjectLiteralMembers | Context::ImportAttributes);
        let pos = self.pos();
        let list = self.try_parse_delimited_list(context, semicolons, &mut |parser| Some(parse_element(parser)));
        list.unwrap_or_else(|| self.finish_list(&[], pos))
    }

    pub(super) fn parse_bracketed_list(&mut self, context: Context, parse_element: fn(&mut Self) -> Id, open: Kind, close: Kind) -> List {
        if !self.expect(open) {
            return self.missing_list();
        }
        let list = self.parse_delimited_list(context, parse_element);
        self.expect(close);
        list
    }
}
