//! S7: a named pipe in place of a file that a command reads. No pipe here has a writer, so a command that reads one
//! never ends. Each command must end within the limit.

#[macro_use]
mod common;

use common::{Case, Done};
use std::os::unix::ffi::OsStrExt as _;
use std::time::Duration;

const LIMIT: Duration = Duration::from_secs(20);

const FILES: [(&str, &str); 11] = [
    (
        "tsconfig.json",
        "{ \"extends\": \"./tsconfig.base.json\", \"include\": [\"src\", \"packages\"] }\n",
    ),
    ("tsconfig.base.json", "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" } }\n"),
    ("package.json", "{ \"name\": \"root\", \"workspaces\": [\"packages/*\"] }\n"),
    ("packages/lib/package.json", "{ \"name\": \"lib\", \"main\": \"dist/index.js\" }\n"),
    ("packages/lib/src/index.ts", "export function shared(): void {}\n"),
    ("src/a.ts", "export function alpha(): void {}\n"),
    ("src/old.ts", "export function ghost(): void {}\n"),
    (
        "src/use.ts",
        "import { shared } from \"lib\";\nimport { ghost } from \"./old\";\n\nexport function caller(): void {\n  ghost();\n  shared();\n}\n",
    ),
    ("docs/notes.md", "# Notes\n"),
    ("custom.json", "{ \"customEdges\": [] }\n"),
    ("build-graph.config.json", "{ \"customEdges\": [] }\n"),
];

/// Files that a scan reads for environment facts.
const ENVIRONMENT: [(&str, &str); 3] =
    [(".env", "TOKEN=1\n"), ("turbo.json", "{}\n"), ("docker-compose.yml", "services:\n")];

/// A scanned and committed project.
fn project(name: &'static str, without: &[&str], options: &[&str]) -> Case {
    let case = Case::new("s7_pipes", name, "");
    for (path, text) in FILES.iter().chain(&ENVIRONMENT).filter(|(path, _)| !without.contains(path)) {
        case.write(path, text);
    }
    case.link("node_modules/lib", "../packages/lib");
    let mut scan = vec!["scan", ".", "graph.db"];
    scan.extend(options);
    let done = case.execute(&scan, common::Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.git_fixture();
    case
}

/// Put a named pipe in place of a file.
fn pipe(case: &Case, path: &str) {
    let _ = std::fs::remove_file(case.path(path));
    std::fs::create_dir_all(case.path(path).parent().expect("a parent")).expect("create a directory");
    assert!(std::process::Command::new("mkfifo").arg(case.path(path)).status().expect("run mkfifo").success());
}

/// Run a command on a copy of the graph. A command that waits is reported in `waiting`.
fn run(case: &Case, waiting: &mut Vec<String>, args: &[&str]) -> Option<Done> {
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(case.path(&format!("run.db{suffix}")));
    }
    std::fs::copy(case.path("graph.db"), case.path("run.db")).expect("copy the graph");
    let done = case.execute_within(args, LIMIT);
    if done.is_none() {
        waiting.push(args.join(" "));
    }
    done
}

/// Every command that reads files of the project ends. A scan, an update, and a query also exit as they do when the file
/// is missing.
fn assert_each_command_ends(case: &Case, replaced: &str, scan_options: &[&str]) {
    let mut waiting = Vec::new();
    let mut scan = vec!["scan", ".", "scan.db"];
    scan.extend(scan_options);
    let as_missing: [&[&str]; 6] = [
        &scan,
        &["update", "run.db", replaced],
        &["update", "run.db", "src/a.ts"],
        &["query", "run.db", "SELECT COUNT(*) FROM nodes"],
        &["explore", "run.db", "ghost", "--include-source"],
        &["files", "run.db"],
    ];
    case.remove(replaced);
    let missing = as_missing.map(|args| run(case, &mut waiting, args).map(|done| done.code));
    pipe(case, replaced);
    for (args, expected) in as_missing.into_iter().zip(missing) {
        if let Some(done) = run(case, &mut waiting, args) {
            assert_eq!(Some(done.code), expected, "{args:?}: {}{}", done.stdout, done.stderr);
        }
    }
    // These can report a problem of the pipe; they must only end.
    let ending: [&[&str]; 10] = [
        &["explore", "run.db", "ghost", "--include-source", "--no-refresh"],
        &["impact", "run.db", "ghost", "--include-source", "--no-refresh"],
        &["impact", "run.db", "ghost", "--include-source"],
        &["audit", "run.db", "--no-refresh"],
        &["audit", "run.db", "--docs", "--no-refresh"],
        &["verify", "run.db", "ghost"],
        &["verify", "run.db", "ghost", "--changed", "src/old.ts"],
        &["verify", "run.db", "ghost", "--new-sig", "(a: number) => void"],
        &["verify", "run.db", "ghost", "--diff", "HEAD"],
        &["diff", "run.db", "HEAD"],
    ];
    for args in ending {
        run(case, &mut waiting, args);
    }
    assert!(waiting.is_empty(), "{replaced} is a pipe, and these commands wait for a writer: {waiting:#?}");
}

