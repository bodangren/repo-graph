//! Source text positions as TypeScript reports them (UTF-16 offsets, 1-based lines).

/// Source text with the lookup tables needed for line numbers and UTF-16 offsets.
pub struct SourceText<'a> {
    pub text: &'a str,
    newlines: Vec<u32>,
    /// `(byte offset after a non-ASCII character, bytes minus UTF-16 units so far)`.
    wide: Vec<(u32, u32)>,
}

impl<'a> SourceText<'a> {
    /// Index a source text.
    pub fn new(text: &'a str) -> Self {
        let bytes = text.as_bytes();
        let mut newlines = Vec::with_capacity(bytes.len() / 32);
        for (index, byte) in bytes.iter().enumerate() {
            if *byte == b'\n' {
                newlines.push(index as u32);
            }
        }
        let mut wide = Vec::new();
        if !text.is_ascii() {
            let mut delta = 0u32;
            for (index, ch) in text.char_indices() {
                if !ch.is_ascii() {
                    delta += (ch.len_utf8() - ch.len_utf16()) as u32;
                    wide.push(((index + ch.len_utf8()) as u32, delta));
                }
            }
        }
        Self { text, newlines, wide }
    }

    /// 1-based line of a byte offset; only `\n` starts a new line.
    pub fn line(&self, offset: u32) -> u32 {
        self.newlines.partition_point(|newline| *newline < offset) as u32 + 1
    }

    /// Convert a byte offset to the UTF-16 offset JavaScript uses.
    pub fn utf16(&self, offset: u32) -> u32 {
        let index = self.wide.partition_point(|(end, _)| *end <= offset);
        if index == 0 { offset } else { offset - self.wide[index - 1].1 }
    }

    /// Text between two byte offsets.
    pub fn slice(&self, start: u32, end: u32) -> &'a str {
        &self.text[start as usize..end as usize]
    }
}

