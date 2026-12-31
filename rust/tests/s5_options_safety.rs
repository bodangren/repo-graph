//! S5: --no-refresh, env var, JSON, read-only, lock, and failed refresh.

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;
use std::os::unix::fs::PermissionsExt;

const FILES: [(&str, &str); 3] = [
    (
        "tsconfig.json",
        "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n",
    ),
    ("src/a.ts", "export function alpha(): void {}\n"),
    ("src/b.ts", "export function beta(): void {\n  return;\n}\n"),
];

fn project(name: &'static str) -> Case {
    let case = Case::new("s5_options_safety", name, "");
    for (path, text) in FILES {
        case.write(path, text);
    }
    case.scan();
    case
}

fn refreshed(stderr: &str) -> bool {
    stderr.lines().any(|line| line.starts_with("Graph refreshed: "))
}

fn warning_line(stderr: &str) -> String {
    stderr.lines().find(|line| line.starts_with("Graph is out of date (")).unwrap_or("").to_string()
}

fn out_of_date(stderr: &str) -> bool {
    stderr.lines().any(|line| line.starts_with("Graph is out of date ("))
}

#[test]
fn no_refresh_warns_but_does_not_write() {
    let case = project("no_refresh_warns_but_does_not_write");
    case.replace("src/a.ts", "alpha", "omega");
    let before = case.database("graph.db");

    let done = case.execute(&["search", "graph.db", "omega", "--no-refresh"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("1 changed"), "stderr: {}", done.stderr);
    assert!(line.contains("Refresh is off."), "stderr: {}", done.stderr);
    assert!(line.contains("This answer uses the stored graph."), "stderr: {}", done.stderr);
    assert!(!line.contains("Run: repo-graph scan"), "stderr: {}", done.stderr);
    // Answer uses stored graph (omega is not there).
    assert!(!done.stdout.contains("omega"), "stdout: {}", done.stdout);
    assert_eq!(before, case.database("graph.db"));
}

#[test]
fn no_refresh_may_stand_at_any_position() {
    let case = project("no_refresh_may_stand_at_any_position");
    case.replace("src/a.ts", "alpha", "omega");
    let before = case.database("graph.db");

    let done = case.execute(&["--no-refresh", "search", "graph.db", "alpha"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("Refresh is off."), "stderr: {}", done.stderr);
    assert_eq!(before, case.database("graph.db"));
}

#[test]
fn no_refresh_env_var_has_the_same_effect() {
    let case = project("no_refresh_env_var_has_the_same_effect");
    case.replace("src/a.ts", "alpha", "omega");
    let before = case.database("graph.db");

    let done = case.execute(&["search", "graph.db", "alpha"], Run { env: &[("REPO_GRAPH_NO_REFRESH", "1")], ..Run::default() });
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("Refresh is off."), "stderr: {}", done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    assert_eq!(before, case.database("graph.db"));
}

#[test]
fn no_refresh_env_var_zero_does_not_block_refresh() {
    let case = project("no_refresh_env_var_zero_does_not_block_refresh");
    case.replace("src/a.ts", "alpha", "omega");

    let done = case.execute(&["search", "graph.db", "omega"], Run { env: &[("REPO_GRAPH_NO_REFRESH", "0")], ..Run::default() });
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    assert!(!out_of_date(&done.stderr), "stderr: {}", done.stderr);
    assert!(done.stdout.contains("omega"), "stdout: {}", done.stdout);
}

#[test]
fn verify_and_diff_refuse_no_refresh() {
    let case = project("verify_and_diff_refuse_no_refresh");

    let verify = case.execute(&["verify", "graph.db", "--base", "graph.db", "--no-refresh"], Run::default());
    assert_ne!(verify.code, 0, "{}{}", verify.stdout, verify.stderr);
    assert!(verify.stderr.contains("unknown") || verify.stderr.contains("Unknown"), "stderr: {}", verify.stderr);

    let diff = case.execute(&["diff", "graph.db", "graph.db", "--no-refresh"], Run::default());
    assert_ne!(diff.code, 0, "{}{}", diff.stdout, diff.stderr);
    assert!(diff.stderr.contains("unknown") || diff.stderr.contains("Unknown"), "stderr: {}", diff.stderr);
}

#[test]
fn json_output_stays_on_stdout_and_warning_goes_to_stderr() {
    let case = project("json_output_stays_on_stdout_and_warning_goes_to_stderr");
    case.replace("src/a.ts", "alpha", "omega");

    let done = case.execute(&["search", "graph.db", "omega", "--json"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    // stdout must be one JSON document.
    let parsed: Value = serde_json::from_str(&done.stdout).expect("stdout must be JSON");
    assert!(parsed.is_array() || parsed.is_object(), "stdout: {}", done.stdout);
    // No warning text mixed into stdout.
    assert!(!done.stdout.contains("Graph refreshed:"), "stdout: {}", done.stdout);
}

#[test]
fn json_output_stays_on_stdout_when_refresh_is_off() {
    let case = project("json_output_stays_on_stdout_when_refresh_is_off");
    case.replace("src/a.ts", "alpha", "omega");

    let done = case.execute(&["search", "graph.db", "alpha", "--json", "--no-refresh"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(out_of_date(&done.stderr), "stderr: {}", done.stderr);
    let parsed: Value = serde_json::from_str(&done.stdout).expect("stdout must be JSON");
    assert!(parsed.is_array() || parsed.is_object(), "stdout: {}", done.stdout);
    assert!(!done.stdout.contains("out of date"), "stdout: {}", done.stdout);
}

#[test]
fn a_read_only_database_warns_and_answers_from_the_stored_graph() {
    let case = project("a_read_only_database_warns_and_answers_from_the_stored_graph");
    case.replace("src/a.ts", "alpha", "omega");
    let before = case.database("graph.db");

    let mut perms = std::fs::metadata(case.path("graph.db")).expect("meta").permissions();
    perms.set_mode(0o444);
    std::fs::set_permissions(case.path("graph.db"), perms).expect("chmod db");
    // Make directory read-only too? contract says "read-only db (mode 444) ... A read-only directory gives \"Refresh failed\"."
    // This case is mode 444 db: should warn "The database is read-only."

    let done = case.execute(&["search", "graph.db", "omega"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("The database is read-only."), "stderr: {}", done.stderr);
    assert!(!line.contains("Run: repo-graph scan"), "stderr: {}", done.stderr);
    assert!(!done.stdout.contains("omega"), "stdout: {}", done.stdout);

    // restore perms for cleanup / comparison
    let mut perms2 = std::fs::metadata(case.path("graph.db")).expect("meta").permissions();
    perms2.set_mode(0o644);
    std::fs::set_permissions(case.path("graph.db"), perms2).expect("chmod db back");
    let after = case.database("graph.db");
    assert_eq!(before, after);
}

#[test]
fn a_busy_lock_warns_and_answers_from_the_stored_graph() {
    let case = project("a_busy_lock_warns_and_answers_from_the_stored_graph_v2");
    case.replace("src/a.ts", "alpha", "omega");
    let before = case.database("graph.db");

    // Hold the advisory lock on the directory that holds the database.
    let ready = case.path(".lock-ready");
    let mut locker = std::process::Command::new("python3")
        .args([
            "-c",
            "import fcntl, os, sys, time, pathlib\nfd=os.open(sys.argv[1], os.O_RDONLY)\nfcntl.flock(fd, fcntl.LOCK_EX)\npathlib.Path(sys.argv[2]).write_text('1')\ntime.sleep(30)\n",
            case.path(".").to_str().unwrap(),
            ready.to_str().unwrap(),
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn locker");
    for _ in 0..100 {
        if ready.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(ready.exists(), "locker did not signal readiness");

    let done = case.execute(&["search", "graph.db", "omega"], Run::default());

    let _ = locker.kill();
    let _ = locker.wait();

    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("Another process writes the database."), "stderr: {}", done.stderr);
    assert!(!line.contains("Run: repo-graph scan"), "stderr: {}", done.stderr);
    assert!(!done.stdout.contains("omega"), "stdout: {}", done.stdout);
    let after = case.database("graph.db");
    assert_eq!(before, after);
}

#[test]
fn two_queries_at_once_do_not_corrupt_the_database() {
    let case = project("two_queries_at_once_do_not_corrupt_the_database");
    case.replace("src/a.ts", "alpha", "omega");

    let bin = std::env::var_os("REPO_GRAPH_BIN")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from(env!("CARGO_BIN_EXE_repo-graph")));
    let child1 = std::process::Command::new(&bin)
        .args(["search", "graph.db", "omega"])
        .current_dir(&case.root)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HOME", case.root.parent().unwrap())
        .env("TZ", "UTC")
        .env("LANG", "C")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("spawn 1");
    let child2 = std::process::Command::new(&bin)
        .args(["search", "graph.db", "omega"])
        .current_dir(&case.root)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HOME", case.root.parent().unwrap())
        .env("TZ", "UTC")
        .env("LANG", "C")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("spawn 2");

    let out1 = child1.wait_with_output().expect("wait 1");
    let out2 = child2.wait_with_output().expect("wait 2");
    let code1 = out1.status.code().unwrap_or(-1);
    let code2 = out2.status.code().unwrap_or(-1);
    let stdout1 = String::from_utf8_lossy(&out1.stdout);
    let stdout2 = String::from_utf8_lossy(&out2.stdout);
    let stderr1 = String::from_utf8_lossy(&out1.stderr);
    let stderr2 = String::from_utf8_lossy(&out2.stderr);

    assert_eq!(code1, 0, "p1 stdout={stdout1}\nstderr={stderr1}");
    assert_eq!(code2, 0, "p2 stdout={stdout2}\nstderr={stderr2}");
    // At least one should have refreshed or both should see a consistent result.
    // After both finish, the graph must be correct.
    let done = case.execute(&["search", "graph.db", "omega"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(done.stdout.contains("omega"), "stdout: {}", done.stdout);
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn a_failed_refresh_rolls_back_warns_and_keeps_the_query_exit_code() {
    let case = project("a_failed_refresh_rolls_back_warns_and_keeps_the_query_exit_code");
    case.replace("src/a.ts", "alpha", "omega");
    let before = case.database("graph.db");

    // Make the refresh fail during writing.
    case.sql(
        "graph.db",
        "CREATE TRIGGER fail_refresh BEFORE INSERT ON nodes BEGIN SELECT RAISE(ABORT, 'boom'); END;",
    );

    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    // Exit code of the command never changes because of the check or the refresh.
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("Refresh failed:"), "stderr: {}", done.stderr);
    assert!(line.contains("This answer uses the stored graph."), "stderr: {}", done.stderr);
    assert!(line.contains("Run: repo-graph scan "), "stderr: {}", done.stderr);
    // The old answer is still served.
    assert!(done.stdout.contains("alpha"), "stdout: {}", done.stdout);

    // Remove the trigger and confirm the graph is unchanged (rollback).
    case.sql("graph.db", "DROP TRIGGER fail_refresh;");
    let after = case.database("graph.db");
    assert_eq!(before, after, "failed refresh must roll back");
}

#[test]
fn an_interrupted_refresh_leaves_the_old_rows_and_the_next_command_sees_the_same_files() {
    let case = project("an_interrupted_refresh_leaves_the_old_rows_and_the_next_command_sees_the_same_files");
    case.replace("src/a.ts", "alpha", "omega");

    // Simulate a killed process that left a WAL with uncommitted graph changes.
    let db = case.path("graph.db").to_string_lossy().to_string();
    let status = std::process::Command::new("python3")
        .args([
            "-c",
            r#"
import sqlite3, os, sys
db = sys.argv[1]
con = sqlite3.connect(db)
con.execute("PRAGMA journal_mode=WAL")
con.execute("BEGIN IMMEDIATE")
con.execute("DELETE FROM nodes")
con.execute("DELETE FROM edges")
# leave uncommitted and exit hard
os._exit(0)
"#,
            &db,
        ])
        .status()
        .expect("python3");
    assert!(status.success());
    assert!(case.path("graph.db-wal").exists(), "expected a leftover WAL");

    // The next command must recover/ignore the interrupted WAL, refresh, and answer from the real graph state.
    let done = case.execute(&["search", "graph.db", "omega"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    assert!(done.stdout.contains("omega"), "stdout: {}", done.stdout);

    let names: Vec<String> = case.lines("SELECT name FROM nodes WHERE type = 'function' ORDER BY name");
    assert!(names.contains(&"omega".to_string()), "nodes: {:?}", names);
    assert!(!names.contains(&"alpha".to_string()), "nodes: {:?}", names);
}

/// The journal of an update cannot be written there.
#[test]
fn a_read_only_directory_gives_refresh_failed() {
    let case = project("a_read_only_directory_gives_refresh_failed");
    case.replace("src/a.ts", "alpha", "omega");
    let before = case.database("graph.db");
    // The database stays writable, so only its directory refuses the journal.
    let directory = case.path(".");
    std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o555)).expect("chmod the directory");
    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o755)).expect("chmod the directory back");

    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(done.stdout.contains("alpha"), "stdout: {}", done.stdout);
    assert!(warning_line(&done.stderr).contains("Refresh failed: "), "stderr: {}", done.stderr);
    assert_eq!(case.database("graph.db"), before);
}
