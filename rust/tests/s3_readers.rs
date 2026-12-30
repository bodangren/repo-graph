//! S3: the commands that read external nodes and unresolved rows.

#[macro_use]
mod common;

use common::{Case, Done, Run};
use serde_json::Value;

fn scanned(name: &'static str) -> Case {
    Case::scanned("s3_readers", name, "s3")
}

fn execute(case: &Case, args: &[&str]) -> Done {
    case.execute(args, Run::default())
}

fn json(case: &Case, args: &[&str]) -> Value {
    let done = execute(case, args);
    serde_json::from_str(&done.stdout).unwrap_or_else(|error| panic!("{args:?}: {error}: {}{}", done.stdout, done.stderr))
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value[key].as_array().unwrap_or_else(|| panic!("no list {key} in {value}"))
}

/// The callers that `impact` lists, as `(function name, depth)`.
fn impact_callers(case: &Case, target: &str) -> Vec<(String, u64)> {
    let report = json(case, &["impact", "graph.db", target, "--json"]);
    let mut callers: Vec<(String, u64)> = list(&report, "relationships")
        .iter()
        .filter(|edge| edge["edgeType"] == "calls" && edge["direction"] == "backward")
        .map(|edge| {
            let name = edge["sourceId"].as_str().expect("a source").rsplit(':').next().expect("a name").to_string();
            (name, edge["depth"].as_u64().expect("a depth"))
        })
        .collect();
    callers.sort();
    callers
}

#[test]
fn impact_on_an_external_node_lists_a_direct_and_an_indirect_caller() {
    let case = scanned("impact_on_an_external_node_lists_a_direct_and_an_indirect_caller");
    let callers = impact_callers(&case, "external:nanoid:nanoid");
    assert_eq!(callers, [("direct".to_string(), 1), ("indirect".to_string(), 2), ("picked".to_string(), 1)]);
}

#[test]
fn reach_stores_only_targets_that_have_a_file() {
    let case = scanned("reach_stores_only_targets_that_have_a_file");
    assert_eq!(case.lines("SELECT COUNT(*) > 0 FROM edges WHERE target = 'external:nanoid:nanoid'"), ["1"]);
    let stored = "SELECT r.source, r.target FROM reach r LEFT JOIN nodes n ON n.rowid = r.target WHERE n.id IS NULL OR n.file_path = ''";
    assert_eq!(case.lines(stored), Vec::<String>::new());
    let pair = "SELECT r.depth FROM reach r JOIN nodes s ON s.rowid = r.source JOIN nodes t ON t.rowid = r.target
                WHERE s.id LIKE '%:indirect' AND t.id LIKE '%:direct'";
    assert_eq!(case.lines(pair), ["1"]);
}

#[test]
fn a_repository_node_wins_over_an_external_node_of_the_same_name() {
    let case = scanned("a_repository_node_wins_over_an_external_node_of_the_same_name");
    assert_eq!(case.lines("SELECT id FROM nodes WHERE name = 'object' AND type = 'external'"), ["external:zod:object"]);
    let report = json(&case, &["inspect", "graph.db", "object", "--json"]);
    assert_eq!(report["node"]["id"], format!("function:{}/src/names.ts:object", case.root_str()), "{report}");
}

#[test]
fn a_partial_repository_name_wins_over_a_partial_external_name() {
    let case = scanned("a_partial_repository_name_wins_over_a_partial_external_name");
    assert_eq!(case.lines("SELECT id FROM nodes WHERE name = 'parse' AND type = 'external'"), ["external:date-fns:parse"]);
    let report = json(&case, &["inspect", "graph.db", "pars", "--json"]);
    assert_eq!(report["node"]["id"], format!("function:{}/src/names.ts:parseAll", case.root_str()), "{report}");
}

#[test]
fn an_external_node_matches_a_name_that_no_other_node_has() {
    let case = scanned("an_external_node_matches_a_name_that_no_other_node_has");
    for name in ["customAlphabet", "customAlpha"] {
        let report = json(&case, &["inspect", "graph.db", name, "--json"]);
        assert_eq!(report["node"]["id"], "external:nanoid:customAlphabet", "{name}: {report}");
    }
}

#[test]
fn the_ambiguity_list_shows_the_ids_of_external_nodes() {
    let case = scanned("the_ambiguity_list_shows_the_ids_of_external_nodes");
    for command in ["inspect", "callers", "impact"] {
        let done = execute(&case, &[command, "graph.db", "format"]);
        assert_eq!(done.code, 2, "{command}: {}{}", done.stdout, done.stderr);
        for id in ["external:date-fns:format", "external:string-kit:format"] {
            assert!(done.stderr.contains(id), "{command} does not show {id}: {}", done.stderr);
        }
    }
}

#[test]
fn inspect_lists_unknown_calls_from_the_unresolved_rows() {
    let case = scanned("inspect_lists_unknown_calls_from_the_unresolved_rows");
    let done = execute(&case, &["inspect", "graph.db", "mixed", "--json"]);
    assert!(!done.stdout.contains("unresolved-call"), "{}", done.stdout);
    let report = json(&case, &["inspect", "graph.db", "mixed", "--json"]);
    let unresolved = list(&report, "unresolved");
    assert_eq!(unresolved.len(), 1, "{report}");
    assert_eq!(unresolved[0]["type"], "calls", "{report}");
    let has_text = unresolved[0].as_object().expect("an object").values().any(|value| value == "mystery");
    assert!(has_text, "{report}");
    assert!(list(&report, "outgoing").iter().any(|link| link["target_id"] == "external:drizzle-orm:eq"), "{report}");

    let text = execute(&case, &["inspect", "graph.db", "mixed"]).stdout;
    let (resolved, section) = text.split_once("Unresolved edges (1):").unwrap_or_else(|| panic!("no section with one row: {text}"));
    assert!(section.contains("mystery") && !section.contains("eq"), "{text}");
    assert!(resolved.contains("external:eq"), "{text}");
}

