//! JSDoc audit of the stored symbols (`documentationIssues` in `audit.ts`).

use super::live::{functions, is_declaration_file, methods};
use super::types::{Project, SourceFile};
use super::{Stored, base_name, stored};
use crate::db;
use crate::extract;
use crate::model::{Result, fail};
use crate::tree::{Item, TopLevel};
use oxc_allocator::Allocator;
use oxc_ast::ast::*;
use oxc_span::GetSpan;
use rusqlite::Connection;
use rustc_hash::FxHashSet;
use serde_json::{Value, json};

/// Tags that a documentation block may hold.
const ALLOWED_TAGS: [&str; 16] = [
    "param", "arg", "argument", "returns", "return", "deprecated", "throws", "example", "see", "remarks", "since", "template",
    "typeParam", "public", "private", "protected",
];

/// One documentation problem of a stored symbol.
pub struct Issue {
    id: String,
    pub kind: String,
    pub name: String,
    pub file_path: String,
    pub category: &'static str,
    pub message: String,
}

impl Issue {
    /// The JSON form of the issue.
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "type": self.kind, "name": self.name, "filePath": self.file_path,
            "category": self.category, "message": self.message
        })
    }
}

/// The declaration that a stored function documents.
enum Declaration<'a> {
    Function(&'a Function<'a>),
    Arrow(&'a ArrowFunctionExpression<'a>),
}

impl<'a> Declaration<'a> {
    /// Parameter names; destructured parameters have none.
    fn params(&self, file: &SourceFile<'a>) -> Vec<&'a str> {
        let (this, params) = match self {
            Self::Function(function) => (function.this_param.is_some(), &function.params),
            Self::Arrow(arrow) => (false, &arrow.params),
        };
        let patterns = params.items.iter().map(|param| &param.pattern).chain(params.rest.iter().map(|rest| &rest.rest.argument));
        let names = patterns.filter(|pattern| !matches!(pattern, BindingPattern::ObjectPattern(_))).map(|pattern| file.text(pattern.span()));
        this.then_some("this").into_iter().chain(names).collect()
    }
}

/// Pick the overload on the stored line, or the first one.
fn on_line<'a, T: Copy>(candidates: impl Iterator<Item = (u32, T)>, line: Option<i64>) -> Option<T> {
    let mut first = None;
    for (start, candidate) in candidates {
        if Some(i64::from(start)) == line {
            return Some(candidate);
        }
        first.get_or_insert(candidate);
    }
    first
}

fn find_function<'a>(file: &SourceFile<'a>, name: &str, line: Option<i64>) -> Option<Declaration<'a>> {
    let ambient = is_declaration_file(&file.path);
    if let Some((class_name, method_name)) = name.split_once('.').filter(|(class_name, _)| !class_name.is_empty()) {
        let class = file.items.iter().find_map(|item| match item.declaration {
            TopLevel::Class(class) if class.id.as_ref().is_some_and(|id| id.name == class_name) => Some(class),
            _ => None,
        })?;
        let named = methods(class, MethodDefinitionKind::Method, ambient).filter(|method| extract::member_name(&file.source, method) == method_name);
        let start = |method: &MethodDefinition| {
            let decorated = method.decorators.first().map_or(method.span.start, |decorator| decorator.span.start);
            file.source.line(decorated.min(method.span.start))
        };
        return on_line(named.map(|method| (start(method), method)), line)
            .or_else(|| methods(class, MethodDefinitionKind::Constructor, ambient).next())
            .map(|method| Declaration::Function(&method.value));
    }
    let name_of = |item: &Item<'a, 'a>, function: &Function<'a>| {
        function.id.as_ref().map_or(if item.has_default { "default" } else { "anonymous" }, |id| id.name.as_str())
    };
    let declared = functions(&file.items, ambient)
        .filter(|(item, function)| name_of(item, function) == name)
        .map(|(item, function)| (file.source.line(item.span.start), function));
    if let Some(function) = on_line(declared, line) {
        return Some(Declaration::Function(function));
    }
    // The last statement that declares the name wins.
    file.items.iter().rev().find_map(|item| {
        let TopLevel::Variable(variable) = &item.declaration else { return None };
        let declarator = variable.declarations.iter().find(|declarator| file.text(declarator.id.span()) == name)?;
        match &declarator.init {
            Some(Expression::ArrowFunctionExpression(arrow)) => Some(Declaration::Arrow(arrow)),
            Some(Expression::FunctionExpression(function)) => Some(Declaration::Function(function)),
            _ => None,
        }
    })
}

/// Whether the stored tags mark a public symbol, with JavaScript's `includes` on whatever the tags parse to.
fn is_public(tags: Option<&str>) -> Result<bool> {
    let tags = tags.filter(|tags| !tags.is_empty()).and_then(|tags| crate::js::parse_json::<Value>(tags).ok());
    match tags {
        None => Ok(false),
        Some(Value::Array(tags)) => Ok(tags.iter().any(|tag| tag == "exported" || tag == "public")),
        Some(Value::String(text)) => Ok(text.contains("exported") || text.contains("public")),
        Some(Value::Null) => fail("null is not an object (evaluating 'tags.includes')"),
        Some(_) => fail("tags.includes is not a function. (In 'tags.includes(\"exported\")', 'tags.includes' is undefined)"),
    }
}