/// An update and a query of the replaced path give the rows of a full scan.
fn assert_update_and_query_equal_full_scan(case: &Case, replaced: &str, scan_options: &[&str]) {
    for args in [&["update", "graph.db", replaced][..], &["query", "graph.db", "SELECT 1"]] {
        let done = case.execute_within(args, LIMIT).unwrap_or_else(|| panic!("{args:?} waits for a writer"));
        assert_eq!(done.code, 0, "{args:?}: {}{}", done.stdout, done.stderr);
        let difference = case.full_scan_difference("graph.db", scan_options);
        assert!(difference.is_empty(), "{args:?} differs from a full scan:\n{}", difference.join("\n"));
    }
}

fn replaced_by_a_pipe(name: &'static str, without: &[&str], replaced: &str, options: &[&str]) {
    let case = project(name, without, options);
    assert_each_command_ends(&case, replaced, options);
}

#[test]
fn a_source_file() {
    replaced_by_a_pipe("source", &[], "src/old.ts", &[]);
}

#[test]
fn a_source_file_of_a_project_without_a_configuration() {
    replaced_by_a_pipe("source_without_configuration", &["tsconfig.json", "tsconfig.base.json"], "src/old.ts", &[]);
}

#[test]
fn the_tsconfig_json() {
    replaced_by_a_pipe("tsconfig", &[], "tsconfig.json", &[]);
}

#[test]
fn an_extended_configuration() {
    replaced_by_a_pipe("extended", &[], "tsconfig.base.json", &[]);
}

#[test]
fn the_package_json() {
    replaced_by_a_pipe("package", &[], "package.json", &[]);
}

#[test]
fn the_package_json_of_a_workspace_package() {
    replaced_by_a_pipe("workspace_package", &[], "packages/lib/package.json", &[]);
}

#[test]
fn the_default_config_file() {
    replaced_by_a_pipe("default_config", &[], "build-graph.config.json", &[]);
}

#[test]
fn a_named_config_file() {
    replaced_by_a_pipe("named_config", &[], "custom.json", &["--config", "custom.json"]);
}

#[test]
fn an_environment_file() {
    replaced_by_a_pipe("dot_env", &[], ".env", &[]);
}

#[test]
fn the_turbo_json() {
    replaced_by_a_pipe("turbo", &[], "turbo.json", &[]);
}

#[test]
fn a_compose_file() {
    replaced_by_a_pipe("compose", &[], "docker-compose.yml", &[]);
}

#[test]
fn an_included_file() {
    replaced_by_a_pipe("included", &[], "docs/notes.md", &["--include", "docs/*.md"]);
}

#[test]
fn a_replaced_source_file_gives_the_rows_of_a_full_scan() {
    let case = project("source_rows", &[], &[]);
    pipe(&case, "src/old.ts");
    assert_update_and_query_equal_full_scan(&case, "src/old.ts", &[]);
}

#[test]
fn a_guard_file_and_a_benchmark_baseline() {
    let case = project("guards_and_baseline", &[], &[]);
    pipe(&case, "guards.json");
    pipe(&case, "benchmark/baseline.json");
    let mut waiting = Vec::new();
    run(&case, &mut waiting, &["verify", "run.db", "ghost", "--guards", "guards.json"]);
    run(&case, &mut waiting, &["benchmark", "--files", "3"]);
    assert!(waiting.is_empty(), "these commands wait for a writer: {waiting:#?}");
}

#[test]
fn a_git_hook() {
    let case = project("hook", &[], &[]);
    pipe(&case, ".git/hooks/pre-commit");
    let mut waiting = Vec::new();
    run(&case, &mut waiting, &["install-hooks"]);
    assert!(waiting.is_empty(), "these commands wait for a writer: {waiting:#?}");
}

