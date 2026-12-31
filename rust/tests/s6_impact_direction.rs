//! S6: `impact --direction` must match the old commands (byte-identical apart from the note).

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;

fn small() -> Case {
    Case::scanned("s6_impact_direction", "small", "small")
}

fn workspace() -> Case {
    Case::scanned("s6_impact_direction", "workspace", "workspace")
}


#[test]
fn direction_callers_matches_callers_text() {
    let case = small();
    let old = case.execute(&["callers", "graph.db", "formatName"], Run::default());
    let new = case.execute(&["impact", "graph.db", "formatName", "--direction", "callers"], Run::default());
    // Old name will gain a note on stderr; the new form must not. Compare stdout/exit and
    // compare new stderr to old stderr with the note line removed.
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
    let old_stderr_without_note: String = old
        .stderr
        .lines()
        .filter(|l| !l.starts_with("Note: \"callers\" is an old name."))
        .map(|l| format!("{l}\n"))
        .collect();
    assert_eq!(new.stderr, old_stderr_without_note);
}

#[test]
fn direction_callers_matches_callers_json() {
    let case = small();
    let old = case.execute(&["callers", "graph.db", "formatName", "--json", "--depth", "3", "--limit", "2"], Run::default());
    let new = case.execute(
        &["impact", "graph.db", "formatName", "--direction", "callers", "--json", "--depth", "3", "--limit", "2"],
        Run::default(),
    );
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
    let old_stderr_without_note: String = old
        .stderr
        .lines()
        .filter(|l| !l.starts_with("Note: \"callers\" is an old name."))
        .map(|l| format!("{l}\n"))
        .collect();
    assert_eq!(new.stderr, old_stderr_without_note);
}

