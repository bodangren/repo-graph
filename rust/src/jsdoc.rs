//! JSDoc parsing with TypeScript's token rules, margins, and tag grammar.
//!
//! The text of a tag depends on how TypeScript scans it: a type expression that
//! does not parse stays in the comment, `@see` consumes an entity name, and
//! nested `@param opts.x` tags disappear into their parent.

use crate::js;
use crate::text::{is_line_break, is_single_line_space};
use oxc_syntax::identifier::{is_identifier_part, is_identifier_start};

/// One parsed tag.
#[derive(Debug, Clone, PartialEq)]
pub struct Tag {
    /// Byte offset of the `@`.
    pub start: usize,
    pub name: String,
    pub comment: String,
    /// Entity name of a parameter tag.
    pub subject: Option<String>,
}

/// One parsed JSDoc comment.
pub struct Doc {
    pub description: String,
    pub tags: Vec<Tag>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Token {
    Eof,
    Whitespace,
    NewLine,
    At,
    Asterisk,
    OpenBrace,
    CloseBrace,
    OpenBracket,
    CloseBracket,
    OpenParen,
    CloseParen,
    Less,
    Greater,
    Equals,
    Comma,
    Dot,
    DotDotDot,
    Backtick,
    Hash,
    PrivateIdentifier,
    Identifier,
    CommentText,
    Arrow,
    Literal,
    Question,
    Exclamation,
    Bar,
    Ampersand,
    Colon,
    Minus,
    Other,
}

#[derive(Clone, Copy)]
struct State {
    pos: usize,
    full_start: usize,
    token_start: usize,
    token: Token,
    line_break: bool,
}

struct Parser<'a> {
    text: &'a str,
    end: usize,
    state: State,
    skip_asterisks: bool,
}

/// What a type expression looks like to the nested-property rule.
#[derive(Clone, Copy, PartialEq)]
enum TypeShape {
    /// `object`, `Object`, or an array of those.
    ObjectLike,
    Other,
}

const RESERVED: [&str; 36] = [
    "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum", "export", "extends",
    "false", "finally", "for", "function", "if", "import", "in", "instanceof", "new", "null", "return", "super", "switch", "this", "throw",
    "true", "try", "typeof", "var", "void", "while", "with",
];

/// Parse the JSDoc comment at `start..end` of a source text.
pub fn parse(text: &str, start: usize, end: usize) -> Doc {
    let limit = end.saturating_sub(2).max(start + 3);
    let mut parser = Parser {
        text,
        end: limit,
        state: State { pos: start + 3, full_start: start + 3, token_start: start + 3, token: Token::Other, line_break: false },
        skip_asterisks: false,
    };
    let tags = parser.scan_doc(start);
    let description = description(text, start, end, tags.first().map(|tag| tag.start));
    Doc { description, tags }
}

/// `JSDoc.getDescription()`: text before the first tag, without leading stars.
fn description(text: &str, start: usize, end: usize, first_tag: Option<usize>) -> String {
    let bytes = text.as_bytes();
    let mut from = start + 3;
    if bytes.get(from) == Some(&b' ') {
        from += 1;
    }
    let mut to = first_tag.unwrap_or(end - 2);
    while to > 0 {
        let ch = text[..to].chars().next_back().unwrap();
        if ch == '\n' || (!js::is_js_space(ch) && ch != '*') {
            break;
        }
        to -= ch.len_utf8();
    }
    while to > 0 && (bytes[to - 1] == b'\n' || bytes[to - 1] == b'\r') {
        to -= 1;
    }
    without_stars(&text[from.min(text.len())..to.max(from)])
}

/// `getTextWithoutStars`: drop comment delimiters and one leading star per line.
fn without_stars(input: &str) -> String {
    let mut body = input;
    if let Some(rest) = body.strip_prefix("/**") {
        let trimmed = rest.trim_start_matches(|ch| ch != '\n' && js::is_js_space(ch));
        body = trimmed.strip_prefix('\n').unwrap_or(trimmed);
    }
    if let Some(rest) = body.strip_suffix("*/") {
        let trimmed = rest.trim_end_matches(|ch| ch != '\n' && js::is_js_space(ch));
        body = match trimmed.strip_suffix('\n') {
            Some(line) => line.strip_suffix('\r').unwrap_or(line),
            None => trimmed,
        };
    }
    let mut out = String::with_capacity(body.len());
    for (index, line) in body.split('\n').enumerate() {
        if index > 0 {
            out.push('\n');
        }
        let content = line.trim_start_matches(js::is_js_space);
        match content.strip_prefix('*') {
            Some(rest) => out.push_str(rest.strip_prefix(' ').unwrap_or(rest)),
            None => out.push_str(line),
        }
    }
    out
}

fn trim_end(text: &str) -> &str {
    text.trim_end_matches(js::is_js_space)
}

fn remove_leading_newlines(comments: &mut Vec<String>) {
    let count = comments.iter().take_while(|text| *text == "\n" || *text == "\r").count();
    comments.drain(..count);
}

impl<'a> Parser<'a> {
    fn token(&self) -> Token {
        self.state.token
    }

