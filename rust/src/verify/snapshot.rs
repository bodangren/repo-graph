//! Text snapshots of exported declarations, read from source files and proposed signatures.

use crate::js;
use crate::text::skip_trivia;
use crate::tree;
use crate::tsparse::{self, FullStarts, Script};
use oxc_allocator::Allocator;
use oxc_ast::ast::*;
use oxc_span::{GetSpan, Span};
use rustc_hash::{FxHashMap, FxHashSet};

/// One parameter of a function signature.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Param {
    pub name: String,
    /// The name is a destructuring pattern, whose text callers do not see.
    pub is_pattern: bool,
    pub is_optional: bool,
    pub is_rest: bool,
    pub type_text: String,
    pub default: String,
}

/// One call signature; every text is normalized, and an absent part is empty.
#[derive(Clone, Debug, PartialEq)]
pub struct Signature {
    pub type_params: String,
    pub params: Vec<Param>,
    pub return_type: String,
}

/// Text of one class or interface member.
#[derive(Clone, Debug, PartialEq)]
pub struct Member {
    pub text: String,
    pub is_optional: bool,
}

/// Public members by key, in source order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Members {
    keys: Vec<String>,
    by_key: FxHashMap<String, Member>,
}

impl Members {
    /// The member stored under a key.
    pub fn get(&self, key: &str) -> Option<&Member> {
        self.by_key.get(key)
    }

    /// Every key and member in source order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &Member)> {
        self.keys.iter().map(|key| (key.as_str(), &self.by_key[key]))
    }

    /// Add a member; repeated names get `#2`, `#3`, ... suffixes that accumulate.
    fn push(&mut self, mut key: String, member: Member) {
        let mut number = 2;
        while self.by_key.contains_key(&key) {
            key = format!("{key}#{number}");
            number += 1;
        }
        self.keys.push(key.clone());
        self.by_key.insert(key, member);
    }
}

/// Where the text of an [`Snapshot::Alias`] comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AliasKind {
    Type,
    Enum,
    Const,
    /// Free text that is no declaration, such as a bare type.
    Text,
}

/// The comparable parts of one declaration.
#[derive(Clone, Debug, PartialEq)]
pub enum Snapshot {
    Function { signatures: Vec<Signature>, body: String },
    Members { head: String, is_interface: bool, members: Members },
    Alias { kind: AliasKind, text: String, literal: Option<Members> },
}

/// Drop comments and collapse whitespace outside string and template literals.
pub fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut quote = None;
    let mut chars = text.chars().peekable();
    let push_space = |out: &mut String| {
        if !out.ends_with(' ') {
            out.push(' ');
        }
    };
    while let Some(ch) = chars.next() {
        if let Some(open) = quote {
            out.push(ch);
            if ch == '\\' {
                out.extend(chars.next());
            } else if ch == open {
                quote = None;
            }
            continue;
        }
        match ch {
            '\'' | '"' | '`' => {
                quote = Some(ch);
                out.push(ch);
            }
            '/' if chars.peek() == Some(&'/') => {
                chars.find(|next| *next == '\n');
                push_space(&mut out);
            }
            '/' if chars.peek() == Some(&'*') => {
                chars.next();
                let mut previous = ' ';
                chars.find(|next| std::mem::replace(&mut previous, *next) == '*' && *next == '/');
                push_space(&mut out);
            }
            _ if js::is_js_space(ch) => push_space(&mut out),
            _ => out.push(ch),
        }
    }
    let trimmed = js::trim(&out);
    if trimmed.len() == out.len() { out } else { trimmed.to_string() }
}

/// Read the snapshot of one exported declaration; `None` when the source does not export the name.
pub fn from_source(source: &str, name: &str) -> Option<Snapshot> {
    // Most files of a diff do not mention the name; an identifier can also be spelled with escapes.
    if !source.contains(name) && !source.contains("\\u") {
        return None;
    }
    let allocator = Allocator::default();
    // Every source is read as `.ts`, also one with JSX.
    let parsed = tree::parse(&allocator, "source.ts", source);
    Reader { source, full_starts: &parsed.full_starts }.declaration(&parsed.program, name, true)
}