/// Every command that opens a database, with `run.db` as the database. The last two write it.
const DATABASE_COMMANDS: [&[&str]; 24] = [
    &["query", "run.db", "SELECT 1"],
    &["query", "run.db", "SELECT 1", "--no-refresh"],
    &["search", "run.db", "ghost"],
    &["callers", "run.db", "ghost"],
    &["deps", "run.db", "ghost"],
    &["inspect", "run.db", "ghost"],
    &["path", "run.db", "caller", "ghost"],
    &["stats", "run.db"],
    &["stats", "run.db", "--no-refresh"],
    &["files", "run.db"],
    &["explore", "run.db", "ghost"],
    &["explore", "run.db", "ghost", "--no-refresh"],
    &["impact", "run.db", "ghost"],
    &["impact", "run.db", "ghost", "--direction", "callers"],
    &["affected", "run.db", "src/old.ts"],
    &["audit", "run.db"],
    &["verify", "run.db", "ghost"],
    &["diff", "run.db", "HEAD"],
    &["export-dot", "run.db"],
    &["export-html", "run.db"],
    &["update", "run.db"],
    &["update", "run.db", "src/a.ts"],
    // A scan replaces the database, so these two must only end.
    &["scan", ".", "run.db"],
    &["init", "run.db"],
];

/// No command waits for the pipe that `place` puts where `run.db` or a file beside it is, and no command reads the
/// database then.
fn assert_database_is_refused(name: &'static str, place: fn(&Case)) {
    let case = project(name, &[], &[]);
    let mut waiting = Vec::new();
    for args in DATABASE_COMMANDS {
        for file in ["run.db", "run.db-journal", "run.db-wal", "run.db-shm", "real.db", "real.db-journal", "other"] {
            let _ = std::fs::remove_file(case.path(file));
        }
        std::fs::copy(case.path("graph.db"), case.path("run.db")).expect("copy the graph");
        place(&case);
        let Some(done) = case.execute_within(args, LIMIT) else {
            waiting.push(args.join(" "));
            continue;
        };
        if !matches!(args[0], "scan" | "init") {
            assert!(done.code != 0 && done.stderr.contains("is not a regular file"), "{args:?}: {} {}{}", done.code, done.stdout, done.stderr);
        }
    }
    assert!(waiting.is_empty(), "these commands wait for a writer: {waiting:#?}");
}

#[test]
fn a_database_path() {
    assert_database_is_refused("database", |case| pipe(case, "run.db"));
}

#[test]
fn a_database_that_links_to_a_pipe() {
    assert_database_is_refused("database_link", |case| {
        pipe(case, "other");
        std::fs::remove_file(case.path("run.db")).expect("remove the copy");
        case.link("run.db", "other");
    });
}

#[test]
fn a_rollback_journal() {
    assert_database_is_refused("journal", |case| pipe(case, "run.db-journal"));
}

/// SQLite puts its files beside the target of a link.
#[test]
fn a_rollback_journal_of_a_linked_database() {
    assert_database_is_refused("linked_journal", |case| {
        std::fs::rename(case.path("run.db"), case.path("real.db")).expect("move the copy");
        case.link("run.db", "real.db");
        pipe(case, "real.db-journal");
    });
}

#[test]
fn a_write_ahead_log() {
    assert_database_is_refused("wal", |case| pipe(case, "run.db-wal"));
}

#[test]
fn a_shared_memory_file() {
    assert_database_is_refused("shm", |case| pipe(case, "run.db-shm"));
}

/// A link to a database stays a database.
#[test]
fn a_database_that_links_to_a_database_is_read() {
    let case = project("linked_database", &[], &[]);
    case.link("run.db", "graph.db");
    for args in [&["query", "run.db", "SELECT 1"][..], &["update", "run.db", "src/a.ts"]] {
        let done = case.execute_within(args, LIMIT).expect("the command ends");
        assert_eq!(done.code, 0, "{args:?}: {}{}", done.stdout, done.stderr);
    }
}

