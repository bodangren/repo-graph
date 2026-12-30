//! Port of TypeScript's `parser.ts` with its error recovery.
//!
//! The functions keep the names and the order of the original, because every lookahead and every reported error changes how broken
//! code is recovered. Statements are in [`statements`], types in [`types`], and JSX elements in [`jsx`].

#![allow(clippy::blocks_in_conditions, reason = "`match { self.token }` copies the token, so that a guard can borrow the parser mutably")]

mod expressions;
mod jsx;
mod lists;
mod statements;
mod types;

use std::collections::HashSet;

use super::kind::{KEYWORDS, Kind};
use super::scanner::{Argument, Scanner, State, SyntaxError};
use super::Script;
use super::tree::{self, Id, List, Mark, Slot, Tree};
use crate::js;
use crate::text::{skip_trivia, spelling_suggestion};
use lists::Context;

/// `in` is not a binary operator (`NodeFlags.DisallowInContext`).
const DISALLOW_IN: u32 = 1 << 13;
/// Inside a generator.
const YIELD_CONTEXT: u32 = 1 << 14;
/// Inside a decorator, where `[` does not continue the expression.
const DECORATOR_CONTEXT: u32 = 1 << 15;
/// Inside an async function.
const AWAIT_CONTEXT: u32 = 1 << 16;
/// `extends` does not start a conditional type.
const DISALLOW_CONDITIONAL_TYPES: u32 = 1 << 17;

/// Messages that several places report.
const EXPECTED: &str = "'{0}' expected.";
const IDENTIFIER_EXPECTED: &str = "Identifier expected.";
const EXPRESSION_EXPECTED: &str = "Expression expected.";
const BODY_EXPECTED: &str = "'{' or ';' expected.";

/// Properties of a signature that decide how its parameters and body are parsed (`SignatureFlags`).
type SignatureFlags = u8;
const YIELD: SignatureFlags = 1;
const AWAIT: SignatureFlags = 2;
const TYPE: SignatureFlags = 4;
const IGNORE_MISSING_OPEN_BRACE: SignatureFlags = 16;

/// A state that a failed speculation goes back to.
struct Saved<'s> {
    scanner: State<'s>,
    token: Kind,
    errors: usize,
    tree: Mark,
}

/// Parser of one source text.
pub struct Parser<'s> {
    scanner: Scanner<'s>,
    tree: Tree<'s>,
    /// The current token. It differs from the scanner's while an invalid character is read as an identifier.
    token: Kind,
    context: u32,
    /// One bit for each list that is being parsed.
    lists: u32,
    /// Starts of parentheses that are known not to start an arrow function.
    not_arrows: HashSet<usize>,
    script: Script,
}

/// A parsed source text.
pub struct Parsed<'s> {
    /// The tree.
    pub tree: Tree<'s>,
    /// The source file node, whose children are the statement list and the end of the file.
    pub root: Id,
    /// The syntax errors that TypeScript reports.
    pub errors: Vec<SyntaxError>,
}

/// A JSON text whose syntax is correct for TypeScript.
pub struct ParsedJson<'s> {
    /// The tree.
    pub tree: Tree<'s>,
    /// The value, or `None` for a text without any token.
    pub value: Option<Id>,
}

/// Parse a source text like `ts.createSourceFile`.
pub fn parse(text: &str, script: Script) -> Parsed<'_> {
    let mut parser = Parser::new(text, script);
    parser.next_token();
    let list = parser.parse_list(Context::SourceElements, Parser::parse_statement);
    let end_of_file = parser.parse_token_node();
    let mut root = parser.tree.add(Kind::SourceFile, 0, text.len(), &[list.into(), end_of_file.into()]);
    let statements = parser.tree.items(list).to_vec();
    if !script.declaration && statements.iter().any(|id| parser.may_await(*id)) && parser.is_external_module(root) {
        let statements = parser.reparse_top_level_await(&statements, parser.tree.list_range(list));
        root = parser.tree.add(Kind::SourceFile, 0, text.len(), &[statements.into(), end_of_file.into()]);
    }
    Parsed { errors: parser.scanner.errors, tree: parser.tree, root }
}

