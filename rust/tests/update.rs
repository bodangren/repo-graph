//! `update`. Each case scans, changes files, runs `update`, and records the report and all rows.

#[macro_use]
mod common;

use std::io::Write as _;
use common::{Case, Run};

const UPDATE: [&str; 3] = ["update", "graph.db", "--json"];

fn update(case: &mut Case, files: &[&str], options: Run) -> common::Done {
    let mut args = UPDATE.to_vec();
    args.extend_from_slice(files);
    let done = case.run_with(&args, options);
    if !done.stdout.is_empty() {
        serde_json::from_str::<serde_json::Value>(&done.stdout).expect("stdout holds only the JSON document");
    }
    done
}

fn small(name: &'static str) -> Case {
    Case::scanned("update", name, "small")
}

/// Run a successful update, record it with all rows, and require the rows of a full scan.
fn equals_full_scan(mut case: Case, files: &[&str]) {
    let done = update(&mut case, files, Run::default());
    assert_eq!(done.code, 0, "{}", done.stderr);
    case.dump("graph.db");
    case.assert_equals_full_scan("graph.db");
    case.check();
}

/// Run an update that must leave the database as it was.
fn unchanged(case: &mut Case, files: &[&str], options: Run) {
    let before = case.database("graph.db");
    update(case, files, options);
    assert_eq!(case.database("graph.db"), before, "the database changed");
}

#[test]
fn changed_file() {
    let case = small("changed_file");
    case.append("src/utils.ts", "\n/** Repeat a text. */\nexport function twice(text: string): string {\n  return calculateSum(1, 1) + formatName(text, text);\n}\n");
    equals_full_scan(case, &["src/utils.ts"]);
}

/// A full scan keeps no freshness record for a root file that it reads only for environment names.
fn with_environment_files(name: &'static str) -> Case {
    let case = Case::new("update", name, "small");
    case.write("turbo.json", "{ \"globalEnv\": [\"BUILD_TARGET\"] }\n");
    case.write(".env.example", "APP_URL=http://localhost\n");
    case.write("docker-compose.yml", "services:\n  app:\n    environment:\n      - APP_MODE=dev\n");
    case.write("next.config.js", "module.exports = { env: { PUBLIC_NAME: \"demo\" } };\n");
    case.scan();
    case
}

