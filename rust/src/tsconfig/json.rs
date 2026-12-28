//! Conversion of a parsed JSON text to a value, with TypeScript's messages.

use serde_json::{Number, Value};

use super::Errors;
use super::options::{OptionInfo, Section};
use crate::js;
use crate::text::skip_trivia;
use crate::tsparse::{Id, Kind, ParsedJson, Tree, parse_json};

/// Receiver of the properties of a configuration, while it is converted (`JsonConversionNotifier`).
pub trait Properties {
    /// A property of a known object was converted. The value is `None` if it is no JSON.
    fn set(&mut self, section: Section, name: &str, value: Option<&Value>, option: Option<&'static OptionInfo>, errors: &mut Errors);
}

/// Read a JSON text with comments and trailing commas (`parseConfigFileTextToJson`). `Err` holds the first error.
pub fn read(text: &str, file_name: &str) -> Result<Value, String> {
    let json = parse_json(text).map_err(|errors| errors.into_iter().next().unwrap_or_default())?;
    let mut errors = Errors::new();
    let value = convert_config(&json, file_name, None, &mut errors);
    errors.into_iter().next().map_or(Ok(value), |(_, message)| Err(message))
}

/// Convert the object of a configuration (`convertConfigFileToObject`).
pub fn convert_config<'a>(
    json: &'a ParsedJson,
    file_name: &str,
    properties: Option<&'a mut (dyn Properties + 'a)>,
    errors: &'a mut Errors,
) -> Value {
    let tree = &json.tree;
    let section = properties.is_some().then_some(Section::Root);
    let mut root = json.value;
    if let Some(id) = root.filter(|id| tree.kind(*id) != Kind::ObjectLiteralExpression) {
        let name = if file_name == "jsconfig.json" { file_name } else { "tsconfig.json" };
        errors.push((5092, format!("The root value of a '{name}' file must be an object.")));
        let elements = if tree.kind(id) == Kind::ArrayLiteralExpression { tree.children(id, 0) } else { &[] };
        root = elements.iter().copied().find(|id| tree.kind(*id) == Kind::ObjectLiteralExpression);
    }
    let mut converter = Converter { tree, properties, errors };
    root.map_or_else(|| Value::Object(serde_json::Map::new()), |root| converter.object(root, section))
}

/// Report what is wrong with a JSON text and drop its value (`convertToObject`).
pub fn check(json: &ParsedJson, errors: &mut Errors) {
    if let Some(root) = json.value {
        Converter { tree: &json.tree, properties: None, errors }.value(root, None);
    }
}

struct Converter<'a, 's> {
    tree: &'a Tree<'s>,
    properties: Option<&'a mut (dyn Properties + 'a)>,
    errors: &'a mut Errors,
}

impl Converter<'_, '_> {
    fn check_quotes(&mut self, id: Id) {
        let start = skip_trivia(self.tree.source, self.tree.node(id).pos);
        if self.tree.kind(id) != Kind::StringLiteral || !self.tree.source[start..].starts_with('"') {
            self.errors.push((1327, "String literal with double quotes expected.".into()));
        }
    }

    /// Text of a property name, or `None` for a computed name that is not a literal.
    fn key(&self, name: Id) -> Option<String> {
        let literal = if self.tree.kind(name) == Kind::ComputedPropertyName {
            let literals = [Kind::StringLiteral, Kind::NumericLiteral, Kind::NoSubstitutionTemplateLiteral];
            self.tree.child(name, 0).filter(|id| literals.contains(&self.tree.kind(*id)))?
        } else {
            name
        };
        Some(self.tree.text(literal).to_string())
    }

    fn object(&mut self, id: Id, section: Option<Section>) -> Value {
        let tree = self.tree;
        let mut entries: Vec<(String, Value)> = Vec::new();
        for member in tree.children(id, 0) {
            let (Kind::PropertyAssignment, Some(name), Some(initializer)) = (tree.kind(*member), tree.child(*member, 1), tree.child(*member, 4))
            else {
                self.errors.push((1136, "Property assignment expected.".into()));
                continue;
            };
            if tree.child(*member, 2).is_some() {
                self.errors.push((8009, "The '?' modifier can only be used in TypeScript files.".into()));
            }
            self.check_quotes(name);
            let key = self.key(name);
            let option = section.zip(key.as_deref()).and_then(|(section, key)| section.option(key));
            let value = self.value(initializer, option);
            let Some(key) = key else { continue };
            if let (Some(section), Some(properties)) = (section, &mut self.properties) {
                properties.set(section, &key, value.as_ref(), option, self.errors);
            }
            match value {
                Some(value) => entries.push((key, value)),
                None => entries.retain(|(existing, _)| *existing != key),
            }
        }
        Value::Object(js::object_from_entries(entries))
    }

