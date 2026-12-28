//! Reachability of the end of a function body.

use super::lattice::Type;
use super::{Project, Scope, script};
use oxc_ast::AstKind;
use oxc_ast::ast::*;

/// An open target of `break` statements: its label, and whether a reachable break uses it.
type Target<'a> = (Option<&'a str>, bool);

/// The value of a test that the compiler follows: only the literals `true` and `false` count.
fn constant(test: Option<&Expression>) -> Option<bool> {
    match test {
        Some(Expression::BooleanLiteral(literal)) => Some(literal.value),
        _ => None,
    }
}

impl<'a> Project<'a> {
    /// Whether control reaches the end of a function body.
    pub(super) fn reaches_end(&self, scope: Scope, body: &'a FunctionBody<'a>) -> bool {
        !script::is_script(&self.files[scope.file].path) && self.list_completes(scope, &body.statements, &mut Vec::new())
    }

    fn list_completes(&self, scope: Scope, statements: &'a [Statement<'a>], targets: &mut Vec<Target<'a>>) -> bool {
        statements.iter().all(|statement| self.completes(scope, statement, targets))
    }

    fn completes(&self, scope: Scope, statement: &'a Statement<'a>, targets: &mut Vec<Target<'a>>) -> bool {
        let depth = targets.len();
        let is_target = matches!(statement, Statement::SwitchStatement(_)) || matches!(statement, other if other.is_iteration_statement());
        if is_target {
            targets.push((None, false));
        }
        // The body runs first, so its breaks are known when the loop closes.
        let falls_out = match statement {
            Statement::BlockStatement(block) => self.list_completes(scope, &block.body, targets),
            Statement::ReturnStatement(_) | Statement::ThrowStatement(_) | Statement::ContinueStatement(_) => false,
            Statement::BreakStatement(jump) => {
                let label = jump.label.as_ref().map(|label| label.name.as_str());
                if let Some((_, is_used)) = targets.iter_mut().rev().find(|(name, _)| *name == label) {
                    *is_used = true;
                }
                false
            }
            Statement::IfStatement(branch) => {
                let test = constant(Some(&branch.test));
                let then = test != Some(false) && self.completes(scope, &branch.consequent, targets);
                let otherwise = test != Some(true) && branch.alternate.as_ref().is_none_or(|other| self.completes(scope, other, targets));
                then || otherwise
            }
            Statement::WhileStatement(body) => {
                self.completes(scope, &body.body, targets);
                constant(Some(&body.test)) != Some(true)
            }
            Statement::DoWhileStatement(body) => self.completes(scope, &body.body, targets) && constant(Some(&body.test)) != Some(true),
            Statement::ForStatement(body) => {
                self.completes(scope, &body.body, targets);
                body.test.is_some() && constant(body.test.as_ref()) != Some(true)
            }
            Statement::SwitchStatement(switch) => {
                let last = switch.cases.iter().fold(true, |_, case| self.list_completes(scope, &case.consequent, targets));
                last || switch.cases.iter().all(|case| case.test.is_some())
            }
            Statement::LabeledStatement(labeled) => {
                targets.push((Some(labeled.label.name.as_str()), false));
                self.completes(scope, &labeled.body, targets)
            }
            Statement::TryStatement(attempt) => {
                let body = self.list_completes(scope, &attempt.block.body, targets);
                let handler = attempt.handler.as_ref().is_some_and(|handler| self.list_completes(scope, &handler.body.body, targets));
                attempt.finalizer.as_ref().is_none_or(|last| self.list_completes(scope, &last.body, targets)) && (body || handler)
            }
            Statement::ExpressionStatement(statement) => !self.is_never_call(scope, &statement.expression),
            _ => true,
        };
        let is_left = targets.drain(depth..).any(|(_, is_used)| is_used);
        falls_out || is_left
    }

    /// A call of a function with the annotation `never` ends the control flow, unless a variable infers that function.
    fn is_never_call(&self, scope: Scope, expression: &'a Expression<'a>) -> bool {
        let Expression::CallExpression(call) = expression else { return false };
        if !matches!(call.callee, Expression::Identifier(_) | Expression::StaticMemberExpression(_)) {
            return false;
        }
        let Type::Node(node) = self.expression(scope, &call.callee) else { return false };
        let is_inferred = match self.kind(node) {
            AstKind::ArrowFunctionExpression(_) => true,
            AstKind::Function(function) if function.is_expression() => {
                !self.parent(node).is_some_and(|parent| matches!(self.kind(parent), AstKind::MethodDefinition(_)))
            }
            _ => false,
        };
        let annotation = self.signature(node).and_then(|signature| signature.annotation);
        !is_inferred && annotation.is_some_and(|annotation| self.type_of_node(node.scope, annotation) == Type::Never)
    }
}
