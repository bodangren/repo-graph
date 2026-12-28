//! JavaScript files. The compiler does not bind them because the project does not set `allowJs`, so names inside
//! them do not resolve, no function has a reachable end, and many queries fail with a TypeError.

use super::{NodeRef, Project, Scope};
use crate::js;
use crate::tree;
use oxc_ast::AstKind;
use oxc_ast::ast::*;
use oxc_span::GetSpan;
use oxc_syntax::node::NodeId;
use std::cell::Cell;

/// True for a file that the compiler does not bind.
pub fn is_script(path: &str) -> bool {
    [".js", ".jsx", ".mjs", ".cjs"].iter().any(|extension| path.ends_with(extension))
}

impl<'a> Project<'a> {
    /// Whether asking the compiler for the return type of a function fails.
    pub fn fails_to_resolve(&self, file: usize, function: &Cell<NodeId>) -> bool {
        let node = Scope::of_file(file).at(function);
        let Some(signature) = self.signature(node).filter(|_| is_script(&self.files[file].path)) else { return false };
        if !signature.params.items.is_empty() || signature.params.rest.is_some() {
            return true;
        }
        if self.documented_return(node).is_some() {
            return false;
        }
        let Some(body) = signature.body else { return false };
        if signature.is_expression {
            let Some(Statement::ExpressionStatement(statement)) = body.statements.first() else { return false };
            return self.fails_to_check(node, tree::index_of(&statement.node_id));
        }
        self.returns(file, body).any(|statement| {
            let Some(argument) = &statement.argument else { return false };
            let calls_unknown = matches!(argument.get_inner_expression(), Expression::CallExpression(call)
                if matches!(&call.callee, Expression::Identifier(callee) if self.global(&callee.name, super::names::Meaning::Value).is_none()));
            calls_unknown || self.fails_to_check(node, tree::index_of(&statement.node_id))
        })
    }

    /// Expressions that need the symbol of a node fail: functions, filled objects, and every name inside a class.
    fn fails_to_check(&self, function: NodeRef, root: u32) -> bool {
        let entries = &self.files[function.scope.file].tree.entries;
        let in_class = self.parent(function).is_some_and(|parent| matches!(self.kind(parent), AstKind::MethodDefinition(_)));
        entries[root as usize..entries[root as usize].end as usize].iter().any(|entry| match entry.kind {
            AstKind::Function(_) | AstKind::ArrowFunctionExpression(_) | AstKind::Class(_) => true,
            AstKind::ObjectExpression(object) => !object.properties.is_empty(),
            AstKind::IdentifierReference(_) | AstKind::ThisExpression(_) => in_class,
            _ => false,
        })
    }

    /// Return type that the JSDoc of a JavaScript function declares, without spaces.
    pub(super) fn documented_return(&self, node: NodeRef) -> Option<String> {
        let mut owner = node;
        while let Some(parent) = self.parent(owner) {
            let holds = matches!(
                self.kind(parent),
                AstKind::VariableDeclarator(_)
                    | AstKind::VariableDeclaration(_)
                    | AstKind::ExportNamedDeclaration(_)
                    | AstKind::ExportDefaultDeclaration(_)
                    | AstKind::MethodDefinition(_)
            );
            if !holds {
                break;
            }
            owner = parent;
        }
        let before = js::trim(&self.files[node.scope.file].source.text[..self.kind(owner).span().start as usize]);
        let comment = before.strip_suffix("*/").and_then(|before| before.rfind("/**").map(|start| &before[start..]))?;
        let tag = ["@returns", "@return"].iter().find_map(|tag| comment.split_once(tag))?.1;
        let (declared, _) = js::trim(tag).strip_prefix('{')?.split_once('}')?;
        Some(declared.chars().filter(|c| !js::is_js_space(*c)).collect())
    }
}