    fn token_text(&self) -> &'a str {
        &self.text[self.state.token_start..self.state.pos]
    }

    fn char_at(&self, pos: usize) -> Option<char> {
        if pos >= self.text.len() { None } else { self.text[pos..].chars().next() }
    }

    fn units(&self, start: usize, end: usize) -> i64 {
        js::utf16_len(&self.text[start.min(end)..end]) as i64
    }

    fn set(&mut self, token: Token) -> Token {
        self.state.token = token;
        token
    }

    /// `scanJsDocToken`.
    fn next_doc(&mut self) -> Token {
        self.state.full_start = self.state.pos;
        self.state.token_start = self.state.pos;
        self.state.line_break = false;
        if self.state.pos >= self.end {
            return self.set(Token::Eof);
        }
        let ch = self.char_at(self.state.pos).unwrap();
        self.state.pos += ch.len_utf8();
        let token = match ch {
            '\t' | '\u{b}' | '\u{c}' | ' ' => {
                while self.state.pos < self.end {
                    let next = self.char_at(self.state.pos).unwrap();
                    if !is_single_line_space(next) {
                        break;
                    }
                    self.state.pos += next.len_utf8();
                }
                Token::Whitespace
            }
            '@' => Token::At,
            '\r' | '\n' => {
                if ch == '\r' && self.char_at(self.state.pos) == Some('\n') {
                    self.state.pos += 1;
                }
                self.state.line_break = true;
                Token::NewLine
            }
            '*' => Token::Asterisk,
            '{' => Token::OpenBrace,
            '}' => Token::CloseBrace,
            '[' => Token::OpenBracket,
            ']' => Token::CloseBracket,
            '(' => Token::OpenParen,
            ')' => Token::CloseParen,
            '<' => Token::Less,
            '>' => Token::Greater,
            '=' => Token::Equals,
            ',' => Token::Comma,
            '.' => Token::Dot,
            '`' => Token::Backtick,
            '#' => Token::Hash,
            _ if is_identifier_start(ch) => {
                while self.state.pos < self.end {
                    let next = self.char_at(self.state.pos).unwrap();
                    if !is_identifier_part(next) && next != '-' {
                        break;
                    }
                    self.state.pos += next.len_utf8();
                }
                Token::Identifier
            }
            _ => Token::Other,
        };
        self.set(token)
    }

    /// `scanJSDocCommentTextToken`.
    fn next_text(&mut self, in_backticks: bool) -> Token {
        self.state.full_start = self.state.pos;
        self.state.token_start = self.state.pos;
        self.state.line_break = false;
        if self.state.pos >= self.end {
            return self.set(Token::Eof);
        }
        while self.state.pos < self.end {
            let ch = self.char_at(self.state.pos).unwrap();
            if is_line_break(ch) || ch == '`' {
                break;
            }
            if !in_backticks {
                if ch == '{' {
                    break;
                }
                if ch == '@' {
                    let before = self.text[..self.state.pos].chars().next_back();
                    let after = if self.state.pos + 1 < self.end { self.char_at(self.state.pos + 1) } else { None };
                    if before.is_some_and(is_single_line_space) && !after.is_some_and(|next| is_single_line_space(next) || is_line_break(next)) {
                        break;
                    }
                }
            }
            self.state.pos += ch.len_utf8();
        }
        if self.state.pos == self.state.token_start {
            return self.next_doc();
        }
        self.set(Token::CommentText)
    }

    /// The regular TypeScript scanner, reduced to the tokens a type can hold.
    fn next(&mut self) -> Token {
        self.state.full_start = self.state.pos;
        self.state.line_break = false;
        let mut asterisk_seen = false;
        loop {
            self.state.token_start = self.state.pos;
            if self.state.pos >= self.end {
                return self.set(Token::Eof);
            }
            let ch = self.char_at(self.state.pos).unwrap();
            let after = if self.state.pos + ch.len_utf8() < self.end { self.char_at(self.state.pos + ch.len_utf8()) } else { None };
            if is_line_break(ch) {
                self.state.line_break = true;
                self.state.pos += ch.len_utf8();
                continue;
            }
            if is_single_line_space(ch) {
                self.state.pos += ch.len_utf8();
                continue;
            }
            if ch == '*' && self.skip_asterisks && self.state.line_break && !asterisk_seen {
                asterisk_seen = true;
                self.state.pos += 1;
                continue;
            }
            if ch == '/' && after == Some('/') {
                while self.state.pos < self.end {
                    let next = self.char_at(self.state.pos).unwrap();
                    if is_line_break(next) {
                        break;
                    }
                    self.state.pos += next.len_utf8();
                }
                continue;
            }
            self.state.pos += ch.len_utf8();
            let token = match ch {
                '@' => Token::At,
                '*' => Token::Asterisk,
                '{' => Token::OpenBrace,
                '}' => Token::CloseBrace,
                '[' => Token::OpenBracket,
                ']' => Token::CloseBracket,
                '(' => Token::OpenParen,
                ')' => Token::CloseParen,
                '<' => Token::Less,
                '>' => Token::Greater,
                ',' => Token::Comma,
                '?' => Token::Question,
                '!' => Token::Exclamation,
                '|' => Token::Bar,
                '&' => Token::Ampersand,
                ':' => Token::Colon,
                '-' => Token::Minus,
                '=' if after == Some('>') => {
                    self.state.pos += 1;
                    Token::Arrow
                }
                '=' => Token::Equals,
                '.' if self.text[self.state.pos..self.end.max(self.state.pos)].starts_with("..") => {
                    self.state.pos += 2;
                    Token::DotDotDot
                }
                '.' if after.is_some_and(|next| next.is_ascii_digit()) => {
                    self.eat_number();
                    Token::Literal
                }
                '.' => Token::Dot,
                '"' | '\'' | '`' => {
                    self.eat_string(ch);
                    Token::Literal
                }
                '0'..='9' => {
                    self.eat_number();
                    Token::Literal
                }
                '#' if after.is_some_and(is_identifier_start) => {
                    self.eat_identifier();
                    Token::PrivateIdentifier
                }
                _ if is_identifier_start(ch) => {
                    self.eat_identifier();
                    Token::Identifier
                }
                _ => Token::Other,
            };
            return self.set(token);
        }
    }

    fn eat_identifier(&mut self) {
        while self.state.pos < self.end {
            let next = self.char_at(self.state.pos).unwrap();
            if !is_identifier_part(next) {
                break;
            }
            self.state.pos += next.len_utf8();
        }
    }

    fn eat_number(&mut self) {
        while self.state.pos < self.end {
            let next = self.char_at(self.state.pos).unwrap();
            if !next.is_ascii_alphanumeric() && next != '.' && next != '_' {
                break;
            }
            self.state.pos += 1;
        }
    }

    fn eat_string(&mut self, quote: char) {
        while self.state.pos < self.end {
            let next = self.char_at(self.state.pos).unwrap();
            if quote != '`' && matches!(next, '\n' | '\r') {
                return;
            }
            self.state.pos += next.len_utf8();
            if next == '\\' {
                if let Some(escaped) = self.char_at(self.state.pos).filter(|_| self.state.pos < self.end) {
                    self.state.pos += escaped.len_utf8();
                }
            } else if next == quote {
                return;
            }
        }
    }

    fn attempt<T>(&mut self, action: impl FnOnce(&mut Self) -> Option<T>) -> Option<T> {
        let saved = self.state;
        let result = action(self);
        if result.is_none() {
            self.state = saved;
        }
        result
    }

    fn look_ahead<T>(&mut self, action: impl FnOnce(&mut Self) -> T) -> T {
        let saved = self.state;
        let result = action(self);
        self.state = saved;
        result
    }

    fn optional(&mut self, token: Token) -> bool {
        if self.token() == token {
            self.next();
            return true;
        }
        false
    }

    fn optional_doc(&mut self, token: Token) -> bool {
        if self.token() == token {
            self.next_doc();
            return true;
        }
        false
    }

    /// Port of `doJSDocScan`, keeping only the tags.
    fn scan_doc(&mut self, start: usize) -> Vec<Tag> {
        #[derive(PartialEq)]
        enum Mode {
            LineStart,
            SawAsterisk,
            Saving,
        }
        let mut tags = Vec::new();
        let mut mode = Mode::SawAsterisk;
        let line_start = self.text[..start].rfind('\n').map_or(0, |index| index + 1);
        let mut indent = self.units(line_start, start) + 4;
        self.next_doc();
        while self.optional_doc(Token::Whitespace) {}
        if self.optional_doc(Token::NewLine) {
            mode = Mode::LineStart;
            indent = 0;
        }
        loop {
            match self.token() {
                Token::At => {
                    if let Some(tag) = self.parse_tag(indent) {
                        tags.push(tag);
                    }
                    mode = Mode::LineStart;
                }
                Token::NewLine => {
                    mode = Mode::LineStart;
                    indent = 0;
                }
                Token::Asterisk => {
                    if mode == Mode::SawAsterisk {
                        mode = Mode::Saving;
                    } else {
                        mode = Mode::SawAsterisk;
                    }
                    indent += 1;
                }
                Token::Whitespace => indent += self.units(self.state.token_start, self.state.pos),
                Token::Eof => break,
                Token::OpenBrace => {
                    mode = Mode::Saving;
                    if self.parse_link().is_none() {
                        indent += 1;
                    }
                }
                _ => {
                    mode = Mode::Saving;
                    indent += self.units(self.state.token_start, self.state.pos);
                }
            }
            if mode == Mode::Saving {
                self.next_text(false);
            } else {
                self.next_doc();
            }
        }
        tags
    }

    fn only_whitespace_left(&mut self) -> bool {
        self.look_ahead(|parser| {
            loop {
                match parser.next_doc() {
                    Token::Eof => return true,
                    Token::Whitespace | Token::NewLine => {}
                    _ => return false,
                }
            }
        })
    }

    fn skip_whitespace(&mut self) {
        if matches!(self.token(), Token::Whitespace | Token::NewLine) && self.only_whitespace_left() {
            return;
        }
        while matches!(self.token(), Token::Whitespace | Token::NewLine) {
            self.next_doc();
        }
    }

    fn skip_whitespace_or_asterisk(&mut self) -> String {
        if matches!(self.token(), Token::Whitespace | Token::NewLine) && self.only_whitespace_left() {
            return String::new();
        }
        let mut preceding_break = self.state.line_break;
        let mut seen_break = false;
        let mut indent = String::new();
        while (preceding_break && self.token() == Token::Asterisk) || matches!(self.token(), Token::Whitespace | Token::NewLine) {
            indent.push_str(self.token_text());
            if self.token() == Token::NewLine {
                preceding_break = true;
                seen_break = true;
                indent.clear();
            } else if self.token() == Token::Asterisk {
                preceding_break = false;
            }
            self.next_doc();
        }
        if seen_break { indent } else { String::new() }
    }

    /// `parseJSDocIdentifierName`; a missing name is empty and consumes nothing.
    fn doc_identifier(&mut self) -> String {
        if self.token() != Token::Identifier {
            return String::new();
        }
        let name = self.token_text().to_string();
        self.next_doc();
        name
    }

    fn parse_tag(&mut self, margin: i64) -> Option<Tag> {
        let start = self.state.token_start;
        self.next_doc();
        let name = self.doc_identifier();
        let indent = self.skip_whitespace_or_asterisk();
        let mut subject = None;
        let comment = match name.as_str() {
            "arg" | "argument" | "param" => {
                let (entity, comment) = self.parse_parameter(start, margin);
                subject = Some(entity.text);
                comment
            }
            "author" => self.parse_author(start, margin, &indent),
            "implements" | "augments" | "extends" => {
                self.parse_heritage();
                self.trailing(start, margin, &indent)
            }
            "this" | "enum" => {
                self.type_expression(true);
                self.skip_whitespace();
                self.trailing(start, margin, &indent)
            }
            "return" | "returns" | "exception" | "throws" => {
                self.try_type_expression();
                self.trailing(start, margin, &indent)
            }
            "template" => {
                if self.token() == Token::OpenBrace {
                    self.type_expression(false);
                }
                self.template_parameters();
                self.trailing(start, margin, &indent)
            }
            "type" => {
                self.type_expression(true);
                self.trailing(start, margin, &indent)
            }
            "satisfies" => {
                self.type_expression(false);
                self.trailing(start, margin, &indent)
            }
            "typedef" => self.parse_typedef(start, margin, &indent),
            "callback" => {
                self.namespace_name();
                self.skip_whitespace();
                self.parse_signature(start, margin, &indent)
            }
            "overload" => {
                self.skip_whitespace();
                self.parse_signature(start, margin, &indent)
            }
            "see" => {
                let is_link = self.token() == Token::OpenBracket
                    || self.look_ahead(|parser| {
                        parser.next_doc() == Token::At && parser.next_doc() == Token::Identifier && is_link_kind(parser.token_text())
                    });
                if !is_link {
                    self.name_reference();
                }
                self.trailing(start, margin, &indent)
            }
            _ => self.trailing(start, margin, &indent),
        };
        Some(Tag { start, name, comment: comment.unwrap_or_default(), subject })
    }

    fn trailing(&mut self, start: usize, margin: i64, indent: &str) -> Option<String> {
        let end = self.state.full_start;
        self.trailing_from(start, end, margin, indent)
    }

    fn trailing_from(&mut self, start: usize, end: usize, mut margin: i64, indent: &str) -> Option<String> {
        if indent.is_empty() {
            margin += self.units(start, end);
        }
        let initial = slice_units(indent, margin);
        self.tag_comments(margin, Some(&initial))
    }

    /// `parseTagComments`.
    fn tag_comments(&mut self, mut indent: i64, initial: Option<&str>) -> Option<String> {
        #[derive(PartialEq, Clone, Copy)]
        enum Mode {
            LineStart,
            SawAsterisk,
            Saving,
            Backticks,
        }
        let mut comments: Vec<String> = Vec::new();
        let mut parts = String::new();
        let mut has_parts = false;
        let mut mode = Mode::LineStart;
        let mut margin: Option<i64> = None;
        let push = |comments: &mut Vec<String>, margin: &mut Option<i64>, indent: &mut i64, text: &str| {
            if margin.is_none_or(|value| value == 0) {
                *margin = Some(*indent);
            }
            comments.push(text.to_string());
            *indent += js::utf16_len(text) as i64;
        };
        if let Some(initial) = initial {
            if !initial.is_empty() {
                push(&mut comments, &mut margin, &mut indent, initial);
            }
            mode = Mode::SawAsterisk;
        }
        loop {
            match self.token() {
                Token::NewLine => {
                    mode = Mode::LineStart;
                    comments.push(self.token_text().to_string());
                    indent = 0;
                }
                Token::At => {
                    let position = self.state.pos - 1;
                    self.state.pos = position;
                    self.state.token_start = position;
                    self.state.full_start = position;
                    break;
                }
                Token::Eof => break,
                Token::Whitespace => {
                    let whitespace = self.token_text();
                    let length = js::utf16_len(whitespace) as i64;
                    if let Some(margin) = margin
                        && indent + length > margin
                    {
                        comments.push(slice_units(whitespace, margin - indent));
                        mode = Mode::Saving;
                    }
                    indent += length;
                }
                Token::OpenBrace => {
                    mode = Mode::Saving;
                    if let Some(link) = self.parse_link() {
                        parts.push_str(&comments.concat());
                        parts.push_str(&link);
                        has_parts = true;
                        comments.clear();
                    } else {
                        let text = self.token_text();
                        push(&mut comments, &mut margin, &mut indent, text);
                    }
                }
                Token::Backtick => {
                    mode = if mode == Mode::Backticks { Mode::Saving } else { Mode::Backticks };
                    push(&mut comments, &mut margin, &mut indent, "`");
                }
                Token::Asterisk if mode == Mode::LineStart => {
                    mode = Mode::SawAsterisk;
                    indent += 1;
                }
                _ => {
                    if mode != Mode::Backticks {
                        mode = Mode::Saving;
                    }
                    let text = self.token_text();
                    push(&mut comments, &mut margin, &mut indent, text);
                }
            }
            match mode {
                Mode::Saving => self.next_text(false),
                Mode::Backticks => self.next_text(true),
                _ => self.next_doc(),
            };
        }
        remove_leading_newlines(&mut comments);
        let joined = comments.concat();
        let trimmed = trim_end(&joined);
        if has_parts {
            parts.push_str(trimmed);
            return Some(parts);
        }
        if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
    }

    /// `parseJSDocLink`, rendered the way `getTextOfJSDocComment` prints it.
    fn parse_link(&mut self) -> Option<String> {
        let kind = self.attempt(|parser| {
            parser.skip_whitespace_or_asterisk();
            if parser.token() == Token::OpenBrace && parser.next_doc() == Token::At && parser.next_doc() == Token::Identifier {
                let kind = parser.token_text();
                if is_link_kind(kind) {
                    return Some(kind);
                }
            }
            None
        })?;
        self.next_doc();
        self.skip_whitespace();
        let mut name: Option<String> = None;
        if self.token() == Token::Identifier {
            let mut entity = self.token_text().to_string();
            self.next();
            while self.optional(Token::Dot) {
                entity.push('.');
                if self.token() == Token::Identifier {
                    entity.push_str(self.token_text());
                    self.next();
                }
            }
            while self.token() == Token::PrivateIdentifier {
                self.state.pos = self.state.token_start + 1;
                self.next_doc();
                if self.token() == Token::Identifier {
                    entity.push_str(self.token_text());
                    self.next();
                }
            }
            name = Some(entity);
        }
        let mut text = String::new();
        while !matches!(self.token(), Token::CloseBrace | Token::NewLine | Token::Eof) {
            text.push_str(self.token_text());
            self.next_doc();
        }
        let space = if name.is_some() && (text.is_empty() || text.starts_with("://")) { "" } else { " " };
        Some(format!("{{@{kind} {}{space}{text}}}", name.unwrap_or_default()))
    }

    fn try_type_expression(&mut self) -> Option<TypeShape> {
        self.skip_whitespace_or_asterisk();
        if self.token() == Token::OpenBrace { Some(self.type_expression(false)) } else { None }
    }

    fn type_expression(&mut self, may_omit_braces: bool) -> TypeShape {
        let has_brace = self.optional(Token::OpenBrace);
        self.skip_asterisks = true;
        if self.token() == Token::DotDotDot {
            self.next();
        }
        let shape = self.parse_type();
        self.skip_asterisks = false;
        if self.token() == Token::Equals {
            self.next();
        }
        if !may_omit_braces || has_brace {
            self.optional_doc(Token::CloseBrace);
        }
        shape
    }

    /// Consume one type; stops at the first token TypeScript would not accept.
    fn parse_type(&mut self) -> TypeShape {
        if self.token() == Token::Less {
            self.balanced(Token::Less, Token::Greater);
        }
        if self.token() == Token::Identifier && self.token_text() == "asserts" {
            let continues = self.look_ahead(|parser| parser.next() == Token::Identifier && !parser.state.line_break);
            if continues {
                self.next();
            }
        }
        let mut shape = self.parse_union();
        if self.token() == Token::Identifier && !self.state.line_break {
            match self.token_text() {
                "is" => {
                    self.next();
                    self.parse_type();
                    shape = TypeShape::Other;
                }
                "extends" => {
                    self.next();
                    self.parse_union();
                    if self.optional(Token::Question) {
                        self.parse_type();
                        if self.optional(Token::Colon) {
                            self.parse_type();
                        }
                    }
                    shape = TypeShape::Other;
                }
                _ => {}
            }
        }
        shape
    }

    fn parse_union(&mut self) -> TypeShape {
        if matches!(self.token(), Token::Bar | Token::Ampersand) {
            self.next();
        }
        let mut shape = self.parse_postfix();
        while matches!(self.token(), Token::Bar | Token::Ampersand) {
            self.next();
            self.parse_postfix();
            shape = TypeShape::Other;
        }
        shape
    }

    fn parse_postfix(&mut self) -> TypeShape {
        let mut shape = self.parse_primary();
        loop {
            if self.state.line_break {
                return shape;
            }
            match self.token() {
                Token::OpenBracket => {
                    let is_array = self.look_ahead(|parser| parser.next() == Token::CloseBracket);
                    self.balanced(Token::OpenBracket, Token::CloseBracket);
                    if !is_array {
                        shape = TypeShape::Other;
                    }
                }
                Token::Exclamation => {
                    self.next();
                    shape = TypeShape::Other;
                }
                Token::Question => {
                    let starts_type = self.look_ahead(|parser| {
                        !matches!(
                            parser.next(),
                            Token::CloseBrace | Token::Eof | Token::Comma | Token::CloseParen | Token::Greater | Token::Equals | Token::Bar | Token::CloseBracket
                        )
                    });
                    if starts_type {
                        return shape;
                    }
                    self.next();
                    shape = TypeShape::Other;
                }
                _ => return shape,
            }
        }
    }

    fn parse_primary(&mut self) -> TypeShape {
        match self.token() {
            Token::Identifier => {
                let word = self.token_text();
                match word {
                    "keyof" | "unique" | "readonly" | "infer" | "abstract" => {
                        let operand = self.look_ahead(|parser| {
                            matches!(parser.next(), Token::Identifier | Token::OpenParen | Token::OpenBrace | Token::OpenBracket | Token::Literal)
                        });
                        self.next();
                        if operand {
                            self.parse_postfix();
                        }
                        return TypeShape::Other;
                    }
                    "new" | "function" => {
                        self.next();
                        if self.token() == Token::Less {
                            self.balanced(Token::Less, Token::Greater);
                        }
                        if self.token() == Token::OpenParen {
                            self.balanced(Token::OpenParen, Token::CloseParen);
                            if self.optional(Token::Arrow) || self.optional(Token::Colon) {
                                self.parse_type();
                            }
                        }
                        return TypeShape::Other;
                    }
                    "typeof" | "import" => {
                        self.next();
                        if self.token() == Token::Identifier {
                            self.next();
                        }
                        if self.token() == Token::OpenParen {
                            self.balanced(Token::OpenParen, Token::CloseParen);
                        }
                        self.qualified_rest();
                        return TypeShape::Other;
                    }
                    _ => {}
                }
                self.next();
                let plain = self.token() != Token::Dot && self.token() != Token::Less;
                self.qualified_rest();
                if plain && (word == "object" || word == "Object") { TypeShape::ObjectLike } else { TypeShape::Other }
            }
            Token::OpenBrace => {
                self.balanced(Token::OpenBrace, Token::CloseBrace);
                TypeShape::Other
            }
            Token::OpenBracket => {
                self.balanced(Token::OpenBracket, Token::CloseBracket);
                TypeShape::Other
            }
            Token::OpenParen => {
                self.balanced(Token::OpenParen, Token::CloseParen);
                if self.optional(Token::Arrow) {
                    self.parse_type();
                }
                TypeShape::Other
            }
            Token::Minus => {
                self.next();
                if self.token() == Token::Literal {
                    self.next();
                }
                TypeShape::Other
            }
            Token::Question | Token::Exclamation => {
                self.next();
                if !matches!(self.token(), Token::CloseBrace | Token::Eof | Token::Comma | Token::CloseParen | Token::Greater | Token::Equals | Token::Bar) {
                    self.parse_postfix();
                }
                TypeShape::Other
            }
            Token::Literal | Token::Asterisk => {
                self.next();
                TypeShape::Other
            }
            _ => TypeShape::Other,
        }
    }

    fn qualified_rest(&mut self) {
        while self.token() == Token::Dot {
            self.next();
            if self.token() == Token::Less {
                break;
            }
            if self.token() == Token::Identifier {
                self.next();
            }
        }
        if self.token() == Token::Less && !self.state.line_break {
            self.balanced(Token::Less, Token::Greater);
        }
    }

    /// Skip a bracketed group and the token after it becomes current.
    fn balanced(&mut self, open: Token, close: Token) {
        let mut depth = 0usize;
        loop {
            let token = self.token();
            if token == Token::Eof {
                return;
            }
            if token == open {
                depth += 1;
            } else if token == close {
                depth -= 1;
                if depth == 0 {
                    self.next();
                    return;
                }
            }
            self.next();
        }
    }

    fn parse_parameter(&mut self, start: usize, margin: i64) -> (Entity, Option<String>) {
        let mut shape = self.try_type_expression();
        let name_first = shape.is_none();
        self.skip_whitespace_or_asterisk();
        let entity = self.bracket_name();
        let indent = self.skip_whitespace_or_asterisk();
        if name_first {
            let starts_link = self.look_ahead(|parser| {
                parser.skip_whitespace_or_asterisk();
                parser.token() == Token::OpenBrace
                    && parser.next_doc() == Token::At
                    && parser.next_doc() == Token::Identifier
                    && is_link_kind(parser.token_text())
            });
            if !starts_link {
                shape = self.try_type_expression();
            }
        }
        let comment = self.trailing(start, margin, &indent);
        if shape == Some(TypeShape::ObjectLike) {
            while self.attempt(|parser| parser.child_tag(ChildTarget::Parameter, margin, Some(&entity.parts))).is_some() {}
        }
        (entity, comment)
    }

    fn bracket_name(&mut self) -> Entity {
        let bracketed = self.optional_doc(Token::OpenBracket);
        if bracketed {
            self.skip_whitespace();
        }
        let quoted = self.optional_doc(Token::Backtick);
        let entity = self.entity_name();
        if quoted {
            self.optional_doc(Token::Backtick);
        }
        if bracketed {
            self.skip_whitespace();
            if self.optional(Token::Equals) {
                self.skip_expression();
            }
            self.optional(Token::CloseBracket);
        }
        entity
    }

    /// Skip a default value up to the bracket that closes the parameter name.
    fn skip_expression(&mut self) {
        let mut depth = 0usize;
        loop {
            match self.token() {
                Token::Eof => return,
                Token::OpenBracket | Token::OpenBrace | Token::OpenParen => depth += 1,
                Token::CloseBracket | Token::CloseBrace | Token::CloseParen => {
                    if depth == 0 {
                        return;
                    }
                    depth -= 1;
                }
                _ => {}
            }
            self.next();
        }
    }

    fn entity_name(&mut self) -> Entity {
        let start = self.state.token_start;
        let mut parts = Vec::new();
        let mut end = start;
        if self.token() == Token::Identifier {
            end = self.state.pos;
        }
        parts.push(self.doc_identifier());
        if self.optional(Token::OpenBracket) {
            self.optional(Token::CloseBracket);
        }
        while self.optional(Token::Dot) {
            if self.token() == Token::Identifier {
                end = self.state.pos;
            }
            parts.push(self.doc_identifier());
            if self.optional(Token::OpenBracket) {
                self.optional(Token::CloseBracket);
            }
        }
        Entity { text: self.text[start..end].to_string(), parts }
    }

    fn child_tag(&mut self, target: ChildTarget, margin: i64, parent: Option<&[String]>) -> Option<()> {
        let mut can_parse = true;
        let mut seen_asterisk = false;
        loop {
            match self.next_doc() {
                Token::At => {
                    if can_parse {
                        return self.parse_child(target, margin, parent);
                    }
                    seen_asterisk = false;
                }
                Token::NewLine => {
                    can_parse = true;
                    seen_asterisk = false;
                }
                Token::Asterisk => {
                    if seen_asterisk {
                        can_parse = false;
                    }
                    seen_asterisk = true;
                }
                Token::Identifier => can_parse = false,
                Token::Eof => return None,
                _ => {}
            }
        }
    }

    fn parse_child(&mut self, target: ChildTarget, margin: i64, parent: Option<&[String]>) -> Option<()> {
        let start = self.state.full_start;
        self.next_doc();
        let name = self.doc_identifier();
        self.skip_whitespace_or_asterisk();
        match (name.as_str(), target) {
            ("type", ChildTarget::Property) => {
                self.type_expression(true);
                // Without margins TypeScript leaves the comment to the scan loop.
                Some(())
            }
            ("prop" | "property", ChildTarget::Property) | ("arg" | "argument" | "param", ChildTarget::Parameter | ChildTarget::Callback) => {
                let (entity, _) = self.parse_parameter(start, margin);
                if let Some(parent) = parent {
                    let (_, qualifier) = entity.parts.split_last()?;
                    if qualifier != parent {
                        return None;
                    }
                }
                Some(())
            }
            _ => None,
        }
    }

    fn parse_typedef(&mut self, start: usize, margin: i64, indent: &str) -> Option<String> {
        let shape = self.try_type_expression();
        self.skip_whitespace_or_asterisk();
        self.namespace_name();
        self.skip_whitespace();
        let mut comment = self.tag_comments(margin, None);
        if shape.is_none_or(|shape| shape == TypeShape::ObjectLike) {
            while self.attempt(|parser| parser.child_tag(ChildTarget::Property, margin, None)).is_some() {}
        }
        if comment.is_none() {
            comment = self.trailing(start, margin, indent);
        }
        comment
    }

    fn parse_signature(&mut self, start: usize, margin: i64, indent: &str) -> Option<String> {
        let mut comment = self.tag_comments(margin, None);
        while self.attempt(|parser| parser.child_tag(ChildTarget::Callback, margin, None)).is_some() {}
        self.attempt(|parser| {
            if !parser.optional_doc(Token::At) {
                return None;
            }
            let saved = parser.state;
            parser.state = saved;
            let tag = parser.parse_tag(margin)?;
            (tag.name == "return" || tag.name == "returns").then_some(())
        });
        if comment.is_none() {
            comment = self.trailing(start, margin, indent);
        }
        comment
    }

    fn namespace_name(&mut self) {
        while self.token() == Token::Identifier {
            self.doc_identifier();
            if !self.optional(Token::Dot) {
                break;
            }
        }
    }

    fn name_reference(&mut self) {
        let has_brace = self.optional(Token::OpenBrace);
        if self.token() == Token::Identifier && !RESERVED.contains(&self.token_text()) {
            self.next();
        }
        while self.optional(Token::Dot) {
            if self.token() == Token::Less {
                break;
            }
            if self.token() == Token::Identifier {
                self.next();
            }
        }
        while self.token() == Token::PrivateIdentifier {
            self.state.pos = self.state.token_start + 1;
            self.next_doc();
            if self.token() == Token::Identifier {
                self.next();
            }
        }
        if has_brace {
            self.optional_doc(Token::CloseBrace);
        }
    }

    fn parse_heritage(&mut self) {
        let has_brace = self.optional(Token::OpenBrace);
        self.doc_identifier();
        while self.optional(Token::Dot) {
            self.doc_identifier();
        }
        if self.token() == Token::Less {
            self.skip_asterisks = true;
            self.balanced(Token::Less, Token::Greater);
            self.skip_asterisks = false;
        }
        if has_brace {
            self.skip_whitespace();
            self.optional(Token::CloseBrace);
        }
    }

    fn template_parameters(&mut self) {
        loop {
            self.skip_whitespace();
            let bracketed = self.optional_doc(Token::OpenBracket);
            if bracketed {
                self.skip_whitespace();
            }
            if self.token() == Token::Identifier && self.token_text() == "const" {
                self.next();
            }
            self.doc_identifier();
            if bracketed {
                self.skip_whitespace();
                if self.optional(Token::Equals) {
                    self.parse_type();
                }
                self.optional(Token::CloseBracket);
            }
            self.skip_whitespace_or_asterisk();
            if !self.optional_doc(Token::Comma) {
                return;
            }
        }
    }

    fn parse_author(&mut self, start: usize, margin: i64, indent: &str) -> Option<String> {
        let mut text = String::new();
        let mut in_email = false;
        while !matches!(self.token(), Token::Eof | Token::NewLine) {
            match self.token() {
                Token::Less => in_email = true,
                Token::At if !in_email => break,
                Token::Greater if in_email => {
                    text.push_str(self.token_text());
                    let end = self.state.pos;
                    self.state.full_start = end;
                    self.state.token_start = end;
                    // The scanner is reset, but the parser still sees `>`; its text is now empty.
                    break;
                }
                _ => {}
            }
            text.push_str(self.token_text());
            self.next_doc();
        }
        let end = self.state.full_start;
        if let Some(rest) = self.trailing_from(start, end, margin, indent) {
            text.push_str(&rest);
        }
        Some(text)
    }
}

