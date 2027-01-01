//! S3: a custom edge with a scope that does not exist gives a warning and no edge. It must not link every source to
//! every target.

#[macro_use]
mod common;

use common::{Case, Done, Run};
use serde_json::Value;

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

/// Several types of custom edges.
fn several_types(name: &'static str, extra: &str) -> Case {
    let case = Case::new("s3_custom_edges", name, "");
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    case.write(
        "src/a.ts",
        "import { helper } from \"./b\";\n\nexport interface ShapeA {\n  size: number;\n}\n\nexport function getA(): void {\n  helper();\n}\n\nexport function dropA(): void {}\n",
    );
    case.write("src/b.ts", "export interface ShapeB {\n  size: number;\n}\n\nexport function helper(): void {}\n");
    case.write("src/c.ts", "export interface ShapeC {\n  size: number;\n}\n\nexport function getC(): void {}\n");
    let rule = |kind: &str, target: &str, scope: &str, pattern: &str| {
        format!("{{ \"type\": \"{kind}\", \"sourceType\": \"function\", \"targetType\": \"{target}\", \"pattern\": {{{pattern}}}, \"scope\": \"{scope}\" }}")
    };
    let mut rules = vec![
        rule("rg_all", "function", "all", ""),
        rule("rg_near", "function", "imported", ""),
        rule("rg_beside", "interface", "same-file", ""),
        rule("rg_named", "function", "all", " \"targetName\": \"get*\" "),
    ];
    if !extra.is_empty() {
        rules.push(rule(extra, "function", "imported", ""));
    }
    case.write("build-graph.config.json", &format!("{{ \"customEdges\": [{}] }}\n", rules.join(", ")));
    case.scan();
    case
}

/// One edit that adds a function, removes one, and moves the import from `b.ts` to `c.ts`.
fn edit_a(case: &Case) {
    case.replace("src/a.ts", "import { helper } from \"./b\";", "import { getC } from \"./c\";");
    case.replace("src/a.ts", "  helper();", "  getC();");
    case.replace("src/a.ts", "export function dropA(): void {}", "export function getNew(): void {}");
}

fn update(case: &Case, files: &[&str], mode: &str) {
    let mut args = vec!["update", "graph.db", "--json"];
    args.extend_from_slice(files);
    let done = case.execute(&args, Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], mode, "{report}");
    case.assert_equals_full_scan("graph.db");
}

/// The targets of the edges of one type from `getA`.
fn from_get_a(case: &Case, kind: &str) -> Vec<String> {
    let sql = format!(
        "SELECT t.name FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes t ON t.id = e.target WHERE e.type = '{kind}' AND s.name = 'getA' ORDER BY t.name"
    );
    case.lines(&sql)
}

#[test]
fn one_edit_adds_removes_and_changes_custom_edges() {
    let case = several_types("one_edit_adds_removes_and_changes_custom_edges", "");
    assert_eq!(from_get_a(&case, "rg_near"), ["dropA", "getA", "helper"]);
    edit_a(&case);
    update(&case, &["src/a.ts"], "incremental");
    assert_eq!(from_get_a(&case, "rg_all"), ["getA", "getC", "getNew", "helper"]);
    assert_eq!(from_get_a(&case, "rg_near"), ["getA", "getC", "getNew"]);
    assert_eq!(from_get_a(&case, "rg_named"), ["getA", "getC", "getNew"]);
}

#[test]
fn two_rules_keep_both_rows_after_an_update() {
    let case = several_types("two_rules_keep_both_rows_after_an_update", "");
    let second = "{ \"type\": \"rg_all\", \"sourceType\": \"function\", \"targetType\": \"function\", \"pattern\": {}, \"scope\": \"same-file\" }";
    case.replace("build-graph.config.json", "] }", &format!(", {second}] }}"));
    case.scan();
    edit_a(&case);
    update(&case, &["src/a.ts"], "incremental");
    assert_eq!(from_get_a(&case, "rg_all"), ["getA", "getA", "getC", "getNew", "getNew", "helper"]);
}

/// An update of every file, which also has a rule with a type of the scanner.
#[test]
fn a_full_rescan_of_a_configuration_change_keeps_every_type() {
    let case = several_types("a_full_rescan_of_a_configuration_change_keeps_every_type", "references");
    edit_a(&case);
    update(&case, &["tsconfig.json", "src/a.ts"], "full-rescan");
}

