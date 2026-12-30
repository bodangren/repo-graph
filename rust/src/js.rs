//! JavaScript-compatible primitives.
//!
//! The Bun version's output depends on JavaScript semantics: UTF-16 string
//! lengths, `localeCompare` ordering, `path.resolve`, and `JSON.stringify`.
//! Every module that must match its bytes goes through these helpers.

use std::cell::OnceCell;
use std::cmp::Ordering;
use std::fmt::Write as _;

use icu_collator::options::CollatorOptions;
use icu_collator::{Collator, CollatorBorrowed};
use serde_json::{Map, Value};

thread_local! {
    static COLLATOR: OnceCell<CollatorBorrowed<'static>> = const { OnceCell::new() };
}

/// Printable ASCII in the primary order of the root collation; letters come last.
const ASCII_ORDER: &[u8] = b"\t\n\x0b\x0c\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789";

/// Primary weight of each ASCII character; 0 marks a character that collation ignores.
const ASCII_WEIGHTS: [u8; 128] = {
    let mut weights = [0; 128];
    let mut index = 0;
    while index < ASCII_ORDER.len() {
        weights[ASCII_ORDER[index] as usize] = index as u8 + 1;
        index += 1;
    }
    let mut letter = 0;
    while letter < 26 {
        weights[b'a' as usize + letter] = 100 + letter as u8;
        weights[b'A' as usize + letter] = 100 + letter as u8;
        letter += 1;
    }
    weights
};

/// Collate two ASCII strings: primary weights first, then lowercase before uppercase.
fn ascii_locale_compare(left: &[u8], right: &[u8]) -> Ordering {
    // Equal bytes have equal weights, and ids share long path prefixes.
    let shared = common_prefix(left, right);
    ascii_bytes_compare(left[shared..].iter(), right[shared..].iter())
}

fn common_prefix(left: &[u8], right: &[u8]) -> usize {
    let blocks = left.chunks_exact(16).zip(right.chunks_exact(16)).take_while(|(left, right)| left == right).count() * 16;
    blocks + left[blocks..].iter().zip(&right[blocks..]).take_while(|(left, right)| left == right).count()
}

fn ascii_bytes_compare<'t>(left: impl Iterator<Item = &'t u8>, right: impl Iterator<Item = &'t u8>) -> Ordering {
    fn weights<'t>(text: impl Iterator<Item = &'t u8>) -> impl Iterator<Item = (u8, bool)> {
        text.map(|byte| (ASCII_WEIGHTS[*byte as usize], byte.is_ascii_uppercase())).filter(|(weight, _)| *weight != 0)
    }
    let (mut left, mut right) = (weights(left), weights(right));
    let mut case = Ordering::Equal;
    loop {
        match (left.next(), right.next()) {
            (None, None) => return case,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(first), Some(second)) => {
                if first.0 != second.0 {
                    return first.0.cmp(&second.0);
                }
                case = case.then(first.1.cmp(&second.1));
            }
        }
    }
}

/// Compare two strings like `String.prototype.localeCompare` in the `en-US` locale.
pub fn locale_compare(left: &str, right: &str) -> Ordering {
    if left == right {
        return Ordering::Equal;
    }
    if left.is_ascii() && right.is_ascii() {
        return ascii_locale_compare(left.as_bytes(), right.as_bytes());
    }
    icu_compare(left, right)
}

/// Compare two lists of parts like `localeCompare` on the parts joined with NUL characters, without joining them.
pub fn locale_compare_joined<const N: usize>(left: [&str; N], right: [&str; N]) -> Ordering {
    // Collation ignores NUL, so the separators need no weight.
    let equal = left.iter().zip(&right).take_while(|(left, right)| left == right).count();
    if equal == N {
        return Ordering::Equal;
    }
    if !left.iter().chain(&right).all(|part| part.is_ascii()) {
        return icu_compare(&left.join("\0"), &right.join("\0"));
    }
    let shared = common_prefix(left[equal].as_bytes(), right[equal].as_bytes());
    ascii_bytes_compare(
        left[equal].as_bytes()[shared..].iter().chain(left[equal + 1..].iter().flat_map(|part| part.as_bytes())),
        right[equal].as_bytes()[shared..].iter().chain(right[equal + 1..].iter().flat_map(|part| part.as_bytes())),
    )
}

