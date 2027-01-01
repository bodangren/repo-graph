//! S5: a query refreshes the graph when source files changed.

#[macro_use]
mod common;

use common::{Case, Run};
use std::os::unix::fs::{MetadataExt, PermissionsExt};

const FILES: [(&str, &str); 4] = [
    (
        "tsconfig.json",
        "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n",
    ),
    ("src/a.ts", "export function alpha(): void {}\n"),
    ("src/b.ts", "import { alpha } from \"./a\";\n\nexport function beta(): void {\n  alpha();\n}\n"),
    ("src/c.ts", "export function gamma(): void {}\n"),
];

fn project(name: &'static str) -> Case {
    let case = Case::new("s5_refresh", name, "");
    for (path, text) in FILES {
        case.write(path, text);
    }
    case.scan();
    case
}

fn refreshed(stderr: &str) -> bool {
    stderr.lines().any(|line| line.starts_with("Graph refreshed: "))
}

fn refresh_line(stderr: &str) -> String {
    stderr.lines().find(|line| line.starts_with("Graph refreshed: ")).unwrap_or("").to_string()
}

#[test]
fn a_changed_file_is_refreshed_and_the_next_query_is_silent() {
    let case = project("a_changed_file_is_refreshed_and_the_next_query_is_silent");
    case.replace("src/a.ts", "alpha", "omega");

    let done = case.execute(&["query", "graph.db", "SELECT name FROM nodes WHERE type = 'function' ORDER BY name"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    assert!(refresh_line(&done.stderr).contains("1 changed, 0 new, 0 deleted"), "stderr: {}", done.stderr);
    assert!(done.stdout.contains("omega"), "stdout: {}", done.stdout);
    assert!(!done.stdout.contains("alpha"), "stdout: {}", done.stdout);
    case.assert_equals_full_scan("graph.db");

    let again = case.execute(&["query", "graph.db", "SELECT name FROM nodes WHERE type = 'function' ORDER BY name"], Run::default());
    assert_eq!(again.code, 0, "{}{}", again.stdout, again.stderr);
    assert!(!refreshed(&again.stderr), "stderr: {}", again.stderr);
    assert!(!again.stderr.contains("out of date"), "stderr: {}", again.stderr);
}

#[test]
fn a_new_file_is_refreshed() {
    let case = project("a_new_file_is_refreshed");
    case.write("src/d.ts", "export function delta(): void {}\n");

    let done = case.execute(&["search", "graph.db", "delta"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    assert!(refresh_line(&done.stderr).contains("0 changed, 1 new, 0 deleted"), "stderr: {}", done.stderr);
    assert!(done.stdout.contains("delta"), "stdout: {}", done.stdout);
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn a_deleted_file_is_refreshed() {
    let case = project("a_deleted_file_is_refreshed");
    case.remove("src/c.ts");

    let done = case.execute(&["files", "graph.db"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    assert!(refresh_line(&done.stderr).contains("0 changed, 0 new, 1 deleted"), "stderr: {}", done.stderr);
    assert!(!done.stdout.contains("c.ts"), "stdout: {}", done.stdout);
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn a_renamed_file_is_refreshed_and_counts_as_two() {
    let case = project("a_renamed_file_is_refreshed_and_counts_as_two");
    case.rename("src/c.ts", "src/renamed.ts");

    let done = case.execute(&["files", "graph.db"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = refresh_line(&done.stderr);
    assert!(line.contains("0 changed, 1 new, 1 deleted"), "stderr: {}", done.stderr);
    assert!(done.stdout.contains("renamed.ts"), "stdout: {}", done.stdout);
    assert!(!done.stdout.contains("c.ts"), "stdout: {}", done.stdout);
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn a_branch_switch_and_back_is_refreshed() {
    let case = project("a_branch_switch_and_back_is_refreshed");
    case.git_fixture();

    case.git(&["checkout", "-b", "feature"]);
    case.write("src/a.ts", "export function alpha(): void {}\nexport function extra(): void {}\n");
    case.commit("add extra");
    case.git(&["checkout", "main"]);

    let back = case.execute(&["query", "graph.db", "SELECT name FROM nodes WHERE type = 'function' ORDER BY name"], Run::default());
    assert_eq!(back.code, 0, "{}{}", back.stdout, back.stderr);
    assert!(!refreshed(&back.stderr), "stderr: {}", back.stderr);
    assert!(!back.stderr.contains("out of date"), "stderr: {}", back.stderr);
    assert!(!back.stdout.contains("extra"), "stdout: {}", back.stdout);

    case.git(&["checkout", "feature"]);
    let feature = case.execute(&["query", "graph.db", "SELECT name FROM nodes WHERE type = 'function' ORDER BY name"], Run::default());
    assert_eq!(feature.code, 0, "{}{}", feature.stdout, feature.stderr);
    assert!(refreshed(&feature.stderr), "stderr: {}", feature.stderr);
    assert!(feature.stdout.contains("extra"), "stdout: {}", feature.stdout);
    case.assert_equals_full_scan("graph.db");

    case.git(&["checkout", "main"]);
    let home = case.execute(&["query", "graph.db", "SELECT name FROM nodes WHERE type = 'function' ORDER BY name"], Run::default());
    assert_eq!(home.code, 0, "{}{}", home.stdout, home.stderr);
    assert!(refreshed(&home.stderr), "stderr: {}", home.stderr);
    assert!(!home.stdout.contains("extra"), "stdout: {}", home.stdout);
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn a_touched_file_with_the_same_content_is_silent_and_repairs_the_record() {
    let case = project("a_touched_file_with_the_same_content_is_silent_and_repairs_the_record");
    let file = case.path("src/a.ts");
    let before: Vec<String> = case.lines("SELECT content_hash, size, modified_at FROM files WHERE path LIKE '%/src/a.ts'");
    assert_eq!(before.len(), 1);

    // Same bytes, different mtime.
    let text = case.read("src/a.ts");
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&file, &text).expect("rewrite same bytes");
    // Force mtime forward to avoid coarse filesystem resolution.
    let status = std::process::Command::new("python3")
        .args([
            "-c",
            "import os,sys; os.utime(sys.argv[1], (2000000000, 2000000000))",
            file.to_str().unwrap(),
        ])
        .status()
        .expect("python3");
    assert!(status.success());

    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    assert!(!done.stderr.contains("out of date"), "stderr: {}", done.stderr);

    let after: Vec<String> = case.lines("SELECT content_hash, size, modified_at FROM files WHERE path LIKE '%/src/a.ts'");
    assert_eq!(after.len(), 1);
    let before_parts: Vec<&str> = before[0].split(" | ").collect();
    let after_parts: Vec<&str> = after[0].split(" | ").collect();
    assert_eq!(before_parts[0], after_parts[0], "content hash unchanged");
    assert_eq!(before_parts[1], after_parts[1], "size unchanged");
    assert_ne!(before_parts[2], after_parts[2], "modified_at repaired");

    let again = case.execute(&["search", "graph.db", "alpha"], Run::default());
    assert_eq!(again.code, 0, "{}{}", again.stdout, again.stderr);
    assert!(!refreshed(&again.stderr), "stderr: {}", again.stderr);
    assert!(!again.stderr.contains("out of date"), "stderr: {}", again.stderr);
}

#[test]
fn a_new_file_that_no_tsconfig_lists_is_refreshed_once() {
    let case = project("a_new_file_that_no_tsconfig_lists_is_refreshed_once");
    case.write("orphan.ts", "export function orphan(): void {}\n");

    let done = case.execute(&["files", "graph.db"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    assert!(refresh_line(&done.stderr).contains("1 new"), "stderr: {}", done.stderr);

    let again = case.execute(&["files", "graph.db"], Run::default());
    assert_eq!(again.code, 0, "{}{}", again.stdout, again.stderr);
    assert!(!refreshed(&again.stderr), "stderr: {}", again.stderr);
    assert!(!again.stderr.contains("out of date"), "stderr: {}", again.stderr);
}

#[test]
fn refresh_never_replaces_the_database_file() {
    let case = project("refresh_never_replaces_the_database_file");
    let before = std::fs::metadata(case.path("graph.db")).expect("meta").ino();
    case.replace("src/a.ts", "alpha", "omega");

    let done = case.execute(&["stats", "graph.db"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    let after = std::fs::metadata(case.path("graph.db")).expect("meta").ino();
    assert_eq!(before, after, "refresh must not replace the database file");
}


#[test]
fn verify_never_writes_the_database() {
    let case = project("verify_never_writes_the_database");
    case.replace("src/a.ts", "alpha", "omega");
    let before = std::fs::read(case.path("graph.db")).expect("read db");

    let done = case.execute(&["verify", "graph.db", "--base", "graph.db", "--json"], Run::default());
    // verify keeps its present stale checks; it must not refresh/write.
    let after = std::fs::read(case.path("graph.db")).expect("read db");
    assert_eq!(before, after, "verify must not write the database");
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    // exit code is verify's own result; no refresh message
    let _ = done.code;
}

#[test]
fn diff_never_writes_the_database() {
    let case = project("diff_never_writes_the_database");
    let changed = Case::new("s5_refresh", "diff_never_writes_the_database_changed", "");
    for (path, text) in FILES {
        changed.write(path, text);
    }
    changed.replace("src/a.ts", "alpha", "omega");
    changed.scan();

    case.replace("src/a.ts", "alpha", "omega");
    let before = std::fs::read(case.path("graph.db")).expect("read db");

    let done = case.execute(&["diff", "graph.db", changed.path("graph.db").to_str().unwrap(), "--json"], Run::default());
    let after = std::fs::read(case.path("graph.db")).expect("read db");
    assert_eq!(before, after, "diff must not write the database");
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let _ = done.code;
}

#[test]
fn query_commands_refresh_but_scan_update_init_do_not_run_the_check() {
    let case = project("query_commands_refresh_but_scan_update_init_do_not_run_the_check");
    // Make the graph stale.
    case.replace("src/a.ts", "alpha", "omega");

    // A representative query command refreshes.
    let search = case.execute(&["search", "graph.db", "omega"], Run::default());
    assert_eq!(search.code, 0, "{}{}", search.stdout, search.stderr);
    assert!(refreshed(&search.stderr), "search should refresh: {}", search.stderr);

    // Make stale again.
    case.replace("src/a.ts", "omega", "zeta");

    // scan writes as today and does not run the check/refresh message.
    let scan = case.execute(&["scan", ".", "graph.db"], Run::default());
    assert_eq!(scan.code, 0, "{}{}", scan.stdout, scan.stderr);
    assert!(!scan.stderr.contains("Graph refreshed:"), "scan must not print refresh message: {}", scan.stderr);
    assert!(!scan.stderr.contains("out of date"), "scan must not print stale warning: {}", scan.stderr);

    // Make stale again for update.
    case.replace("src/a.ts", "zeta", "theta");
    let update = case.execute(&["update", "graph.db", "src/a.ts", "--json"], Run::default());
    assert_eq!(update.code, 0, "{}{}", update.stdout, update.stderr);
    assert!(!update.stderr.contains("Graph refreshed:"), "update must not print refresh message: {}", update.stderr);
    assert!(!update.stderr.contains("out of date"), "update must not print stale warning: {}", update.stderr);
}

#[test]
fn help_and_version_do_not_read_the_project_graph() {
    let case = project("help_and_version_do_not_read_the_project_graph");
    // Make graph stale and even break the db; help/version must not care.
    case.replace("src/a.ts", "alpha", "omega");
    std::fs::write(case.path("graph.db"), "not a sqlite database").expect("corrupt");

    let help = case.execute(&["help"], Run::default());
    assert_eq!(help.code, 0, "{}{}", help.stdout, help.stderr);
    assert!(!help.stderr.contains("out of date"), "stderr: {}", help.stderr);
    assert!(!help.stderr.contains("Graph refreshed"), "stderr: {}", help.stderr);

    let version = case.execute(&["version"], Run::default());
    assert_eq!(version.code, 0, "{}{}", version.stdout, version.stderr);
    assert!(!version.stderr.contains("out of date"), "stderr: {}", version.stderr);
    assert!(!version.stderr.contains("Graph refreshed"), "stderr: {}", version.stderr);
}

#[test]
fn a_database_without_project_root_gets_no_check_and_no_message() {
    let case = Case::new("s5_refresh", "a_database_without_project_root_gets_no_check_and_no_message", "");
    for (path, text) in FILES {
        case.write(path, text);
    }
    case.prepare(&["init", "graph.db"]);
    // Add a node so search has something to find; init creates schema only.
    case.sql("graph.db", "INSERT INTO nodes(id,type,name,file_path) VALUES('n1','function','alpha','<ROOT>/src/a.ts')");

    case.write("src/new.ts", "export function omega(): void {}\n");
    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    assert!(!done.stderr.contains("out of date"), "stderr: {}", done.stderr);
    assert!(!done.stderr.contains("freshness is unknown"), "stderr: {}", done.stderr);
}

#[test]
fn update_replaces_watches_when_projects_split() {
    let case = project("update_replaces_watches_when_projects_split");
    case.remove("tsconfig.json");
    case.write("src/tsconfig.json", r#"{"extends":"../base.json"}"#);
    case.write("base.json", "{}");
    let check = |path: &str| {
        let update = case.execute(&["update", "graph.db", path], Run::default());
        assert_eq!(update.code, 0, "{}", update.stderr);
        case.assert_equals_full_scan("graph.db");
        let query = case.execute(&["stats", "graph.db"], Run::default());
        assert_eq!(query.code, 0, "{}", query.stderr);
        assert!(!query.stderr.contains("out of date"), "{}", query.stderr);
    };
    check("src/tsconfig.json");
    case.write("base.json", "{ }");
    check("base.json");
    case.remove("base.json");
    check("base.json");
    case.remove("src/tsconfig.json");
    case.write("tsconfig.json", FILES[0].1);
    check("tsconfig.json");
}

#[test]
fn scan_writes_watched_rows_and_version_seven() {
    let case = project("scan_writes_watched_rows_and_version_seven");
    let version: Vec<String> = case.lines("SELECT json_extract(value, '$.schemaVersion') FROM meta WHERE key = 'graph'");
    assert_eq!(version, ["6.0.0"]);

    let user_version: Vec<String> = case.lines("PRAGMA user_version");
    assert_eq!(user_version, ["7"]);

    let watched = case.lines("SELECT kind, path FROM watched ORDER BY kind, path");
    // config rows for tsconfig.json (and any package.json) must be present
    assert!(watched.iter().any(|row| row.contains("| ") && row.starts_with("config | ") && row.contains("tsconfig.json")), "watched: {:?}", watched);
    // skipped rows for script files not in files table may be present; at least table exists and has config rows.
    assert!(!watched.is_empty(), "watched table should have rows");
}

#[test]
fn an_older_database_gets_the_scan_again_message() {
    let case = Case::new("s5_refresh", "an_older_database_gets_the_scan_again_message", "");
    case.write("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n");
    case.write("src/a.ts", "export function alpha(): void {}\n");
    case.scan();

    // Simulate an older database (v5 / 4.0.0) by downgrading version markers.
    case.sql("graph.db", "PRAGMA user_version = 5; UPDATE meta SET value = '4.0.0' WHERE key = 'schema_version'; DROP TABLE IF EXISTS watched;");

    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    assert_ne!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let combined = format!("{}{}", done.stdout, done.stderr);
    assert!(combined.contains("Run repo-graph scan again."), "output: {}", combined);
}

/// Give a file another time, and take every permission away from it.
fn make_unreadable(case: &Case, path: &str) {
    let file = std::fs::File::options().write(true).open(case.path(path)).expect("open the file");
    file.set_modified(std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1)).expect("set the time");
    std::fs::set_permissions(case.path(path), std::fs::Permissions::from_mode(0o000)).expect("chmod");
    assert!(std::fs::read(case.path(path)).is_err(), "this test needs a user that cannot read every file");
}

fn make_readable(case: &Case, path: &str) {
    std::fs::set_permissions(case.path(path), std::fs::Permissions::from_mode(0o644)).expect("chmod back");
}

/// One row of `files`, and one of `watched`.
#[test]
fn a_file_that_became_unreadable_is_not_a_change() {
    let case = project("a_file_that_became_unreadable_is_not_a_change");
    let before = case.database("graph.db");
    make_unreadable(&case, "src/c.ts");
    make_unreadable(&case, "tsconfig.json");

    for _ in 0..2 {
        let done = case.execute(&["search", "graph.db", "gamma"], Run::default());
        assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
        assert_eq!(done.stderr, "Note: \"search\" is an old name. Use: repo-graph explore <db> <query> --depth 0\n");
        assert!(done.stdout.contains("gamma"), "stdout: {}", done.stdout);
    }
    assert_eq!(case.database("graph.db"), before);
}

#[test]
fn a_change_is_refreshed_beside_an_unreadable_file() {
    let case = project("a_change_is_refreshed_beside_an_unreadable_file");
    make_unreadable(&case, "src/c.ts");
    case.replace("src/a.ts", "function alpha(): void {}", "function alpha(): void {}\nexport function delta(): void {}");

    let done = case.execute(&["files", "graph.db"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refresh_line(&done.stderr).contains("1 changed, 0 new, 0 deleted"), "stderr: {}", done.stderr);
    let again = case.execute(&["files", "graph.db"], Run::default());
    assert_eq!(again.stderr, "");

    // A full scan reads every file, and it gives the rows that stayed.
    make_readable(&case, "src/c.ts");
    case.assert_equals_full_scan("graph.db");
}

/// A way in which the path of a scanned file stops being one.
fn replace_with(case: &Case, what: &str) {
    case.remove("src/c.ts");
    let path = case.path("src/c.ts");
    match what {
        "directory" => std::fs::create_dir(&path).expect("make a directory"),
        "directory_with_a_file" => case.write("src/c.ts/index.ts", "export function inner(): void {}\n"),
        "link_to_a_directory" => {
            std::fs::create_dir(case.path("empty")).expect("make a directory");
            case.link("src/c.ts", "../empty");
        }
        "link_to_itself" => case.link("src/c.ts", "c.ts"),
        "link_to_nothing" => case.link("src/c.ts", "nowhere.ts"),
        "socket" => drop(std::os::unix::net::UnixListener::bind(&path).expect("make a socket")),
        _ => unreachable!(),
    }
}

/// The query refreshes, and `update` takes the path, as when the file is deleted.
fn assert_is_deleted(what: &'static str) {
    let case = project(what);
    std::fs::copy(case.path("graph.db"), case.path("update.db")).expect("copy the graph");
    replace_with(&case, what);

    let done = case.execute(&["query", "graph.db", "SELECT name FROM nodes WHERE name = 'gamma'"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refresh_line(&done.stderr).contains("1 deleted"), "stderr: {}", done.stderr);
    assert!(!done.stdout.contains("gamma"), "stdout: {}", done.stdout);
    case.assert_equals_full_scan("graph.db");
    let again = case.execute(&["files", "graph.db"], Run::default());
    assert_eq!(again.stderr, "");

    // As a git hook does, name the removed file and each new one.
    let mut args = vec!["update", "update.db", "src/c.ts"];
    if what == "directory_with_a_file" {
        args.push("src/c.ts/index.ts");
    }
    let update = case.execute(&args, Run::default());
    assert_eq!(update.code, 0, "{}{}", update.stdout, update.stderr);
    case.assert_equals_full_scan("update.db");
}

#[test]
fn a_file_that_became_a_directory_is_deleted() {
    assert_is_deleted("directory");
}

#[test]
fn a_file_that_became_a_directory_with_a_file_is_deleted() {
    assert_is_deleted("directory_with_a_file");
}

#[test]
fn a_file_that_became_a_link_to_a_directory_is_deleted() {
    assert_is_deleted("link_to_a_directory");
}

#[test]
fn a_file_that_became_a_link_to_itself_is_deleted() {
    assert_is_deleted("link_to_itself");
}

#[test]
fn a_file_that_became_a_link_to_nothing_is_deleted() {
    assert_is_deleted("link_to_nothing");
}

#[test]
fn a_file_that_became_a_socket_is_deleted() {
    assert_is_deleted("socket");
}

/// Without a `tsconfig.json`, the scan walks the root for its files.
#[test]
fn a_scan_without_a_configuration_reads_only_files() {
    let case = Case::new("s5_refresh", "a_scan_without_a_configuration_reads_only_files", "");
    case.write("src/c.ts", "export function gamma(): void {}\n");
    case.write("src/a.ts", "export function alpha(): void {}\n");
    case.scan();

    for what in ["socket", "link_to_nothing"] {
        replace_with(&case, what);
        let done = case.execute(&["scan", ".", "other.db"], Run::default());
        assert_eq!(done.code, 0, "{what}: {}{}", done.stdout, done.stderr);
    }
}
