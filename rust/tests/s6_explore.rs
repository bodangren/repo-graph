//! S6: explore --type filter and documentation in explore --json.

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;

fn small() -> Case {
    Case::scanned("s6_explore", "small", "small")
}

#[test]
fn explore_type_filters_matches() {
    let case = small();
    let done = case.execute(&["explore", "graph.db", "profile", "--type=function"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    // The match lines name their files, so only the type at the start of a line tells what matched.
    let matches: Vec<&str> = done
        .stdout
        .lines()
        .skip_while(|line| !line.starts_with("Matches ("))
        .skip(1)
        .take_while(|line| !line.is_empty())
        .filter(|line| !line.starts_with("    "))
        .collect();
    assert!(matches.iter().any(|line| line.starts_with("  function:ProfileCard ")), "stdout:\n{}", done.stdout);
    assert!(matches.iter().all(|line| line.starts_with("  function:")), "stdout:\n{}", done.stdout);
}

#[test]
fn explore_type_filter_applies_before_limit() {
    let case = small();
    // Without type, profile matches include param/file before function; with --type=function and limit 1
    // we should still get a function match (not empty).
    let done = case.execute(&["explore", "graph.db", "profile", "--type=function", "--limit", "1", "--json"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    let v: Value = serde_json::from_str(&done.stdout).expect("json");
    let matches = v["matches"].as_array().expect("matches");
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0]["type"], "function");
}

#[test]
fn explore_type_unknown_gives_no_matches_exit_0() {
    let case = small();
    let done = case.execute(&["explore", "graph.db", "profile", "--type=spaceship"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert!(done.stdout.contains("(no matches)") || done.stdout.contains("Matches (0)") || done.stdout.contains("\"matches\":[]"), "stdout:\n{}", done.stdout);
}

#[test]
fn explore_type_space_form_is_usage_error() {
    let case = small();
    let done = case.execute(&["explore", "graph.db", "profile", "--type", "function"], Run::default());
    assert_eq!(done.code, 3, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert_eq!(done.stdout, "");
    assert_eq!(done.stderr, "Usage: --type is written --type=value\n");
}

#[test]
fn explore_json_includes_documentation_like_search() {
    let case = small();
    let explore = case.execute(&["explore", "graph.db", "profile", "--json", "--limit", "3"], Run::default());
    assert_eq!(explore.code, 0, "stdout:\n{}\nstderr:\n{}", explore.stdout, explore.stderr);
    let v: Value = serde_json::from_str(&explore.stdout).expect("json");
    let matches = v["matches"].as_array().expect("matches");
    // ProfileCard (a function with documentation in search) should be present and carry documentation.
    let card = matches.iter().find(|m| m["name"] == "ProfileCard").expect("ProfileCard in matches");
    assert!(card.get("documentation").is_some(), "documentation missing: {card}");
    let doc = &card["documentation"];
    assert_eq!(doc["version"], 1);
    assert_eq!(doc["hasJsDoc"], false);
    assert_eq!(doc["declarationForm"], "function");
}

#[test]
fn explore_json_documentation_matches_search_value() {
    let case = small();
    let search = case.execute(&["search", "graph.db", "profile", "--json", "--limit", "3"], Run::default());
    assert_eq!(search.code, 0);
    let search_v: Value = serde_json::from_str(&search.stdout).expect("json");
    let search_arr = search_v.as_array().expect("search is array");
    let search_card = search_arr.iter().find(|m| m["name"] == "ProfileCard").expect("ProfileCard");

    let explore = case.execute(&["explore", "graph.db", "profile", "--json", "--limit", "3"], Run::default());
    assert_eq!(explore.code, 0);
    let explore_v: Value = serde_json::from_str(&explore.stdout).expect("json");
    let matches = explore_v["matches"].as_array().expect("matches");
    let explore_card = matches.iter().find(|m| m["name"] == "ProfileCard").expect("ProfileCard");

    assert_eq!(explore_card["documentation"], search_card["documentation"]);
}

#[test]
fn explore_text_unchanged_by_documentation_rule() {
    let case = small();
    // Text output does not change (documentation is JSON-only). Smoke check: no "documentation" key spills.
    let done = case.execute(&["explore", "graph.db", "profile"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    assert!(!done.stdout.contains("\"documentation\""), "stdout:\n{}", done.stdout);
}
