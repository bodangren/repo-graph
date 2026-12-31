//! S6: old command names keep behavior and print a stderr note.

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;

fn small() -> Case {
    Case::scanned("s6_old_names", "small", "small")
}

fn note_for(old: &str, replacement: &str) -> String {
    format!("Note: \"{old}\" is an old name. Use: repo-graph {replacement}\n")
}

fn assert_note_first(stderr: &str, note: &str) {
    let mut lines = stderr.lines();
    let first = lines.next().unwrap_or("");
    assert_eq!(format!("{first}\n"), note, "first stderr line mismatch\nfull stderr:\n{stderr}");
    // once
    assert_eq!(stderr.matches(note.trim()).count(), 1, "note must appear once\nstderr:\n{stderr}");
}

fn stderr_without_note(stderr: &str, note: &str) -> String {
    let mut removed = false;
    let mut out = String::new();
    for line in stderr.lines() {
        let with_nl = format!("{line}\n");
        if !removed && with_nl == note {
            removed = true;
            continue;
        }
        out.push_str(&with_nl);
    }
    out
}

#[test]
fn search_note_on_success() {
    let case = small();
    let done = case.execute(&["search", "graph.db", "profile"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    let note = note_for("search", "explore <db> <query> --depth 0");
    assert_note_first(&done.stderr, &note);
}

#[test]
fn callers_note_on_success() {
    let case = small();
    let done = case.execute(&["callers", "graph.db", "buildProfile"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    let note = note_for("callers", "impact <db> <node> --direction callers");
    assert_note_first(&done.stderr, &note);
}

#[test]
fn deps_note_on_success() {
    let case = small();
    let done = case.execute(&["deps", "graph.db", "formatName"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    let note = note_for("deps", "impact <db> <node> --direction in");
    assert_note_first(&done.stderr, &note);
}

#[test]
fn deps_downstream_note_on_success() {
    let case = small();
    let done = case.execute(&["deps", "graph.db", "greetGuest", "--downstream"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    let note = note_for("deps", "impact <db> <node> --direction out");
    assert_note_first(&done.stderr, &note);
}

#[test]
fn inspect_note_on_success() {
    let case = small();
    let done = case.execute(&["inspect", "graph.db", "buildProfile"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    let note = note_for("inspect", "impact <db> <node> --direction both");
    assert_note_first(&done.stderr, &note);
}

#[test]
fn note_appears_on_no_match() {
    let case = small();
    let done = case.execute(&["callers", "graph.db", "zebra"], Run::default());
    assert_eq!(done.code, 1);
    let note = note_for("callers", "impact <db> <node> --direction callers");
    assert_note_first(&done.stderr, &note);
}

#[test]
fn note_appears_on_ambiguity() {
    let case = small();
    let done = case.execute(&["deps", "graph.db", "render"], Run::default());
    assert_eq!(done.code, 2);
    let note = note_for("deps", "impact <db> <node> --direction in");
    assert_note_first(&done.stderr, &note);
}

#[test]
fn note_appears_on_missing_database() {
    let case = Case::new("s6_old_names", "missing_db", "");
    let done = case.execute(&["inspect", "missing.db", "a"], Run::default());
    assert_ne!(done.code, 0);
    let note = note_for("inspect", "impact <db> <node> --direction both");
    assert_note_first(&done.stderr, &note);
}

#[test]
fn note_appears_with_json() {
    let case = small();
    let done = case.execute(&["search", "graph.db", "profile", "--json"], Run::default());
    assert_eq!(done.code, 0, "stdout:\n{}\nstderr:\n{}", done.stdout, done.stderr);
    let note = note_for("search", "explore <db> <query> --depth 0");
    assert_note_first(&done.stderr, &note);
    // stdout must still be valid JSON (note is on stderr only)
    let _: serde_json::Value = serde_json::from_str(&done.stdout).expect("stdout stays JSON");
}

#[test]
fn note_does_not_appear_on_usage_error() {
    let case = small();
    let done = case.execute(&["search", "graph.db"], Run::default());
    assert_eq!(done.code, 3);
    assert!(!done.stderr.contains("is an old name"), "stderr:\n{}", done.stderr);
}

#[test]
fn note_does_not_appear_on_help() {
    let case = small();
    let done = case.execute(&["help", "search"], Run::default());
    // help exits 0
    assert_eq!(done.code, 0, "stderr:\n{}", done.stderr);
    assert!(!done.stderr.contains("is an old name"), "stderr:\n{}", done.stderr);
}

#[test]
fn explore_and_impact_have_no_note() {
    let case = small();
    let explore = case.execute(&["explore", "graph.db", "buildProfile"], Run::default());
    assert_eq!(explore.code, 0);
    assert!(!explore.stderr.contains("is an old name"), "stderr:\n{}", explore.stderr);

    let impact = case.execute(&["impact", "graph.db", "buildProfile"], Run::default());
    assert_eq!(impact.code, 0);
    assert!(!impact.stderr.contains("is an old name"), "stderr:\n{}", impact.stderr);
}

#[test]
fn old_name_stdout_and_exit_stay_the_same_except_note() {
    let case = small();
    // search: stdout must stay the same as today (table/absolute paths) apart from stderr note.
    let done = case.execute(&["search", "graph.db", "profile"], Run::default());
    assert_eq!(done.code, 0);
    let note = note_for("search", "explore <db> <query> --depth 0");
    let without = stderr_without_note(&done.stderr, &note);
    // The old name currently emits nothing on stderr for this case.
    assert_eq!(without, "", "stderr apart from note must stay the same\nfull stderr:\n{}", done.stderr);
    assert!(done.stdout.contains("type      | name"), "stdout shape must remain table");
    assert!(done.stdout.contains(case.root_str()), "search stdout must keep absolute paths");
}

#[test]
fn old_name_json_structure_stays_the_same_except_note() {
    let case = small();
    let done = case.execute(&["inspect", "graph.db", "describeProfile", "--json"], Run::default());
    assert_eq!(done.code, 0);
    let note = note_for("inspect", "impact <db> <node> --direction both");
    assert_note_first(&done.stderr, &note);
    let v: Value = serde_json::from_str(&done.stdout).expect("json");
    // Old inspect JSON shape stays the same.
    assert!(v.get("node").is_some());
    assert!(v.get("outgoing").is_some());
    assert!(v.get("incoming").is_some());
    assert!(v.get("unresolved").is_some());
}

#[test]
fn note_appears_on_old_database() {
    let case = Case::new("s6_old_names", "old_db", "");
    case.write("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true }, \"include\": [\"src\"] }\n");
    case.write("src/a.ts", "export function helper(): number {\n  return 1;\n}\n");
    let sql = std::fs::read_to_string(common::tests_dir().join("fixtures/s3_version2.sql")).expect("read the version 2 graph");
    case.sql("graph.db", &sql.replace("__ROOT__", case.root_str()));

    let done = case.execute(&["search", "graph.db", "helper"], Run::default());
    assert_ne!(done.code, 0);
    let note = note_for("search", "explore <db> <query> --depth 0");
    assert_note_first(&done.stderr, &note);
}