fn icu_compare(left: &str, right: &str) -> Ordering {
    COLLATOR.with(|cell| {
        cell.get_or_init(|| {
            Collator::try_new(Default::default(), CollatorOptions::default())
                .expect("the root collation data is compiled in")
        })
        .compare(left, right)
    })
}

/// Compare two strings by UTF-16 code units, like JavaScript's default sort.
pub fn utf16_compare(left: &str, right: &str) -> Ordering {
    if left.is_ascii() && right.is_ascii() {
        return left.cmp(right);
    }
    left.encode_utf16().cmp(right.encode_utf16())
}

/// Length of a string in UTF-16 code units.
pub fn utf16_len(text: &str) -> usize {
    if text.is_ascii() { text.len() } else { text.encode_utf16().count() }
}

/// Pad a string on the right to `width` UTF-16 code units, like `padEnd`.
pub fn pad_end(text: &str, width: usize) -> String {
    let mut out = String::with_capacity(width.max(text.len()));
    out.push_str(text);
    for _ in utf16_len(text)..width {
        out.push(' ');
    }
    out
}

/// True for the characters that `String.prototype.trim` removes.
pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}'
            | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}'
            | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// Trim a string like `String.prototype.trim`.
pub fn trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

/// Append a JSON string literal exactly as `JSON.stringify` writes it.
pub fn push_json_string(out: &mut String, text: &str) {
    out.push('"');
    let mut start = 0;
    for (index, byte) in text.bytes().enumerate() {
        if byte >= 0x20 && byte != b'"' && byte != b'\\' {
            continue;
        }
        out.push_str(&text[start..index]);
        match byte {
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            b'\t' => out.push_str("\\t"),
            0x08 => out.push_str("\\b"),
            0x0c => out.push_str("\\f"),
            _ => {
                let _ = write!(out, "\\u{byte:04x}");
            }
        }
        start = index + 1;
    }
    out.push_str(&text[start..]);
    out.push('"');
}

/// `JSON.stringify` of one string.
pub fn json_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    push_json_string(&mut out, text);
    out
}

/// `JSON.stringify` of a string array.
pub fn json_array<S: AsRef<str>>(items: &[S]) -> String {
    let mut out = String::from("[");
    for (index, item) in items.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        push_json_string(&mut out, item.as_ref());
    }
    out.push(']');
    out
}

/// Format a number like JavaScript's `String(number)`.
pub fn number_to_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".into();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if value == 0.0 {
        return "0".into();
    }
    let mut text = if (1e-6..1e21).contains(&value.abs()) { format!("{value}") } else { format!("{value:e}") };
    let exponent = text.find('e').unwrap_or(text.len());
    if value.fract() != 0.0 && is_odd_tie(value) {
        let even = char::from(text.as_bytes()[exponent - 1] - 1).to_string();
        text.replace_range(exponent - 1..exponent, &even);
    }
    if exponent < text.len() && !text[exponent..].starts_with("e-") {
        text.insert(exponent + 1, '+');
    }
    text
}

/// True when two shortest decimals are equally close to a number and Rust prints the odd one. ECMAScript prints the even one.
fn is_odd_tie(value: f64) -> bool {
    let shortest = format!("{value:e}");
    let digits = shortest.split('e').next().unwrap_or_default().as_bytes();
    let Some((last, head)) = digits.split_last().filter(|(last, _)| *last % 2 == 1) else { return false };
    let exact = format!("{value:.60e}");
    let exact = exact.split('e').next().unwrap_or_default().as_bytes();
    exact.starts_with(head)
        && exact.get(head.len()) == Some(&(last - 1))
        && exact[digits.len()..].split_first().is_some_and(|(next, rest)| *next == b'5' && rest.iter().all(|digit| *digit == b'0'))
}

