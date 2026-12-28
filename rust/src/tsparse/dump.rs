//! Text form of the syntax tree, to compare it with the tree of the TypeScript library.

use super::kind::Kind;
use super::Script;
use super::parser::{self, Parsed};
use super::tree::{self, Id, Slot, Tree};
use crate::text::{SourceText, skip_trivia};
use std::fmt::Write as _;

struct Dump<'t, 's> {
    tree: &'t Tree<'s>,
    source: SourceText<'s>,
    out: String,
}

impl Dump<'_, '_> {
    fn offset(&self, offset: usize) -> i64 {
        // TypeScript leaves 0 in a node that was never finished.
        if offset == usize::MAX { 0 } else { i64::from(self.source.utf16(offset as u32)) }
    }

    fn write(&mut self, id: Id, depth: usize) {
        let node = *self.tree.node(id);
        let start = if node.kind == Kind::JsxText || node.pos == node.end { node.pos } else { skip_trivia(self.tree.source, node.pos) };
        let flags = node.flags & !tree::LONE_SURROGATES;
        let (kind, operator) = (node.kind as u16, node.operator as u16);
        let _ = write!(self.out, "{depth} {kind} {} {} {} {operator} {flags}", self.offset(node.pos), self.offset(start), self.offset(node.end));
        let _ = writeln!(self.out, " {}", self.tree.text(id).replace('\n', "\\n"));
        for slot in self.tree.slots(id) {
            match slot {
                Slot::None => {}
                Slot::Node(child) => self.write(*child, depth + 1),
                Slot::List(list) => {
                    let (pos, end) = self.tree.list_range(*list);
                    let missing = u8::from(self.tree.is_missing_list(*list));
                    let _ = writeln!(self.out, "{depth} list {} {} {missing}", self.offset(pos), self.offset(end));
                    self.tree.items(*list).iter().for_each(|child| self.write(*child, depth + 1));
                }
            }
        }
    }
}

/// Write every syntax error, and every node with its kind, positions, flags, and text.
fn dump(parsed: &Parsed) -> String {
    let mut dump = Dump { tree: &parsed.tree, source: SourceText::new(parsed.tree.source), out: String::new() };
    for error in &parsed.errors {
        let _ = writeln!(dump.out, "error {} {}", dump.offset(error.start), error.message(parsed.tree.source));
    }
    dump.write(parsed.root, 0);
    dump.out
}

/// Compare the trees of many texts with TypeScript's, whose dumps are made by a script outside this crate.
///
/// `TSPARSE_CASES` is a file with one JSON object (`script`, `text`) per line. The script `json` gives the
/// value of the text, or its syntax errors. The SHA-256 of each dump goes to `<file>.rust`, or the
/// dumps themselves to `<file>.<line>.rust` with `TSPARSE_FULL`.
#[test]
#[ignore = "needs a file with cases"]
fn dump_cases() {
    use sha2::Digest as _;
    let path = std::env::var("TSPARSE_CASES").expect("a case file");
    let full = std::env::var_os("TSPARSE_FULL").is_some();
    let run = move || {
        let mut hashes = String::new();
        for (index, line) in std::io::BufRead::lines(std::io::BufReader::new(std::fs::File::open(&path).unwrap())).enumerate() {
            let case: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
            let name = case["script"].as_str().unwrap();
            let script = Script { javascript: name.starts_with("js"), jsx: name != "ts" && name != "dts", declaration: name == "dts" };
            let text = case["text"].as_str().unwrap();
            let text = match name {
                "json" => match crate::tsconfig::read_json(text, "tsconfig.json") {
                    Ok(value) => crate::js::stringify(&value),
                    Err(first) => parser::parse_json(text).map_or_else(|errors| errors.join("\n"), |_| format!("conversion {first}")),
                },
                _ => dump(&parser::parse(text, script)),
            };
            if full {
                std::fs::write(format!("{path}.{index}.rust"), text).unwrap();
            } else {
                let hash = sha2::Sha256::digest(text.as_bytes());
                hashes.extend(hash.iter().take(8).map(|byte| format!("{byte:02x}")));
                hashes.push('\n');
            }
        }
        if !full {
            std::fs::write(format!("{path}.rust"), hashes).unwrap();
        }
    };
    std::thread::Builder::new().stack_size(256 << 20).spawn(run).unwrap().join().unwrap();
}

/// Compare oxc's tree with the converted tree for every text that takes the fast path.
///
/// Uses the same case file as [`dump_cases`] and prints the first difference of each text.
#[test]
#[ignore = "needs a file with cases"]
fn compare_accepted() {
    use crate::tree::Tree as View;
    use oxc_ast::AstKind;
    use oxc_span::GetSpan as _;
    let path = std::env::var("TSPARSE_CASES").expect("a case file");
    let run = move || {
        let (mut accepted, mut different) = (0, 0);
        for (index, line) in std::io::BufRead::lines(std::io::BufReader::new(std::fs::File::open(&path).unwrap())).enumerate() {
            let case: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
            let name = case["script"].as_str().unwrap();
            let script = Script { javascript: name.starts_with("js"), jsx: name != "ts" && name != "dts", declaration: name == "dts" };
            let text = case["text"].as_str().unwrap();
            let allocator = oxc_allocator::Allocator::default();
            let Some((_, fast)) = crate::tree::parse_accepted(&allocator, text, script) else { continue };
            accepted += 1;
            let recovered = super::parse(&allocator, text, script);
            let list = |view: View| -> Vec<(String, u32, u32)> {
                let entry = |kind: AstKind| match kind {
                    AstKind::Hashbang(_) => None,
                    // The converter gives these spans without their brackets or colon, and methods after the opening
                    // parenthesis; nothing reads those ends.
                    AstKind::RegExpLiteral(regex) => Some((regex.regex.pattern.text.to_string(), regex.span.start, regex.span.end)),
                    AstKind::JSXEmptyExpression(_) | AstKind::Elision(_) => Some((kind.debug_name().into_owned(), 0, 0)),
                    AstKind::FormalParameters(_)
                    | AstKind::TSTypeAnnotation(_)
                    | AstKind::TSTypeParameterInstantiation(_)
                    | AstKind::TSTypeParameterDeclaration(_) => Some((kind.debug_name().into_owned(), 0, 0)),
                    AstKind::Function(function) if function.id.is_none() => Some((kind.debug_name().into_owned(), 0, function.span.end)),
                    _ => Some((kind.debug_name().into_owned(), kind.span().start, kind.span().end)),
                };
                view.entries.iter().filter_map(|item| entry(item.kind)).collect()
            };
            let (fast, slow) = (list(fast), list(View::new(&recovered.program)));
            let first = fast.iter().zip(&slow).position(|(a, b)| a != b).or((fast.len() != slow.len()).then_some(fast.len().min(slow.len())));
            if first.is_some() {
                different += 1;
                let at = first.unwrap_or(0);
                let start = fast.get(at).map_or(0, |entry| entry.1 as usize);
                let context: String = text[start..].chars().take(60).collect();
                println!("{index} {name} errors {} oxc {:?} ts {:?} {context:?}", recovered.has_errors, fast.get(at), slow.get(at));
            }
        }
        println!("{different} of {accepted} accepted texts differ");
    };
    std::thread::Builder::new().stack_size(256 * 1024 * 1024).spawn(run).unwrap().join().unwrap();
}