    /// Convert a value (`convertPropertyValueToJson`). `None` is JavaScript's `undefined`.
    fn value(&mut self, id: Id, option: Option<&'static OptionInfo>) -> Option<Value> {
        let tree = self.tree;
        let number = |id: Id| js::to_number(tree.text(id));
        // JSON has no infinity, and no option takes a number that large.
        let finite = |value: f64| Number::from_f64(value.clamp(f64::MIN, f64::MAX)).map(Value::Number);
        match tree.kind(id) {
            Kind::TrueKeyword => return Some(Value::Bool(true)),
            Kind::FalseKeyword => return Some(Value::Bool(false)),
            Kind::NullKeyword => return Some(Value::Null),
            Kind::StringLiteral => {
                self.check_quotes(id);
                return Some(Value::String(tree.text(id).to_string()));
            }
            Kind::NumericLiteral => return finite(number(id)),
            Kind::PrefixUnaryExpression if tree.node(id).operator == Kind::MinusToken => {
                if let Some(operand) = tree.child(id, 0).filter(|operand| tree.kind(*operand) == Kind::NumericLiteral) {
                    return finite(-number(operand));
                }
            }
            Kind::ObjectLiteralExpression => return Some(self.object(id, option.and_then(OptionInfo::section))),
            Kind::ArrayLiteralExpression => {
                let element = option.and_then(OptionInfo::element);
                return Some(Value::Array(tree.children(id, 0).iter().filter_map(|item| self.value(*item, element)).collect()));
            }
            _ => {}
        }
        match option {
            Some(option) => option.report_type(self.errors),
            None => {
                let kinds = "string literal, numeric literal, 'true', 'false', 'null', object literal or array literal";
                self.errors.push((1328, format!("Property value can only be {kinds}.")));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_comments_and_trailing_commas() {
        let value = read("\u{20}{ // c\n \"a\": [1, -2,], /* x */ \"b\": \"c//d\", \"1\": 0x10,\n}", "tsconfig.json");
        assert_eq!(value, Ok(serde_json::json!({ "1": 16.0, "a": [1.0, -2.0], "b": "c//d" })));
        assert_eq!(read(" // nothing", "tsconfig.json"), Ok(serde_json::json!({})));
    }

    #[test]
    fn reports_the_first_error() {
        let cases = [
            ("{ \"a\": 1 \"b\": 2 }", "',' expected."),
            ("{ \"a\": 1", "'}' expected."),
            ("{ \"a\" 1 }", "':' expected."),
            ("{ \"a\": }", "Expression expected."),
            ("{ \"a\": \"b\n}", "Unterminated string literal."),
            ("{ \"a\": \"\\x4\" }", "Hexadecimal digit expected."),
            ("{ \"a\": 010 }", "Octal literals are not allowed. Use the syntax '0o10'."),
            ("{ \"a\": class }", "'{' expected."),
            ("{ \"a\": 1 } x", "Unexpected token."),
            ("\"a\": 1", "'{' expected."),
            ("{ a: 1 }", "String literal with double quotes expected."),
            ("{ a }", "Property assignment expected."),
            ("{ \"a\"?: 1 }", "The '?' modifier can only be used in TypeScript files."),
            ("[{}]", "The root value of a 'tsconfig.json' file must be an object."),
        ];
        for (text, message) in cases {
            assert_eq!(read(text, "tsconfig.json"), Err(message.to_string()), "{text}");
        }
    }

    #[test]
    fn keeps_one_error_for_each_position() {
        let errors = |text: &str| parse_json(text).map(|_| ()).unwrap_err();
        assert_eq!(errors("{ \"a\": ; }"), ["Expression expected."]);
        assert_eq!(errors("{ \"a\": 1 ] \"b\" "), ["',' expected.", "':' expected.", "Expression expected.", "'}' expected."]);
    }
}