/// True for the characters TypeScript treats as same-line whitespace.
pub fn is_single_line_space(ch: char) -> bool {
    matches!(
        ch,
        ' ' | '\t' | '\u{b}' | '\u{c}' | '\u{a0}' | '\u{85}' | '\u{1680}' | '\u{2000}'..='\u{200b}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// True for the characters TypeScript treats as line breaks.
pub fn is_line_break(ch: char) -> bool {
    matches!(ch, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// End of the `#!` line at the start of a file, 0 without one.
pub fn shebang_end(text: &str) -> usize {
    if text.starts_with("#!") { text.find(is_line_break).unwrap_or(text.len()) } else { 0 }
}

/// End of the text TypeScript skips for a merge conflict marker at a byte offset, `None` if there is no marker.
///
/// `<<<<<<<` and `>>>>>>>` hide their line. `|||||||` and `=======` hide everything up to the next other marker.
pub fn conflict_marker_end(text: &str, pos: usize) -> Option<usize> {
    let mark = conflict_marker(text, pos)?;
    if matches!(mark, b'<' | b'>') {
        return Some(pos + text[pos..].find(is_line_break).unwrap_or(text.len() - pos));
    }
    let end = (pos..text.len()).find(|end| conflict_marker(text, *end).is_some_and(|other| other != mark && matches!(other, b'=' | b'>')));
    Some(end.unwrap_or(text.len()))
}

fn conflict_marker(text: &str, pos: usize) -> Option<u8> {
    let bytes = text.as_bytes();
    let mark = *bytes.get(pos).filter(|byte| matches!(byte, b'<' | b'>' | b'=' | b'|'))?;
    let follow = *bytes.get(pos + 7)?;
    let repeated = bytes[pos..pos + 7].iter().all(|byte| *byte == mark);
    let marks = repeated && (mark == b'=' || follow == b' ') && text[..pos].chars().next_back().is_none_or(is_line_break);
    marks.then_some(mark)
}

/// Skip whitespace, comments, and conflict markers from a byte offset (`skipTrivia`).
pub fn skip_trivia(text: &str, start: usize) -> usize {
    let bytes = text.as_bytes();
    let mut pos = if start == 0 { shebang_end(text) } else { start };
    while pos < bytes.len() {
        match bytes[pos] {
            b' ' | b'\t' | b'\n' | b'\r' | 0xb | 0xc => pos += 1,
            b'/' if bytes.get(pos + 1) == Some(&b'/') => {
                pos += 2;
                while pos < bytes.len() {
                    let ch = text[pos..].chars().next().unwrap();
                    if is_line_break(ch) {
                        break;
                    }
                    pos += ch.len_utf8();
                }
            }
            b'/' if bytes.get(pos + 1) == Some(&b'*') => {
                pos = text[pos + 2..].find("*/").map_or(bytes.len(), |offset| pos + 2 + offset + 2);
            }
            byte if byte >= 0x80 => {
                let ch = text[pos..].chars().next().unwrap();
                if !is_single_line_space(ch) && !is_line_break(ch) {
                    break;
                }
                pos += ch.len_utf8();
            }
            b'<' | b'>' | b'=' | b'|' => match conflict_marker_end(text, pos) {
                Some(end) => pos = end,
                None => break,
            },
            _ => break,
        }
    }
    pos
}

/// JSDoc comment ranges TypeScript attaches to a node whose full start is `pos`.
///
/// Leading comments count only after a line break, or anywhere at the start of
/// the file. Expressions also collect trailing comments on the first line.
pub fn jsdoc_ranges(text: &str, pos: usize, end: usize, with_trailing: bool) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    if with_trailing {
        collect_comments(text, pos, true, &mut ranges);
    }
    collect_comments(text, pos, false, &mut ranges);
    let bytes = text.as_bytes();
    ranges.retain(|(start, stop)| {
        *stop <= end && bytes.get(start + 1) == Some(&b'*') && bytes.get(start + 2) == Some(&b'*') && bytes.get(start + 3) != Some(&b'/')
    });
    ranges
}

fn collect_comments(text: &str, start: usize, trailing: bool, ranges: &mut Vec<(usize, usize)>) {
    let bytes = text.as_bytes();
    let mut pos = start;
    let mut collecting = trailing;
    if pos == 0 {
        collecting = true;
        if text.starts_with("#!") {
            pos = text.find(['\n', '\r']).unwrap_or(text.len());
        }
    }
    while pos < bytes.len() {
        match bytes[pos] {
            b'\r' | b'\n' => {
                if bytes[pos] == b'\r' && bytes.get(pos + 1) == Some(&b'\n') {
                    pos += 1;
                }
                pos += 1;
                if trailing {
                    return;
                }
                collecting = true;
            }
            b' ' | b'\t' | 0xb | 0xc => pos += 1,
            b'/' if matches!(bytes.get(pos + 1), Some(b'/' | b'*')) => {
                let comment_start = pos;
                if bytes[pos + 1] == b'/' {
                    pos += 2;
                    while pos < bytes.len() {
                        let ch = text[pos..].chars().next().unwrap();
                        if is_line_break(ch) {
                            break;
                        }
                        pos += ch.len_utf8();
                    }
                } else {
                    pos = text[pos + 2..].find("*/").map_or(bytes.len(), |offset| pos + 2 + offset + 2);
                }
                if collecting {
                    ranges.push((comment_start, pos));
                }
            }
            byte if byte >= 0x80 => {
                let ch = text[pos..].chars().next().unwrap();
                if !is_single_line_space(ch) && !is_line_break(ch) {
                    return;
                }
                pos += ch.len_utf8();
            }
            _ => return,
        }
    }
}

/// The candidate that a misspelled word most likely stands for (`getSpellingSuggestion`).
pub fn spelling_suggestion<'a>(name: &str, candidates: impl Iterator<Item = &'a str>) -> Option<&'a str> {
    let word: Vec<u16> = name.encode_utf16().collect();
    let maximum_length_difference = 2.max((word.len() as f64 * 0.34).floor() as usize);
    let mut best_distance = (word.len() as f64 * 0.4).floor() + 1.0;
    let mut best = None;
    for candidate in candidates {
        if candidate.len().abs_diff(word.len()) > maximum_length_difference || candidate == name {
            continue;
        }
        if candidate.len() < 3 && candidate.to_lowercase() != name.to_lowercase() {
            continue;
        }
        let other: Vec<u16> = candidate.encode_utf16().collect();
        if let Some(distance) = levenshtein(&word, &other, best_distance - 0.1) {
            best_distance = distance;
            best = Some(candidate);
        }
    }
    best
}

/// `levenshteinWithMax`, where a change of case costs almost nothing.
fn levenshtein(left: &[u16], right: &[u16], max: f64) -> Option<f64> {
    let lower = |unit: u16| char::from_u32(unit.into()).map(|ch| ch.to_lowercase().collect::<String>());
    let same_letter = |left: u16, right: u16| lower(left).is_some_and(|letter| Some(letter) == lower(right));
    let big = max + 0.01;
    let mut previous: Vec<f64> = (0..=right.len()).map(|index| index as f64).collect();
    let mut current = vec![0.0; right.len() + 1];
    for i in 1..=left.len() {
        let row = i as f64;
        let min_j = if row > max { (row - max).ceil() as usize } else { 1 };
        let max_j = if right.len() as f64 > max + row { (max + row).floor() as usize } else { right.len() };
        current[0] = row;
        let mut column_min = row;
        for cell in current.iter_mut().take(min_j).skip(1) {
            *cell = big;
        }
        for j in min_j..=max_j {
            current[j] = if left[i - 1] == right[j - 1] {
                previous[j - 1]
            } else {
                let substitution = previous[j - 1] + if same_letter(left[i - 1], right[j - 1]) { 0.1 } else { 2.0 };
                (previous[j] + 1.0).min(current[j - 1] + 1.0).min(substitution)
            };
            column_min = column_min.min(current[j]);
        }
        for cell in current.iter_mut().skip(max_j + 1) {
            *cell = big;
        }
        if column_min > max {
            return None;
        }
        std::mem::swap(&mut previous, &mut current);
    }
    let result = previous[right.len()];
    (result <= max).then_some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_lines_and_utf16_units() {
        let source = SourceText::new("é\n😀x\ny");
        assert_eq!(source.line(0), 1);
        assert_eq!(source.line(3), 2);
        assert_eq!(source.utf16(3), 2);
        assert_eq!(source.utf16(7), 4);
        assert_eq!(source.utf16(8), 5);
    }

    #[test]
    fn attaches_only_comments_after_a_line_break() {
        let text = "a();/** no */ /** no */\n/** yes */ function f() {}";
        let ranges = jsdoc_ranges(text, 4, text.len(), false);
        assert_eq!(ranges.len(), 1);
        assert_eq!(&text[ranges[0].0..ranges[0].1], "/** yes */");
        assert_eq!(jsdoc_ranges("/** a */ /** b */ x", 0, 30, false).len(), 2);
        assert_eq!(jsdoc_ranges("= /** a */ () => 1", 1, 30, true).len(), 1);
        assert_eq!(jsdoc_ranges("/**/ x", 0, 30, false).len(), 0);
    }
}