/// Convert a string to a number like JavaScript's `Number(text)`.
pub fn to_number(text: &str) -> f64 {
    let text = trim(text);
    if text.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0X", 16), ("0b", 2), ("0B", 2), ("0o", 8), ("0O", 8)] {
        if let Some(digits) = text.strip_prefix(prefix) {
            if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
                return f64::NAN;
            }
            return digits
                .chars()
                .fold(0.0, |sum, c| sum * f64::from(radix) + f64::from(c.to_digit(radix).unwrap_or(0)));
        }
    }
    match text {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if text.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-')) {
        text.parse().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}

/// `JSON.stringify(value)`: compact, with JavaScript number formatting.
pub fn stringify(value: &Value) -> String {
    let mut out = String::new();
    push_json(&mut out, value, None, 0);
    out
}

/// `JSON.stringify(value, null, 2)`.
pub fn stringify_pretty(value: &Value) -> String {
    let mut out = String::new();
    push_json(&mut out, value, Some("  "), 0);
    out
}

fn push_break(out: &mut String, indent: Option<&str>, depth: usize) {
    if let Some(indent) = indent {
        out.push('\n');
        for _ in 0..depth {
            out.push_str(indent);
        }
    }
}

fn push_json(out: &mut String, value: &Value, indent: Option<&str>, depth: usize) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        Value::Number(number) => match number.as_f64() {
            // JavaScript numbers are doubles, so large integers lose precision too.
            Some(float) if float.is_finite() => out.push_str(&number_to_string(float)),
            _ => out.push_str("null"),
        },
        Value::String(text) => push_json_string(out, text),
        Value::Array(items) if items.is_empty() => out.push_str("[]"),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                push_break(out, indent, depth + 1);
                push_json(out, item, indent, depth + 1);
            }
            push_break(out, indent, depth);
            out.push(']');
        }
        Value::Object(map) if map.is_empty() => out.push_str("{}"),
        Value::Object(map) => {
            out.push('{');
            for (index, (key, item)) in map.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                push_break(out, indent, depth + 1);
                push_json_string(out, key);
                out.push_str(if indent.is_some() { ": " } else { ":" });
                push_json(out, item, indent, depth + 1);
            }
            push_break(out, indent, depth);
            out.push('}');
        }
    }
}

/// Parse a JSON text like `JSON.parse`, which has no limit on the nesting depth.
pub fn parse_json<T: serde::de::DeserializeOwned>(text: &str) -> serde_json::Result<T> {
    let mut reader = serde_json::Deserializer::from_str(text);
    reader.disable_recursion_limit();
    let value = T::deserialize(&mut reader)?;
    reader.end()?;
    Ok(value)
}

/// The message JavaScriptCore gives for text that `JSON.parse` rejects, or an empty string for valid text.
pub fn json_parse_error(text: &str) -> String {
    let mut lexer = JsonLexer { text, position: 0 };
    let result = lexer.next().and_then(|token| lexer.value(token)).and_then(|()| match lexer.next()? {
        Token::End => Ok(()),
        _ => Err("Unable to parse JSON string".to_string()),
    });
    result.err().map(|message| format!("JSON Parse error: {message}")).unwrap_or_default()
}

#[derive(Clone, Copy, PartialEq)]
enum Token<'t> {
    End,
    Mark(char),
    String,
    Literal,
    Identifier(&'t str),
}

/// Recognizes JSON only to find the first error in JavaScriptCore's order.
struct JsonLexer<'t> {
    text: &'t str,
    position: usize,
}

