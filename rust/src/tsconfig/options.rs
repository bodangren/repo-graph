//! The options that a configuration can have, and the conversion of their values.

use std::sync::OnceLock;

use serde_json::{Map, Value};

use super::{Errors, is_config_dir, is_truthy};
use crate::text::spelling_suggestion;
use crate::tspath as path;

/// An object in a configuration with a fixed set of properties.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Section {
    /// The configuration itself.
    Root,
    /// `compilerOptions`.
    Compiler,
    /// `watchOptions`.
    Watch,
    /// `typeAcquisition`.
    TypeAcquisition,
}

/// Type of an option value.
enum Type {
    String,
    Boolean,
    Number,
    Object,
    List(Box<OptionInfo>),
    ListOrElement(Box<OptionInfo>),
    /// Names in lower case with their values. A deprecated name is accepted, but not listed in messages.
    Enum(Vec<EnumName>),
}

struct EnumName {
    name: &'static str,
    value: &'static str,
    deprecated: bool,
}

/// One option (`CommandLineOption`).
pub struct OptionInfo {
    /// Name of the option.
    pub name: &'static str,
    kind: Type,
    flags: &'static str,
}

/// All options by [`Section`], in the order of their declarations.
fn sections() -> &'static [Vec<OptionInfo>] {
    static SECTIONS: OnceLock<Vec<Vec<OptionInfo>>> = OnceLock::new();
    SECTIONS.get_or_init(|| {
        let mut sections = Vec::new();
        for line in include_str!("../ts_options.txt").lines() {
            if line.starts_with('[') {
                sections.push(Vec::new());
            } else if let Some(section) = sections.last_mut() {
                section.push(OptionInfo::read(line));
            }
        }
        sections
    })
}

impl Section {
    fn options(self) -> &'static [OptionInfo] {
        &sections()[self as usize]
    }

    /// The option with exactly this name.
    pub fn option(self, name: &str) -> Option<&'static OptionInfo> {
        self.options().iter().find(|option| option.name == name)
    }

    /// Report a property that is not an option (`createUnknownOptionError`).
    pub fn report_unknown(self, name: &str, errors: &mut Errors) {
        let noun = match self {
            Self::Root => return,
            Self::Compiler => "compiler",
            Self::Watch => "watch",
            Self::TypeAcquisition => "type acquisition",
        };
        if self == Self::Compiler {
            let lower = name.to_lowercase();
            if lower == "build" {
                errors.push((6369, "Option '--build' must be the first command line argument.".into()));
                return;
            }
            let only_build = matches!(lower.as_str(), "verbose" | "dry" | "force" | "clean" | "stopbuildonerrors");
            if only_build || self.options().iter().any(|option| option.is("build") && option.name.to_lowercase() == lower) {
                errors.push((5093, format!("Compiler option '--{name}' may only be used with '--build'.")));
                return;
            }
        }
        let suggestion = spelling_suggestion(name, self.options().iter().map(|option| option.name));
        let hint = suggestion.map(|name| format!(" Did you mean '{name}'?")).unwrap_or_default();
        errors.push((5023, format!("Unknown {noun} option '{name}'.{hint}")));
    }

    /// Convert all properties of a value (`convertOptionsFromJson`). A string or an array has its indexes as properties.
    pub fn convert(self, declared: &Value, base: &str, options: &mut Map<String, Value>, errors: &mut Errors) {
        let indexes = match declared {
            Value::Object(fields) => {
                for (name, value) in fields {
                    match self.option(name) {
                        Some(option) => {
                            options.insert(name.clone(), option.convert(value, base, errors));
                        }
                        None => self.report_unknown(name, errors),
                    }
                }
                return;
            }
            Value::Array(items) => items.len(),
            Value::String(text) => crate::js::utf16_len(text),
            _ => 0,
        };
        (0..indexes).for_each(|index| self.report_unknown(&index.to_string(), errors));
    }
}

