//! S6: unknown/foreign options are refused for read commands.

#[macro_use]
mod common;

use common::{Case, Run};

fn small() -> Case {
    Case::scanned("s6_option_validation", "small", "small")
}

fn assert_refused(case: &Case, args: &[&str], expected_stderr: &str) {
    let done = case.execute(args, Run::default());
    assert_eq!(done.code, 3, "args: {args:?}\nstdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert_eq!(done.stdout, "", "args: {args:?}\nstdout must be empty");
    assert_eq!(done.stderr, expected_stderr, "args: {args:?}");
}

#[test]
fn search_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["search", "graph.db", "profile", "--banana"],
        "Usage: search does not take --banana; see repo-graph help search\n",
    );
}

#[test]
fn deps_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["deps", "graph.db", "formatName", "--banana"],
        "Usage: deps does not take --banana; see repo-graph help deps\n",
    );
}

#[test]
fn callers_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["callers", "graph.db", "formatName", "--banana"],
        "Usage: callers does not take --banana; see repo-graph help callers\n",
    );
}

#[test]
fn inspect_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["inspect", "graph.db", "formatName", "--banana"],
        "Usage: inspect does not take --banana; see repo-graph help inspect\n",
    );
}

#[test]
fn path_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["path", "graph.db", "greetGuest", "formatName", "--banana"],
        "Usage: path does not take --banana; see repo-graph help path\n",
    );
}

#[test]
fn stats_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["stats", "graph.db", "--banana"],
        "Usage: stats does not take --banana; see repo-graph help stats\n",
    );
}

#[test]
fn files_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["files", "graph.db", "--banana"],
        "Usage: files does not take --banana; see repo-graph help files\n",
    );
}

#[test]
fn audit_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["audit", "graph.db", "--banana"],
        "Usage: audit does not take --banana; see repo-graph help audit\n",
    );
}

#[test]
fn explore_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["explore", "graph.db", "formatName", "--banana"],
        "Usage: explore does not take --banana; see repo-graph help explore\n",
    );
}

#[test]
fn affected_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["affected", "graph.db", "src/utils.ts", "--banana"],
        "Usage: affected does not take --banana; see repo-graph help affected\n",
    );
}

#[test]
fn impact_rejects_unknown_option() {
    let case = small();
    assert_refused(
        &case,
        &["impact", "graph.db", "formatName", "--banana"],
        "Usage: impact does not take --banana; see repo-graph help impact\n",
    );
}

#[test]
fn search_rejects_from_package_space_form() {
    let case = small();
    // search does not take --from-package; space form => rule 3 (not a command that takes it)
    assert_refused(
        &case,
        &["search", "graph.db", "profile", "--from-package", "app"],
        "Usage: search does not take --from-package; see repo-graph help search\n",
    );
}

#[test]
fn option_before_node_is_not_positional() {
    let case = small();
    // --edge-type is a valid option for impact and its value must not be read as the node.
    let done = case.execute(&["impact", "graph.db", "--edge-type", "calls", "formatName"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert!(done.stdout.contains("formatName"), "stdout:\n{}", done.stdout);
    // Should behave same as normal order.
    let normal = case.execute(&["impact", "graph.db", "formatName", "--edge-type", "calls"], Run::default());
    assert_eq!(done.stdout, normal.stdout);
    assert_eq!(done.stderr, normal.stderr);
}

#[test]
fn query_rejects_json_after_sql() {
    let case = small();
    let done = case.execute(&["query", "graph.db", "SELECT 1", "--json"], Run::default());
    assert_eq!(done.code, 3, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert_eq!(done.stdout, "");
    assert_eq!(done.stderr, "Usage: query does not take --json; see repo-graph help query\n");
}

#[test]
fn query_accepts_sql_starting_with_double_dash() {
    let case = small();
    let done = case.execute(&["query", "graph.db", "-- a comment\nSELECT 1 AS one"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert!(done.stdout.contains("one"), "stdout:\n{}", done.stdout);
}