/// Parse a JSON text like `ts.parseJsonText`. `Err` holds the message of every syntax error.
pub fn parse_json(text: &str) -> Result<ParsedJson<'_>, Vec<String>> {
    let mut parser = Parser::new(text, Script::JS);
    parser.next_token();
    let mut value = None;
    while !parser.at(Kind::EndOfFileToken) {
        let next = parser.parse_json_value();
        if value.is_none() {
            value = Some(next);
            if !parser.at(Kind::EndOfFileToken) {
                parser.error_at_token("Unexpected token.");
            }
        }
    }
    let errors = &parser.scanner.errors;
    if errors.is_empty() { Ok(ParsedJson { tree: parser.tree, value }) } else { Err(errors.iter().map(|error| error.message(text)).collect()) }
}

impl<'s> Parser<'s> {
    fn new(text: &'s str, script: Script) -> Self {
        Self {
            scanner: Scanner::new(text, script.jsx),
            tree: Tree::new(text),
            token: Kind::Unknown,
            context: 0,
            lists: 0,
            not_arrows: HashSet::new(),
            script,
        }
    }

    /// `isFileProbablyExternalModule`.
    fn is_external_module(&self, root: Id) -> bool {
        let tree = &self.tree;
        let marks_module = |id: &Id| match tree.kind(*id) {
            Kind::ImportDeclaration | Kind::ExportAssignment | Kind::ExportDeclaration => true,
            Kind::ImportEqualsDeclaration if tree.child(*id, 2).is_some_and(|name| tree.kind(name) == Kind::ExternalModuleReference) => true,
            Kind::VariableStatement
            | Kind::FunctionDeclaration
            | Kind::ClassDeclaration
            | Kind::InterfaceDeclaration
            | Kind::TypeAliasDeclaration
            | Kind::EnumDeclaration
            | Kind::ModuleDeclaration
            | Kind::ImportEqualsDeclaration => self.has_modifier(tree.list(*id, 0), Kind::ExportKeyword),
            _ => false,
        };
        tree.children(root, 0).iter().any(marks_module) || self.has_import_meta(root)
    }

    fn has_import_meta(&self, id: Id) -> bool {
        let node = self.tree.node(id);
        if node.kind == Kind::MetaProperty && node.operator == Kind::ImportKeyword {
            return self.tree.child(id, 0).is_some_and(|name| self.tree.text(name) == "meta");
        }
        let mut found = false;
        self.tree.for_each_child(id, &mut |child| found = found || self.has_import_meta(child));
        found
    }

    /// True if an identifier `await` below a node could be an `await` expression (`TransformFlags.ContainsPossibleTopLevelAwait`).
    fn may_await(&self, id: Id) -> bool {
        let tree = &self.tree;
        let any = |slots: &[usize]| {
            slots.iter().any(|slot| match tree.slots(id).get(*slot) {
                Some(Slot::Node(child)) => self.may_await_in_parent(*child),
                Some(Slot::List(list)) => tree.items(*list).iter().any(|child| self.may_await_in_parent(*child)),
                _ => false,
            })
        };
        // The flag of a declared name is ignored if the name is a plain identifier.
        let name = |slot: usize| {
            tree.child(id, slot).is_some_and(|name| tree.kind(name) != Kind::Identifier && self.may_await_in_parent(name))
        };
        let ambient = || self.has_modifier(tree.list(id, 0), Kind::DeclareKeyword);
        let has_body = |slot: usize| tree.child(id, slot).is_some();
        match tree.kind(id) {
            Kind::Identifier => tree.text(id) == "await",
            Kind::QualifiedName => any(&[0]),
            Kind::Parameter => {
                let is_this = tree.child(id, 2).is_some_and(|name| tree.text(name) == "this");
                !is_this && (any(&[0, 5]) || name(2))
            }
            Kind::PropertyDeclaration => any(&[0, 5]) || name(1),
            Kind::MethodDeclaration => has_body(8) && (any(&[0, 6]) || name(2)),
            Kind::Constructor => has_body(5) && any(&[0, 3]),
            Kind::GetAccessor | Kind::SetAccessor => has_body(5) && (any(&[0, 3]) || name(1)),
            Kind::BindingElement => any(&[3]) || name(1) || name(2),
            Kind::PropertyAccessExpression => any(&[0]) || name(2),
            Kind::FunctionExpression => any(&[0, 4]) || name(2),
            Kind::FunctionDeclaration => has_body(6) && !ambient() && (any(&[0, 4]) || name(2)),
            Kind::ArrowFunction => any(&[0, 2]),
            Kind::ClassExpression => any(&[0, 3, 4]) || name(1),
            Kind::ClassDeclaration => !ambient() && (any(&[0, 3, 4]) || name(1)),
            Kind::VariableStatement => !ambient() && any(&[0, 1]),
            Kind::VariableDeclaration => any(&[3]) || name(0),
            Kind::PropertyAssignment => any(&[4]) || name(1),
            Kind::ShorthandPropertyAssignment => any(&[5]) || name(1),
            Kind::EnumDeclaration
            | Kind::InterfaceDeclaration
            | Kind::TypeAliasDeclaration
            | Kind::ModuleDeclaration
            | Kind::ImportEqualsDeclaration
            | Kind::ImportDeclaration
            | Kind::ExportAssignment
            | Kind::ExportDeclaration
            | Kind::MissingDeclaration
            | Kind::NamespaceExportDeclaration => false,
            _ => any(&[0, 1, 2, 3, 4]),
        }
    }

