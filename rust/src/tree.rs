//! A flat pre-order view of an oxc AST with TypeScript's node boundaries.

use crate::text::{is_line_break, skip_trivia};
use crate::tsparse::{self, FullStarts, Script};
use oxc_allocator::Allocator;
use oxc_ast::AstKind;
use oxc_ast::ast::*;
use oxc_ast_visit::Visit;
use oxc_parser::{ParseOptions, Parser};
use oxc_span::{GetSpan, Span};
use oxc_syntax::node::NodeId;
use oxc_syntax::operator::{BinaryOperator, LogicalOperator};
use std::panic::{AssertUnwindSafe, catch_unwind};

/// One AST node; its descendants are the entries up to `end`.
pub struct Entry<'a> {
    pub kind: AstKind<'a>,
    pub parent: u32,
    pub end: u32,
}

/// All nodes of one file in pre-order. Each node's `node_id` is its index.
#[derive(Default)]
pub struct Tree<'a> {
    pub entries: Vec<Entry<'a>>,
    /// Call expressions, including dynamic imports, in pre-order.
    pub calls: Vec<u32>,
    /// `import("...")` types in pre-order.
    pub import_types: Vec<u32>,
    /// JSX elements in pre-order.
    pub elements: Vec<u32>,
    /// Tagged templates in pre-order.
    pub tagged: Vec<u32>,
    /// Property accesses in pre-order.
    pub accesses: Vec<u32>,
    /// Branching nodes that count toward complexity.
    pub branches: Vec<u32>,
    /// The text can have a syntax error that oxc does not report: two type members without a separator, or comparisons
    /// that TypeScript reads as type arguments.
    is_misread: bool,
}

struct Builder<'a> {
    source: &'a str,
    is_typescript: bool,
    tree: Tree<'a>,
    stack: Vec<u32>,
    /// Operators that can open and close type arguments: the index of their statement and their position.
    opening: Vec<(u32, usize)>,
    closing: Vec<(u32, usize)>,
}

impl Builder<'_> {
    /// Note a comparison or shift that can be a part of type arguments.
    ///
    /// For `f<<x, y>>(z)`, TypeScript keeps the type arguments and reports errors in them, but oxc goes back and reads operators.
    fn note_angle(&mut self, binary: &BinaryExpression) {
        let (list, len) = match binary.operator {
            BinaryOperator::LessThan | BinaryOperator::ShiftLeft => (&mut self.opening, 0),
            BinaryOperator::GreaterThan => (&mut self.closing, 1),
            BinaryOperator::ShiftRight => (&mut self.closing, 2),
            BinaryOperator::ShiftRightZeroFill => (&mut self.closing, 3),
            _ => return,
        };
        let operator = skip_trivia(self.source, binary.left.span().end as usize);
        let next = skip_trivia(self.source, operator + len);
        // Before any other token, TypeScript does not take a `>` as the end of type arguments either.
        let can_close = || self.source[next..].starts_with(['(', '`']) || self.source[operator + len..next].contains(is_line_break);
        if len == 0 || can_close() {
            let is_statement = |index: &&u32| {
                let kind = self.tree.entries[**index as usize].kind;
                kind.is_statement() || kind.is_declaration()
            };
            list.push((self.stack.iter().rev().find(is_statement).copied().unwrap_or(0), operator));
        }
    }

    fn has_type_arguments(&self) -> bool {
        self.closing.iter().any(|(statement, end)| self.opening.iter().any(|(other, start)| other == statement && start < end))
    }

    fn check_members(&mut self, members: &[TSSignature]) {
        let is_separator = |ch: char| matches!(ch, ',' | ';');
        self.tree.is_misread |= members.windows(2).any(|pair| {
            let (end, start) = (pair[0].span().end as usize, pair[1].span().start as usize);
            let gap = &self.source[end..start];
            !self.source[..end].ends_with(is_separator)
                && !gap.contains(is_line_break)
                && !self.source[skip_trivia(self.source, end)..].starts_with(is_separator)
        });
    }
}