impl<'t> JsonLexer<'t> {
    fn next(&mut self) -> Result<Token<'t>, String> {
        let rest = self.text[self.position..].trim_start_matches([' ', '\t', '\r', '\n']);
        self.position = self.text.len() - rest.len();
        let Some(first) = rest.chars().next() else { return Ok(Token::End) };
        let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
        let (token, length) = match first {
            '[' | ']' | '{' | '}' | ',' | ':' | ';' | '(' | ')' | '=' | '.' => (Token::Mark(first), 1),
            '"' => (Token::String, string_length(rest)?),
            '\'' => return Err("Single quotes (') are not allowed in JSON".into()),
            '-' | '0'..='9' => {
                let sign = usize::from(first == '-');
                let whole = if rest[sign..].starts_with('0') { 1 } else { digits(&rest[sign..]) };
                if whole == 0 {
                    return Err("Invalid number".into());
                }
                let mut length = sign + whole;
                if rest[length..].starts_with('.') {
                    let fraction = digits(&rest[length + 1..]);
                    if fraction == 0 {
                        return Err("Invalid digits after decimal point".into());
                    }
                    length += 1 + fraction;
                }
                if let Some(exponent) = rest[length..].strip_prefix(['e', 'E']) {
                    let sign = usize::from(exponent.starts_with(['+', '-']));
                    let count = digits(&exponent[sign..]);
                    length += if count > 0 { 1 + sign + count } else { 0 };
                }
                (Token::Literal, length)
            }
            'a'..='z' | 'A'..='Z' | '_' | '$' => match ["true", "false", "null"].iter().find(|word| rest.starts_with(**word)) {
                Some(word) => (Token::Literal, word.len()),
                None => {
                    let length = rest.find(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_' && ch != '$').unwrap_or(rest.len());
                    (Token::Identifier(&rest[..length]), length)
                }
            },
            _ => return Err(format!("Unrecognized token '{}'", first_unit(first))),
        };
        self.position += length;
        Ok(token)
    }

    fn value(&mut self, token: Token) -> Result<(), String> {
        match token {
            Token::String | Token::Literal => Ok(()),
            Token::End => Err("Unexpected EOF".into()),
            Token::Identifier(word) if word.len() > 200 => Err(format!("Unexpected identifier \"{}...\"", &word[..200])),
            Token::Identifier(word) => Err(format!("Unexpected identifier \"{word}\"")),
            Token::Mark('[') => {
                let mut token = self.next()?;
                if token == Token::Mark(']') {
                    return Ok(());
                }
                loop {
                    self.value(token)?;
                    match self.next()? {
                        Token::Mark(']') => return Ok(()),
                        Token::Mark(',') => {}
                        _ => return Err("Expected ']'".into()),
                    }
                    token = self.next()?;
                    if token == Token::Mark(']') {
                        return Err("Unexpected comma at the end of array expression".into());
                    }
                }
            }
            Token::Mark('{') => {
                let mut expected = "Expected '}'";
                let mut token = self.next()?;
                if token == Token::Mark('}') {
                    return Ok(());
                }
                loop {
                    if token != Token::String {
                        return Err(expected.into());
                    }
                    if self.next()? != Token::Mark(':') {
                        return Err("Expected ':' before value in object property definition".into());
                    }
                    let token_after = self.next()?;
                    self.value(token_after)?;
                    match self.next()? {
                        Token::Mark('}') => return Ok(()),
                        Token::Mark(',') => {}
                        _ => return Err("Expected '}'".into()),
                    }
                    expected = "Property name must be a string literal";
                    token = self.next()?;
                }
            }
            Token::Mark(mark) => Err(format!("Unexpected token '{mark}'")),
        }
    }
}

/// The first UTF-16 code unit of a character as Bun prints it: half of a surrogate pair becomes a replacement character.
fn first_unit(ch: char) -> char {
    if ch.len_utf16() == 1 { ch } else { char::REPLACEMENT_CHARACTER }
}

/// Byte length of the string literal that starts the text, with its quotes.
fn string_length(text: &str) -> Result<usize, String> {
    let mut chars = text.char_indices().skip(1);
    while let Some((index, ch)) = chars.next() {
        match ch {
            '"' => return Ok(index + 1),
            '\0'..='\x1f' => break,
            '\\' => match chars.next() {
                Some((_, '"' | '\\' | '/' | 'b' | 'f' | 'n' | 'r' | 't')) => {}
                Some((start, 'u')) => {
                    let units: Vec<u16> = text[start + 1..].encode_utf16().take(4).collect();
                    if units.len() < 4 {
                        return Err("\\u must be followed by 4 hex digits".into());
                    }
                    let digits = String::from_utf16_lossy(&units);
                    if !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                        return Err(format!("\"\\u{digits}\" is not a valid unicode escape"));
                    }
                }
                Some((_, other)) => return Err(format!("Invalid escape character {}", first_unit(other))),
                None => break,
            },
            _ => {}
        }
    }
    Err("Unterminated string".into())
}