    /// The same for a child, whose flags some parents do not see (`getTransformFlagsSubtreeExclusions`).
    fn may_await_in_parent(&self, id: Id) -> bool {
        match self.tree.kind(id) {
            Kind::ArrowFunction | Kind::FunctionExpression | Kind::FunctionDeclaration | Kind::Constructor | Kind::ModuleDeclaration => false,
            Kind::TypeParameter => false,
            kind if (Kind::TypePredicate..=Kind::ImportType).contains(&kind) => false,
            kind if (Kind::JSDocAllType..=Kind::JSDocNamepathType).contains(&kind) => false,
            _ => self.may_await(id),
        }
    }

    /// Parse the statements with a possible `await` again, now with `await` as a keyword (`reparseTopLevelAwait`).
    fn reparse_top_level_await(&mut self, old: &[Id], range: (usize, usize)) -> List {
        let awaits: Vec<bool> = old.iter().map(|id| self.may_await(*id)).collect();
        let next = |from: usize, awaiting: bool| (from..old.len()).find(|index| awaits[*index] == awaiting);
        let starts: Vec<usize> = old.iter().map(|id| self.tree.node(*id).pos).collect();
        let old_errors = std::mem::take(&mut self.scanner.errors);
        // Errors of the statements that stay, from one statement up to another.
        let errors_between = |from: usize, to: usize| {
            let first = old_errors.iter().position(|error| error.start >= starts[from]).unwrap_or(old_errors.len());
            let len = old_errors[first..].iter().position(|error| starts.get(to).is_some_and(|end| error.start >= *end));
            old_errors[first..len.map_or(old_errors.len(), |len| first + len)].to_vec()
        };
        let mut statements = Vec::new();
        let mut pos = Some(0);
        while let Some((from, start)) = pos.and_then(|from| Some((from, next(from, true)?))) {
            statements.extend_from_slice(&old[from..start]);
            pos = next(start, false);
            self.scanner.errors.extend(errors_between(from, start));
            self.context |= AWAIT_CONTEXT;
            self.scanner.reset(starts[start]);
            self.next_token();
            while self.token != Kind::EndOfFileToken {
                let full_start = self.scanner.full_start();
                let statement = self.parse_statement();
                statements.push(statement);
                if full_start == self.scanner.full_start() {
                    self.next_token();
                }
                if let Some(index) = pos {
                    let end = self.tree.node(statement).end;
                    if end == starts[index] {
                        break;
                    }
                    if end > starts[index] {
                        pos = next(index + 1, false);
                    }
                }
            }
            self.context &= !AWAIT_CONTEXT;
        }
        if let Some(from) = pos {
            statements.extend_from_slice(&old[from..]);
            self.scanner.errors.extend(errors_between(from, old.len()));
        }
        self.tree.add_list(&statements, range.0, range.1, false)
    }

    fn pos(&self) -> usize {
        self.scanner.full_start()
    }

    fn at(&self, kind: Kind) -> bool {
        self.token == kind
    }

    fn at_any(&self, kinds: &[Kind]) -> bool {
        kinds.contains(&self.token)
    }

    fn after_line_break(&self) -> bool {
        self.scanner.after_line_break()
    }