fn is_filled(value: Option<&Value>) -> bool {
    value.is_some_and(super::is_truthy)
}

fn field<'v>(value: &'v Value, key: &str) -> &'v str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn without_dots(name: &str) -> &str {
    name.strip_prefix("...").unwrap_or(name)
}

/// Check the documentation of every public symbol, or of every symbol with `include_internal`.
pub fn issues(db: &Connection, include_internal: bool) -> Result<Vec<Issue>> {
    let sql = "SELECT id, type, name, file_path, line_start, tags, documentation FROM nodes WHERE type IN ('function', 'class', 'interface', 'type_alias') AND file_path != '' ORDER BY id";
    let allocator = Allocator::default();
    let mut project = Project::new(&allocator);
    let mut issues = Vec::new();
    for (node, tags, documentation) in db::rows(db, sql, [], |row| Ok((stored(row)?, db::text(row, 5)?, db::text(row, 6)?)))? {
        if include_internal || is_public(tags.as_deref())? {
            check(&mut project, &node, documentation.as_deref(), &mut |category, message| {
                issues.push(Issue {
                    id: node.id.clone(),
                    kind: node.kind.clone(),
                    name: node.name.clone(),
                    file_path: node.file_path.clone(),
                    category,
                    message,
                });
            })?;
        }
    }
    Ok(issues)
}

fn check(project: &mut Project, node: &Stored, documentation: Option<&str>, add: &mut dyn FnMut(&'static str, String)) -> Result<()> {
    let documentation = documentation
        .and_then(|raw| crate::js::parse_json::<Value>(raw).ok())
        .filter(|parsed| parsed.get("version").and_then(Value::as_f64) == Some(1.0) && is_filled(parsed.get("hasJsDoc")));
    let Some(documentation) = documentation else {
        add("missing_jsdoc", "No JSDoc block was persisted for this public API node.".into());
        return Ok(());
    };
    if !is_filled(documentation.get("description")) {
        add("missing_description", "The JSDoc block has no description.".into());
    }
    let Some(tags) = documentation.get("tags").and_then(Value::as_array) else {
        return fail("undefined is not an object (evaluating 'documentation.tags')");
    };
    let mut seen = FxHashSet::default();
    for tag in tags {
        let name = field(tag, "name");
        let subject = tag.get("subject").and_then(Value::as_str).unwrap_or_else(|| field(tag, "text"));
        if !seen.insert((name, subject)) {
            add("duplicate_tag", format!("Duplicate @{name} tag."));
        }
        if !ALLOWED_TAGS.contains(&name) {
            add("extra_tag", format!("Unsupported or extra @{name} tag."));
        }
    }
    let unsupported = |add: &mut dyn FnMut(&'static str, String)| {
        add("unsupported_form", "Declaration form could not be loaded for documentation validation.".into());
        Ok(())
    };
    let Some(file) = project.load(&node.file_path) else { return unsupported(add) };
    if node.kind != "function" {
        return Ok(());
    }
    let name = base_name(&node.name);
    let Some(declaration) = find_function(project.file(file), name, node.line_start) else { return Ok(()) };
    let actual = declaration.params(project.file(file));
    let Some(params) = documentation.get("params").and_then(Value::as_array) else { return unsupported(add) };
    let documented: Vec<&str> = params.iter().map(|param| without_dots(field(param, "name"))).collect();
    for param in actual.iter().filter(|param| !documented.contains(*param) && **param != "__destructured") {
        add("missing_param", format!("Missing @param {param}."));
    }
    for param in documented.iter().filter(|param| !actual.contains(*param)) {
        add("extra_tag", format!("Extra @param {param}."));
    }
    for param in params.iter().filter(|param| !is_filled(param.get("description"))) {
        add("mismatched_param", format!("@param {} has no description.", field(param, "name")));
    }
    let id = match declaration {
        Declaration::Function(function) => &function.node_id,
        Declaration::Arrow(arrow) => &arrow.node_id,
    };
    // The TypeScript version computes the return type even when it does not need it.
    if project.fails_to_resolve(file, id) {
        return unsupported(add);
    }
    if !is_filled(documentation.get("returns")) && !name.ends_with(".constructor") && !project.returns_nothing(file, id) {
        add("missing_returns", "Missing @returns for a value-returning function.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_tags_follow_javascript_includes() {
        assert!(is_public(Some("[\"exported\"]")).unwrap());
        assert!(!is_public(Some("[\"internal\"]")).unwrap());
        assert!(!is_public(Some("not json")).unwrap());
        assert!(is_public(Some("\"unexported\"")).unwrap());
        assert!(is_public(Some("{}")).is_err());
    }
}