#[test]
fn environment_files_equal_full_scan() {
    let case = with_environment_files("environment_files_equal_full_scan");
    case.append("src/utils.ts", "\nexport function thrice(): number {\n  return 3;\n}\n");
    case.prepare(&["update", "graph.db", "src/utils.ts"]);
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn changed_environment_file_equals_full_scan() {
    let case = with_environment_files("changed_environment_file_equals_full_scan");
    case.write("turbo.json", "{ \"globalEnv\": [\"BUILD_MODE\"] }\n");
    case.prepare(&["update", "graph.db", "turbo.json"]);
    case.assert_equals_full_scan("graph.db");
}

const EXTRA: &str = "import { formatName } from \"./utils\";\nexport function shout(): string {\n  return formatName(\"A\", \"B\");\n}\n";

#[test]
fn added_file() {
    let case = small("added_file");
    case.write("src/extra.ts", EXTRA);
    equals_full_scan(case, &["src/extra.ts"]);
}

/// The root configuration names the package of every file, also below another configuration.
#[test]
fn added_file_nested_config() {
    let case = Case::new("update", "added_file_nested_config", "small");
    case.write("src/render/tsconfig.json", "{}\n");
    case.scan();
    case.write("src/render/extra.ts", "export function extra(): void {}\n");
    equals_full_scan(case, &["src/render/extra.ts"]);
}

/// A root configuration that lists no file leaves the package names to all configurations.
#[test]
fn added_file_solution_config() {
    let case = Case::new("update", "added_file_solution_config", "monorepo");
    case.write("tsconfig.json", "{ \"files\": [], \"references\": [{ \"path\": \"convex\" }] }\n");
    case.write("convex/tsconfig.json", "{ \"include\": [\"src\", \"../shared\"] }\n");
    case.scan();
    case.write("shared/tool.ts", "export function tool(): void {}\n");
    equals_full_scan(case, &["shared/tool.ts"]);
}

#[test]
fn added_file_monorepo() {
    let case = Case::scanned("update", "added_file_monorepo", "monorepo");
    case.write("convex/src/extra.ts", "export function extra(): void {}\n");
    equals_full_scan(case, &["convex/src/extra.ts"]);
}

#[test]
fn added_file_workspace() {
    let case = Case::scanned("update", "added_file_workspace", "workspace");
    case.write("packages/core/src/extra.ts", "export function extra(): void {}\n");
    equals_full_scan(case, &["packages/core/src/extra.ts"]);
}

#[test]
fn deleted_file() {
    let case = small("deleted_file");
    case.remove("src/profile.ts");
    equals_full_scan(case, &["src/profile.ts"]);
}

#[test]
fn deleted_leaf_file() {
    let case = small("deleted_leaf_file");
    case.remove("src/render/html.ts");
    equals_full_scan(case, &["src/render/html.ts"]);
}

#[test]
fn renamed_file() {
    let case = small("renamed_file");
    case.rename("src/profile.ts", "src/person.ts");
    for path in ["src/service.ts", "src/hooks/useProfile.ts"] {
        case.replace(path, "/profile\"", "/person\"");
    }
    equals_full_scan(case, &["src/profile.ts", "src/person.ts", "src/service.ts", "src/hooks/useProfile.ts"]);
}

#[test]
fn several_files() {
    let case = small("several_files");
    case.replace("src/utils.ts", "MAX_RETRIES = 3", "MAX_RETRIES = 4");
    case.append("src/render/text.ts", "\nexport const upper = (value: string) => render(value).toUpperCase();\n");
    case.append("src/types.ts", "\nexport interface Extra {\n  id: UserID;\n}\n");
    equals_full_scan(case, &["src/utils.ts", "src/render/text.ts", "src/types.ts"]);
}

#[test]
fn no_change() {
    equals_full_scan(small("no_change"), &["src/utils.ts"]);
}

#[test]
fn import_gained() {
    let case = small("import_gained");
    case.replace("src/render/text.ts", "/** Render", "import { formatName } from \"../utils\";\n\n/** Render");
    case.replace("src/render/text.ts", "return value;", "return formatName(value, value);");
    equals_full_scan(case, &["src/render/text.ts"]);
}

#[test]
fn import_lost() {
    let case = small("import_lost");
    case.replace("src/hooks/useProfile.ts", "import { buildProfile } from \"../profile\";\n", "");
    case.replace("src/hooks/useProfile.ts", "buildProfile(name, \"Guest\")", "name");
    equals_full_scan(case, &["src/hooks/useProfile.ts"]);
}

#[test]
fn custom_edges() {
    let case = Case::new("update", "custom_edges", "small");
    case.write("build-graph.config.json", &case.read("edges.config.json"));
    case.scan();
    case.append("src/app/practice/route.ts", "\nexport async function GET() {\n  return Response.json([]);\n}\n");
    equals_full_scan(case, &["src/app/practice/route.ts"]);
}

#[test]
fn text_report() {
    let mut case = small("text_report");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    case.run(&["update", "graph.db", "src/utils.ts"]);
    case.check();
}

/// Five files that import each other in a chain, which is longer than the reverse depth of three.
#[test]
fn importer_chain() {
    let case = Case::new("update", "importer_chain", "empty");
    case.write("src/c0.ts", "export function c0(): void {}\n");
    for index in 1..6 {
        let previous = index - 1;
        let source = format!("import {{ c{previous} }} from \"./c{previous}\";\nexport function c{index}(): void {{ c{previous}(); }}\n");
        case.write(&format!("src/c{index}.ts"), &source);
    }
    case.scan();
    case.replace("src/c0.ts", "export function c0(): void {}", "export function c0(value = 1): number {\n  return value;\n}");
    equals_full_scan(case, &["src/c0.ts"]);
}

#[test]
fn owner_budget() {
    let mut case = small("owner_budget");
    case.replace("src/utils.ts", "export function formatName", "export function formatLabel");
    let limit = Run { env: &[("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", "0")], ..Run::default() };
    update(&mut case, &["src/utils.ts"], limit);
    case.dump("graph.db");
    case.assert_equals_full_scan("graph.db");
    case.check();
}

#[test]
fn file_ceiling() {
    let mut case = small("file_ceiling");
    case.replace("src/utils.ts", "export function formatName", "export function formatLabel");
    let limit = Run { env: &[("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", "0"), ("REPO_GRAPH_UPDATE_MAX_FILES", "1")], ..Run::default() };
    unchanged(&mut case, &["src/utils.ts"], limit);
    case.check();
}

#[test]
fn without_files() {
    let mut case = small("without_files");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    update(&mut case, &[], Run::default());
    case.dump("graph.db");
    case.check();
}

#[test]
fn outside_root() {
    let mut case = small("outside_root");
    update(&mut case, &["/outside/zebra.ts"], Run::default());
    case.dump("graph.db");
    case.check();
}

/// A path that the graph never held deletes nothing.
#[test]
fn missing_file() {
    let mut case = small("missing_file");
    update(&mut case, &["src/zebra.ts"], Run::default());
    case.check();
}

#[test]
fn unsupported_path() {
    let mut case = small("unsupported_path");
    update(&mut case, &["supabase/seed/teams.json"], Run::default());
    case.dump("graph.db");
    case.check();
}

#[test]
fn other_schema_version() {
    let mut case = small("other_schema_version");
    case.sql("graph.db", "UPDATE meta SET value = replace(value, '\"6.0.0\"', '\"1.0.0\"') WHERE key = 'graph'");
    update(&mut case, &["src/utils.ts"], Run::default());
    case.dump("graph.db");
    case.check();
}

#[test]
fn initialized_only() {
    let mut case = Case::new("update", "initialized_only", "small");
    case.prepare(&["init", "graph.db"]);
    let before = case.database("graph.db");
    let done = update(&mut case, &["src/utils.ts"], Run::default());
    assert_ne!(done.code, 0, "{}", done.stdout);
    let text = format!("{}\n{}", done.stderr, done.stdout);
    assert!(text.contains("project_root"), "{text}");
    assert_eq!(case.database("graph.db"), before, "the database changed");
}

#[test]
fn missing_meta_table() {
    let mut case = small("missing_meta_table");
    case.sql("graph.db", "DROP TABLE meta");
    let before = case.database("graph.db");
    let done = update(&mut case, &["src/utils.ts"], Run::default());
    assert_ne!(done.code, 0, "{}", done.stdout);
    let text = format!("{}\n{}", done.stderr, done.stdout);
    assert!(text.contains("project_root"), "{text}");
    assert_eq!(case.database("graph.db"), before, "the database changed");
}

/// The update stores the commit id of the current `HEAD`.
#[test]
fn commit_id() {
    let case = Case::new("update", "commit_id", "small");
    case.git_fixture();
    case.scan();
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    case.commit("change");
    equals_full_scan(case, &["src/utils.ts"]);
}

#[test]
fn monorepo_file() {
    let case = Case::scanned("update", "monorepo_file", "monorepo");
    case.append("convex/src/api.ts", "\nexport function added(): void {}\n");
    equals_full_scan(case, &["convex/src/api.ts"]);
}

#[test]
fn workspace_file() {
    let case = Case::scanned("update", "workspace_file", "workspace");
    case.append("packages/core/src/shapes.ts", "\nexport function added(): void {}\n");
    equals_full_scan(case, &["packages/core/src/shapes.ts"]);
}

#[test]
fn update_missing_database() {
    let mut case = Case::new("update", "update_missing_database", "empty");
    update(&mut case, &["src/app.ts"], Run::default());
    case.record_created("graph.db");
    case.check();
}

#[test]
fn memory_limit() {
    let mut case = small("memory_limit");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    let limit = Run { env: &[("REPO_GRAPH_MAX_RSS_MB", "1")], ..Run::default() };
    unchanged(&mut case, &["src/utils.ts"], limit);
    let before = case.database("graph.db");
    case.run_with(&["update", "graph.db", "src/utils.ts"], limit);
    assert_eq!(case.database("graph.db"), before, "the database changed");
    case.check();
}

#[test]
fn invalid_memory_limit() {
    let mut case = small("invalid_memory_limit");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    let limit = Run { env: &[("REPO_GRAPH_MAX_RSS_MB", "-1")], ..Run::default() };
    unchanged(&mut case, &["src/utils.ts"], limit);
    case.check();
}

#[test]
fn invalid_owner_limit() {
    let mut case = small("invalid_owner_limit");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    for value in ["-1", "1.5"] {
        let limit = [("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", value)];
        unchanged(&mut case, &["src/utils.ts"], Run { env: &limit, ..Run::default() });
    }
    unchanged(&mut case, &[], Run { env: &[("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", "-1")], ..Run::default() });
    case.check();
}

/// Both forms of `update` reject the value, also when a bounded update would not need it.
#[test]
fn invalid_file_limit() {
    let mut case = small("invalid_file_limit");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    let limit = Run { env: &[("REPO_GRAPH_UPDATE_MAX_FILES", "0")], ..Run::default() };
    unchanged(&mut case, &[], limit);
    unchanged(&mut case, &["src/utils.ts"], limit);
    case.check();
}

#[test]
fn persistence_failure() {
    let mut case = small("persistence_failure");
    case.sql("graph.db", "CREATE TRIGGER injected BEFORE INSERT ON nodes BEGIN SELECT RAISE(ABORT, 'injected failure'); END;");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    unchanged(&mut case, &["src/utils.ts"], Run::default());
    case.check();
}

cases! { "update", "";
    update_usage => ["update"] ["update", "--json"];
}

/// `update` takes file names, so an option that it does not know must not count as one.
#[test]
fn assigned_option() {
    let mut case = Case::scanned("update", "assigned_option", "small");
    case.run(&["update", "graph.db", "--depth=1", "--json"]);
    case.check();
}

#[test]
fn the_fallback_message_says_fallback_once() {
    let case = small("the_fallback_message_says_fallback_once");
    let done = case.execute(&["update", "graph.db"], common::Run::default());
    assert!(done.stderr.contains("Update full-scan fallback: empty-input\n"), "{}", done.stderr);
    assert!(!done.stderr.contains("fallback fallback"), "{}", done.stderr);
}

/// The options of the scan that an update cannot see in the files.
const SCAN_OPTIONS: [&str; 4] = ["--config", "custom.json", "--include", "notes/*.md"];

fn scanned_with_options(name: &'static str) -> Case {
    let case = Case::new("update", name, "small");
    case.write("custom.json", &case.read("edges.config.json"));
    case.write("notes/plan.md", "# Plan\n");
    case.write("package.json", "{ \"name\": \"small\" }\n");
    let mut args = vec!["scan", ".", "graph.db"];
    args.extend_from_slice(&SCAN_OPTIONS);
    case.prepare(&args);
    case
}

fn equals_full_scan_with_options(case: &Case) {
    let difference = case.full_scan_difference("graph.db", &SCAN_OPTIONS);
    assert!(difference.is_empty(), "the update differs from a full scan:\n{}", difference.join("\n"));
}

#[test]
fn a_full_rescan_keeps_the_scan_options() {
    let case = scanned_with_options("a_full_rescan_keeps_the_scan_options");
    case.append("package.json", "\n");
    case.write("notes/later.md", "# Later\n");
    // The configuration path was given relative to the directory of the scan.
    let done = case.execute(&["update", "../graph.db", "../package.json"], common::Run { cwd: "src", ..Default::default() });
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    equals_full_scan_with_options(&case);
}

#[test]
fn a_bounded_update_applies_the_custom_edges_of_the_scan() {
    let case = scanned_with_options("a_bounded_update_applies_the_custom_edges_of_the_scan");
    case.append("src/app/practice/route.ts", "\nexport async function GET() {\n  return Response.json([]);\n}\n");
    case.prepare(&["update", "graph.db", "src/app/practice/route.ts"]);
    equals_full_scan_with_options(&case);
}

#[test]
fn a_database_of_another_version_is_scanned_with_the_same_options() {
    let case = scanned_with_options("a_database_of_another_version_is_scanned_with_the_same_options");
    case.sql("graph.db", "PRAGMA user_version = 2");
    case.prepare(&["update", "graph.db", "src/utils.ts"]);
    equals_full_scan_with_options(&case);
}

/// Run a command and, after it has parsed every source file, change some files before it writes their records.
///
/// A debug build waits between the two steps for the writer of the pipe that `REPO_GRAPH_TEST_HOLD` names.
fn run_with_late_edits(case: &Case, args: &[&str], edits: &[&str]) {
    let pipe = case.path("hold");
    assert!(std::process::Command::new("mkfifo").arg(&pipe).status().expect("run mkfifo").success());
    let paths: Vec<_> = edits.iter().map(|path| case.path(path)).collect();
    let writer = std::thread::spawn({
        let pipe = pipe.clone();
        move || {
            // The open returns when the command opens the pipe to read it.
            let held = std::fs::OpenOptions::new().write(true).open(pipe).expect("open the pipe");
            for path in paths {
                let text = std::fs::read_to_string(&path).expect("read a file");
                std::fs::write(path, text + "export const late = 1;\n").expect("write a file");
            }
            drop(held);
        }
    });
    let name = case.path("hold");
    let hold = [("REPO_GRAPH_TEST_HOLD", name.to_str().expect("the path is UTF-8"))];
    let done = case.execute(args, Run { env: &hold, ..Run::default() });
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(writer.is_finished(), "the command did not wait; this test needs a debug build");
    writer.join().expect("the edits are made");
    case.remove("hold");
}

/// The size and time of a file on disk, as a record holds them.
fn on_disk(case: &Case, path: &str) -> String {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::metadata(case.path(path)).expect("read the file state");
    format!("{} | {}", metadata.size(), metadata.mtime() * 1000 + metadata.mtime_nsec() / 1_000_000)
}

/// The size and time in the record of a file.
fn recorded(case: &Case, path: &str) -> Vec<String> {
    case.lines(&format!("SELECT size, modified_at FROM files WHERE path LIKE '%/{path}'"))
}

/// The files that the graph reports as out of date.
fn stale(case: &Case) -> serde_json::Value {
    let done = case.execute(&["stats", "graph.db", "--json", "--no-refresh"], Run::default());
    assert_eq!(done.code, 0, "{}", done.stderr);
    serde_json::from_str::<serde_json::Value>(&done.stdout).expect("json")["freshness"]["stale"].clone()
}

/// Whether the binary under test can wait for [`run_with_late_edits`]. Only the debug binary of this test run can.
fn can_hold(test: &str) -> bool {
    let can = cfg!(debug_assertions) && std::env::var_os("REPO_GRAPH_BIN").is_none();
    if !can {
        // A direct write, which the test harness does not hide.
        let _ = writeln!(std::io::stderr(), "skipped {test}: it needs the debug binary of this run, not REPO_GRAPH_BIN or a release build");
    }
    can
}

#[test]
fn an_edit_during_a_scan_stays_visible() {
    if !can_hold("an_edit_during_a_scan_stays_visible") {
        return;
    }
    let case = Case::new("update", "an_edit_during_a_scan_stays_visible", "");
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    case.write("src/a.ts", "export const a = 1;\n");
    let read = on_disk(&case, "src/a.ts");
    run_with_late_edits(&case, &["scan", ".", "graph.db"], &["src/a.ts"]);
    assert_eq!(recorded(&case, "src/a.ts"), [read]);
    assert_eq!(stale(&case), serde_json::json!([format!("{}/src/a.ts", case.root_str())]));
}

#[test]
fn an_edit_during_an_update_stays_visible() {
    if !can_hold("an_edit_during_an_update_stays_visible") {
        return;
    }
    let case = Case::new("update", "an_edit_during_an_update_stays_visible", "");
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    case.write("src/changed.ts", "export const a = 1;\n");
    case.scan();
    case.write("src/changed.ts", "export const a = 2;\n");
    case.write("src/new.ts", "export const b = 1;\n");
    let read = ["src/changed.ts", "src/new.ts"].map(|path| on_disk(&case, path));
    run_with_late_edits(&case, &["update", "graph.db", "src/changed.ts", "src/new.ts"], &["src/changed.ts", "src/new.ts"]);
    assert_eq!(recorded(&case, "src/changed.ts"), [read[0].as_str()]);
    assert_eq!(recorded(&case, "src/new.ts"), [read[1].as_str()]);
    let paths = ["changed", "new"].map(|name| format!("{}/src/{name}.ts", case.root_str()));
    assert_eq!(stale(&case), serde_json::json!(paths));
}