#[test]
fn inspect_of_an_external_node_lists_its_callers() {
    let case = scanned("inspect_of_an_external_node_lists_its_callers");
    let report = json(&case, &["inspect", "graph.db", "external:nanoid:nanoid", "--json"]);
    assert_eq!(report["node"]["type"], "external", "{report}");
    let mut callers: Vec<&str> =
        list(&report, "incoming").iter().filter(|link| link["type"] == "calls").filter_map(|link| link["source_name"].as_str()).collect();
    callers.sort_unstable();
    assert_eq!(callers, ["direct", "picked"], "{report}");
    assert!(list(&report, "outgoing").is_empty() && list(&report, "unresolved").is_empty(), "{report}");
    assert!(list(&report["freshness"], "stale").is_empty() && list(&report["freshness"], "missing").is_empty(), "{report}");
}

/// The placeholder of version 2 has the kind of the symbol, so it misses a class that implements a type alias.
#[test]
fn verify_finds_heirs_by_the_name_in_the_unresolved_rows() {
    let case = scanned("verify_finds_heirs_by_the_name_in_the_unresolved_rows");
    let report = json(&case, &["verify", "graph.db", "Shape", "--new-sig", "type Shape = { area(): string }", "--json"]);
    let callers: Vec<(&str, u64)> = list(&report, "callers")
        .iter()
        .map(|caller| (caller["symbol"].as_str().expect("a symbol"), caller["depth"].as_u64().expect("a depth")))
        .collect();
    // `maker` calls an unknown `Shape`; only `extends` and `implements` rows name heirs.
    assert_eq!(callers, [("Square", 1)], "{report}");
}

#[test]
fn audit_reports_every_edge_without_a_target() {
    let case = scanned("audit_reports_every_edge_without_a_target");
    case.sql(
        "graph.db",
        "UPDATE edges SET target = 'function:*:ghost', metadata = NULL WHERE type = 'calls' AND source LIKE '%:indirect';
         UPDATE edges SET target = 'unresolved-call:ghost', metadata = NULL WHERE type = 'calls' AND source LIKE '%:direct';",
    );
    let report = json(&case, &["audit", "graph.db", "--json"]);
    // The fixture also has one import of a missing file, which is an orphan in every version.
    let mut targets: Vec<&str> =
        list(&report, "orphanEdges").iter().filter_map(|edge| edge["target"].as_str()).filter(|target| target.contains("ghost")).collect();
    targets.sort_unstable();
    assert_eq!(targets, ["function:*:ghost", "unresolved-call:ghost"], "{report}");
}

#[test]
fn diff_counts_nodes_and_edges_but_no_unresolved_rows() {
    let case = Case::new("s3_readers", "diff_counts_nodes_and_edges_but_no_unresolved_rows", "");
    case.write("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true }, \"include\": [\"src\"] }\n");
    let source = "import { nanoid } from \"nanoid\";\n\nexport function make(): string {\n  mystery(); return nanoid();\n}\n";
    case.write("src/a.ts", source);
    case.git_fixture();
    case.scan();
    // The new line moves both calls, and the new call has an unknown target.
    case.replace("src/a.ts", "\n\nexport function make", "\n// A note.\nexport function make");
    case.replace("src/a.ts", "mystery();", "mystery(); other();");
    let report = json(&case, &["diff", "graph.db", "HEAD", "--json"]);
    assert_eq!(report["totals"]["nodes"], serde_json::json!({ "added": 0, "removed": 0, "changed": 0 }), "{report}");
    assert_eq!(report["totals"]["edges"], serde_json::json!({ "added": 0, "removed": 0 }), "{report}");
}

/// `start` and `stranger` share only a function of a package.
fn shared_package_function(name: &'static str) -> Case {
    let case = Case::new("s3_readers", name, "");
    case.write("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true }, \"include\": [\"src\"] }\n");
    case.write("src/start.ts", "import { eq } from \"drizzle-orm\";\n\nexport function start(): void {\n  eq();\n}\n");
    case.write("src/stranger.ts", "import { eq } from \"drizzle-orm\";\n\nexport function stranger(): void {\n  eq();\n}\n");
    case.write("src/stranger.test.ts", "import { stranger } from \"./stranger\";\n\nexport function testStranger(): void {\n  stranger();\n}\n");
    case.scan();
    case
}

#[test]
fn impact_does_not_pass_through_an_external_node() {
    let case = shared_package_function("impact_does_not_pass_through_an_external_node");
    let report = json(&case, &["impact", "graph.db", "start", "--json"]);
    let ends: Vec<String> = list(&report, "relationships")
        .iter()
        .flat_map(|edge| [edge["sourceId"].to_string(), edge["targetId"].to_string()])
        .collect();
    assert!(ends.iter().any(|end| end.contains("external:drizzle-orm:eq")), "{report}");
    assert!(!ends.iter().any(|end| end.contains("stranger")), "{report}");
    assert!(list(&report, "affectedTests").is_empty(), "{report}");
}

#[test]
fn export_from_a_node_does_not_pass_through_an_external_node() {
    let case = shared_package_function("export_from_a_node_does_not_pass_through_an_external_node");
    let graph = execute(&case, &["export-dot", "graph.db", "--from", "start", "--depth", "3", "--edge-type", "calls"]).stdout;
    assert!(graph.contains("external:drizzle-orm:eq"), "{graph}");
    assert!(!graph.contains("stranger"), "{graph}");
}
