//! Text-based classification of a declaration change.
//!
//! The classifier reports `none` or `additive` only when it can show that every
//! old use stays valid. Everything else is `breaking`.

use super::snapshot::{AliasKind, Members, Param, Signature, Snapshot, literal_members, normalize};

/// Effect of a change on existing uses.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    None,
    Additive,
    Breaking,
}

impl Change {
    /// Name in the output.
    pub fn as_str(self) -> &'static str {
        match self {
            Change::None => "none",
            Change::Additive => "additive",
            Change::Breaking => "breaking",
        }
    }
}

/// A change with the reason that text output shows.
pub type Verdict = (Change, String);

fn breaking(reason: impl Into<String>) -> Verdict {
    (Change::Breaking, reason.into())
}

/// Members of a union type at the top nesting level.
fn union_members(text: &str) -> Vec<String> {
    let mut members = Vec::new();
    let mut depth = 0i32;
    let mut quote = None;
    let mut start = 0;
    let mut previous = ' ';
    for (index, ch) in text.char_indices() {
        let is_arrow = previous == '=' && ch == '>';
        previous = ch;
        match (quote, ch) {
            (Some(open), _) if ch == open => quote = None,
            (Some(_), _) => {}
            (None, '\'' | '"' | '`') => quote = Some(ch),
            (None, '(' | '[' | '{' | '<') => depth += 1,
            (None, ')' | ']' | '}' | '>') if !is_arrow => depth -= 1,
            (None, '|') if depth == 0 => {
                members.push(normalize(&text[start..index]));
                start = index + 1;
            }
            _ => {}
        }
    }
    members.push(normalize(&text[start..]));
    members.retain(|member| !member.is_empty());
    members
}

/// Whether every member of `narrow` is a member of `wide`, or `wide` accepts any value.
/// Types with conditional or `infer` forms are never proven.
fn is_widening(narrow: &str, wide: &str) -> bool {
    let is_conditional =
        |text: &str| text.split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_').any(|word| matches!(word, "extends" | "infer"));
    if is_conditional(narrow) || is_conditional(wide) {
        return false;
    }
    let wide = union_members(wide);
    wide.iter().any(|member| member == "any" || member == "unknown") || union_members(narrow).iter().all(|member| wide.contains(member))
}

/// Whether `after` keeps every old member unchanged and adds only optional members.
fn adds_only_optional(before: &Members, after: &Members) -> bool {
    before.iter().all(|(key, member)| after.get(key).is_some_and(|next| next.text == member.text))
        && after.iter().all(|(key, member)| member.is_optional || before.get(key).is_some())
}

/// Whether values of the type `narrow` stay valid where `wide` is expected.
fn is_compatible(narrow: &str, wide: &str) -> bool {
    narrow == wide
        || is_widening(narrow, wide)
        || literal_members(narrow).is_some_and(|before| literal_members(wide).is_some_and(|after| adds_only_optional(&before, &after)))
}

/// Why a parameter change can break a caller.
fn param_problem(before: &Param, after: &Param) -> Option<String> {
    let name = &before.name;
    if before.is_rest != after.is_rest {
        return Some(format!("Parameter {name} changed rest form."));
    }
    if before.is_pattern != after.is_pattern || (!before.is_pattern && before.name != after.name) {
        return Some(format!("Parameter {name} was renamed, reordered, or changed form."));
    }
    if before.is_optional && !after.is_optional {
        return Some(format!("Parameter {name} became required."));
    }
    if before.type_text == after.type_text {
        let is_changed = before.type_text.is_empty() && before.default != after.default;
        return is_changed.then(|| format!("Parameter {name} type is inferred from a changed default value."));
    }
    if before.type_text.is_empty() || after.type_text.is_empty() {
        return Some(format!("Parameter {name} type is inferred and changed."));
    }
    (!is_compatible(&before.type_text, &after.type_text)).then(|| format!("Parameter {name} type no longer accepts the old type."))
}

fn classify_signature(before: &Signature, after: &Signature) -> Verdict {
    if before.type_params != after.type_params {
        return breaking("The generic parameters changed.");
    }
    if before.return_type.is_empty() || after.return_type.is_empty() {
        return breaking("The return type is inferred. Add a return annotation to prove compatibility.");
    }
    // A caller may assign the result to the old type, so the new return type must fit the old one.
    if !is_compatible(&after.return_type, &before.return_type) {
        return breaking("The return type is not assignable to the old return type.");
    }
    if after.params.len() < before.params.len() {
        return breaking("A parameter was removed.");
    }
    if let Some(problem) = before.params.iter().zip(&after.params).find_map(|(before, after)| param_problem(before, after)) {
        return breaking(problem);
    }
    match after.params[before.params.len()..].iter().find(|param| !param.is_optional && !param.is_rest) {
        Some(param) => breaking(format!("New parameter {} is required.", param.name)),
        None => (Change::Additive, "Every old call stays valid.".into()),
    }
}

