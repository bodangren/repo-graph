//! Port of TypeScript's `scanner.ts`: tokens with their full start, value, and re-scanning.
//!
//! Positions are byte offsets. An error keeps its parts, and its message is only made for a file that shows it.

use std::borrow::Cow;

use super::kind::{Kind, keyword, token_text};
use super::unicode::{is_identifier_part, is_identifier_start};
use crate::js::{number_to_string, to_number};
use crate::text::{conflict_marker_end, is_line_break, is_single_line_space, shebang_end};

/// A line break stands before the token.
const PRECEDING_LINE_BREAK: u16 = 1;
/// The token ends with the file or line instead of its own end.
const UNTERMINATED: u16 = 1 << 2;
/// The token contains a `\u{...}` escape.
const EXTENDED_UNICODE_ESCAPE: u16 = 1 << 3;
/// The number has an exponent.
const SCIENTIFIC: u16 = 1 << 4;
/// The number contains `_`.
const CONTAINS_SEPARATOR: u16 = 1 << 9;
/// The token contains a `\uXXXX` escape.
const UNICODE_ESCAPE: u16 = 1 << 10;
/// The token contains an escape that is an error outside tagged templates.
const INVALID_ESCAPE: u16 = 1 << 11;
/// The number starts with `0` and has a digit 8 or 9.
const LEADING_ZERO: u16 = 1 << 13;
/// The `*` that starts a line of a JSDoc comment was skipped before the token.
const LEADING_ASTERISK: u16 = 1 << 15;
/// The value has lone surrogates, written as `\u{FFFD}` and four hex digits like oxc does.
const LONE_SURROGATES: u16 = 1 << 5;

const HEX_DIGIT_EXPECTED: &str = "Hexadecimal digit expected.";
const MISPLACED_SEPARATOR: &str = "Numeric separators are not allowed here.";

/// The part of a message that comes from the source text.
#[derive(Clone, Debug)]
pub enum Argument {
    /// The message is complete.
    None,
    /// Text of a token.
    Token(Kind),
    /// A range of the source text.
    Source(usize, usize),
    /// Any other text.
    Text(String),
}

/// A syntax error (`parseDiagnostics`).
#[derive(Clone, Debug)]
pub struct SyntaxError {
    /// Offset that the error is reported at.
    pub start: usize,
    text: &'static str,
    argument: Argument,
}

impl SyntaxError {
    /// The message with its argument.
    pub fn message(&self, source: &str) -> String {
        let argument = match &self.argument {
            Argument::None => return self.text.to_string(),
            Argument::Token(kind) => token_text(*kind),
            Argument::Source(start, end) => &source[*start..*end],
            Argument::Text(text) => text,
        };
        self.text.replacen("{0}", argument, 1)
    }
}

/// Everything a speculative scan has to restore.
#[derive(Clone)]
pub struct State<'s> {
    pos: usize,
    full_start: usize,
    start: usize,
    token: Kind,
    value: Cow<'s, str>,
    flags: u16,
}

/// The scanner of one source text.
pub struct Scanner<'s> {
    /// The source text.
    pub text: &'s str,
    /// Every error found so far, with one entry for repeated errors at one place.
    pub errors: Vec<SyntaxError>,
    /// Depth of `setSkipJsDocLeadingAsterisks`.
    pub skip_asterisks: u32,
    jsx: bool,
    state: State<'s>,
}

/// A string value that is put together from pieces and may contain lone surrogates.
#[derive(Default)]
struct Value {
    text: String,
    high: Option<u16>,
    lone: bool,
}

impl Value {
    fn push_str(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.flush();
        if self.lone && text.contains('\u{fffd}') {
            self.text.push_str(&text.replace('\u{fffd}', "\u{fffd}fffd"));
        } else {
            self.text.push_str(text);
        }
    }

    fn push_unit(&mut self, unit: u16) {
        if let Some(high) = self.high.take() {
            if (0xdc00..0xe000).contains(&unit) {
                let code = 0x10000 + ((u32::from(high) - 0xd800) << 10) + (u32::from(unit) - 0xdc00);
                self.text.extend(char::from_u32(code));
                return;
            }
            self.push_lone(high);
        }
        match char::from_u32(u32::from(unit)) {
            Some(ch) => self.push_str(ch.encode_utf8(&mut [0; 4])),
            None if unit < 0xdc00 => self.high = Some(unit),
            None => self.push_lone(unit),
        }
    }

    fn push_lone(&mut self, unit: u16) {
        if !self.lone {
            self.lone = true;
            self.text = self.text.replace('\u{fffd}', "\u{fffd}fffd");
        }
        self.text.push_str(&format!("\u{fffd}{unit:04x}"));
    }

    fn flush(&mut self) {
        if let Some(high) = self.high.take() {
            self.push_lone(high);
        }
    }
}

impl<'s> Scanner<'s> {
    /// Create a scanner at the start of a text.
    pub fn new(text: &'s str, jsx: bool) -> Self {
        let state = State { pos: 0, full_start: 0, start: 0, token: Kind::Unknown, value: Cow::Borrowed(""), flags: 0 };
        Self { text, errors: Vec::new(), skip_asterisks: 0, jsx, state }
    }

    /// Position before the trivia of the current token.
    pub fn full_start(&self) -> usize {
        self.state.full_start
    }

