//! S3 and later: the schema version, and databases of another version.

#[macro_use]
mod common;

use common::{Case, Done, Run, tests_dir};
use serde_json::{Value, json};

const SOURCE: &str = "export function helper(): number {\n  return 1;\n}\n\nexport function run(): number {\n  return helper();\n}\n";

const OLD: &str = "Database graph.db was built by another version of repo-graph. Run repo-graph scan again.";

fn project(name: &'static str) -> Case {
    let case = Case::new("s3_schema", name, "");
    case.write("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true }, \"include\": [\"src\"] }\n");
    case.write("src/a.ts", SOURCE);
    case
}

/// The project with a graph of version 2 in `graph.db`.
fn version2(name: &'static str) -> Case {
    let case = project(name);
    let sql = std::fs::read_to_string(tests_dir().join("fixtures/s3_version2.sql")).expect("read the version 2 graph");
    case.sql("graph.db", &sql.replace("__ROOT__", case.root_str()));
    case
}

fn database_bytes(case: &Case) -> Vec<u8> {
    std::fs::read(case.path("graph.db")).expect("read the database")
}

fn execute(case: &Case, args: &[&str]) -> Done {
    case.execute(args, Run::default())
}

/// stderr without the note line that an old command name writes first.
fn after_note(stderr: &str) -> &str {
    match stderr.split_once('\n') {
        Some((first, rest)) if first.contains("\" is an old name. Use: ") => rest,
        _ => stderr,
    }
}

/// The command refuses the database with `code`, and leaves the file as it is.
fn assert_refused(case: &Case, args: &[&str], code: i32) {
    let before = database_bytes(case);
    let done = execute(case, args);
    assert_eq!(done.code, code, "{args:?}: {}{}", done.stdout, done.stderr);
    assert_eq!(done.stdout, "", "{args:?}");
    assert_eq!(after_note(&done.stderr).trim_end(), OLD, "{args:?}");
    assert_unchanged(case, args, &before);
}

/// As [`assert_refused`], with the error as JSON on stdout.
fn assert_refused_json(case: &Case, args: &[&str], code: i32) {
    let before = database_bytes(case);
    // `query` takes the option only before the database.
    let at = if args[0] == "query" { 1 } else { args.len() };
    let args = [&args[..at], &["--json"], &args[at..]].concat();
    let done = execute(case, &args);
    assert_eq!(done.code, code, "{args:?}: {}{}", done.stdout, done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).unwrap_or_else(|error| panic!("{args:?}: {error}: {}", done.stdout));
    assert_eq!(report, json!({ "error": OLD }), "{args:?}");
    assert_unchanged(case, &args, &before);
}

fn assert_unchanged(case: &Case, args: &[&str], before: &[u8]) {
    assert!(database_bytes(case) == before, "{args:?} changed the database");
    for side in ["graph.db-wal", "graph.db-journal", "graph.db-shm"] {
        assert!(!case.path(side).exists(), "{args:?} left {side}");
    }
}

/// Each command in its text and JSON forms.
macro_rules! old_database {
    ($($name:ident => [$($arg:expr),+];)+) => {
        $(
            #[test]
            fn $name() {
                let case = version2(stringify!($name));
                assert_refused(&case, &[$($arg),+], 4);
                assert_refused_json(&case, &[$($arg),+], 4);
            }
        )+
    };
}

old_database! {
    old_query => ["query", "graph.db", "SELECT name FROM nodes"];
    old_search => ["search", "graph.db", "helper"];
    old_deps => ["deps", "graph.db", "run"];
    old_callers => ["callers", "graph.db", "helper"];
    old_path => ["path", "graph.db", "run", "helper"];
    old_stats => ["stats", "graph.db"];
    old_files => ["files", "graph.db"];
    old_inspect => ["inspect", "graph.db", "helper"];
    old_audit => ["audit", "graph.db"];
    old_explore => ["explore", "graph.db", "helper"];
    old_affected => ["affected", "graph.db", "src/a.ts"];
    old_impact => ["impact", "graph.db", "helper"];
}

