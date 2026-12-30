//! The positions of a file that use a type, and the type names that an inner scope hides.
//!
//! `README.md` describes the type edges.

use crate::link::Root;
use crate::scope;
use crate::tree::Tree;
use oxc_ast::AstKind;
use oxc_ast::ast::{ClassType, TSTypeQueryExprName};
use oxc_span::{GetSpan, Span};
use rustc_hash::FxHashMap;
use std::ops::Range;

/// How a position uses a name.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Position {
    /// A type reference.
    Type,
    /// `typeof name`.
    Typeof,
    /// `class A implements B`.
    Implements,
    /// `interface A extends B`.
    Extends,
    /// `class A extends B`.
    Superclass,
}

impl Position {
    /// Type of the edge or of the unresolved row.
    pub fn edge(self) -> &'static str {
        match self {
            Position::Type | Position::Typeof => "uses_type",
            Position::Implements => "implements",
            Position::Extends | Position::Superclass => "extends",
        }
    }

    pub fn is_heritage(self) -> bool {
        matches!(self, Position::Implements | Position::Extends | Position::Superclass)
    }

    /// Whether the name is one of value space.
    pub fn is_value(self) -> bool {
        matches!(self, Position::Typeof | Position::Superclass)
    }
}

/// Use of a name in a type position, resolved after every file is scanned.
pub struct TypeUse {
    pub position: Position,
    /// Index in [`crate::extract::FileGraph::owners`], or [`crate::extract::FILE_OWNER`].
    pub owner: u32,
    /// Where the written name stands in [`crate::extract::FileGraph::call_text`].
    pub name: Range<u32>,
    /// What the first name stands for, when that is not the module scope. `import("./m").T` has its module here.
    pub root: Option<Box<Root>>,
}

/// One position in the text of a file.
pub struct Site<'a> {
    pub position: Position,
    /// Entry of the node that holds the name.
    pub index: u32,
    /// The written name, without type arguments.
    pub name: Span,
    /// Specifier of `import("...").name`.
    pub import: Option<&'a str>,
}

/// Every position of a file, in source order.
pub fn sites<'t, 'a>(tree: &'t Tree<'a>) -> impl Iterator<Item = Site<'a>> + 't {
    tree.entries.iter().enumerate().filter_map(|(index, entry)| {
        let index = index as u32;
        let site = |position, name| Some(Site { position, index, name, import: None });
        match entry.kind {
            AstKind::TSTypeReference(reference) => site(Position::Type, reference.type_name.span()),
            AstKind::TSClassImplements(clause) => site(Position::Implements, clause.expression.span()),
            AstKind::TSInterfaceHeritage(clause) => site(Position::Extends, clause.expression.span()),
            AstKind::Class(class) => site(Position::Superclass, class.super_class.as_ref()?.span()),
            AstKind::TSTypeQuery(query) if !matches!(query.expr_name, TSTypeQueryExprName::TSImportType(_)) => {
                site(Position::Typeof, query.expr_name.span())
            }
            AstKind::TSImportType(import) => {
                let end = import.qualifier.as_ref()?.span().end;
                let is_typeof = matches!(tree.kind(entry.parent), AstKind::TSTypeQuery(_));
                let position = if is_typeof { Position::Typeof } else { Position::Type };
                let name = Span::new(import.span.start, end);
                Some(Site { position, index, name, import: Some(import.source.value.as_str()) })
            }
            _ => None,
        }
    })
}

/// The type names that a type parameter, an `infer`, a mapped key, or a local declaration binds, each with the entry
/// that it is visible in.
pub struct Hidden<'a> {
    names: FxHashMap<&'a str, Vec<u32>>,
}

impl<'a> Hidden<'a> {
    pub fn new(tree: &Tree<'a>) -> Self {
        let mut names: FxHashMap<&'a str, Vec<u32>> = FxHashMap::default();
        for (index, entry) in tree.entries.iter().enumerate() {
            let index = index as u32;
            // A declaration of the module itself is not hidden: the resolution finds it.
            let local = |at: u32| (at != 0).then_some(at);
            let declared = match entry.kind {
                AstKind::TSTypeParameter(parameter) => {
                    let at = if matches!(tree.kind(entry.parent), AstKind::TSInferType(_)) {
                        conditional(tree, index)
                    } else {
                        tree.entries[entry.parent as usize].parent
                    };
                    Some((parameter.name.name.as_str(), at))
                }
                AstKind::TSMappedType(mapped) => Some((mapped.key.name.as_str(), index)),
                AstKind::TSTypeAliasDeclaration(alias) => local(scope::scope(tree, index, false)).map(|at| (alias.id.name.as_str(), at)),
                AstKind::TSInterfaceDeclaration(interface) => {
                    local(scope::scope(tree, index, false)).map(|at| (interface.id.name.as_str(), at))
                }
                AstKind::TSEnumDeclaration(declaration) => {
                    local(scope::scope(tree, index, false)).map(|at| (declaration.id.name.as_str(), at))
                }
                AstKind::Class(class) => class.id.as_ref().and_then(|id| {
                    // The name of a class expression is visible only inside it.
                    let at = if class.r#type == ClassType::ClassExpression { index } else { scope::scope(tree, index, false) };
                    local(at).map(|at| (id.name.as_str(), at))
                }),
                _ => None,
            };
            if let Some((name, at)) = declared {
                names.entry(name).or_default().push(at);
            }
        }
        Self { names }
    }

    /// Whether an inner scope around an entry binds the name.
    pub fn hides(&self, tree: &Tree<'a>, index: u32, name: &str) -> bool {
        let Some(scopes) = self.names.get(name) else { return false };
        let mut current = index;
        while current != 0 {
            if scopes.contains(&current) {
                return true;
            }
            current = tree.entries[current as usize].parent;
        }
        false
    }
}

/// The conditional type around an `infer`.
fn conditional(tree: &Tree, index: u32) -> u32 {
    let mut current = index;
    while current != 0 && !matches!(tree.kind(current), AstKind::TSConditionalType(_)) {
        current = tree.entries[current as usize].parent;
    }
    current
}