/// Read a proposed declaration: a function signature, a full declaration with an optional
/// `export` keyword, or a bare type.
pub fn from_text(text: &str, name: &str) -> Snapshot {
    if let Some(signature) = parse_signature(text) {
        return Snapshot::Function { signatures: vec![signature], body: String::new() };
    }
    with_snippet(text, |reader, program| reader.declaration(program, name, false))
        .unwrap_or_else(|| Snapshot::Alias { kind: AliasKind::Text, text: normalize(text), literal: literal_members(text) })
}

/// Parse a function signature written as `(a: T) => R`, `(a: T): R`, or a function header.
fn parse_signature(text: &str) -> Option<Signature> {
    let text = js::trim(text);
    if text.is_empty() {
        return None;
    }
    let as_type = with_snippet(&format!("type __T = {text};"), |reader, program| match program.body.first() {
        Some(Statement::TSTypeAliasDeclaration(alias)) => reader.function_type(&alias.type_annotation),
        _ => None,
    });
    as_type.or_else(|| {
        [format!("declare function __f{text};"), format!("declare {text};"), format!("declare function {text};")].iter().find_map(|snippet| {
            with_snippet(snippet, |reader, program| match declared(program.body.first()?).0 {
                Declared::Function(function) => Some(reader.function(function)),
                _ => None,
            })
        })
    })
}

/// Members of an object type literal; `None` for any other text.
pub fn literal_members(type_text: &str) -> Option<Members> {
    with_snippet(&format!("type __T = {type_text};"), |reader, program| match program.body.first() {
        Some(Statement::TSTypeAliasDeclaration(alias)) => reader.literal(&alias.type_annotation),
        _ => None,
    })
}

/// Read a snippet that TypeScript parses without a syntax error.
fn with_snippet<T>(text: &str, read: impl FnOnce(&Reader, &Program) -> Option<T>) -> Option<T> {
    let allocator = Allocator::default();
    let parsed = tsparse::parse(&allocator, text, Script::TS);
    if parsed.has_errors { None } else { read(&Reader { source: text, full_starts: &parsed.full_starts }, &parsed.program) }
}

/// A top-level declaration that can become a snapshot.
enum Declared<'s, 'a> {
    Function(&'s Function<'a>),
    Variable(&'s VariableDeclaration<'a>),
    Class(&'s Class<'a>),
    Interface(&'s TSInterfaceDeclaration<'a>),
    TypeAlias(&'s TSTypeAliasDeclaration<'a>),
    Enum(&'s TSEnumDeclaration<'a>),
    Other,
}

/// The declaration of a statement and whether it has an `export` modifier.
fn declared<'s, 'a>(statement: &'s Statement<'a>) -> (Declared<'s, 'a>, bool) {
    let from_declaration = |declaration: &'s Declaration<'a>| match declaration {
        Declaration::FunctionDeclaration(function) => Declared::Function(function),
        Declaration::VariableDeclaration(variable) => Declared::Variable(variable),
        Declaration::ClassDeclaration(class) => Declared::Class(class),
        Declaration::TSInterfaceDeclaration(interface) => Declared::Interface(interface),
        Declaration::TSTypeAliasDeclaration(alias) => Declared::TypeAlias(alias),
        Declaration::TSEnumDeclaration(declaration) => Declared::Enum(declaration),
        _ => Declared::Other,
    };
    match statement {
        Statement::ExportNamedDeclaration(export) => (export.declaration.as_ref().map_or(Declared::Other, from_declaration), true),
        Statement::ExportDefaultDeclaration(export) => {
            let declaration = match &export.declaration {
                ExportDefaultDeclarationKind::FunctionDeclaration(function) => Declared::Function(function),
                ExportDefaultDeclarationKind::ClassDeclaration(class) => Declared::Class(class),
                ExportDefaultDeclarationKind::TSInterfaceDeclaration(interface) => Declared::Interface(interface),
                _ => Declared::Other,
            };
            (declaration, true)
        }
        other => (other.as_declaration().map_or(Declared::Other, from_declaration), false),
    }
}