/// An entity name such as `options.name`.
struct Entity {
    text: String,
    parts: Vec<String>,
}

#[derive(Clone, Copy)]
enum ChildTarget {
    Property,
    Parameter,
    Callback,
}

fn is_link_kind(kind: &str) -> bool {
    matches!(kind, "link" | "linkcode" | "linkplain")
}

/// JavaScript `text.slice(start)` for a text that is usually plain spaces.
fn slice_units(text: &str, start: i64) -> String {
    let length = js::utf16_len(text) as i64;
    let from = if start < 0 { (length + start).max(0) } else { start.min(length) };
    let mut units = 0;
    for (index, ch) in text.char_indices() {
        if units >= from {
            return text[index..].to_string();
        }
        units += ch.len_utf16() as i64;
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tags(text: &str) -> Vec<(String, String, Option<String>)> {
        parse(text, 0, text.len()).tags.into_iter().map(|tag| (tag.name, tag.comment, tag.subject)).collect()
    }

    fn tag(name: &str, comment: &str, subject: Option<&str>) -> (String, String, Option<String>) {
        (name.into(), comment.into(), subject.map(Into::into))
    }

    #[test]
    fn reads_description_and_tags() {
        let text = "/**\n * Adds.\n *\n * More.\n * @param {number} a - first\n * @param b second\n * @returns {Promise<Map<string, number>>} the sum\n */";
        assert_eq!(parse(text, 0, text.len()).description, "\nAdds.\n\nMore.");
        assert_eq!(tags(text), vec![tag("param", "- first", Some("a")), tag("param", "second", Some("b")), tag("returns", "the sum", None)]);
    }

    #[test]
    fn keeps_a_type_that_does_not_parse() {
        assert_eq!(tags("/** @returns { ok: boolean } x */"), vec![tag("returns", ": boolean } x", None)]);
        assert_eq!(tags("/** @returns {{ ok: boolean }} x */"), vec![tag("returns", "x", None)]);
    }

    #[test]
    fn renders_links_and_see_references() {
        assert_eq!(tags("/** @see Foo for details */"), vec![tag("see", "for details", None)]);
        assert_eq!(tags("/** @see https://a.b/c */"), vec![tag("see", "://a.b/c", None)]);
        assert_eq!(tags("/** @see {@link Foo the text} end */"), vec![tag("see", "{@link Foo the text} end", None)]);
        assert_eq!(tags("/** @deprecated use {@link https://a.b} */"), vec![tag("deprecated", "use {@link https://a.b}", None)]);
    }

    #[test]
    fn folds_nested_parameters_into_an_object() {
        let text = "/**\n * @param {Object} opts options\n * @param {string} opts.a first\n * @param {string} other last\n */";
        assert_eq!(tags(text), vec![tag("param", "options", Some("opts")), tag("param", "last", Some("other"))]);
        assert_eq!(tags("/** @param [size=10] the size */"), vec![tag("param", "the size", Some("size"))]);
    }
}