    fn in_context(&self, context: u32) -> bool {
        self.context & context != 0
    }

    /// Set or clear a part of the context. Returns the whole context before the change.
    fn set_context(&mut self, context: u32, on: bool) -> u32 {
        let saved = self.context;
        if on {
            self.context |= context;
        } else {
            self.context &= !context;
        }
        saved
    }

    fn inside<T>(&mut self, context: u32, parse: impl FnOnce(&mut Self) -> T) -> T {
        let saved = self.set_context(context, true);
        let result = parse(self);
        self.context = saved;
        result
    }

    fn outside<T>(&mut self, context: u32, parse: impl FnOnce(&mut Self) -> T) -> T {
        let saved = self.set_context(context, false);
        let result = parse(self);
        self.context = saved;
        result
    }

    fn error_at_token(&mut self, text: &'static str) {
        self.scanner.error(self.scanner.start(), text);
    }

    fn error_at_token_with(&mut self, text: &'static str, argument: Argument) {
        self.scanner.error_with(self.scanner.start(), text, argument);
    }

    fn error_expected(&mut self, kind: Kind) {
        self.error_at_token_with(EXPECTED, Argument::Token(kind));
    }

    /// Source text of a node for a message (`getTextOfNodeFromSourceText`).
    fn source_text(&self, id: Id) -> Argument {
        let node = self.tree.node(id);
        Argument::Source(skip_trivia(self.tree.source, node.pos).min(node.end), node.end)
    }

    fn next_token(&mut self) -> Kind {
        if is_keyword(self.token) && self.scanner.has_unicode_escape() {
            self.error_at_token("Keywords cannot contain escape characters.");
        }
        self.token = self.scanner.scan();
        self.token
    }