/// Build an object from dynamic keys in JavaScript property order: array indexes
/// ascending first, then the other keys in insertion order. A later duplicate
/// replaces the value and keeps the position.
pub fn object_from_entries(entries: impl IntoIterator<Item = (String, Value)>) -> Map<String, Value> {
    let mut indexes = std::collections::BTreeMap::new();
    let mut named = Map::new();
    for (key, value) in entries {
        match key.parse::<u32>() {
            Ok(index) if index != u32::MAX && index.to_string() == key => {
                indexes.insert(index, value);
            }
            _ => {
                named.insert(key, value);
            }
        }
    }
    if indexes.is_empty() {
        return named;
    }
    indexes.into_iter().map(|(index, value)| (index.to_string(), value)).chain(named).collect()
}

/// Normalize an absolute path: collapse `.`, `..`, and repeated separators.
fn normalize_absolute(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    let mut out = String::with_capacity(path.len());
    for part in &parts {
        out.push('/');
        out.push_str(part);
    }
    if out.is_empty() {
        out.push('/');
    }
    out
}

/// Current working directory as a string.
pub fn cwd() -> String {
    std::env::current_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| "/".into())
}

/// `path.resolve(path)` for POSIX paths.
pub fn resolve(path: &str) -> String {
    if path.starts_with('/') { normalize_absolute(path) } else { normalize_absolute(&format!("{}/{path}", cwd())) }
}

/// `path.resolve(base, path)` for POSIX paths.
pub fn resolve_from(base: &str, path: &str) -> String {
    if path.starts_with('/') { normalize_absolute(path) } else { resolve(&format!("{base}/{path}")) }
}

/// `path.join(base, name)` where `base` is already normalized.
pub fn join(base: &str, name: &str) -> String {
    if base == "/" { format!("/{name}") } else { format!("{base}/{name}") }
}

/// `path.dirname(path)` for POSIX paths.
pub fn dirname(path: &str) -> &str {
    let trimmed = if path.len() > 1 { path.trim_end_matches('/') } else { path };
    match trimmed.rfind('/') {
        Some(0) => "/",
        Some(index) => &trimmed[..index],
        None => ".",
    }
}

/// `path.basename(path)` for POSIX paths.
pub fn basename(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    trimmed.rsplit('/').next().unwrap_or(trimmed)
}

/// `path.relative(from, to)` for POSIX paths.
pub fn relative(from: &str, to: &str) -> String {
    let (from, to) = (resolve(from), resolve(to));
    let left: Vec<&str> = from.split('/').filter(|p| !p.is_empty()).collect();
    let right: Vec<&str> = to.split('/').filter(|p| !p.is_empty()).collect();
    let common = left.iter().zip(&right).take_while(|(a, b)| a == b).count();
    let mut parts = vec![".."; left.len() - common];
    parts.extend(&right[common..]);
    parts.join("/")
}

/// The repository's stable relative path form (`toRelativePath` in `paths.ts`).
pub fn to_relative_path(absolute: &str, root: &str) -> String {
    if !absolute.starts_with(root) {
        return absolute.to_string();
    }
    let rel = relative(root, absolute);
    if rel.starts_with('.') { rel } else { format!("./{rel}") }
}

/// Message of a failed file system call as Bun and Node.js print it.
pub fn io_error(error: &std::io::Error, call: &str, path: &str) -> String {
    let (code, text) = match error.raw_os_error() {
        Some(2) => ("ENOENT", "no such file or directory"),
        Some(13) => ("EACCES", "permission denied"),
        Some(17) => ("EEXIST", "file already exists"),
        Some(20) => ("ENOTDIR", "not a directory"),
        Some(21) => ("EISDIR", "illegal operation on a directory"),
        Some(28) => ("ENOSPC", "no space left on device"),
        Some(30) => ("EROFS", "read-only file system"),
        Some(36) => ("ENAMETOOLONG", "name too long"),
        _ => return error.to_string(),
    };
    format!("{code}: {text}, {call} '{path}'")
}