impl<'a> Visit<'a> for Builder<'a> {
    fn enter_node(&mut self, kind: AstKind<'a>) {
        let index = self.tree.entries.len() as u32;
        kind.set_node_id(NodeId::from_usize(index as usize));
        self.tree.entries.push(Entry { kind, parent: self.stack.last().copied().unwrap_or(0), end: 0 });
        self.stack.push(index);
        match kind {
            AstKind::CallExpression(_) | AstKind::ImportExpression(_) => self.tree.calls.push(index),
            AstKind::TSImportType(_) => self.tree.import_types.push(index),
            AstKind::JSXElement(_) => self.tree.elements.push(index),
            AstKind::TaggedTemplateExpression(_) => self.tree.tagged.push(index),
            AstKind::StaticMemberExpression(_) | AstKind::PrivateFieldExpression(_) => self.tree.accesses.push(index),
            AstKind::IfStatement(_)
            | AstKind::SwitchStatement(_)
            | AstKind::ForStatement(_)
            | AstKind::ForInStatement(_)
            | AstKind::ForOfStatement(_)
            | AstKind::WhileStatement(_)
            | AstKind::DoWhileStatement(_)
            | AstKind::CatchClause(_)
            | AstKind::ConditionalExpression(_) => self.tree.branches.push(index),
            AstKind::BinaryExpression(binary) if self.is_typescript => self.note_angle(binary),
            AstKind::TSInterfaceBody(body) => self.check_members(&body.body),
            AstKind::TSTypeLiteral(literal) => self.check_members(&literal.members),
            AstKind::LogicalExpression(logical) if logical.operator != LogicalOperator::Coalesce => self.tree.branches.push(index),
            _ => {}
        }
    }

    fn leave_node(&mut self, _kind: AstKind<'a>) {
        let index = self.stack.pop().unwrap_or(0);
        self.tree.entries[index as usize].end = self.tree.entries.len() as u32;
    }
}

impl<'a> Tree<'a> {
    /// Flatten a parsed program.
    pub fn new(program: &Program<'a>) -> Self {
        let mut builder = Builder {
            source: program.source_text,
            is_typescript: program.source_type.is_typescript(),
            tree: Tree::default(),
            stack: Vec::new(),
            opening: Vec::new(),
            closing: Vec::new(),
        };
        builder.tree.entries.reserve(program.source_text.len() / 12);
        builder.visit_program(program);
        builder.tree.is_misread |= builder.has_type_arguments();
        builder.tree
    }

    /// Entries of `list` that are strict descendants of `ancestor`.
    pub fn within<'t>(&self, list: &'t [u32], ancestor: u32) -> &'t [u32] {
        let end = self.entries[ancestor as usize].end;
        let from = list.partition_point(|index| *index <= ancestor);
        let to = list.partition_point(|index| *index < end);
        &list[from..to.max(from)]
    }

    /// Parent as TypeScript sees it: optional chains have no node of their own.
    pub fn parent(&self, index: u32) -> Option<u32> {
        let mut current = index;
        while current != 0 {
            current = self.entries[current as usize].parent;
            if !matches!(self.entries[current as usize].kind, AstKind::ChainExpression(_)) {
                return Some(current);
            }
        }
        None
    }

    /// Node at an index.
    pub fn kind(&self, index: u32) -> AstKind<'a> {
        self.entries[index as usize].kind
    }
}

/// Index of a node after [`Tree::new`] has numbered it.
pub fn index_of(node_id: &std::cell::Cell<NodeId>) -> u32 {
    node_id.get().index() as u32
}

/// A parsed file.
pub struct Source<'a> {
    /// In the allocator, because a [`Tree`] points into it.
    pub program: &'a Program<'a>,
    /// Real full starts of the statements and class members of a file with syntax errors, where skipped text can be before a node.
    /// Empty if every full start is the end of the previous node.
    pub full_starts: FullStarts,
}

/// Parse a file like [`parse_tree`], for callers that need only the program.
pub fn parse<'a>(allocator: &'a Allocator, path: &str, text: &'a str) -> Source<'a> {
    parse_tree(allocator, path, text).0
}

/// Parse a file like TypeScript does for its extension. A file with syntax errors gives the tree that TypeScript recovers.
pub fn parse_tree<'a>(allocator: &'a Allocator, path: &str, text: &'a str) -> (Source<'a>, Tree<'a>) {
    let script = Script::of(path);
    if let Some((program, tree)) = parse_accepted(allocator, text, script) {
        return (Source { program, full_starts: FullStarts::default() }, tree);
    }
    let recovered = tsparse::parse(allocator, text, script);
    let program: &'a Program<'a> = allocator.alloc(recovered.program);
    let tree = Tree::new(program);
    (Source { program, full_starts: recovered.full_starts }, tree)
}

/// Parse a text with oxc; `None` if TypeScript can have another tree for it.
pub fn parse_accepted<'a>(allocator: &'a Allocator, text: &'a str, script: Script) -> Option<(&'a Program<'a>, Tree<'a>)> {
    let options = ParseOptions { allow_return_outside_function: true, ..ParseOptions::default() };
    let parse = || Parser::new(allocator, text, script.source_type()).with_options(options).parse();
    // In debug builds, an assertion of oxc fails after some fatal errors in ambient code, such as an extra `}` in a `.d.ts` file.
    let parsed = catch_unwind(AssertUnwindSafe(parse)).ok()?;
    // `<!--` and `-->` start comments in oxc, but not in TypeScript.
    let has_html_comment = || parsed.program.comments.iter().any(|comment| !text[comment.span.start as usize..].starts_with('/'));
    if parsed.panicked || !parsed.diagnostics.is_empty() || has_html_comment() {
        return None;
    }
    let program: &'a Program<'a> = allocator.alloc(parsed.program);
    let tree = Tree::new(program);
    (!tree.is_misread).then_some((program, tree))
}