#[test]
fn direction_in_matches_deps_text() {
    let case = small();
    let old = case.execute(&["deps", "graph.db", "formatName"], Run::default());
    let new = case.execute(&["impact", "graph.db", "formatName", "--direction", "in"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
    let old_stderr_without_note: String = old
        .stderr
        .lines()
        .filter(|l| !l.starts_with("Note: \"deps\" is an old name."))
        .map(|l| format!("{l}\n"))
        .collect();
    assert_eq!(new.stderr, old_stderr_without_note);
}

#[test]
fn direction_out_matches_deps_downstream_text() {
    let case = small();
    let old = case.execute(&["deps", "graph.db", "greetGuest", "--downstream"], Run::default());
    let new = case.execute(&["impact", "graph.db", "greetGuest", "--direction", "out"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
    let old_stderr_without_note: String = old
        .stderr
        .lines()
        .filter(|l| !l.starts_with("Note: \"deps\" is an old name."))
        .map(|l| format!("{l}\n"))
        .collect();
    assert_eq!(new.stderr, old_stderr_without_note);
}

#[test]
fn direction_both_matches_inspect_text() {
    let case = small();
    let old = case.execute(&["inspect", "graph.db", "buildProfile"], Run::default());
    let new = case.execute(&["impact", "graph.db", "buildProfile", "--direction", "both"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
    let old_stderr_without_note: String = old
        .stderr
        .lines()
        .filter(|l| !l.starts_with("Note: \"inspect\" is an old name."))
        .map(|l| format!("{l}\n"))
        .collect();
    assert_eq!(new.stderr, old_stderr_without_note);
}

#[test]
fn direction_both_matches_inspect_json() {
    let case = small();
    let old = case.execute(&["inspect", "graph.db", "describeProfile", "--json"], Run::default());
    let new = case.execute(&["impact", "graph.db", "describeProfile", "--direction", "both", "--json"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
    let old_stderr_without_note: String = old
        .stderr
        .lines()
        .filter(|l| !l.starts_with("Note: \"inspect\" is an old name."))
        .map(|l| format!("{l}\n"))
        .collect();
    assert_eq!(new.stderr, old_stderr_without_note);
}

#[test]
fn direction_in_json_shape_matches_deps() {
    let case = small();
    let old = case.execute(&["deps", "graph.db", "formatName", "--json", "--depth", "2", "--limit", "2"], Run::default());
    let new = case.execute(
        &["impact", "graph.db", "formatName", "--direction", "in", "--json", "--depth", "2", "--limit", "2"],
        Run::default(),
    );
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
    let v: Value = serde_json::from_str(&new.stdout).expect("json");
    assert!(v.get("node").is_some());
    assert!(v.get("results").is_some());
    assert!(v.get("total").is_some());
}

#[test]
fn direction_out_json_shape_matches_deps_downstream() {
    let case = small();
    let old = case.execute(&["deps", "graph.db", "greetGuest", "--downstream", "--json"], Run::default());
    let new = case.execute(&["impact", "graph.db", "greetGuest", "--direction", "out", "--json"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
    let v: Value = serde_json::from_str(&new.stdout).expect("json");
    assert!(v.get("node").is_some());
    let results = v.get("results").and_then(|r| r.as_array()).expect("results array");
    assert!(!results.is_empty());
}

#[test]
fn direction_callers_depth_and_limit_defaults_match_deps() {
    let case = small();
    // Default for callers is depth 1, no limit (like deps). Compare with explicit deps defaults.
    let old = case.execute(&["callers", "graph.db", "formatName"], Run::default());
    let new = case.execute(&["impact", "graph.db", "formatName", "--direction", "callers"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
}

#[test]
fn direction_resolves_file_path_like_impact() {
    let case = small();
    // plain impact accepts file paths; --direction modes must do the same.
    // Compare with deps --downstream by node name (same node, same direction).
    let by_name = case.execute(&["deps", "graph.db", "utils.ts", "--downstream"], Run::default());
    let by_path = case.execute(&["impact", "graph.db", "src/utils.ts", "--direction", "out"], Run::default());
    assert_eq!(by_path.code, by_name.code, "stdout:\n{}\nstderr:\n{}", by_path.stdout, by_path.stderr);
    assert_eq!(by_path.stdout, by_name.stdout, "stdout:\n{}\nstderr:\n{}", by_path.stdout, by_path.stderr);
}

#[test]
fn direction_does_not_make_empty_file_node_for_unknown_file_path() {
    let case = small();
    // plain impact makes an empty file node for an unknown file path today (returns exit 0, (no relationships)).
    // --direction mode must NOT do that; it should report no match / exit 1 like deps/callers.
    let new = case.execute(&["impact", "graph.db", "src/zebra.ts", "--direction", "in"], Run::default());
    assert_eq!(new.code, 1, "stdout:\n{}\nstderr:\n{}", new.stdout, new.stderr);
    assert!(new.stdout.contains("(no matches)") || new.stderr.contains("not found") || new.stderr.contains("No node"), "stdout:\n{}\nstderr:\n{}", new.stdout, new.stderr);
}

#[test]
fn direction_bad_value_is_usage_error() {
    let case = small();
    let done = case.execute(&["impact", "graph.db", "formatName", "--direction", "sideways"], Run::default());
    assert_eq!(done.code, 3, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert_eq!(done.stdout, "");
    assert_eq!(done.stderr, "Usage: --direction requires callers, in, out, or both\n");
}

#[test]
fn direction_missing_value_is_usage_error() {
    let case = small();
    let done = case.execute(&["impact", "graph.db", "formatName", "--direction"], Run::default());
    assert_eq!(done.code, 3, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert_eq!(done.stdout, "");
    assert_eq!(done.stderr, "Usage: --direction requires callers, in, out, or both\n");
}

#[test]
fn direction_last_wins() {
    let case = small();
    let out = case.execute(&["impact", "graph.db", "greetGuest", "--direction", "in", "--direction", "out"], Run::default());
    let expected = case.execute(&["deps", "graph.db", "greetGuest", "--downstream"], Run::default());
    assert_eq!(out.code, expected.code);
    assert_eq!(out.stdout, expected.stdout);
}

#[test]
fn direction_refusal_names_the_direction_that_wins() {
    let case = small();
    let done = case.execute(
        &["impact", "graph.db", "formatName", "--direction", "in", "--edge-type", "calls", "--direction", "out"],
        Run::default(),
    );
    assert_eq!(done.code, 3, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert_eq!(done.stderr, "Usage: impact --direction out does not take --edge-type; see repo-graph help impact\n");
}

#[test]
fn direction_foreign_option_is_usage_error() {
    let case = small();
    let done = case.execute(&["impact", "graph.db", "formatName", "--direction", "callers", "--edge-type", "calls"], Run::default());
    assert_eq!(done.code, 3, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert_eq!(done.stdout, "");
    assert_eq!(
        done.stderr,
        "Usage: impact --direction callers does not take --edge-type; see repo-graph help impact\n"
    );
}

#[test]
fn direction_foreign_option_reports_first_bad_option() {
    let case = small();
    let done = case.execute(
        &["impact", "graph.db", "formatName", "--direction", "both", "--edge-type", "calls", "--include-source"],
        Run::default(),
    );
    assert_eq!(done.code, 3, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert_eq!(done.stdout, "");
    assert_eq!(
        done.stderr,
        "Usage: impact --direction both does not take --edge-type; see repo-graph help impact\n"
    );
}

#[test]
fn direction_both_only_accepts_json() {
    let case = small();
    let done = case.execute(&["impact", "graph.db", "formatName", "--direction", "both", "--depth", "2"], Run::default());
    assert_eq!(done.code, 3, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert_eq!(done.stdout, "");
    assert_eq!(
        done.stderr,
        "Usage: impact --direction both does not take --depth; see repo-graph help impact\n"
    );
}

#[test]
fn direction_option_before_node_is_accepted() {
    let case = small();
    let done = case.execute(&["impact", "graph.db", "--direction", "in", "formatName"], Run::default());
    let expected = case.execute(&["deps", "graph.db", "formatName"], Run::default());
    assert_eq!(done.code, expected.code);
    assert_eq!(done.stdout, expected.stdout);
}

#[test]
fn direction_with_packages_workspace() {
    let case = workspace();
    let old = case.execute(&["deps", "graph.db", "countSides", "--from-package=app"], Run::default());
    let new = case.execute(&["impact", "graph.db", "countSides", "--direction", "in", "--from-package=app"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
}