impl OptionInfo {
    /// Read `name|type|flags`, followed by the same three fields for the element of a list.
    fn read(line: &'static str) -> Self {
        let mut fields = line.splitn(4, '|');
        let mut next = || fields.next().unwrap_or_default();
        let (name, kind, flags, element) = (next(), next(), next(), next());
        let enum_name = |entry: &'static str| {
            let (name, value) = entry.split_once('=').unwrap_or((entry, ""));
            EnumName { name: name.trim_start_matches('!'), value, deprecated: name.starts_with('!') }
        };
        let kind = match kind {
            "string" => Type::String,
            "boolean" => Type::Boolean,
            "number" => Type::Number,
            "list" => Type::List(Box::new(Self::read(element))),
            "listOrElement" => Type::ListOrElement(Box::new(Self::read(element))),
            _ => kind.strip_prefix("enum:").map_or(Type::Object, |names| Type::Enum(names.split(',').map(enum_name).collect())),
        };
        Self { name, kind, flags }
    }

    fn is(&self, flag: &str) -> bool {
        self.flags.split(',').any(|set| set == flag)
    }

    /// True if the option has paths, in which `${configDir}` is replaced.
    pub fn has_paths(&self) -> bool {
        self.is("path") || self.name == "paths" || self.element().is_some_and(Self::has_paths)
    }

    /// True if a configuration that has this option next to `compilerOptions` has it in the wrong place.
    pub fn is_misplaced_in_root(&self) -> bool {
        !self.is("build")
    }

    /// The object that is the value of this property.
    pub fn section(&self) -> Option<Section> {
        match self.name {
            "compilerOptions" => Some(Section::Compiler),
            "watchOptions" => Some(Section::Watch),
            "typeAcquisition" => Some(Section::TypeAcquisition),
            _ => None,
        }
    }

    /// The option that describes the elements of a list.
    pub fn element(&self) -> Option<&Self> {
        match &self.kind {
            Type::List(element) | Type::ListOrElement(element) => Some(element),
            _ => None,
        }
    }

    fn type_name(&self) -> String {
        match &self.kind {
            Type::String | Type::Enum(_) => "string".into(),
            Type::Boolean => "boolean".into(),
            Type::Number => "number".into(),
            Type::Object => "object".into(),
            Type::List(_) => "Array".into(),
            Type::ListOrElement(element) => format!("{} or Array", element.type_name()),
        }
    }

    /// Report a value of another type.
    pub fn report_type(&self, errors: &mut Errors) {
        errors.push((5024, format!("Compiler option '{}' requires a value of type {}.", self.name, self.type_name())));
    }

    /// `isCompilerOptionsValue`.
    fn accepts(&self, value: &Value) -> bool {
        match &self.kind {
            Type::ListOrElement(element) => value.is_array() || !value.is_null() && element.accepts(value),
            _ if value.is_null() => true,
            Type::List(_) => value.is_array(),
            Type::String | Type::Enum(_) => value.is_string(),
            Type::Boolean => value.is_boolean(),
            Type::Number => value.is_number(),
            Type::Object => value.is_object() || value.is_array(),
        }
    }

    /// Check and convert a value (`convertJsonOption`). `null` stands for a value that is not used.
    pub fn convert(&self, value: &Value, base: &str, errors: &mut Errors) -> Value {
        if self.is("cli") {
            errors.push((6064, format!("Option '{}' can only be specified on command line.", self.name)));
            return Value::Null;
        }
        if !self.accepts(value) {
            self.report_type(errors);
            return Value::Null;
        }
        match (&self.kind, value) {
            (Type::List(element) | Type::ListOrElement(element), Value::Array(items)) => {
                let converted = items.iter().map(|item| element.convert(item, base, errors));
                Value::Array(converted.filter(|item| self.is("falsy") || is_truthy(item)).collect())
            }
            (Type::ListOrElement(element), _) => element.convert(value, base, errors),
            (Type::Enum(names), Value::String(text)) => {
                let wanted = text.to_lowercase();
                if let Some(entry) = names.iter().find(|entry| entry.name == wanted) {
                    return entry.value.parse::<i64>().map_or_else(|_| Value::String(entry.value.into()), Value::from);
                }
                let listed: Vec<String> = names.iter().filter(|entry| !entry.deprecated).map(|entry| format!("'{}'", entry.name)).collect();
                errors.push((6046, format!("Argument for '--{}' option must be: {}.", self.name, listed.join(", "))));
                Value::Null
            }
            (_, Value::String(text)) if self.is("spec") && super::has_parent_after_recursion(text) => {
                errors.push(super::parent_after_recursion(text));
                Value::Null
            }
            (_, Value::String(text)) if self.is("path") => {
                let slashed = text.replace('\\', "/");
                let resolved = if is_config_dir(&slashed) { slashed } else { path::absolute(&slashed, base) };
                Value::String(if resolved.is_empty() { ".".into() } else { resolved })
            }
            _ => value.clone(),
        }
    }
}