/// An expression without the optional-chain wrapper that TypeScript does not have.
pub enum Plain<'e, 'a> {
    Call(&'e CallExpression<'a>),
    Static(&'e StaticMemberExpression<'a>),
    Private(&'e PrivateFieldExpression<'a>),
    Other(&'e Expression<'a>),
}

/// Look through an optional-chain wrapper.
pub fn plain<'e, 'a>(expression: &'e Expression<'a>) -> Plain<'e, 'a> {
    match expression {
        Expression::ChainExpression(chain) => match &chain.expression {
            ChainElement::CallExpression(call) => Plain::Call(call),
            ChainElement::TSNonNullExpression(_) | ChainElement::ComputedMemberExpression(_) => Plain::Other(expression),
            ChainElement::StaticMemberExpression(member) => Plain::Static(member),
            ChainElement::PrivateFieldExpression(member) => Plain::Private(member),
        },
        Expression::CallExpression(call) => Plain::Call(call),
        Expression::StaticMemberExpression(member) => Plain::Static(member),
        Expression::PrivateFieldExpression(member) => Plain::Private(member),
        other => Plain::Other(other),
    }
}

/// Decoded value of a string literal expression.
pub fn string_value<'a>(expression: &Expression<'a>) -> Option<&'a str> {
    match expression {
        Expression::StringLiteral(literal) => Some(literal.value.as_str()),
        _ => None,
    }
}

/// Decoded value of a template without substitutions.
pub fn plain_template_value<'a>(expression: &Expression<'a>) -> Option<&'a str> {
    match expression {
        Expression::TemplateLiteral(template) if template.expressions.is_empty() => {
            template.quasis.first().map(|quasi| quasi.value.cooked.as_ref().unwrap_or(&quasi.value.raw).as_str())
        }
        _ => None,
    }
}

/// Source text of a member name, brackets included for a computed name. A file with syntax errors can lack the closing one.
pub fn name_text(source: &str, key: Span, computed: bool) -> &str {
    let (mut start, mut end) = (key.start as usize, key.end as usize);
    if computed {
        start = source[..start].rfind('[').unwrap_or(start);
        let close = skip_trivia(source, end);
        if source[close..].starts_with(']') {
            end = close + 1;
        }
    }
    &source[start..end]
}

/// Property accesses `a.b.c` as `(names after the root, root identifier)`.
pub fn property_chain<'a>(expression: &Expression<'a>) -> Option<(Vec<String>, Option<&'a str>)> {
    let mut parts = Vec::new();
    let mut current = plain(expression);
    loop {
        let object = match current {
            Plain::Static(member) => {
                parts.push(member.property.name.to_string());
                &member.object
            }
            Plain::Private(member) => {
                parts.push(format!("#{}", member.field.name));
                &member.object
            }
            Plain::Other(Expression::Identifier(identifier)) if !parts.is_empty() => {
                parts.reverse();
                return Some((parts, Some(identifier.name.as_str())));
            }
            _ if parts.is_empty() => return None,
            _ => {
                parts.reverse();
                return Some((parts, None));
            }
        };
        current = plain(object);
    }
}

/// The declaration a top-level statement holds, with its TypeScript start offset.
pub enum TopLevel<'s, 'a> {
    Function(&'s Function<'a>),
    Class(&'s Class<'a>),
    Interface(&'s TSInterfaceDeclaration<'a>),
    TypeAlias(&'s TSTypeAliasDeclaration<'a>),
    Variable(&'s VariableDeclaration<'a>),
    Other,
}

/// One top-level statement with its export state and boundaries.
pub struct Item<'s, 'a> {
    pub declaration: TopLevel<'s, 'a>,
    /// End of the previous token, where leading comments start.
    pub full_start: u32,
    pub span: Span,
    pub has_export: bool,
    pub has_default: bool,
}

/// Classify the top-level statements of a parsed file, with the full starts that TypeScript gives them.
pub fn recovered_top_level<'a>(source: &Source<'a>) -> Vec<Item<'a, 'a>> {
    let mut items = top_level(source.program);
    for item in &mut items {
        item.full_start = source.full_starts.get(&item.span.start).copied().unwrap_or(item.full_start);
    }
    items
}