#[test]
fn old_init() {
    let case = version2("old_init");
    assert_refused(&case, &["init", "graph.db"], 4);
}

#[test]
fn old_export_dot() {
    let case = version2("old_export_dot");
    assert_refused(&case, &["export-dot", "graph.db"], 4);
    assert_refused(&case, &["export-dot", "graph.db", "--output", "graph.dot"], 4);
    assert!(!case.path("graph.dot").exists());
}

#[test]
fn old_export_html() {
    let case = version2("old_export_html");
    assert_refused(&case, &["export-html", "graph.db"], 4);
    assert_refused(&case, &["export-html", "graph.db", "--output", "graph.html"], 4);
    assert!(!case.path("graph.html").exists());
}

#[test]
fn old_verify() {
    let case = version2("old_verify");
    assert_refused(&case, &["verify", "graph.db", "helper"], 2);
    assert_refused_json(&case, &["verify", "graph.db", "helper"], 2);
}

#[test]
fn old_diff() {
    let case = version2("old_diff");
    case.git_fixture();
    assert_refused(&case, &["diff", "graph.db", "HEAD"], 2);
    assert_refused_json(&case, &["diff", "graph.db", "HEAD"], 2);
}

/// The rule is "not 7", so a database of a later version is old too.
#[test]
fn a_database_of_a_later_version_is_old() {
    let case = project("a_database_of_a_later_version_is_old");
    case.scan();
    case.sql("graph.db", "PRAGMA user_version = 8");
    assert_refused(&case, &["stats", "graph.db"], 4);
}

fn update(case: &Case) -> Value {
    let done = execute(case, &["update", "graph.db", "--json", "src/a.ts"]);
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    serde_json::from_str(&done.stdout).expect("json")
}

fn user_version(case: &Case) -> Vec<String> {
    case.lines("SELECT user_version FROM pragma_user_version")
}

#[test]
fn update_of_a_version_2_database_does_a_full_scan() {
    let case = version2("update_of_a_version_2_database_does_a_full_scan");
    let report = update(&case);
    assert_eq!(report["mode"], "full-rescan", "{report}");
    assert_eq!(report["fallbackReason"], "incompatible-schema", "{report}");
    case.assert_equals_full_scan("graph.db");
    assert_eq!(user_version(&case), ["7"]);
}

/// Only `user_version` tells the version here: the stored schema version is the current one.
#[test]
fn update_reads_the_version_of_the_database() {
    let case = project("update_reads_the_version_of_the_database");
    case.scan();
    case.sql("graph.db", "PRAGMA user_version = 0");
    let report = update(&case);
    assert_eq!(report["fallbackReason"], "incompatible-schema", "{report}");
    assert_eq!(user_version(&case), ["7"]);
}

#[test]
fn scan_replaces_a_version_2_database() {
    let case = version2("scan_replaces_a_version_2_database");
    case.scan();
    assert_eq!(user_version(&case), ["7"]);
    assert_eq!(execute(&case, &["stats", "graph.db"]).code, 0);
}

fn scanned(name: &'static str) -> Case {
    let case = project(name);
    case.scan();
    case
}

fn initialized(name: &'static str) -> Case {
    let case = project(name);
    case.prepare(&["init", "graph.db"]);
    case
}

fn assert_version_3_tables(case: &Case) {
    let tables = "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'nodes_fts%' \
                  AND name != 'sqlite_sequence' ORDER BY name";
    assert_eq!(case.lines(tables), ["edges", "files", "meta", "nodes", "reach", "unresolved", "watched"]);
    let columns = |table: &str| case.lines(&format!("SELECT group_concat(name, ' ') FROM pragma_table_info('{table}')")).join("");
    assert_eq!(columns("nodes"), "id type name file_path line_start line_end summary documentation tags complexity package_id");
    assert_eq!(columns("edges"), "id source target type metadata");
    assert_eq!(columns("files"), "path content_hash size modified_at indexed_at");
    assert_eq!(columns("meta"), "key value");
    assert_eq!(columns("reach"), "source target depth extra_paths");
}

