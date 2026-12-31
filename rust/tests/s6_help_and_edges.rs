//! S6: help text and direction edge cases (no match, ambiguity, missing db, no rows).

#[macro_use]
mod common;

use common::{Case, Run};

fn small() -> Case {
    Case::scanned("s6_help_and_edges", "small", "small")
}

#[test]
fn help_lists_explore_and_impact_first() {
    let case = Case::new("s6_help_and_edges", "help", "");
    let done = case.execute(&["help"], Run::default());
    assert_eq!(done.code, 0, "stderr:\n{}", done.stderr);
    let out = &done.stdout;
    let explore = out.find("explore").expect("explore in help");
    let impact = out.find("impact").expect("impact in help");
    let search = out.find("search").expect("search in help");
    assert!(explore < search, "explore must appear before old names\n{out}");
    assert!(impact < search, "impact must appear before old names\n{out}");
    assert!(out.contains("Old names, still accepted: search, deps, callers, inspect."), "{out}");
}

#[test]
fn help_explore_mentions_type_limit_depth_include_source() {
    let case = Case::new("s6_help_and_edges", "help_explore", "");
    let done = case.execute(&["help", "explore"], Run::default());
    assert_eq!(done.code, 0);
    let out = &done.stdout;
    assert!(out.contains("Usage: repo-graph explore <db> <query> [--json] [--limit N] [--depth N] [--type=T] [--include-source]"), "{out}");
    assert!(out.contains("--type=T"), "{out}");
    assert!(out.contains("--depth 0"), "{out}");
    assert!(out.contains("--include-source"), "{out}");
}

#[test]
fn help_impact_mentions_direction_and_defaults() {
    let case = Case::new("s6_help_and_edges", "help_impact", "");
    let done = case.execute(&["help", "impact"], Run::default());
    assert_eq!(done.code, 0);
    let out = &done.stdout;
    assert!(out.contains("Usage: repo-graph impact <db> <node-or-file> [--direction callers|in|out|both] [--json] [--limit N] [--depth N] [--edge-type T] [--include-source] [--from-package=P] [--to-package=P]"), "{out}");
    assert!(out.contains("--direction callers"), "{out}");
    assert!(out.contains("--direction in"), "{out}");
    assert!(out.contains("--direction out"), "{out}");
    assert!(out.contains("--direction both"), "{out}");
}

#[test]
fn help_old_names_show_replacement() {
    let case = Case::new("s6_help_and_edges", "help_old", "");
    for (old, replacement) in [
        ("search", "repo-graph explore <db> <query> --depth 0"),
        ("callers", "repo-graph impact <db> <node> --direction callers"),
        ("deps", "repo-graph impact <db> <node> --direction in"),
        ("inspect", "repo-graph impact <db> <node> --direction both"),
    ] {
        let done = case.execute(&["help", old], Run::default());
        assert_eq!(done.code, 0, "help {old}");
        assert!(done.stdout.contains("Old name. Use:"), "help {old}:\n{}", done.stdout);
        assert!(done.stdout.contains(replacement), "help {old}:\n{}", done.stdout);
    }
}

#[test]
fn help_deps_names_out_direction_too() {
    let case = Case::new("s6_help_and_edges", "help_deps", "");
    let done = case.execute(&["help", "deps"], Run::default());
    assert_eq!(done.code, 0);
    assert!(done.stdout.contains("--direction in"), "{}", done.stdout);
    assert!(done.stdout.contains("(with --downstream: --direction out)"), "{}", done.stdout);
}

#[test]
fn direction_no_match_matches_old_command() {
    let case = small();
    let old = case.execute(&["callers", "graph.db", "zebra"], Run::default());
    let new = case.execute(&["impact", "graph.db", "zebra", "--direction", "callers"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
}

#[test]
fn direction_ambiguity_matches_old_command() {
    let case = small();
    let old = case.execute(&["deps", "graph.db", "render"], Run::default());
    let new = case.execute(&["impact", "graph.db", "render", "--direction", "in"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
}

#[test]
fn direction_missing_database_matches_old_command() {
    let case = Case::new("s6_help_and_edges", "missing_db", "");
    let old = case.execute(&["inspect", "missing.db", "a"], Run::default());
    let new = case.execute(&["impact", "missing.db", "a", "--direction", "both"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
}

#[test]
fn direction_no_rows_matches_old_command() {
    let case = small();
    let old = case.execute(&["deps", "graph.db", "unusedHelper", "--downstream"], Run::default());
    let new = case.execute(&["impact", "graph.db", "unusedHelper", "--direction", "out"], Run::default());
    assert_eq!(new.code, old.code);
    assert_eq!(new.stdout, old.stdout);
}
