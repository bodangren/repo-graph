//! TypeScript's parser with its error recovery, for source text that oxc rejects.
//!
//! oxc gives no program for a file with a syntax error. TypeScript always gives a tree, and the graph is made from it. This module is a
//! port of `scanner.ts` and `parser.ts` of TypeScript 6.0.2. [`parse`] reads any text and returns the same tree as an oxc program.

mod convert;
#[cfg(test)]
mod dump;
mod kind;
mod parser;
mod scanner;
mod tree;
mod unicode;

pub use convert::FullStarts;
pub use kind::Kind;
pub use parser::{ParsedJson, parse_json};
pub use tree::{Id, Tree};
use oxc_allocator::Allocator;
use oxc_ast::ast::Program;
use oxc_span::SourceType;

/// How a source text is read.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Script {
    /// The text is JavaScript, where a JSX tag has no type arguments.
    pub javascript: bool,
    /// The text can have JSX elements, but no `<T>value` assertions.
    pub jsx: bool,
    /// The text is a declaration file, where a top-level `await` stays an identifier.
    pub declaration: bool,
}

impl Script {
    /// TypeScript without JSX.
    pub const TS: Self = Self { javascript: false, jsx: false, declaration: false };
    /// JavaScript, which can always have JSX.
    pub const JS: Self = Self { javascript: true, jsx: true, declaration: false };

    /// The kind that TypeScript takes for a file name. A name without a known extension is TypeScript.
    pub fn of(path: &str) -> Self {
        let name = path.rsplit('/').next().unwrap_or(path);
        let is = |extensions: &[&str]| extensions.iter().any(|extension| name.ends_with(extension));
        if is(&[".js", ".jsx", ".mjs", ".cjs"]) {
            return Self::JS;
        }
        let declaration = is(&[".d.ts", ".d.mts", ".d.cts"]) || name.ends_with(".ts") && name.contains(".d.");
        Self { jsx: name.ends_with(".tsx"), declaration, ..Self::TS }
    }

    /// The source type that oxc needs for the same syntax.
    pub fn source_type(self) -> SourceType {
        match self {
            Self { javascript: true, .. } => SourceType::mjs().with_jsx(true),
            Self { declaration: true, .. } => SourceType::d_ts(),
            Self { jsx: true, .. } => SourceType::tsx(),
            _ => SourceType::ts(),
        }
    }
}

/// A text parsed like TypeScript does.
pub struct Recovered<'a> {
    pub program: Program<'a>,
    /// True if TypeScript reports a syntax error, so `parseDiagnostics` is not empty.
    pub has_errors: bool,
    /// Positions before the leading trivia of top-level statements and class members, by their start. Skipped text can be before them.
    pub full_starts: FullStarts,
}