fn assert_unresolved_table(case: &Case) {
    assert_eq!(
        case.lines("SELECT name, type, \"notnull\" FROM pragma_table_info('unresolved')"),
        ["source | TEXT | 1", "type | TEXT | 1", "expression | TEXT | 1", "line | INTEGER | 0", "metadata | TEXT | 0"]
    );
}

fn assert_version_3_indexes(case: &Case) {
    let indexes = "SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name";
    assert_eq!(
        case.lines(indexes),
        [
            "idx_edges_source_type | edges",
            "idx_edges_target_type | edges",
            "idx_edges_type | edges",
            "idx_nodes_file_path | nodes",
            "idx_nodes_name | nodes",
            "idx_nodes_type | nodes",
            "idx_reach_target_depth | reach",
            "idx_unresolved_source | unresolved",
        ]
    );
    assert_eq!(case.lines("SELECT name FROM pragma_index_info('idx_unresolved_source')"), ["source"]);
}

#[test]
fn scan_makes_the_tables_of_version_3() {
    assert_version_3_tables(&scanned("scan_makes_the_tables_of_version_3"));
}

#[test]
fn init_makes_the_tables_of_version_3() {
    assert_version_3_tables(&initialized("init_makes_the_tables_of_version_3"));
}

#[test]
fn scan_makes_the_unresolved_table() {
    assert_unresolved_table(&scanned("scan_makes_the_unresolved_table"));
}

#[test]
fn scan_makes_only_the_indexes_of_version_3() {
    assert_version_3_indexes(&scanned("scan_makes_only_the_indexes_of_version_3"));
}

#[test]
fn init_makes_only_the_indexes_of_version_3() {
    assert_version_3_indexes(&initialized("init_makes_only_the_indexes_of_version_3"));
}

#[test]
fn reach_has_no_rowid() {
    let case = scanned("reach_has_no_rowid");
    let sql = "SELECT instr(upper(sql), 'WITHOUT ROWID') > 0 FROM sqlite_master WHERE name = 'reach'";
    assert_eq!(case.lines(sql), ["1"]);
}

#[test]
fn scan_records_version_7() {
    let case = scanned("scan_records_version_7");
    assert_eq!(user_version(&case), ["7"]);
    assert_eq!(case.lines("SELECT json_extract(value, '$.schemaVersion') FROM meta WHERE key = 'graph'"), ["6.0.0"]);
}

/// `init` may run again on its own database, and the database stays readable.
#[test]
fn init_records_version_7() {
    let case = initialized("init_records_version_7");
    assert_eq!(user_version(&case), ["7"]);
    case.prepare(&["init", "graph.db"]);
    case.prepare(&["stats", "graph.db"]);
}

/// A released build writes version 6. Its `uses` rows lack a field, and its update cannot read the rows of this build, so
/// neither build takes the database of the other: a query refuses it, and `update` scans again.
#[test]
fn a_database_of_version_6_is_refused_and_an_update_scans_again() {
    let case = scanned("a_database_of_version_6_is_refused_and_an_update_scans_again");
    case.sql("graph.db", "PRAGMA user_version = 6; UPDATE meta SET value = replace(value, '\"6.0.0\"', '\"5.0.0\"') WHERE key = 'graph'");
    case.append("src/a.ts", "export function added(): void {}\n");
    assert_refused(&case, &["stats", "graph.db"], 4);
    assert_refused_json(&case, &["search", "graph.db", "helper"], 4);
    let report = update(&case);
    assert_eq!(report["mode"], "full-rescan", "{report}");
    assert_eq!(report["fallbackReason"], "incompatible-schema", "{report}");
    assert_eq!(user_version(&case), ["7"]);
    case.assert_equals_full_scan("graph.db");
}