/// Classify the top-level statements of a program.
pub fn top_level<'s, 'a>(program: &'s Program<'a>) -> Vec<Item<'s, 'a>> {
    let mut previous = program.directives.last().map_or(0, |directive| directive.span.end);
    let mut items = Vec::with_capacity(program.body.len());
    for statement in &program.body {
        let mut span = statement.span();
        let (declaration, has_export, has_default) = match statement {
            Statement::ExportNamedDeclaration(export) => {
                (export.declaration.as_ref().map_or(TopLevel::Other, from_declaration), export.declaration.is_some(), false)
            }
            Statement::ExportDefaultDeclaration(export) => match &export.declaration {
                ExportDefaultDeclarationKind::FunctionDeclaration(function) => (TopLevel::Function(function), true, true),
                ExportDefaultDeclarationKind::ClassDeclaration(class) => (TopLevel::Class(class), true, true),
                ExportDefaultDeclarationKind::TSInterfaceDeclaration(interface) => (TopLevel::Interface(interface), true, true),
                _ => (TopLevel::Other, false, false),
            },
            other => (other.as_declaration().map_or(TopLevel::Other, from_declaration), false, false),
        };
        if let TopLevel::Class(class) = &declaration
            && let Some(decorator) = class.decorators.first()
        {
            span.start = span.start.min(decorator.span.start);
        }
        let end = span.end;
        items.push(Item { declaration, full_start: previous, span, has_export, has_default });
        previous = end;
    }
    items
}

fn from_declaration<'s, 'a>(declaration: &'s Declaration<'a>) -> TopLevel<'s, 'a> {
    match declaration {
        Declaration::FunctionDeclaration(function) => TopLevel::Function(function),
        Declaration::ClassDeclaration(class) => TopLevel::Class(class),
        Declaration::TSInterfaceDeclaration(interface) => TopLevel::Interface(interface),
        Declaration::TSTypeAliasDeclaration(alias) => TopLevel::TypeAlias(alias),
        Declaration::VariableDeclaration(variable) => TopLevel::Variable(variable),
        _ => TopLevel::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_type_members_without_separator() {
        let is_joined = |text: &str| {
            let allocator = Allocator::default();
            let parsed = Parser::new(&allocator, text, Script::TS.source_type()).parse();
            assert!(parsed.diagnostics.is_empty(), "{text}");
            Tree::new(&parsed.program).is_misread
        };
        for text in ["interface I { score number; }", "let a: { b: string string };", "interface I { a: 1 /* ; */ b: 2 }"] {
            assert!(is_joined(text), "{text}");
        }
        for text in ["interface I { a: 1; b: 2, c(): 3\n d: 4 }", "let a: { b: 1 /*\n*/ c: 2 };", "type T = { a: 1 /* x */ ; b: 2 }"] {
            assert!(!is_joined(text), "{text}");
        }
    }

    #[test]
    fn root_of_the_tree_stays_valid() {
        for text in ["#!/usr/bin/env node\nlet a;", "#!/usr/bin/env node\nlet a = ;"] {
            let allocator = Allocator::default();
            let (source, tree) = parse_tree(&allocator, "/a.ts", text);
            assert!(matches!(tree.kind(0), AstKind::Program(program) if std::ptr::eq(program, source.program)), "{text}");
        }
    }

    #[test]
    fn rejects_texts_that_typescript_reads_differently() {
        let is_accepted = |text: &str, script: Script| parse_accepted(&Allocator::default(), text, script).is_some();
        let declaration = Script { declaration: true, ..Script::TS };
        assert!(is_accepted("/* <!-- */ let a; // -->", Script::TS));
        assert!(is_accepted("g(f<<x, y>>(z))", Script::JS));
        assert!(is_accepted("a << b; c > (d); let e = a < b && c > d;", Script::TS));
        assert!(is_accepted("declare module 'm' { interface A { a: 1 } }", declaration));
        for text in ["<!-- a", "a\n--> b", "interface A { a b }", "f<<z.infer<typeof s>>({})", "g(f<<x, y>>(z))"] {
            assert!(!is_accepted(text, Script::TS), "{text}");
        }
    }

    #[test]
    fn keeps_declarations_after_an_extra_brace_in_ambient_code() {
        let allocator = Allocator::default();
        let text = "import { a } from 'b';\ntype S = typeof a.S;\ndeclare module 'm' {\n  interface U {\n    r?: string;\n  }}\n}\ninterface V {}\n";
        let (source, _) = parse_tree(&allocator, "/a.d.ts", text);
        let items = recovered_top_level(&source);
        assert!(matches!(items.last().map(|item| &item.declaration), Some(TopLevel::Interface(interface)) if interface.id.name == "V"));
    }
}