/// Parse any text and build the program for the tree that TypeScript recovers.
pub fn parse<'a>(allocator: &'a Allocator, text: &'a str, script: Script) -> Recovered<'a> {
    let parsed = parser::parse(text, script);
    let (program, full_starts) = convert::convert(allocator, &parsed, script.source_type());
    Recovered { program, has_errors: !parsed.errors.is_empty(), full_starts }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tree::{self as view, TopLevel, Tree};

    /// Kind and name of each top-level declaration.
    fn declarations(text: &str, script: Script) -> Vec<String> {
        let allocator = Allocator::default();
        let program = parse(&allocator, text, script).program;
        let name = |item: view::Item| match item.declaration {
            TopLevel::Function(function) => format!("function {}", function.id.as_ref().map_or("-", |id| id.name.as_str())),
            TopLevel::Class(class) => format!("class {}", class.id.as_ref().map_or("-", |id| id.name.as_str())),
            TopLevel::Interface(interface) => format!("interface {}", interface.id.name),
            TopLevel::TypeAlias(alias) => format!("type {}", alias.id.name),
            TopLevel::Variable(variable) => format!("variables {}", variable.declarations.len()),
            TopLevel::Other => "other".into(),
        };
        view::top_level(&program).into_iter().map(name).collect()
    }

    fn has_errors(text: &str, script: Script) -> bool {
        parse(&Allocator::default(), text, script).has_errors
    }

    #[test]
    fn keeps_declarations_after_an_error() {
        let after = "\nexport function g() {}\nclass C {}";
        for broken in ["function f(a: number b) {}", "function f() { return a +; }", "function f(a {}", "function f() { x. }"] {
            assert_eq!(declarations(&format!("{broken}{after}"), Script::TS), ["function f", "function g", "class C"], "{broken}");
        }
        assert_eq!(declarations(&format!("const x = ;{after}"), Script::TS), ["variables 1", "function g", "class C"]);
        assert_eq!(declarations("interface I { a: \ntype T = ", Script::TS), ["interface I", "other"]);
    }

    #[test]
    fn skips_conflict_markers() {
        let text = "<<<<<<< HEAD\nfunction a() {}\n=======\nfunction b() {}\n>>>>>>> other\nfunction c() {}";
        assert_eq!(declarations(text, Script::TS), ["function a", "function c"]);
        assert!(has_errors(text, Script::TS));
    }

    #[test]
    fn reads_types_and_elements_by_script_kind() {
        assert!(!has_errors("const a = <T>b;", Script::TS));
        assert!(has_errors("const a = <T>b;", Script::JS));
        assert!(!has_errors("const a = <T x={1}>b</T>;", Script::JS));
        assert!(has_errors("const a = <T x={1}>b</T>;", Script::TS));
        assert_eq!(Script::of("/a.d.b/c.mjs"), Script::JS);
        assert_eq!(Script::of("README.md"), Script::TS);
        assert!(Script::of("/a/b.d.css.ts").declaration && !Script::of("/a.d.b/c.ts").declaration);
    }

    #[test]
    fn reports_only_errors_of_the_parser() {
        for text in ["await 1; export {};", "function f() { await x; }", "break;", "const x;", "let a = 1, a = 2;", "class A { constructor(); }"] {
            assert!(!has_errors(text, Script::TS), "{text}");
        }
        for text in ["type A = { a: 1 b: 2 };", "type A = (a: 1) : 2;", "const class = 1;", "'a", "`${", "/a", "a ? b;"] {
            assert!(has_errors(text, Script::TS), "{text}");
        }
    }

    #[test]
    fn notes_text_that_was_skipped() {
        let allocator = Allocator::default();
        let parsed = parse(&allocator, "a; ) /** b */ function b() {}", Script::TS);
        assert_eq!(parsed.full_starts.get(&14), Some(&4));
    }

    #[test]
    fn reads_every_prefix_and_every_hole() {
        let text = "@d() export default class A<T> extends B<T> implements C { static #p?: X = `a${b}c`; get [x](): y { return <i>; } }
enum E { a = 1, 'b' } declare module 'm' { export * as n from 'o'; } type U = { readonly [k in keyof T]-?: T[k] } & (() => asserts a is b);
for await (const { a, ...b } of c?.[0]!.d(...e, async <T,>(f = 1) => f ?? g)) switch (h) { case 1: default: throw new.target }
const j = <a b={c} {...d}>\u{e9}{/* */}<e.f /></a>, k = /[/]\\//g, l = { m() {}, n, 'o': 1n, async *p() { yield* q } } as const;
import r, { type s as t } from 'u' with { v: 'w' }; label: do { x ||= y } while (z) if (1) {} else try {} catch {} finally {}";
        let check = |text: &str| {
            let allocator = Allocator::default();
            Tree::new(&parse(&allocator, text, Script { jsx: text.len().is_multiple_of(2), ..Script::TS }).program);
        };
        for (index, ch) in text.char_indices() {
            check(&text[..index]);
            check(&text[index..]);
            check(&format!("{}{}", &text[..index], &text[index + ch.len_utf8()..]));
        }
    }

    #[test]
    fn reads_deep_nesting() {
        // TypeScript itself fails for more than about 2000 parentheses or 14000 operators.
        let texts = [
            format!("const x = {}1{};", "(".repeat(3000), ")".repeat(3000)),
            format!("const x = {}", "[".repeat(3000)),
            format!("const x = 1{};", "+1".repeat(14000)),
            format!("a{};", ".b()".repeat(7000)),
            format!("type X = {}", "{a:".repeat(3000)),
        ];
        let run = move || {
            for text in &texts {
                let allocator = Allocator::default();
                Tree::new(&parse(&allocator, text, Script::TS).program);
            }
        };
        std::thread::Builder::new().stack_size(crate::PARSER_STACK).spawn(run).unwrap().join().unwrap();
    }
}