    /// Start of the current token.
    pub fn start(&self) -> usize {
        self.state.start
    }

    /// Value of the current token, or of the last one that had a value.
    pub fn value(&self) -> Cow<'s, str> {
        self.state.value.clone()
    }

    /// True if the value contains lone surrogates.
    pub fn has_lone_surrogates(&self) -> bool {
        self.state.flags & LONE_SURROGATES != 0
    }

    /// True if a line break stands before the token.
    pub fn after_line_break(&self) -> bool {
        self.state.flags & PRECEDING_LINE_BREAK != 0
    }

    /// True if the token contains a unicode escape.
    pub fn has_unicode_escape(&self) -> bool {
        self.state.flags & (UNICODE_ESCAPE | EXTENDED_UNICODE_ESCAPE) != 0
    }

    /// True if the token contains an escape that has to be reported outside tagged templates.
    pub fn has_invalid_escape(&self) -> bool {
        self.state.flags & INVALID_ESCAPE != 0
    }

    /// True if the leading `*` of a JSDoc line was skipped before the token.
    pub fn after_leading_asterisk(&self) -> bool {
        self.state.flags & LEADING_ASTERISK != 0
    }

    /// True if the string or template has no end.
    pub fn is_unterminated(&self) -> bool {
        self.state.flags & UNTERMINATED != 0
    }

    /// Copy the state for a speculative scan.
    pub fn save(&self) -> State<'s> {
        self.state.clone()
    }

    /// Go back to a saved state.
    pub fn restore(&mut self, state: State<'s>) {
        self.state = state;
    }

    /// Continue at a position (`resetTokenState`).
    pub fn reset(&mut self, pos: usize) {
        self.state = State { pos, full_start: pos, start: pos, token: Kind::Unknown, value: Cow::Borrowed(""), flags: 0 };
    }

    /// Record an error unless the last one starts at the same place (`parseErrorAtPosition`).
    pub fn error(&mut self, start: usize, text: &'static str) {
        self.error_with(start, text, Argument::None);
    }

    /// The same for a text with a `{0}`.
    pub fn error_with(&mut self, start: usize, text: &'static str, argument: Argument) {
        if self.errors.last().is_none_or(|last| last.start != start) {
            self.errors.push(SyntaxError { start, text, argument });
        }
    }

    fn byte(&self, pos: usize) -> u8 {
        self.text.as_bytes().get(pos).copied().unwrap_or(0)
    }

    fn char(&self, pos: usize) -> Option<char> {
        self.text.get(pos..)?.chars().next()
    }

    fn at_end(&self) -> bool {
        self.state.pos >= self.text.len()
    }

    fn take(&mut self, len: usize, token: Kind) -> Kind {
        self.state.pos += len;
        self.state.token = token;
        token
    }

    fn set_value(&mut self, mut value: Value) {
        value.flush();
        if value.lone {
            self.state.flags |= LONE_SURROGATES;
        }
        self.state.value = Cow::Owned(value.text);
    }

    /// Scan the next token.
    pub fn scan(&mut self) -> Kind {
        self.state.full_start = self.state.pos;
        self.state.flags = 0;
        loop {
            let pos = self.state.pos;
            self.state.start = pos;
            let Some(ch) = self.char(pos) else { return self.take(0, Kind::EndOfFileToken) };
            if pos == 0 && ch == '#' {
                let end = shebang_end(self.text);
                if end > 0 {
                    self.state.pos = end;
                    continue;
                }
            }
            let (next, third) = (self.byte(pos + 1), self.byte(pos + 2));
            return match ch {
                '\n' | '\r' => {
                    self.state.flags |= PRECEDING_LINE_BREAK;
                    self.state.pos += 1;
                    continue;
                }
                '!' if next == b'=' && third == b'=' => self.take(3, Kind::ExclamationEqualsEqualsToken),
                '!' if next == b'=' => self.take(2, Kind::ExclamationEqualsToken),
                '!' => self.take(1, Kind::ExclamationToken),
                '"' | '\'' => {
                    self.scan_string(false);
                    self.take(0, Kind::StringLiteral)
                }
                '`' => self.scan_template(false),
                '%' if next == b'=' => self.take(2, Kind::PercentEqualsToken),
                '%' => self.take(1, Kind::PercentToken),
                '&' if next == b'&' && third == b'=' => self.take(3, Kind::AmpersandAmpersandEqualsToken),
                '&' if next == b'&' => self.take(2, Kind::AmpersandAmpersandToken),
                '&' if next == b'=' => self.take(2, Kind::AmpersandEqualsToken),
                '&' => self.take(1, Kind::AmpersandToken),
                '(' => self.take(1, Kind::OpenParenToken),
                ')' => self.take(1, Kind::CloseParenToken),
                '*' if next == b'=' => self.take(2, Kind::AsteriskEqualsToken),
                '*' if next == b'*' && third == b'=' => self.take(3, Kind::AsteriskAsteriskEqualsToken),
                '*' if next == b'*' => self.take(2, Kind::AsteriskAsteriskToken),
                '*' => {
                    if self.skip_asterisks > 0 && !self.after_leading_asterisk() && self.after_line_break() {
                        self.state.pos += 1;
                        self.state.flags |= LEADING_ASTERISK;
                        continue;
                    }
                    self.take(1, Kind::AsteriskToken)
                }
                '+' if next == b'+' => self.take(2, Kind::PlusPlusToken),
                '+' if next == b'=' => self.take(2, Kind::PlusEqualsToken),
                '+' => self.take(1, Kind::PlusToken),
                ',' => self.take(1, Kind::CommaToken),
                '-' if next == b'-' => self.take(2, Kind::MinusMinusToken),
                '-' if next == b'=' => self.take(2, Kind::MinusEqualsToken),
                '-' => self.take(1, Kind::MinusToken),
                '.' if next.is_ascii_digit() => {
                    self.scan_number();
                    self.take(0, Kind::NumericLiteral)
                }
                '.' if next == b'.' && third == b'.' => self.take(3, Kind::DotDotDotToken),
                '.' => self.take(1, Kind::DotToken),
                '/' if next == b'/' => {
                    self.state.pos = pos + self.text[pos..].find(is_line_break).unwrap_or(self.text.len() - pos);
                    continue;
                }
                '/' if next == b'*' => {
                    let body = pos + 2;
                    let end = self.text[body..].find("*/").map(|len| body + len);
                    if self.text[body..end.unwrap_or(self.text.len())].contains(is_line_break) {
                        self.state.flags |= PRECEDING_LINE_BREAK;
                    }
                    self.state.pos = end.map_or(self.text.len(), |end| end + 2);
                    if end.is_none() {
                        self.error(self.text.len(), "'*/' expected.");
                    }
                    continue;
                }
                '/' if next == b'=' => self.take(2, Kind::SlashEqualsToken),
                '/' => self.take(1, Kind::SlashToken),
                '0' if pos + 2 < self.text.len() && matches!(next, b'x' | b'X' | b'b' | b'B' | b'o' | b'O') => self.scan_radix_number(next),
                '0'..='9' => {
                    let kind = self.scan_number();
                    self.take(0, kind)
                }
                ':' => self.take(1, Kind::ColonToken),
                ';' => self.take(1, Kind::SemicolonToken),
                '<' | '=' | '>' | '|' if conflict_marker_end(self.text, pos).is_some() => {
                    self.error(pos, "Merge conflict marker encountered.");
                    self.state.pos = conflict_marker_end(self.text, pos).unwrap_or(self.text.len());
                    continue;
                }
                '<' if next == b'<' && third == b'=' => self.take(3, Kind::LessThanLessThanEqualsToken),
                '<' if next == b'<' => self.take(2, Kind::LessThanLessThanToken),
                '<' if next == b'=' => self.take(2, Kind::LessThanEqualsToken),
                '<' if self.jsx && next == b'/' && third != b'*' => self.take(2, Kind::LessThanSlashToken),
                '<' => self.take(1, Kind::LessThanToken),
                '=' if next == b'=' && third == b'=' => self.take(3, Kind::EqualsEqualsEqualsToken),
                '=' if next == b'=' => self.take(2, Kind::EqualsEqualsToken),
                '=' if next == b'>' => self.take(2, Kind::EqualsGreaterThanToken),
                '=' => self.take(1, Kind::EqualsToken),
                '>' => self.take(1, Kind::GreaterThanToken),
                '?' if next == b'.' && !third.is_ascii_digit() => self.take(2, Kind::QuestionDotToken),
                '?' if next == b'?' && third == b'=' => self.take(3, Kind::QuestionQuestionEqualsToken),
                '?' if next == b'?' => self.take(2, Kind::QuestionQuestionToken),
                '?' => self.take(1, Kind::QuestionToken),
                '[' => self.take(1, Kind::OpenBracketToken),
                ']' => self.take(1, Kind::CloseBracketToken),
                '^' if next == b'=' => self.take(2, Kind::CaretEqualsToken),
                '^' => self.take(1, Kind::CaretToken),
                '{' => self.take(1, Kind::OpenBraceToken),
                '|' if next == b'|' && third == b'=' => self.take(3, Kind::BarBarEqualsToken),
                '|' if next == b'|' => self.take(2, Kind::BarBarToken),
                '|' if next == b'=' => self.take(2, Kind::BarEqualsToken),
                '|' => self.take(1, Kind::BarToken),
                '}' => self.take(1, Kind::CloseBraceToken),
                '~' => self.take(1, Kind::TildeToken),
                '@' => self.take(1, Kind::AtToken),
                '\\' => {
                    if self.scan_escaped_identifier("") {
                        return self.identifier_token();
                    }
                    self.error(pos, "Invalid character.");
                    self.take(1, Kind::Unknown)
                }
                '#' => self.scan_private_identifier(pos, next),
                '\u{fffd}' => {
                    self.error(0, "File appears to be binary.");
                    self.take(self.text.len() - pos, Kind::NonTextFileMarkerTrivia)
                }
                _ if is_identifier_start(ch) => self.scan_identifier(),
                _ if is_single_line_space(ch) => {
                    self.state.pos += ch.len_utf8();
                    continue;
                }
                _ if is_line_break(ch) => {
                    self.state.flags |= PRECEDING_LINE_BREAK;
                    self.state.pos += ch.len_utf8();
                    continue;
                }
                _ => {
                    self.error(pos, "Invalid character.");
                    self.take(ch.len_utf8(), Kind::Unknown)
                }
            };
        }
    }

    fn scan_private_identifier(&mut self, pos: usize, next: u8) -> Kind {
        if pos != 0 && next == b'!' {
            self.error(pos, "'#!' can only be used at the start of a file.");
            return self.take(1, Kind::Unknown);
        }
        if next == b'\\' {
            self.state.pos += 1;
            if self.scan_escaped_identifier("#") {
                return self.take(0, Kind::PrivateIdentifier);
            }
            self.state.pos -= 1;
        }
        if self.char(pos + 1).is_some_and(is_identifier_start) {
            self.state.pos += 1;
            self.scan_identifier();
        } else {
            self.state.value = Cow::Borrowed("#");
            self.error(pos, "Invalid character.");
            self.state.pos += 1;
        }
        self.take(0, Kind::PrivateIdentifier)
    }

    /// Scan an identifier that starts with a unicode escape at the current position. The value starts with `prefix`.
    fn scan_escaped_identifier(&mut self, prefix: &str) -> bool {
        let mut value = Value::default();
        value.push_str(prefix);
        if self.peek_extended_escape().is_some_and(is_identifier_start) {
            self.scan_extended_escape(true, &mut value);
        } else if let Some(ch) = self.peek_escape().filter(|ch| is_identifier_start(*ch)) {
            self.state.pos += 6;
            self.state.flags |= UNICODE_ESCAPE;
            value.push_str(ch.encode_utf8(&mut [0; 4]));
        } else {
            return false;
        }
        value.push_str(&self.scan_identifier_parts());
        self.set_value(value);
        true
    }

    /// Scan an identifier whose first character is known to be valid. The value starts at the token start.
    fn scan_identifier(&mut self) -> Kind {
        let rest = &self.text[self.state.pos..];
        self.state.pos += rest.find(|ch| !is_identifier_part(ch)).unwrap_or(rest.len());
        let text = &self.text[self.state.start..self.state.pos];
        self.state.value = Cow::Borrowed(text);
        if self.byte(self.state.pos) == b'\\' {
            let rest = self.scan_identifier_parts();
            self.state.value = Cow::Owned(format!("{text}{rest}"));
        }
        self.identifier_token()
    }

    fn identifier_token(&mut self) -> Kind {
        self.state.token = keyword(&self.state.value).unwrap_or(Kind::Identifier);
        self.state.token
    }

    /// `scanIdentifierParts`, which loses the text before a `\u{...}` escape if it did not start at that escape.
    fn scan_identifier_parts(&mut self) -> String {
        let mut value = Value::default();
        let mut start = self.state.pos;
        while let Some(ch) = self.char(self.state.pos) {
            if is_identifier_part(ch) {
                self.state.pos += ch.len_utf8();
            } else if ch == '\\' {
                if self.peek_extended_escape().is_some_and(is_identifier_part) {
                    self.scan_extended_escape(true, &mut value);
                } else if let Some(ch) = self.peek_escape().filter(|ch| is_identifier_part(*ch)) {
                    self.state.flags |= UNICODE_ESCAPE;
                    value.push_str(&self.text[start..self.state.pos]);
                    value.push_str(ch.encode_utf8(&mut [0; 4]));
                    self.state.pos += 6;
                } else {
                    break;
                }
                start = self.state.pos;
            } else {
                break;
            }
        }
        value.push_str(&self.text[start..self.state.pos]);
        value.text
    }

    /// Character of a `\uXXXX` escape at the current position.
    fn peek_escape(&self) -> Option<char> {
        let digits = self.text.get(self.state.pos + 2..self.state.pos + 6)?;
        let valid = self.byte(self.state.pos + 1) == b'u' && digits.bytes().all(|byte| byte.is_ascii_hexdigit());
        char::from_u32(u32::from_str_radix(digits, 16).ok().filter(|_| valid)?)
    }

    /// Character of a `\u{...}` escape at the current position, even if the closing brace is missing.
    fn peek_extended_escape(&self) -> Option<char> {
        let digits = self.text.get(self.state.pos + 1..)?.strip_prefix("u{")?;
        char::from_u32(hex_value(hex_prefix(digits))?)
    }

    fn scan_extended_escape(&mut self, report: bool, value: &mut Value) {
        let start = self.state.pos;
        let first_digit = start + 3;
        let digits = hex_prefix(&self.text[first_digit..]);
        self.state.pos = first_digit + digits.len();
        let code = hex_value(digits);
        let mut errors = Vec::new();
        if code.is_none() {
            errors.push(if digits.is_empty() {
                (self.state.pos, HEX_DIGIT_EXPECTED)
            } else {
                (first_digit, "An extended Unicode escape value must be between 0x0 and 0x10FFFF inclusive.")
            });
        }
        if self.byte(self.state.pos) == b'}' {
            self.state.pos += 1;
        } else {
            let text = if self.at_end() { "Unexpected end of text." } else { "Unterminated Unicode escape sequence." };
            errors.push((self.state.pos, text));
        }
        if report {
            errors.iter().for_each(|(pos, text)| self.error(*pos, text));
        }
        match code.filter(|_| errors.is_empty()) {
            Some(code) => {
                self.state.flags |= EXTENDED_UNICODE_ESCAPE;
                push_code(value, code);
            }
            None => {
                self.state.flags |= INVALID_ESCAPE;
                value.push_str(&self.text[start..self.state.pos]);
            }
        }
    }

    /// Scan digits with separators (`scanNumberFragment`).
    fn scan_digits_with_separators(&mut self, base: u8, hex: bool) -> String {
        let mut result = String::new();
        let mut allowed = false;
        let mut after_separator = false;
        loop {
            let byte = self.byte(self.state.pos);
            if byte == b'_' {
                self.state.flags |= CONTAINS_SEPARATOR;
                if !allowed {
                    let repeated = "Multiple consecutive numeric separators are not permitted.";
                    self.error(self.state.pos, if after_separator { repeated } else { MISPLACED_SEPARATOR });
                }
                after_separator |= allowed;
                allowed = false;
            } else if hex && byte.is_ascii_hexdigit() || byte.is_ascii_digit() && byte - b'0' < base {
                allowed = true;
                after_separator = false;
                result.push(char::from(byte.to_ascii_lowercase()));
            } else {
                break;
            }
            self.state.pos += 1;
        }
        if self.byte(self.state.pos.saturating_sub(1)) == b'_' {
            self.error(self.state.pos - 1, MISPLACED_SEPARATOR);
        }
        result
    }

    fn scan_radix_number(&mut self, marker: u8) -> Kind {
        self.state.pos += 2;
        let (base, prefix) = match marker {
            b'x' | b'X' => (16, "0x"),
            b'b' | b'B' => (2, "0b"),
            _ => (8, "0o"),
        };
        let mut digits = self.scan_digits_with_separators(base.min(10), base == 16);
        if digits.is_empty() {
            let text = match base {
                16 => HEX_DIGIT_EXPECTED,
                2 => "Binary digit expected.",
                _ => "Octal digit expected.",
            };
            self.error(self.state.pos, text);
            digits.push('0');
        }
        let kind = self.scan_big_int_suffix(format!("{prefix}{digits}"));
        self.take(0, kind)
    }

    fn scan_big_int_suffix(&mut self, digits: String) -> Kind {
        if self.byte(self.state.pos) == b'n' {
            self.state.pos += 1;
            self.state.value = Cow::Owned(digits + "n");
            Kind::BigIntLiteral
        } else {
            self.state.value = Cow::Owned(number_to_string(to_number(&digits)));
            Kind::NumericLiteral
        }
    }

    fn scan_number(&mut self) -> Kind {
        let start = self.state.pos;
        let main = if self.byte(start) == b'0' && self.byte(start + 1) != b'_' {
            let rest = &self.text[start + 1..];
            let digits = &rest[..rest.find(|ch: char| !ch.is_ascii_digit()).unwrap_or(rest.len())];
            self.state.pos = start + 1 + digits.len();
            if digits.is_empty() {
                "0".into()
            } else if digits.bytes().all(|digit| digit < b'8') {
                let value = digits.bytes().fold(0.0, |sum, digit| sum * 8.0 + f64::from(digit - b'0'));
                self.state.value = Cow::Owned(number_to_string(value));
                let minus = self.state.token == Kind::MinusToken;
                let literal = format!("{}0o{:o}", if minus { "-" } else { "" }, value as u64);
                let text = "Octal literals are not allowed. Use the syntax '{0}'.";
                self.error_with(start - usize::from(minus), text, Argument::Text(literal));
                return Kind::NumericLiteral;
            } else {
                self.state.flags |= LEADING_ZERO;
                number_to_string(to_number(digits))
            }
        } else {
            if self.byte(start) == b'0' {
                self.state.flags |= CONTAINS_SEPARATOR;
                self.error(start + 1, MISPLACED_SEPARATOR);
            }
            self.scan_digits_with_separators(10, false)
        };
        let mut fraction = None;
        if self.byte(self.state.pos) == b'.' {
            self.state.pos += 1;
            fraction = Some(self.scan_digits_with_separators(10, false));
        }
        let mut end = self.state.pos;
        let mut exponent = String::new();
        if matches!(self.byte(end), b'e' | b'E') {
            self.state.pos += 1;
            self.state.flags |= SCIENTIFIC;
            if matches!(self.byte(self.state.pos), b'+' | b'-') {
                self.state.pos += 1;
            }
            let digits_start = self.state.pos;
            let digits = self.scan_digits_with_separators(10, false);
            if digits.is_empty() {
                self.error(self.state.pos, "Digit expected.");
            } else {
                exponent = format!("{}{digits}", &self.text[end..digits_start]);
                end = self.state.pos;
            }
        }
        let result = if self.state.flags & CONTAINS_SEPARATOR != 0 {
            let dot = if fraction.as_ref().is_some_and(|digits| !digits.is_empty()) { "." } else { "" };
            format!("{main}{dot}{}{exponent}", fraction.as_deref().unwrap_or_default())
        } else {
            self.text[start..end].to_string()
        };
        let scientific = self.state.flags & SCIENTIFIC != 0;
        if self.state.flags & LEADING_ZERO != 0 {
            self.error(start, "Decimals with leading zeros are not allowed.");
            self.state.value = Cow::Owned(number_to_string(to_number(&result)));
            Kind::NumericLiteral
        } else if fraction.is_some() || scientific {
            self.check_after_number(start, scientific && fraction.is_none());
            self.state.value = Cow::Owned(number_to_string(to_number(&result)));
            Kind::NumericLiteral
        } else {
            let kind = self.scan_big_int_suffix(result);
            self.check_after_number(start, false);
            kind
        }
    }

    /// Report an identifier directly after a number. Only a lone `n` is consumed.
    fn check_after_number(&mut self, number_start: usize, scientific: bool) {
        let start = self.state.pos;
        if !self.char(start).is_some_and(is_identifier_start) {
            return;
        }
        let name = self.scan_identifier_parts();
        if name == "n" && self.byte(start) == b'n' {
            let fraction = "A bigint literal must be an integer.";
            self.error(number_start, if scientific { "A bigint literal cannot use exponential notation." } else { fraction });
        } else {
            self.error(start, "An identifier or keyword cannot immediately follow a numeric literal.");
            self.state.pos = start;
        }
    }

    fn scan_string(&mut self, jsx_attribute: bool) {
        let quote = char::from(self.byte(self.state.pos));
        self.state.pos += 1;
        let mut start = self.state.pos;
        let mut value = Value::default();
        loop {
            let rest = &self.text[self.state.pos..];
            let stop = |ch: char| ch == quote || !jsx_attribute && matches!(ch, '\\' | '\n' | '\r');
            self.state.pos += rest.find(stop).unwrap_or(rest.len());
            let piece = &self.text[start..self.state.pos];
            let byte = self.byte(self.state.pos);
            if self.at_end() || byte != b'\\' {
                if !self.at_end() && byte == quote as u8 {
                    self.state.pos += 1;
                } else {
                    self.state.flags |= UNTERMINATED;
                    self.error(self.state.pos, "Unterminated string literal.");
                }
                if start == self.state.start + 1 {
                    self.state.value = Cow::Borrowed(piece);
                } else {
                    value.push_str(piece);
                    self.set_value(value);
                }
                return;
            }
            value.push_str(piece);
            self.scan_escape(true, &mut value);
            start = self.state.pos;
        }
    }

    fn scan_template(&mut self, report: bool) -> Kind {
        let head = self.byte(self.state.pos) == b'`';
        self.state.pos += 1;
        let mut start = self.state.pos;
        let mut value = Value::default();
        let (last, open) =
            if head { (Kind::NoSubstitutionTemplateLiteral, Kind::TemplateHead) } else { (Kind::TemplateTail, Kind::TemplateMiddle) };
        loop {
            let rest = &self.text[self.state.pos..];
            self.state.pos += rest.find(['`', '$', '\\', '\r']).unwrap_or(rest.len());
            let byte = self.byte(self.state.pos);
            if byte == b'$' && self.byte(self.state.pos + 1) != b'{' {
                self.state.pos += 1;
                continue;
            }
            value.push_str(&self.text[start..self.state.pos]);
            if self.at_end() || matches!(byte, b'`' | b'$') {
                if self.at_end() {
                    self.state.flags |= UNTERMINATED;
                    self.error(self.state.pos, "Unterminated template literal.");
                }
                self.set_value(value);
                return match byte {
                    b'$' => self.take(2, open),
                    b'`' => self.take(1, last),
                    _ => self.take(0, last),
                };
            }
            if byte == b'\\' {
                self.scan_escape(report, &mut value);
            } else {
                self.state.pos += if self.byte(self.state.pos + 1) == b'\n' { 2 } else { 1 };
                value.push_str("\n");
            }
            start = self.state.pos;
        }
    }

    /// Scan an escape sequence of a string or template. An invalid one keeps its text unless errors are reported.
    fn scan_escape(&mut self, report: bool, value: &mut Value) {
        let start = self.state.pos;
        self.state.pos += 1;
        let Some(ch) = self.char(self.state.pos) else {
            self.error(self.state.pos, "Unexpected end of text.");
            return;
        };
        self.state.pos += ch.len_utf8();
        let pos = self.state.pos;
        match ch {
            '0' if !self.byte(pos).is_ascii_digit() => value.push_str("\0"),
            '0'..='7' => {
                let most = if ch <= '3' { 2 } else { 1 };
                while self.state.pos < pos + most && matches!(self.byte(self.state.pos), b'0'..=b'7') {
                    self.state.pos += 1;
                }
                self.state.flags |= INVALID_ESCAPE;
                let text = &self.text[start..self.state.pos];
                if report {
                    let unit = u16::from_str_radix(&text[1..], 8).unwrap_or(0);
                    let text = "Octal escape sequences are not allowed. Use the syntax '{0}'.";
                    self.error_with(start, text, Argument::Text(format!("\\x{unit:02x}")));
                    value.push_unit(unit);
                } else {
                    value.push_str(text);
                }
            }
            '8' | '9' => {
                self.state.flags |= INVALID_ESCAPE;
                if report {
                    self.error_with(start, "Escape sequence '{0}' is not allowed.", Argument::Source(start, pos));
                }
                value.push_str(&self.text[if report { start + 1 } else { start }..pos]);
            }
            'b' => value.push_str("\u{8}"),
            't' => value.push_str("\t"),
            'n' => value.push_str("\n"),
            'v' => value.push_str("\u{b}"),
            'f' => value.push_str("\u{c}"),
            'r' => value.push_str("\r"),
            'u' if self.byte(pos) == b'{' => {
                self.state.pos = start;
                self.scan_extended_escape(report, value);
            }
            'u' | 'x' => {
                let len = if ch == 'u' { 4 } else { 2 };
                while self.state.pos < pos + len && self.byte(self.state.pos).is_ascii_hexdigit() {
                    self.state.pos += 1;
                }
                if self.state.pos < pos + len {
                    self.state.flags |= INVALID_ESCAPE;
                    if report {
                        self.error(self.state.pos, HEX_DIGIT_EXPECTED);
                    }
                    value.push_str(&self.text[start..self.state.pos]);
                    return;
                }
                if ch == 'u' {
                    self.state.flags |= UNICODE_ESCAPE;
                }
                value.push_unit(u16::from_str_radix(&self.text[pos..pos + len], 16).unwrap_or(0));
            }
            '\r' => self.state.pos += usize::from(self.byte(pos) == b'\n'),
            '\n' | '\u{2028}' | '\u{2029}' => {}
            _ => value.push_str(&self.text[start + 1..pos]),
        }
    }

    /// Scan an unknown character again as an identifier. TypeScript's own Unicode tables decide both times, so only an escape or trivia can differ.
    pub fn rescan_invalid_identifier(&mut self) -> bool {
        self.state.pos = self.state.full_start;
        self.state.start = self.state.full_start;
        self.state.flags = 0;
        match self.char(self.state.pos) {
            Some(ch) if is_identifier_start(ch) => self.scan_identifier() == Kind::Identifier,
            _ => false,
        }
    }

    /// Join `>` with the characters after it.
    pub fn rescan_greater(&mut self) -> Kind {
        if self.state.token != Kind::GreaterThanToken {
            return self.state.token;
        }
        let rest = &self.text[self.state.pos..];
        for (text, kind) in [
            (">>=", Kind::GreaterThanGreaterThanGreaterThanEqualsToken),
            (">>", Kind::GreaterThanGreaterThanGreaterThanToken),
            (">=", Kind::GreaterThanGreaterThanEqualsToken),
            (">", Kind::GreaterThanGreaterThanToken),
            ("=", Kind::GreaterThanEqualsToken),
        ] {
            if rest.starts_with(text) {
                return self.take(text.len(), kind);
            }
        }
        self.state.token
    }

    /// Keep only the first character of a longer token.
    pub fn rescan_first(&mut self, longer: Kind, first: Kind) -> Kind {
        if self.state.token == longer {
            self.state.pos = self.state.start + 1;
            self.state.token = first;
        }
        self.state.token
    }

    /// Scan a slash as a regular expression.
    pub fn rescan_slash(&mut self) -> Kind {
        let body = self.state.start + 1;
        let (mut escape, mut class, mut end) = (false, false, None);
        let mut stop = self.text.len();
        for (offset, ch) in self.text[body..].char_indices() {
            if is_line_break(ch) {
                stop = body + offset;
                break;
            }
            match ch {
                _ if escape => escape = false,
                '/' if !class => {
                    end = Some(body + offset);
                    break;
                }
                '[' => class = true,
                '\\' => escape = true,
                ']' => class = false,
                _ => {}
            }
        }
        if let Some(end) = end {
            let flags = &self.text[end + 1..];
            self.state.pos = end + 1 + flags.find(|ch| !is_identifier_part(ch)).unwrap_or(flags.len());
        } else {
            self.state.flags |= UNTERMINATED;
            self.state.pos = self.unterminated_regex_end(body, stop);
            self.error(self.state.start, "Unterminated regular expression literal.");
        }
        self.state.value = Cow::Borrowed(&self.text[self.state.start..self.state.pos]);
        self.take(0, Kind::RegularExpressionLiteral)
    }

    /// Where TypeScript ends a regular expression without a closing slash: at an unmatched bracket or the end of the line.
    fn unterminated_regex_end(&self, body: usize, stop: usize) -> usize {
        let (mut escape, mut quantifier, mut classes, mut groups) = (false, false, 0, 0);
        let mut end = stop;
        for (offset, ch) in self.text[body..stop].char_indices() {
            match ch {
                _ if escape => escape = false,
                '\\' => escape = true,
                '[' => classes += 1,
                ']' if classes > 0 => classes -= 1,
                _ if classes > 0 => {}
                '{' => quantifier = true,
                '}' if quantifier => quantifier = false,
                _ if quantifier => {}
                '(' => groups += 1,
                ')' if groups > 0 => groups -= 1,
                ')' | ']' | '}' => {
                    end = body + offset;
                    break;
                }
                _ => {}
            }
        }
        self.text[..end].trim_end_matches(|ch| is_single_line_space(ch) || is_line_break(ch) || ch == ';').len()
    }

    /// Scan the current token as a template part and report its invalid escapes unless it is tagged.
    pub fn rescan_template(&mut self, tagged: bool) -> Kind {
        self.state.pos = self.state.start;
        self.scan_template(!tagged)
    }

    /// Scan the text of a JSX element again from the full start of the token.
    pub fn rescan_jsx_token(&mut self) -> Kind {
        self.state.pos = self.state.full_start;
        self.scan_jsx_token()
    }

    /// Scan the next piece of JSX text or its delimiter.
    pub fn scan_jsx_token(&mut self) -> Kind {
        let start = self.state.pos;
        self.state.full_start = start;
        self.state.start = start;
        match self.byte(start) {
            _ if self.at_end() => return self.take(0, Kind::EndOfFileToken),
            b'<' if self.byte(start + 1) == b'/' => return self.take(2, Kind::LessThanSlashToken),
            b'<' => return self.take(1, Kind::LessThanToken),
            b'{' => return self.take(1, Kind::OpenBraceToken),
            _ => {}
        }
        // Position of the last character that is not whitespace, -1 for whitespace with a line break, and 0 for neither.
        let mut last_text: isize = 0;
        for (offset, ch) in self.text[start..].char_indices() {
            let pos = start + offset;
            self.state.pos = pos;
            match ch {
                '{' => break,
                '<' => {
                    if let Some(end) = conflict_marker_end(self.text, pos) {
                        self.error(pos, "Merge conflict marker encountered.");
                        return self.take(end - pos, Kind::ConflictMarkerTrivia);
                    }
                    break;
                }
                '>' => self.error(pos, "Unexpected token. Did you mean `{'>'}` or `&gt;`?"),
                '}' => self.error(pos, "Unexpected token. Did you mean `{'}'}` or `&rbrace;`?"),
                _ => {}
            }
            if is_line_break(ch) && last_text == 0 {
                last_text = -1;
            } else if !is_line_break(ch) && !is_single_line_space(ch) {
                last_text = pos as isize;
            }
            self.state.pos = pos + ch.len_utf8();
        }
        self.state.value = Cow::Borrowed(&self.text[start..self.state.pos]);
        self.take(0, if last_text == -1 { Kind::JsxTextAllWhiteSpaces } else { Kind::JsxText })
    }

    /// Extend an identifier with the `-` that JSX names allow.
    pub fn scan_jsx_identifier(&mut self) -> Kind {
        if self.state.token < Kind::Identifier {
            return self.state.token;
        }
        while !self.at_end() {
            let start = self.state.pos;
            let part = if self.byte(start) == b'-' {
                self.state.pos += 1;
                "-".into()
            } else {
                self.scan_identifier_parts()
            };
            if self.state.pos == start {
                break;
            }
            self.state.value.to_mut().push_str(&part);
        }
        self.identifier_token()
    }

    /// Scan the value of a JSX attribute, where strings have no escapes.
    pub fn scan_jsx_attribute_value(&mut self) -> Kind {
        self.state.full_start = self.state.pos;
        if !matches!(self.byte(self.state.pos), b'"' | b'\'') {
            return self.scan();
        }
        // TypeScript leaves the token start and flags of the `=` here.
        let start = std::mem::replace(&mut self.state.start, self.state.pos);
        self.scan_string(true);
        self.state.start = start;
        self.take(0, Kind::StringLiteral)
    }

    /// Scan a token of a JSDoc comment, where only a few punctuation characters are tokens.
    pub fn scan_jsdoc_token(&mut self) -> Kind {
        let start = self.state.pos;
        self.state.full_start = start;
        self.state.start = start;
        self.state.flags = 0;
        let Some(ch) = self.char(start) else { return self.take(0, Kind::EndOfFileToken) };
        match ch {
            '\t' | '\u{b}' | '\u{c}' | ' ' => {
                let rest = &self.text[start..];
                self.take(rest.find(|ch| !is_single_line_space(ch)).unwrap_or(rest.len()), Kind::WhitespaceTrivia)
            }
            '\r' | '\n' => {
                self.state.flags |= PRECEDING_LINE_BREAK;
                self.take(if ch == '\r' && self.byte(start + 1) == b'\n' { 2 } else { 1 }, Kind::NewLineTrivia)
            }
            ',' => self.take(1, Kind::CommaToken),
            '}' => self.take(1, Kind::CloseBraceToken),
            '\\' if self.scan_escaped_identifier("") => self.identifier_token(),
            _ if is_identifier_start(ch) => {
                let rest = &self.text[start..];
                self.state.pos += rest.find(|ch| !is_identifier_part(ch) && ch != '-').unwrap_or(rest.len());
                if self.byte(self.state.pos) == b'\\' {
                    self.scan_identifier_parts();
                }
                self.take(0, Kind::Identifier)
            }
            // The other punctuation has kinds of its own, but the parser only asks for the ones above.
            _ => self.take(ch.len_utf8(), Kind::Unknown),
        }
    }
}

fn hex_prefix(text: &str) -> &str {
    &text[..text.find(|ch: char| !ch.is_ascii_hexdigit()).unwrap_or(text.len())]
}

/// Value of the digits of a `\u{...}` escape, if it is a code point.
fn hex_value(digits: &str) -> Option<u32> {
    if digits.is_empty() {
        return None;
    }
    let digits = digits.trim_start_matches('0');
    if digits.is_empty() { Some(0) } else { u32::from_str_radix(digits, 16).ok().filter(|code| *code <= 0x10ffff) }
}

fn push_code(value: &mut Value, code: u32) {
    match char::from_u32(code) {
        Some(ch) => value.push_str(ch.encode_utf8(&mut [0; 4])),
        None => value.push_unit(code as u16),
    }
}
