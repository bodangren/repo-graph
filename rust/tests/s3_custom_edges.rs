//! S3: a custom edge with a scope that does not exist gives a warning and no edge. It must not link every source to
//! every target.

#[macro_use]
mod common;

use common::{Case, Done, Run};

/// Scan two files with two functions each and one custom edge between functions. `scope` is JSON, or none.
fn scan(name: &'static str, scope: Option<&str>) -> (Case, Done) {
    let case = Case::new("s3_custom_edges", name, "");
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    case.write("src/a.ts", "export function a(): void {}\nexport function b(): void {}\n");
    case.write("src/c.ts", "export function c(): void {}\n");
    let scope = scope.map(|scope| format!(", \"scope\": {scope}")).unwrap_or_default();
    let entry = format!("{{ \"type\": \"guards\", \"sourceType\": \"function\", \"targetType\": \"function\", \"pattern\": {{}}{scope} }}");
    case.write("build-graph.config.json", &format!("{{ \"customEdges\": [{entry}] }}\n"));
    let done = case.execute(&["scan", ".", "graph.db"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    (case, done)
}

fn guards(case: &Case) -> usize {
    case.lines("SELECT source, target FROM edges WHERE type = 'guards'").len()
}

#[test]
fn each_scope_that_exists_links_its_own_pairs() {
    // `a` and `b` share a file, so each of them has two targets there and `c` has one.
    for (scope, edges) in [(None, 5), (Some("null"), 5), (Some("\"same-file\""), 5), (Some("\"imported\""), 5), (Some("\"all\""), 9)] {
        let (case, done) = scan("each_scope_that_exists_links_its_own_pairs", scope);
        assert_eq!(guards(&case), edges, "{scope:?}");
        assert!(!done.stderr.contains("Warning: skipping custom edge"), "{scope:?}: {}", done.stderr);
    }
}

#[test]
fn a_scope_that_does_not_exist_is_skipped_with_a_warning() {
    for (scope, shown) in [("\"file\"", "file"), ("\"global\"", "global"), ("\"\"", ""), ("1", "1"), ("[\"all\"]", "[\"all\"]")] {
        let (case, done) = scan("a_scope_that_does_not_exist_is_skipped_with_a_warning", Some(scope));
        let warning = format!("Warning: skipping custom edge 'guards' with invalid scope '{shown}' (use same-file, imported, or all)");
        assert!(done.stderr.contains(&warning), "{scope}: {}", done.stderr);
        assert_eq!(guards(&case), 0, "{scope}");
    }
}

/// The rows are those of the rules in their order, whether a rule feeds `reach` (`references`) or not.
#[test]
fn the_edges_of_several_rules_keep_their_order() {
    let case = Case::new("s3_custom_edges", "the_edges_of_several_rules_keep_their_order", "");
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    case.write("src/a.ts", "export function a(): void {}\n");
    case.write("src/b.ts", "import { a } from \"./a\";\n\nexport function b(): void {}\n");
    let rule = |kind: &str, scope: &str| {
        format!("{{ \"type\": \"{kind}\", \"sourceType\": \"function\", \"targetType\": \"function\", \"pattern\": {{}}, \"scope\": \"{scope}\" }}")
    };
    let rules = [rule("guards", "all"), rule("references", "imported"), rule("documents", "same-file")].join(", ");
    case.write("build-graph.config.json", &format!("{{ \"customEdges\": [{rules}] }}\n"));
    let done = case.execute(&["scan", ".", "graph.db"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(done.stderr.contains("Applied 9 custom edge(s) from config"), "{}", done.stderr);
    let short = |sql: &str| -> Vec<String> {
        case.lines(sql).iter().map(|line| line.replace("function:<ROOT>/src/", "")).collect()
    };
    assert_eq!(
        short("SELECT type, source, target FROM edges WHERE type IN ('guards', 'references', 'documents') ORDER BY id"),
        [
            "guards | a.ts:a | a.ts:a",
            "guards | a.ts:a | b.ts:b",
            "guards | b.ts:b | a.ts:a",
            "guards | b.ts:b | b.ts:b",
            "references | a.ts:a | a.ts:a",
            "references | b.ts:b | b.ts:b",
            "references | b.ts:b | a.ts:a",
            "documents | a.ts:a | a.ts:a",
            "documents | b.ts:b | b.ts:b",
        ]
    );
    // Only `references` feeds `reach`, besides the import.
    assert_eq!(short("SELECT s.id, t.id FROM reach r JOIN nodes s ON s.rowid = r.source JOIN nodes t ON t.rowid = r.target WHERE s.id LIKE 'function:%' ORDER BY s.id, t.id"), ["b.ts:b | a.ts:a"]);
}

#[test]
fn a_pattern_that_is_no_expression_keeps_the_old_database() {
    let (case, _) = scan("a_pattern_that_is_no_expression_keeps_the_old_database", None);
    let entry = "{ \"type\": \"guards\", \"sourceType\": \"function\", \"targetType\": \"function\", \"pattern\": { \"targetName\": \"(\" } }";
    case.write("build-graph.config.json", &format!("{{ \"customEdges\": [{entry}] }}\n"));
    let done = case.execute(&["scan", ".", "graph.db"], Run::default());
    assert_eq!(done.code, 4, "{}{}", done.stdout, done.stderr);
    assert!(done.stderr.contains("Invalid regular expression: /^($/"), "{}", done.stderr);
    assert_eq!(guards(&case), 5);
    let mut names: Vec<String> = std::fs::read_dir(case.path("")).expect("list the project").map(|entry| entry.expect("read an entry").file_name().to_string_lossy().into_owned()).collect();
    names.sort_unstable();
    assert_eq!(names, ["build-graph.config.json", "graph.db", "src", "tsconfig.json"]);
}

/// A configured self-edge of a file is a shape that `reach` cannot hold.
#[test]
fn a_custom_self_edge_of_a_file_leaves_reach_unused() {
    let case = Case::new("s3_custom_edges", "a_custom_self_edge_of_a_file_leaves_reach_unused", "");
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    case.write("src/a.ts", "export function a(): void {}\n");
    case.write("src/b.ts", "import { a } from \"./a\";\n\nexport function b(): void {}\n");
    let entry = "{ \"type\": \"references\", \"sourceType\": \"file\", \"targetType\": \"file\", \"pattern\": {} }";
    case.write("build-graph.config.json", &format!("{{ \"customEdges\": [{entry}] }}\n"));
    let done = case.execute(&["scan", ".", "graph.db"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert_eq!(case.lines("SELECT COUNT(*) FROM reach"), ["0"]);
    assert_eq!(case.lines("SELECT json_extract(value, '$.unsafe') FROM meta WHERE key LIKE 'reach%'"), ["1"]);
}