/// Milliseconds since the Unix epoch, like `Date.now()`.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locale_order_matches_bun() {
        // Order printed by Bun 1.3.14 for this exact list.
        let mut items = vec!["a", "B", "_x", "-", "/", "A", "b", ":", "@", "a1", "é"];
        items.sort_by(|a, b| locale_compare(a, b));
        assert_eq!(items.join(" "), "_x - : @ / a A a1 b B é");
    }

    #[test]
    fn ascii_order_matches_icu() {
        let all: Vec<String> = (0u8..128).map(|byte| (byte as char).to_string()).collect();
        for left in &all {
            for right in &all {
                assert_eq!(ascii_locale_compare(left.as_bytes(), right.as_bytes()), icu_compare(left, right), "{left:?} {right:?}");
            }
        }
        // A small linear congruential generator keeps the strings reproducible.
        let mut state = 1u32;
        let mut next = |limit: u32| {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (state >> 16) % limit
        };
        for _ in 0..20_000 {
            let mut text = || (0..next(6)).map(|_| char::from(b"aAbB_-:/.\0 1"[next(12) as usize])).collect::<String>();
            let (left, right) = (text(), text());
            assert_eq!(ascii_locale_compare(left.as_bytes(), right.as_bytes()), icu_compare(&left, &right), "{left:?} {right:?}");
        }
    }

    #[test]
    fn joined_order_matches_icu() {
        let mut state = 7u32;
        let mut next = |limit: u32| {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (state >> 16) % limit
        };
        for _ in 0..20_000 {
            let mut part = || {
                let shared = if next(3) == 0 { "/shared/path/of/ids/" } else { "" };
                let tail: String = (0..next(4)).map(|_| ['a', 'A', 'b', '_', '-', ':', '/', '.', ' ', '1', 'é'][next(12).min(10) as usize]).collect();
                format!("{shared}{tail}")
            };
            let (left, right) = ([part(), part(), part()], [part(), part(), part()]);
            let joined = locale_compare_joined([&left[0], &left[1], &left[2]], [&right[0], &right[1], &right[2]]);
            assert_eq!(joined, icu_compare(&left.join("\0"), &right.join("\0")), "{left:?} {right:?}");
        }
    }

    #[test]
    fn json_strings_match_stringify() {
        assert_eq!(json_string("a\"\\\n\u{1}\u{7f}é\u{2028}"), "\"a\\\"\\\\\\n\\u0001\u{7f}é\u{2028}\"");
    }

    #[test]
    fn json_values_match_stringify() {
        let value = serde_json::json!({"b": [1.0, 0.5, []], "a": {}, "c": null});
        assert_eq!(stringify(&value), "{\"b\":[1,0.5,[]],\"a\":{},\"c\":null}");
        assert_eq!(stringify_pretty(&value), "{\n  \"b\": [\n    1,\n    0.5,\n    []\n  ],\n  \"a\": {},\n  \"c\": null\n}");
        let ordered = object_from_entries([("x".into(), Value::from(1)), ("10".into(), Value::from(2)), ("2".into(), Value::from(3))]);
        assert_eq!(stringify(&Value::Object(ordered)), "{\"2\":3,\"10\":2,\"x\":1}");
    }

    #[test]
    fn paths_match_node() {
        assert_eq!(resolve("/a/./b/../c//d/"), "/a/c/d");
        assert_eq!(dirname("/a"), "/");
        assert_eq!(relative("/a/b", "/a/c/d"), "../c/d");
        assert_eq!(to_relative_path("/r/src/a.ts", "/r"), "./src/a.ts");
        assert_eq!(to_relative_path("/r", "/r"), "./");
    }

    #[test]
    #[allow(clippy::excessive_precision, reason = "the exact halves show that the last digit rounds to even")]
    fn numbers_match_javascript() {
        assert_eq!(number_to_string(1.0), "1");
        assert_eq!(number_to_string(0.5), "0.5");
        assert_eq!(number_to_string(1e21), "1e+21");
        assert_eq!(number_to_string(-1.5e-10), "-1.5e-10");
        assert_eq!(number_to_string(1_000_000_000_000_000.25), "1000000000000000.2");
        assert_eq!(number_to_string(1_000_000_000_000_000.75), "1000000000000000.8");
        assert_eq!(number_to_string(1049.0 / 1_048_576.0), "0.0010004043579101562");
        assert!(to_number("12abc").is_nan());
        assert_eq!(to_number(" 0x10 "), 16.0);
    }
}