/// Local names that `export { a, b as c }` statements export.
fn exported_locals<'a>(program: &Program<'a>) -> FxHashSet<&'a str> {
    let mut names = FxHashSet::default();
    for statement in &program.body {
        if let Statement::ExportNamedDeclaration(export) = statement
            && export.source.is_none()
        {
            names.extend(export.specifiers.iter().map(|specifier| specifier.local.name().as_str()));
        }
    }
    names
}

/// Reads normalized node text from the source.
struct Reader<'s> {
    source: &'s str,
    /// Every class member of a source with syntax errors, by its start.
    full_starts: &'s FullStarts,
}

impl Reader<'_> {
    fn raw(&self, span: Span) -> &str {
        &self.source[span.start as usize..span.end as usize]
    }

    fn text(&self, span: Span) -> String {
        normalize(self.raw(span))
    }

    fn annotation(&self, annotation: Option<&TSTypeAnnotation>) -> String {
        annotation.map_or_else(String::new, |annotation| self.text(annotation.type_annotation.span()))
    }

    fn type_params(&self, declaration: Option<&TSTypeParameterDeclaration>) -> String {
        let params: Vec<&str> = declaration.iter().flat_map(|list| &list.params).map(|param| self.raw(param.span)).collect();
        normalize(&params.join(", "))
    }

    fn signature(
        &self,
        type_params: Option<&TSTypeParameterDeclaration>,
        this_param: Option<&TSThisParameter>,
        params: &FormalParameters,
        return_type: Option<&TSTypeAnnotation>,
    ) -> Signature {
        let this = this_param.map(|param| Param {
            name: "this".into(),
            type_text: self.annotation(param.type_annotation.as_deref()),
            ..Param::default()
        });
        let named = params.items.iter().map(|param| Param {
            name: self.text(param.pattern.span()),
            is_pattern: !matches!(param.pattern, BindingPattern::BindingIdentifier(_)),
            is_optional: param.optional || param.initializer.is_some(),
            // A rest parameter that is not the last one is among the others.
            is_rest: self.raw(param.span).starts_with("..."),
            type_text: self.annotation(param.type_annotation.as_deref()),
            default: param.initializer.as_ref().map_or_else(String::new, |value| self.text(value.span())),
        });
        let rest = params.rest.as_ref().map(|param| Param {
            name: self.text(param.rest.argument.span()),
            is_pattern: !matches!(param.rest.argument, BindingPattern::BindingIdentifier(_)),
            // oxc drops the invalid `?` of a rest parameter.
            is_optional: self.source[skip_trivia(self.source, param.rest.argument.span().end as usize)..].starts_with('?'),
            is_rest: true,
            type_text: self.annotation(param.type_annotation.as_deref()),
            default: String::new(),
        });
        Signature {
            type_params: self.type_params(type_params),
            params: this.into_iter().chain(named).chain(rest).collect(),
            return_type: self.annotation(return_type),
        }
    }

    fn function(&self, function: &Function) -> Signature {
        self.signature(
            function.type_parameters.as_deref(),
            function.this_param.as_deref(),
            &function.params,
            function.return_type.as_deref(),
        )
    }

    fn function_type(&self, annotation: &TSType) -> Option<Signature> {
        let TSType::TSFunctionType(function) = annotation else { return None };
        Some(self.signature(
            function.type_parameters.as_deref(),
            function.this_param.as_deref(),
            &function.params,
            Some(&function.return_type),
        ))
    }

    fn literal(&self, annotation: &TSType) -> Option<Members> {
        let TSType::TSTypeLiteral(literal) = annotation else { return None };
        Some(self.type_members(&literal.members))
    }

    /// Snapshot of the first matching declaration; a function collects all its overloads.
    fn declaration(&self, program: &Program, name: &str, needs_export: bool) -> Option<Snapshot> {
        let is_exported_local = !needs_export || exported_locals(program).contains(name);
        let mut functions: Vec<&Function> = Vec::new();
        for statement in &program.body {
            let (declaration, has_export) = declared(statement);
            if !has_export && !is_exported_local {
                continue;
            }
            let is_named = |id: &BindingIdentifier| id.name == name;
            match declaration {
                Declared::Function(function) if function.id.as_ref().is_some_and(is_named) => functions.push(function),
                Declared::Variable(variable) => {
                    let found = variable
                        .declarations
                        .iter()
                        .find(|declarator| matches!(&declarator.id, BindingPattern::BindingIdentifier(id) if id.name == name));
                    if let Some(declarator) = found {
                        return Some(self.variable(declarator));
                    }
                }
                Declared::Class(class) => {
                    if let Some(id) = class.id.as_ref().filter(|id| is_named(id)) {
                        let head = self.text(Span::new(id.span.start, class.body.span.start));
                        return Some(Snapshot::Members {
                            head: format!("{}class {head}", if class.r#abstract { "abstract " } else { "" }),
                            is_interface: false,
                            members: self.class_members(&class.body),
                        });
                    }
                }
                Declared::Interface(interface) if is_named(&interface.id) => {
                    let head = self.text(Span::new(interface.id.span.start, interface.body.span.start));
                    return Some(Snapshot::Members {
                        head: format!("interface {head}"),
                        is_interface: true,
                        members: self.type_members(&interface.body.body),
                    });
                }
                Declared::TypeAlias(alias) if is_named(&alias.id) => {
                    let text = self.text(alias.type_annotation.span());
                    return Some(match &alias.type_parameters {
                        Some(params) => Snapshot::Alias {
                            kind: AliasKind::Type,
                            text: format!("<{}> {text}", self.type_params(Some(params))),
                            literal: None,
                        },
                        None => Snapshot::Alias { kind: AliasKind::Type, text, literal: self.literal(&alias.type_annotation) },
                    });
                }
                Declared::Enum(declaration) if is_named(&declaration.id) => {
                    let members: Vec<&str> = declaration.body.members.iter().map(|member| self.raw(member.span)).collect();
                    let keyword = if declaration.r#const { "const enum" } else { "enum" };
                    let text = normalize(&format!("{keyword} {{ {} }}", members.join(", ")));
                    return Some(Snapshot::Alias { kind: AliasKind::Enum, text, literal: None });
                }
                _ => {}
            }
        }
        self.overloads(&functions)
    }

    fn overloads(&self, functions: &[&Function]) -> Option<Snapshot> {
        let implementation = functions.iter().find_map(|function| function.body.as_ref());
        let has_overloads = functions.iter().any(|function| function.body.is_none());
        let signatures: Vec<Signature> =
            functions.iter().filter(|function| !has_overloads || function.body.is_none()).map(|function| self.function(function)).collect();
        (!signatures.is_empty())
            .then(|| Snapshot::Function { signatures, body: implementation.map_or_else(String::new, |body| self.text(body.span)) })
    }

    fn variable(&self, declarator: &VariableDeclarator) -> Snapshot {
        let constant = |text: String| Snapshot::Alias { kind: AliasKind::Const, text, literal: None };
        if let Some(annotation) = declarator.type_annotation.as_deref() {
            return match self.function_type(&annotation.type_annotation) {
                Some(signature) => Snapshot::Function { signatures: vec![signature], body: String::new() },
                None => constant(self.annotation(Some(annotation))),
            };
        }
        match &declarator.init {
            Some(Expression::FunctionExpression(function)) => Snapshot::Function {
                signatures: vec![self.function(function)],
                body: function.body.as_ref().map_or_else(String::new, |body| self.text(body.span)),
            },
            Some(Expression::ArrowFunctionExpression(arrow)) => {
                let body = match arrow.body.statements.first() {
                    Some(Statement::ExpressionStatement(statement)) if arrow.expression => statement.expression.span(),
                    _ => arrow.body.span,
                };
                let signature = self.signature(arrow.type_parameters.as_deref(), None, &arrow.params, arrow.return_type.as_deref());
                Snapshot::Function { signatures: vec![signature], body: self.text(body) }
            }
            Some(value) => constant(self.text(value.span())),
            None => constant(String::new()),
        }
    }

    /// Text of a member up to `end`, without a trailing `=`, `;`, or `,`.
    fn member(&self, start: u32, end: u32, is_optional: bool) -> Member {
        let mut text = self.text(Span::new(start, end));
        if let Some(rest) = text.strip_suffix('=') {
            text.truncate(rest.trim_end_matches(js::is_js_space).len());
        }
        if text.ends_with([';', ',']) {
            text.pop();
        }
        Member { text, is_optional }
    }

    fn type_members(&self, members: &[TSSignature]) -> Members {
        let mut result = Members::default();
        for member in members {
            let (key, is_optional) = match member {
                TSSignature::TSPropertySignature(property) => (self.property_key(&property.key, property.computed), property.optional),
                TSSignature::TSMethodSignature(method) => (self.property_key(&method.key, method.computed), method.optional),
                TSSignature::TSIndexSignature(_) => ("IndexSignature".into(), false),
                TSSignature::TSCallSignatureDeclaration(_) => ("CallSignature".into(), false),
                TSSignature::TSConstructSignatureDeclaration(_) => ("ConstructSignature".into(), false),
            };
            let span = member.span();
            // An invalid `private` modifier hides a type member too, and oxc keeps no trace of it.
            let modifiers = match member {
                TSSignature::TSPropertySignature(property) => self.raw(Span::new(span.start, property.key.span().start)),
                TSSignature::TSMethodSignature(method) => self.raw(Span::new(span.start, method.key.span().start)),
                _ => "",
            };
            if !modifiers.split_whitespace().any(|word| word == "private") {
                result.push(key, self.member(span.start, span.end, is_optional));
            }
        }
        result
    }

    /// Source text of a member name; a computed name includes its brackets.
    fn property_key(&self, key: &PropertyKey, is_computed: bool) -> String {
        tree::name_text(self.source, key.span(), is_computed).to_string()
    }

    /// Members that a consumer can see. TypeScript also counts stray semicolons as members.
    fn class_members(&self, body: &ClassBody) -> Members {
        let mut result = Members::default();
        let mut position = body.span.start as usize + 1;
        let push_semicolons = |start: usize, end: usize, result: &mut Members| {
            for _ in 0..self.semicolons(start, end) {
                result.push("SemicolonClassElement".into(), Member { text: String::new(), is_optional: false });
            }
        };
        for element in &body.body {
            push_semicolons(position, element.span().start as usize, &mut result);
            position = element.span().end as usize;
            if let Some((key, member)) = self.class_member(element) {
                result.push(key, member);
            }
        }
        push_semicolons(position, body.span.end as usize, &mut result);
        result
    }

    /// Number of stray semicolons between two class members.
    fn semicolons(&self, start: usize, end: usize) -> usize {
        let is_semicolon = |position: usize| self.source.as_bytes().get(position) == Some(&b';');
        if !self.full_starts.is_empty() {
            // Skipped text can be between the members.
            return self.full_starts.keys().filter(|key| (start..end).contains(&(**key as usize)) && is_semicolon(**key as usize)).count();
        }
        let next = |position: usize| Some(skip_trivia(self.source, position)).filter(|position| is_semicolon(*position));
        std::iter::successors(next(start), |position| next(position + 1)).count()
    }

    /// Key and text of a class element, or `None` for a private one.
    fn class_member(&self, element: &ClassElement) -> Option<(String, Member)> {
        const PRIVATE: Option<TSAccessibility> = Some(TSAccessibility::Private);
        let span = element.span();
        // A member without a type annotation has an inferred type, so its body or value counts.
        let value_start = |value: Option<&Expression>, is_annotated: bool| {
            value.filter(|_| is_annotated).map_or(span.end, |value| value.span().start)
        };
        let (key, is_static, end, is_optional) = match element {
            ClassElement::StaticBlock(_) => {
                let brace = self.raw(span).find('{').map_or(span.end, |index| span.start + index as u32);
                ("ClassStaticBlockDeclaration".into(), false, brace, false)
            }
            ClassElement::TSIndexSignature(signature) => ("IndexSignature".into(), signature.r#static, span.end, false),
            ClassElement::MethodDefinition(method) => {
                if method.accessibility == PRIVATE || method.key.is_private_identifier() {
                    return None;
                }
                let is_constructor = matches!(method.kind, MethodDefinitionKind::Constructor | MethodDefinitionKind::Method)
                    && !method.computed
                    && !method.value.generator
                    && method.key.is_specific_static_name("constructor");
                let key = if is_constructor { "Constructor".into() } else { self.property_key(&method.key, method.computed) };
                let is_inferred = !is_constructor && method.kind != MethodDefinitionKind::Set && method.value.return_type.is_none();
                let end = method.value.body.as_ref().filter(|_| !is_inferred).map_or(span.end, |body| body.span.start);
                (key, method.r#static, end, method.optional)
            }
            ClassElement::PropertyDefinition(property) => {
                if property.accessibility == PRIVATE || property.key.is_private_identifier() {
                    return None;
                }
                let end = value_start(property.value.as_ref(), property.type_annotation.is_some());
                (self.property_key(&property.key, property.computed), property.r#static, end, property.optional)
            }
            ClassElement::AccessorProperty(property) => {
                if property.accessibility == PRIVATE || property.key.is_private_identifier() {
                    return None;
                }
                let end = value_start(property.value.as_ref(), property.type_annotation.is_some());
                (self.property_key(&property.key, property.computed), property.r#static, end, false)
            }
        };
        Some((format!("{}{key}", if is_static { "static " } else { "" }), self.member(span.start, end, is_optional)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(source: &str) -> Vec<String> {
        match from_source(source, "X") {
            Some(Snapshot::Members { members, .. }) => members.iter().map(|(key, _)| key.to_string()).collect(),
            other => panic!("unexpected snapshot {other:?}"),
        }
    }

    #[test]
    fn normalizes_outside_literals() {
        assert_eq!(normalize(" a  /* x */ b // y\n 'c  d' `e\n f` \"\\\"  \" "), "a b 'c  d' `e\n f` \"\\\"  \"");
    }

    #[test]
    fn class_members_have_typescript_keys() {
        let source = "export class X { constructor() {} m(): 1; m(a?: 1): 1 { return 1 }; private p = 1; #q = 2;
            static s = 3; static { a(); } [k: string]: any; get constructor() { return 1 } ['c'] = 1 }";
        assert_eq!(
            keys(source),
            [
                "Constructor",
                "m",
                "m#2",
                "SemicolonClassElement",
                "static s",
                "ClassStaticBlockDeclaration",
                "IndexSignature",
                "constructor",
                "['c']"
            ]
        );
        assert_eq!(keys("export interface X { m(): 1; m(a: 1): 1; m(a: 2): 1; (): void; new (): X }")[..4], ["m", "m#2", "m#2#3", "CallSignature"]);
    }

    #[test]
    fn finds_exports_only() {
        assert!(from_source("function f() {}", "f").is_none());
        assert!(from_source("function f() {}\nexport { f as g };", "f").is_some());
        assert!(from_source("export { f } from './f'; function f() {}", "f").is_none());
        assert!(from_source("export default class f {}", "f").is_some());
    }

    #[test]
    fn reads_jsx_and_repairs_broken_sources() {
        assert!(from_source("export const f = () => <div>{a}</div>;", "f").is_some());
        let broken = "export function f(a: 1): 1 { return a +; }\nexport function g(): 2 { return 2; }";
        assert_eq!(from_source(broken, "g"), from_source("export function g(): 2 { return 2; }", "g"));
        assert!(matches!(from_source(broken, "f"), Some(Snapshot::Function { body, .. }) if body == "{ return a +; }"));
        assert!(from_source("export function f() { if (a) {", "f").is_some());
    }

    #[test]
    fn rejects_signatures_with_syntax_errors() {
        for text in ["(a: 1) , void", "({ a }: { a: 1 b: 2 }) => void", "(a: 1", "(a: 'x) => void", "async function (a: 1): void"] {
            assert!(parse_signature(text).is_none(), "{text}");
        }
        for text in ["(a: 1): 2", "core<T>(a: T): T", "export default function (a: 1) {}", "async function f(): 1", "(this: X, a: 1) => 2"] {
            assert!(parse_signature(text).is_some(), "{text}");
        }
    }
}