    fn save(&self) -> Saved<'s> {
        Saved { scanner: self.scanner.save(), token: self.token, errors: self.scanner.errors.len(), tree: self.tree.mark() }
    }

    fn restore(&mut self, saved: Saved<'s>) {
        self.scanner.restore(saved.scanner);
        self.scanner.errors.truncate(saved.errors);
        self.token = saved.token;
        self.tree.truncate(saved.tree);
    }

    /// Run a test on the next tokens and go back.
    fn look_ahead<T>(&mut self, test: impl FnOnce(&mut Self) -> T) -> T {
        let saved = self.save();
        let result = test(self);
        self.restore(saved);
        result
    }

    /// Run a parser function and go back if it gives nothing.
    fn try_parse<T>(&mut self, parse: impl FnOnce(&mut Self) -> Option<T>) -> Option<T> {
        let saved = self.save();
        let result = parse(self);
        if result.is_none() {
            self.restore(saved);
        }
        result
    }

    fn is_binding_identifier(&self) -> bool {
        self.at(Kind::Identifier) || self.token > Kind::WithKeyword
    }

    fn is_identifier(&self) -> bool {
        match self.token {
            Kind::YieldKeyword => !self.in_context(YIELD_CONTEXT),
            Kind::AwaitKeyword => !self.in_context(AWAIT_CONTEXT),
            _ => self.is_binding_identifier(),
        }
    }

    /// `tokenIsIdentifierOrKeyword`, which is also true for private identifiers.
    fn is_identifier_or_keyword(&self) -> bool {
        self.token >= Kind::Identifier
    }

    fn expect(&mut self, kind: Kind) -> bool {
        let found = self.check(kind);
        if found {
            self.next_token();
        }
        found
    }

    /// Report an error unless the current token has a kind, without moving on.
    fn check(&mut self, kind: Kind) -> bool {
        let found = self.at(kind);
        if !found {
            self.error_expected(kind);
        }
        found
    }

    fn optional(&mut self, kind: Kind) -> bool {
        let found = self.at(kind);
        if found {
            self.next_token();
        }
        found
    }

    fn optional_token(&mut self, kind: Kind) -> Option<Id> {
        self.at(kind).then(|| self.parse_token_node())
    }

    fn expect_token(&mut self, kind: Kind) -> Id {
        self.expect_token_or(kind, EXPECTED, kind)
    }

    /// Parse a token whose absence has its own message, which can name another token.
    fn expect_token_or(&mut self, kind: Kind, text: &'static str, named: Kind) -> Id {
        match self.optional_token(kind) {
            Some(id) => id,
            None => {
                self.error_at_token_with(text, Argument::Token(named));
                self.missing_node(kind)
            }
        }
    }

    fn parse_token_node(&mut self) -> Id {
        let pos = self.pos();
        let kind = self.token;
        self.next_token();
        self.finish(kind, pos, &[])
    }

    fn can_parse_semicolon(&self) -> bool {
        self.at_any(&[Kind::SemicolonToken, Kind::CloseBraceToken, Kind::EndOfFileToken]) || self.after_line_break()
    }

    fn try_parse_semicolon(&mut self) -> bool {
        let found = self.can_parse_semicolon();
        if found {
            self.optional(Kind::SemicolonToken);
        }
        found
    }

    fn parse_semicolon(&mut self) {
        if !self.try_parse_semicolon() {
            self.error_expected(Kind::SemicolonToken);
        }
    }

    /// `parseErrorForMissingSemicolonAfter`.
    fn error_for_missing_semicolon(&mut self, node: Id) {
        let pos = self.tree.node(node).pos;
        if self.tree.kind(node) == Kind::TaggedTemplateExpression {
            let template = self.tree.child(node, 3).map_or(pos, |template| self.tree.node(template).pos);
            let start = skip_trivia(self.tree.source, template);
            self.scanner.error(start, "Module declaration names may only use ' or \" quoted strings.");
            return;
        }
        let text = self.tree.text(node).clone();
        if self.tree.kind(node) != Kind::Identifier || text.is_empty() || text.starts_with('#') {
            return self.error_expected(Kind::SemicolonToken);
        }
        let start = skip_trivia(self.tree.source, pos);
        let (invalid_name, no_name, next) = match text.as_ref() {
            "declare" => return,
            "const" | "let" | "var" => return self.scanner.error(start, "Variable declaration not allowed at this location."),
            "is" => {
                let text = "A type predicate is only allowed in return type position for functions and methods.";
                return self.scanner.error(start, text);
            }
            "interface" => ("Interface name cannot be '{0}'.", "Interface must be given a name.", Kind::OpenBraceToken),
            "module" | "namespace" => ("Namespace name cannot be '{0}'.", "Namespace must be given a name.", Kind::OpenBraceToken),
            "type" => ("Type alias name cannot be '{0}'.", "Type alias must be given a name.", Kind::EqualsToken),
            text => {
                let keywords = || KEYWORDS.iter().copied().filter(|keyword| keyword.len() > 2);
                let split = || {
                    let keyword = keywords().find(|keyword| js::utf16_len(text) > keyword.len() + 2 && text.starts_with(keyword))?;
                    Some(format!("{keyword} {}", &text[keyword.len()..]))
                };
                if let Some(suggestion) = spelling_suggestion(text, keywords()).map(str::to_string).or_else(split) {
                    let text = "Unknown keyword or identifier. Did you mean '{0}'?";
                    self.scanner.error_with(start, text, Argument::Text(suggestion));
                } else if !self.at(Kind::Unknown) {
                    self.scanner.error(start, "Unexpected keyword or identifier.");
                }
                return;
            }
        };
        if self.at(next) {
            self.error_at_token(no_name);
        } else {
            let value = self.scanner.value().into_owned();
            self.error_at_token_with(invalid_name, Argument::Text(value));
        }
    }

    /// Finish a node at the start of the trivia of the current token.
    fn finish(&mut self, kind: Kind, pos: usize, slots: &[Slot]) -> Id {
        self.tree.add(kind, pos, self.pos(), slots)
    }

    fn finish_with(&mut self, kind: Kind, operator: Kind, pos: usize, slots: &[Slot]) -> Id {
        let id = self.finish(kind, pos, slots);
        self.tree.node_mut(id).operator = operator;
        id
    }

    fn add_flags(&mut self, id: Id, flags: u16) -> Id {
        self.tree.node_mut(id).flags |= flags;
        id
    }

    fn finish_list(&mut self, items: &[Id], pos: usize) -> List {
        self.tree.add_list(items, pos, self.pos(), false)
    }

    fn missing_list(&mut self) -> List {
        self.tree.add_list(&[], self.pos(), self.pos(), true)
    }

    fn missing_node(&mut self, kind: Kind) -> Id {
        self.tree.add(kind, self.pos(), self.pos(), &[])
    }

    fn missing_identifier(&mut self) -> Id {
        self.error_at_token(IDENTIFIER_EXPECTED);
        self.missing_node(Kind::Identifier)
    }

    /// A missing identifier whose error starts before the trivia of the current token.
    fn missing_identifier_at_full_start(&mut self, text: &'static str) -> Id {
        self.scanner.error(self.pos(), text);
        self.missing_node(Kind::Identifier)
    }

    fn has_modifier(&self, modifiers: Option<List>, kind: Kind) -> bool {
        modifiers.is_some_and(|list| self.tree.items(list).iter().any(|id| self.tree.kind(*id) == kind))
    }

    fn create_identifier(&mut self, valid: bool) -> Id {
        self.create_identifier_or(valid, None, "Private identifiers are not allowed outside class bodies.")
    }

    /// Parse an identifier with own messages for another token and for a private name.
    fn create_identifier_or(&mut self, valid: bool, expected: Option<&'static str>, private: &'static str) -> Id {
        if valid {
            let pos = if self.scanner.after_leading_asterisk() { self.scanner.start() } else { self.pos() };
            let text = self.scanner.value();
            // The errors of `nextToken` for escaped keywords do not apply to names.
            self.token = self.scanner.scan();
            let id = self.finish(Kind::Identifier, pos, &[]);
            self.tree.set_text(id, text);
            return id;
        }
        if self.at(Kind::PrivateIdentifier) {
            self.error_at_token(private);
            return self.create_identifier(true);
        }
        if self.at(Kind::Unknown) {
            let saved = self.scanner.save();
            if self.scanner.rescan_invalid_identifier() {
                return self.create_identifier(true);
            }
            self.scanner.restore(saved);
        }
        // TypeScript asks the scanner, whose token is the same here.
        let is_reserved = (Kind::BreakKeyword..=Kind::WithKeyword).contains(&self.token);
        let reserved = "Identifier expected. '{0}' is a reserved word that cannot be used here.";
        let text = expected.unwrap_or(if is_reserved { reserved } else { IDENTIFIER_EXPECTED });
        if self.at(Kind::EndOfFileToken) {
            return self.missing_identifier_at_full_start(text);
        }
        self.error_at_token_with(text, Argument::Token(self.token));
        self.missing_node(Kind::Identifier)
    }

    fn parse_binding_identifier(&mut self) -> Id {
        self.create_identifier(self.is_binding_identifier())
    }

    fn parse_identifier(&mut self) -> Id {
        self.create_identifier(self.is_identifier())
    }

    fn parse_identifier_or(&mut self, expected: &'static str) -> Id {
        self.create_identifier_or(self.is_identifier(), Some(expected), "Private identifiers are not allowed outside class bodies.")
    }

    fn parse_identifier_name(&mut self) -> Id {
        self.create_identifier(self.is_identifier_or_keyword())
    }

    fn parse_identifier_name_without_escapes(&mut self) -> Id {
        if self.scanner.has_unicode_escape() {
            self.error_at_token("Unicode escape sequence cannot appear here.");
        }
        self.parse_identifier_name()
    }

    fn is_literal_property_name(&self) -> bool {
        self.is_identifier_or_keyword() || self.at_any(&[Kind::StringLiteral, Kind::NumericLiteral, Kind::BigIntLiteral])
    }

    fn parse_property_name(&mut self) -> Id {
        match self.token {
            Kind::StringLiteral | Kind::NumericLiteral | Kind::BigIntLiteral => self.parse_literal_node(),
            Kind::OpenBracketToken => {
                let pos = self.pos();
                self.next_token();
                let expression = self.outside(DISALLOW_IN, Self::parse_expression);
                self.expect(Kind::CloseBracketToken);
                self.finish(Kind::ComputedPropertyName, pos, &[expression.into()])
            }
            Kind::PrivateIdentifier => self.parse_private_identifier(),
            _ => self.parse_identifier_name(),
        }
    }

    fn parse_private_identifier(&mut self) -> Id {
        let pos = self.pos();
        let text = self.scanner.value();
        self.next_token();
        let id = self.finish(Kind::PrivateIdentifier, pos, &[]);
        self.tree.set_text(id, text);
        id
    }

    /// Parse the current token as a literal or a part of a template.
    fn parse_literal_node(&mut self) -> Id {
        let pos = self.pos();
        let kind = self.token;
        let text = self.scanner.value();
        let flags = if self.scanner.has_lone_surrogates() { tree::LONE_SURROGATES } else { 0 }
            | if self.scanner.is_unterminated() { tree::UNTERMINATED } else { 0 };
        self.next_token();
        let id = self.finish(kind, pos, &[]);
        self.tree.set_text(id, text);
        self.add_flags(id, flags)
    }

    fn parse_contextual_modifier(&mut self, kind: Kind) -> bool {
        self.at(kind) && self.try_parse(|parser| parser.next_token_can_follow_modifier().then_some(())).is_some()
    }

    fn next_token_can_follow_modifier(&mut self) -> bool {
        match self.token {
            Kind::ConstKeyword => self.next_token() == Kind::EnumKeyword,
            Kind::ExportKeyword => {
                self.next_token();
                match self.token {
                    Kind::DefaultKeyword => self.look_ahead(Self::next_token_can_follow_default),
                    Kind::TypeKeyword => self.look_ahead(|parser| {
                        parser.next_token();
                        parser.can_follow_export()
                    }),
                    _ => self.can_follow_export(),
                }
            }
            Kind::DefaultKeyword => self.next_token_can_follow_default(),
            Kind::StaticKeyword => {
                self.next_token();
                self.can_follow_modifier()
            }
            Kind::GetKeyword | Kind::SetKeyword => {
                self.next_token();
                self.at(Kind::OpenBracketToken) || self.is_literal_property_name()
            }
            _ => self.next_token_is_on_same_line_and_can_follow_modifier(),
        }
    }

    fn next_token_is_on_same_line_and_can_follow_modifier(&mut self) -> bool {
        self.next_token();
        !self.after_line_break() && self.can_follow_modifier()
    }

    fn can_follow_export(&self) -> bool {
        self.at(Kind::AtToken) || !self.at_any(&[Kind::AsteriskToken, Kind::AsKeyword, Kind::OpenBraceToken]) && self.can_follow_modifier()
    }

    fn can_follow_modifier(&self) -> bool {
        self.at_any(&[Kind::OpenBracketToken, Kind::OpenBraceToken, Kind::AsteriskToken, Kind::DotDotDotToken]) || self.is_literal_property_name()
    }

    fn next_token_can_follow_default(&mut self) -> bool {
        self.next_token();
        match self.token {
            Kind::ClassKeyword | Kind::FunctionKeyword | Kind::InterfaceKeyword | Kind::AtToken => true,
            Kind::AbstractKeyword => self.next_is_on_same_line(Kind::ClassKeyword),
            Kind::AsyncKeyword => self.next_is_on_same_line(Kind::FunctionKeyword),
            _ => false,
        }
    }

    fn next_is(&mut self, kind: Kind) -> bool {
        self.look_ahead(|parser| parser.next_token() == kind)
    }

    fn next_is_any(&mut self, kinds: &[Kind]) -> bool {
        self.look_ahead(|parser| kinds.contains(&parser.next_token()))
    }

    fn next_is_on_same_line(&mut self, kind: Kind) -> bool {
        self.look_ahead(|parser| parser.next_token() == kind && !parser.after_line_break())
    }

    fn next_is_identifier_or_keyword_on_same_line(&mut self) -> bool {
        self.look_ahead(|parser| {
            parser.next_token();
            parser.is_identifier_or_keyword() && !parser.after_line_break()
        })
    }
}

fn is_keyword(kind: Kind) -> bool {
    (Kind::BreakKeyword..=Kind::DeferKeyword).contains(&kind)
}

fn is_modifier(kind: Kind) -> bool {
    matches!(
        kind,
        Kind::AbstractKeyword
            | Kind::AccessorKeyword
            | Kind::AsyncKeyword
            | Kind::ConstKeyword
            | Kind::DeclareKeyword
            | Kind::DefaultKeyword
            | Kind::ExportKeyword
            | Kind::InKeyword
            | Kind::PublicKeyword
            | Kind::PrivateKeyword
            | Kind::ProtectedKeyword
            | Kind::ReadonlyKeyword
            | Kind::StaticKeyword
            | Kind::OutKeyword
            | Kind::OverrideKeyword
    )
}