/// The backup of a custom hook is not written into a pipe, and no hook changes.
#[test]
fn a_hook_backup() {
    let case = project("hook_backup", &[], &[]);
    let custom = "#!/bin/sh\necho custom\n";
    for (hook, through_link) in [("pre-commit", false), ("pre-commit", true), ("post-checkout", false)] {
        let (path, backup) = (format!(".git/hooks/{hook}"), format!(".git/hooks/{hook}.bak"));
        case.write(&path, custom);
        if through_link {
            pipe(&case, "other");
            case.link(&backup, "../../other");
        } else {
            pipe(&case, &backup);
        }
        let done = case.execute_within(&["install-hooks"], LIMIT).unwrap_or_else(|| panic!("{backup}: waits for a reader"));
        assert!(done.code != 0 && done.stderr.contains("is not a regular file"), "{}{}", done.stdout, done.stderr);
        assert_eq!(case.read(&path), custom);
        case.remove(&backup);
        case.remove(&path);
        let _ = std::fs::remove_file(case.path("other"));
    }
    // A backup that is a file is replaced.
    case.write(".git/hooks/pre-commit", custom);
    case.write(".git/hooks/pre-commit.bak", "old\n");
    let done = case.execute_within(&["install-hooks"], LIMIT).expect("the command ends");
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert_eq!(case.read(".git/hooks/pre-commit.bak"), custom);
}

#[test]
fn a_benchmark_baseline_that_is_written() {
    let case = project("baseline_write", &[], &[]);
    pipe(&case, "benchmark/baseline.json");
    let done = case.execute_within(&["benchmark", "--files", "3", "--update-baseline"], LIMIT).expect("waits for a reader");
    assert!(done.code != 0 && done.stderr.contains("is not a regular file"), "{}{}", done.stdout, done.stderr);
}

/// A database name that is not UTF-8, and what a conversion to text makes of it.
const NATIVE_NAME: &[u8] = b"real-\xff.db";
const LOSSY_NAME: &str = "real-\u{fffd}.db";

/// A project in which `run.db` links to a database with [`NATIVE_NAME`]. Gives the path of that database with `suffix`.
fn linked_to_a_native_name(name: &'static str) -> (Case, impl Fn(&str) -> std::path::PathBuf) {
    let case = project(name, &[], &[]);
    let mut target = case.path("").into_os_string();
    target.push(std::ffi::OsStr::from_bytes(NATIVE_NAME));
    std::fs::copy(case.path("graph.db"), &target).expect("copy the graph");
    std::os::unix::fs::symlink(&target, case.path("run.db")).expect("create a link");
    let beside = move |suffix: &str| {
        let mut path = target.clone();
        path.push(suffix);
        path.into()
    };
    (case, beside)
}

/// `mkfifo` may refuse a name that is not UTF-8, so the pipe gets its name by a rename.
fn native_pipe(case: &Case, path: &std::path::Path) {
    pipe(case, "plain");
    std::fs::rename(case.path("plain"), path).expect("name the pipe");
}

/// A scan is not here: it replaces the link.
fn assert_native_target_is_refused(case: &Case) {
    for args in [&["stats", "run.db"][..], &["query", "run.db", "SELECT 1"], &["update", "run.db", "src/a.ts"]] {
        let done = case.execute_within(args, LIMIT).unwrap_or_else(|| panic!("{args:?} waits for a writer"));
        assert!(done.code != 0 && done.stderr.contains("is not a regular file"), "{args:?}: {} {}{}", done.code, done.stdout, done.stderr);
    }
}

#[test]
fn a_link_to_a_pipe_with_a_name_that_is_not_utf_8() {
    let (case, beside) = linked_to_a_native_name("native_pipe");
    native_pipe(&case, &beside(""));
    assert_native_target_is_refused(&case);
}

#[test]
fn a_journal_of_a_database_with_a_name_that_is_not_utf_8() {
    let (case, beside) = linked_to_a_native_name("native_journal");
    native_pipe(&case, &beside("-journal"));
    assert_native_target_is_refused(&case);
}

#[test]
fn a_pipe_under_the_name_as_text_does_not_refuse_the_database() {
    let (case, _) = linked_to_a_native_name("lossy_pipe");
    pipe(&case, LOSSY_NAME);
    pipe(&case, &format!("{LOSSY_NAME}-journal"));
    for args in [&["stats", "run.db"][..], &["query", "run.db", "SELECT 1"], &["update", "run.db", "src/a.ts"]] {
        let done = case.execute_within(args, LIMIT).unwrap_or_else(|| panic!("{args:?} waits for a writer"));
        assert_eq!(done.code, 0, "{args:?}: {}{}", done.stdout, done.stderr);
    }
}