fn classify_members(before: &Members, after: &Members, is_interface: bool) -> Verdict {
    if let Some((key, _)) = before.iter().find(|(key, member)| after.get(key).is_none_or(|next| next.text != member.text)) {
        return breaking(format!("Member {key} was removed or changed."));
    }
    let mut added = after.iter().filter(|(key, _)| before.get(key).is_none()).peekable();
    match added.peek() {
        None => (Change::None, "The declaration is unchanged.".into()),
        Some((key, _)) if !is_interface => breaking(format!("A class gained member {key}.")),
        Some(_) => match added.find(|(_, member)| !member.is_optional) {
            Some((key, _)) => breaking(format!("New member {key} is required.")),
            None => (Change::Additive, "Optional members were added.".into()),
        },
    }
}

/// Classify the change from one snapshot of a declaration to another.
pub fn classify(before: &Snapshot, after: &Snapshot) -> Verdict {
    match (before, after) {
        (Snapshot::Function { signatures: old, body: old_body }, Snapshot::Function { signatures: new, body: new_body }) => {
            if old == new {
                if old.iter().all(|signature| !signature.return_type.is_empty()) || old_body == new_body {
                    return (Change::None, "The signature is unchanged.".into());
                }
                return breaking("The return type is inferred and the body changed.");
            }
            match (old.as_slice(), new.as_slice()) {
                ([old], [new]) => classify_signature(old, new),
                _ => breaking("The overload set changed."),
            }
        }
        (Snapshot::Members { head: old_head, members: old, .. }, Snapshot::Members { head: new_head, members: new, is_interface }) => {
            if old_head != new_head {
                return breaking("The declaration header changed.");
            }
            classify_members(old, new, *is_interface)
        }
        (
            Snapshot::Alias { kind: old_kind, text: old_text, literal: old_literal },
            Snapshot::Alias { kind: new_kind, text: new_text, literal: new_literal },
        ) => {
            let is_same_kind = old_kind == new_kind || *old_kind == AliasKind::Text || *new_kind == AliasKind::Text;
            if is_same_kind && old_text == new_text {
                return (Change::None, "The declaration is unchanged.".into());
            }
            match (old_literal, new_literal) {
                (Some(old), Some(new)) if is_same_kind && adds_only_optional(old, new) => {
                    (Change::Additive, "Optional properties were added.".into())
                }
                _ => breaking("The type changed."),
            }
        }
        _ => breaking("The declaration kind changed."),
    }
}

#[cfg(test)]
mod tests {
    use super::super::snapshot::{from_source, from_text};
    use super::*;

    fn change(before: &str, after: &str) -> &'static str {
        classify(&from_text(before, "core"), &from_text(after, "core")).0.as_str()
    }

    #[test]
    fn signature_changes_are_additive_only_when_proven() {
        for (before, after, expected) in [
            ("(a: number) => number", "(a:number)=>number", "none"),
            ("(a: number) => number", "(a: number, b?: string, ...c: string[]) => number", "additive"),
            ("(a: number) => number", "function core(a: number | string = 1): number", "additive"),
            ("(a: number) => number | string", "(a: number) => number", "additive"),
            ("(o: { a: number }) => void", "(o: { a: number; b?: string }) => void", "additive"),
            ("(a: number) => number", "(a: number) => number | string", "breaking"),
            ("(a: number, c: string) => number", "(a: number, b?: string, c?: string) => number", "breaking"),
            ("(a: 'a  b') => void", "(a: 'a b') => void", "breaking"),
            ("(a: number) => number", "function core(a: number)", "breaking"),
            ("<T>(a: T) => T extends 1 ? 1 : 2", "<T>(a: T) => T extends 1 ? 1 | 3 : 2", "breaking"),
        ] {
            assert_eq!(change(before, after), expected, "{before} -> {after}");
        }
    }

    #[test]
    fn declaration_changes_compare_members() {
        let interface = "interface core { a: number }";
        assert_eq!(change(interface, "interface core { a: number; b?: string }"), "additive");
        assert_eq!(change(interface, "interface core { a: number; b: string }"), "breaking");
        assert_eq!(change("class core { m(): 1 { return 1 } }", "class core { m(): 1 { return (1) } }"), "none");
        assert_eq!(change("class core { m() { return 1 } }", "class core { m() { return 2 } }"), "breaking");
        assert_eq!(change("{ a: 1 }", "type core = { a: 1; b?: 2 }"), "additive");
    }

    #[test]
    fn inferred_return_types_depend_on_the_body() {
        let read = |source: &str| from_source(source, "f").unwrap();
        let before = read("export function f(a: 1) { return a; }");
        assert_eq!(classify(&before, &read("export function f(a: 1) { return a; /* same */ }")).0, Change::None);
        assert_eq!(classify(&before, &read("export function f(a: 1) { return 2; }")).0, Change::Breaking);
    }

    #[test]
    fn unions_split_at_the_top_level() {
        assert_eq!(union_members("A | (B | C) | 'x|y' | (() => D | E)"), ["A", "(B | C)", "'x|y'", "(() => D | E)"]);
        assert!(is_widening("A", "any") && is_widening("A|B", "B | A | C") && !is_widening("A", "T extends A ? A : B"));
    }
}
