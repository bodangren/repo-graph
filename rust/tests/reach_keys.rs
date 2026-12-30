//! `reach` names its nodes with integer keys, so the table stays small.

#[macro_use]
mod common;

use common::{Case, Run};

const FILES: [(&str, &str); 4] = [
    ("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true }, \"include\": [\"src\"] }\n"),
    ("src/a.ts", "export function a() {}\nexport function gone() {}\n"),
    ("src/b.ts", "import { a, gone } from './a';\nexport function b() { a(); gone(); }\n"),
    ("src/c.ts", "import { b } from './b';\nexport function c() { b(); }\n"),
];

fn project(name: &'static str) -> Case {
    let case = Case::new("reach_keys", name, "");
    for (path, text) in FILES {
        case.write(path, text);
    }
    case.scan();
    case
}

/// Rows whose source or target is not the key of a node.
fn lost_keys(case: &Case) -> Vec<String> {
    case.lines("SELECT COUNT(*) FROM reach WHERE source NOT IN (SELECT rowid FROM nodes) OR target NOT IN (SELECT rowid FROM nodes)")
}

fn impact(case: &Case) -> String {
    case.execute(&["impact", "graph.db", "function:a"], Run::default()).stdout
}

#[test]
fn reach_names_nodes_with_integer_keys() {
    let case = project("reach_names_nodes_with_integer_keys");
    assert_eq!(case.lines("SELECT DISTINCT typeof(source), typeof(target) FROM reach"), ["integer | integer"]);
    assert_eq!(lost_keys(&case), ["0"]);
}

/// A rewritten file keeps the keys of its nodes, so the rows of its users stay right.
#[test]
fn an_update_keeps_the_key_of_each_node_that_stays() {
    let case = project("an_update_keeps_the_key_of_each_node_that_stays");
    let key = "SELECT rowid FROM nodes WHERE name = 'a' AND type = 'function'";
    let before = case.lines(key);
    case.replace("src/a.ts", "export function gone() {}\n", "export function added() {}\nexport function more() {}\n");
    let done = case.execute(&["update", "graph.db", "src/a.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert_eq!(case.lines(key), before);
    assert_eq!(lost_keys(&case), ["0"]);
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn vacuum_keeps_the_rows_of_reach() {
    let case = project("vacuum_keeps_the_rows_of_reach");
    case.replace("src/a.ts", "export function gone() {}\n", "");
    assert_eq!(case.execute(&["update", "graph.db", "src/a.ts"], Run::default()).code, 0);
    let before = impact(&case);
    case.sql("graph.db", "VACUUM");
    assert_eq!(impact(&case), before);
    assert!(before.contains("calls → c "), "{before}");
}

/// A database with the text form of `reach` is from another version.
#[test]
fn a_database_of_version_3_is_refused() {
    let case = project("a_database_of_version_3_is_refused");
    case.sql("graph.db", "PRAGMA user_version = 3");
    let done = case.execute(&["stats", "graph.db"], Run::default());
    assert_eq!(done.code, 4, "{}{}", done.stdout, done.stderr);
    assert!(done.stderr.contains("another version") || done.stdout.contains("another version"), "{}{}", done.stdout, done.stderr);
}