/// Rows that no rule gives leave, also from files that the update does not read: a second copy, a pair with metadata,
/// and a pair outside the rule.
#[test]
fn an_update_removes_rows_that_no_rule_gives() {
    let case = several_types("an_update_removes_rows_that_no_rule_gives", "");
    case.sql(
        "graph.db",
        "INSERT INTO edges (source, target, type, metadata) SELECT source, target, type, metadata FROM edges e
           WHERE type = 'rg_all' AND source IN (SELECT id FROM nodes WHERE name = 'getC');
         INSERT INTO edges (source, target, type, metadata) SELECT source, target, type, '{}' FROM edges e
           WHERE type = 'rg_beside' AND source IN (SELECT id FROM nodes WHERE name = 'getC');
         INSERT INTO edges (source, target, type, metadata) SELECT source, target, 'rg_near', NULL FROM edges e
           WHERE type = 'rg_all' AND source IN (SELECT id FROM nodes WHERE name = 'getC') AND target IN (SELECT id FROM nodes WHERE name = 'helper');
         DELETE FROM edges WHERE type = 'rg_named' AND source IN (SELECT id FROM nodes WHERE name = 'getC');",
    );
    case.append("src/b.ts", "\n// A note.\n");
    update(&case, &["src/b.ts"], "incremental");
}

/// An update holds neither the edges that the rules give nor the stored ones. The limit is the 50 MB of a one-file
/// update. The project has 251,001 custom edges.
#[test]
fn a_one_file_update_with_many_custom_edges_stays_within_50_mb() {
    let case = Case::new("s3_custom_edges", "a_one_file_update_with_many_custom_edges_stays_within_50_mb", "");
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    let many: String = (0..500).map(|number| format!("export function f{number}(): void {{}}\n")).collect();
    case.write("src/many.ts", &many);
    case.write("src/one.ts", "export function one(): void {}\n");
    let entry = "{ \"type\": \"rg_all\", \"sourceType\": \"function\", \"targetType\": \"function\", \"pattern\": {}, \"scope\": \"all\" }";
    case.write("build-graph.config.json", &format!("{{ \"customEdges\": [{entry}] }}\n"));
    case.scan();
    case.append("src/one.ts", "export function two(): void {}\n");
    let (done, peak) = case.peak_memory(&["update", "graph.db", "--json", "src/one.ts"]);
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "incremental", "{report}");
    assert_eq!(case.lines("SELECT COUNT(*) FROM edges WHERE type = 'rg_all'"), [(502 * 502).to_string()]);
    assert!(peak > 0 && peak <= 48_828, "the update peaked at {peak} kB");
}

/// A custom edge into a node that the edit removed or renamed gives no reason to scan its source again: the update
/// generates the configured edges anew. The budget of one file would else be passed.
#[test]
fn custom_edges_into_a_changed_file_do_not_make_its_sources_affected() {
    let name = "custom_edges_into_a_changed_file_do_not_make_its_sources_affected";
    for change in ["rename", "delete"] {
        let case = several_types(name, "");
        if change == "rename" {
            case.replace("src/c.ts", "getC", "getRenamed");
        } else {
            case.remove("src/c.ts");
        }
        let budget = [("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", "0")];
        let done = case.execute(&["update", "graph.db", "--json", "src/c.ts"], Run { env: &budget, ..Run::default() });
        assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
        let report: Value = serde_json::from_str(&done.stdout).expect("json");
        assert_eq!(report["mode"], "incremental", "{change}: {report}");
        assert_eq!(report["affectedFileCount"], 1, "{change}: {report}");
        case.assert_equals_full_scan("graph.db");
    }
}

#[test]
fn a_bounded_update_keeps_a_custom_edge_with_a_type_of_the_scanner() {
    let case = several_types("a_bounded_update_keeps_a_custom_edge_with_a_type_of_the_scanner", "references");
    edit_a(&case);
    update(&case, &["src/a.ts"], "incremental");
}

#[test]
fn a_named_update_records_the_hash_of_a_rewritten_importer() {
    let case = several_types("a_named_update_records_the_hash_of_a_rewritten_importer", "");
    case.replace("src/b.ts", "helper", "renamed");
    case.append("src/a.ts", "export function another(): void {}\n");
    update(&case, &["src/b.ts"], "incremental");
}

#[test]
fn query_refresh_keeps_both_a_call_and_the_matching_custom_edge() {
    let case = several_types("query_refresh_keeps_both_a_call_and_the_matching_custom_edge", "calls");
    edit_a(&case);
    let done = case.execute(&["query", "graph.db", "SELECT count(*) FROM edges"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(done.stderr.contains("Graph refreshed:"), "{}", done.stderr);
    assert_eq!(from_get_a(&case, "calls"), ["getA", "getC", "getC", "getNew"]);
    case.assert_equals_full_scan("graph.db");
    case.replace("src/a.ts", "import { getC } from \"./c\";", "");
    case.replace("src/a.ts", "  getC();", "");
    update(&case, &["src/a.ts"], "incremental");
    assert_eq!(from_get_a(&case, "rg_near"), ["getA", "getNew"]);
}
