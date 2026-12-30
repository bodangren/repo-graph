//! S3: an update repeats the `--include` patterns and the configuration file of the scan, so that it gives the rows of
//! a full scan with the same options (NFR-2).

#[macro_use]
mod common;

use common::{Case, Done, Run};
use serde_json::Value;

const DOCUMENTS: &str = "{ \"customEdges\": [{ \"type\": \"documents\", \"sourceType\": \"file\", \"targetType\": \"function\", \
                         \"scope\": \"all\", \"pattern\": {} }] }\n";
const GUARDS: &str = "{ \"customEdges\": [{ \"type\": \"guards\", \"sourceType\": \"function\", \"targetType\": \"function\", \
                      \"scope\": \"all\", \"pattern\": {} }] }\n";

fn project(name: &'static str) -> Case {
    let case = Case::new("s3_scan_options", name, "");
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    case.write("src/a.ts", "export function a(): void {}\n");
    case.write("src/b.ts", "import \"./theme.css\";\nimport { a } from \"./a\";\n\nexport function b(): void {\n  a();\n}\n");
    case.write("notes/plan.md", "# Plan\n");
    case.write("tools/build.ts", "export function build(): void {}\n");
    case
}

fn scan(case: &Case, options: &[&str]) {
    let mut args = vec!["scan", ".", "graph.db"];
    args.extend_from_slice(options);
    case.prepare(&args);
}

fn update(case: &Case, files: &[&str]) -> (Done, Value) {
    let mut args = vec!["update", "graph.db", "--json"];
    args.extend_from_slice(files);
    let done = case.execute(&args, Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report = serde_json::from_str(&done.stdout).expect("json");
    (done, report)
}

/// Update `files`, expect the given mode, and compare with a full scan with the same options.
fn assert_update(case: &Case, options: &[&str], files: &[&str], mode: &str) -> Done {
    let (done, report) = update(case, files);
    assert_eq!(report["mode"], mode, "{files:?}: {}", done.stderr);
    let difference = case.full_scan_difference("graph.db", options);
    assert!(difference.is_empty(), "update {files:?} differs from a full scan:\n{}", difference.join("\n"));
    done
}

/// The paths of the file nodes below the project, without their directory.
fn files(case: &Case) -> Vec<String> {
    let mut paths = case.lines("SELECT file_path FROM nodes WHERE type = 'file' ORDER BY file_path");
    paths.iter_mut().for_each(|path| *path = path.replace("<ROOT>/", ""));
    paths
}

const NOTES: [&str; 2] = ["--include", "notes/*.md"];

#[test]
fn a_new_include_match_is_added_without_being_named() {
    let case = project("a_new_include_match_is_added_without_being_named");
    scan(&case, &NOTES);
    case.write("notes/later.md", "# Later\n");
    assert_update(&case, &NOTES, &["src/a.ts"], "incremental");
    assert!(files(&case).contains(&"notes/later.md".to_string()), "{:?}", files(&case));
}

#[test]
fn a_deleted_include_match_is_removed_without_being_named() {
    let case = project("a_deleted_include_match_is_removed_without_being_named");
    scan(&case, &NOTES);
    case.remove("notes/plan.md");
    assert_update(&case, &NOTES, &["src/a.ts"], "incremental");
    assert!(!files(&case).contains(&"notes/plan.md".to_string()), "{:?}", files(&case));
}

#[test]
fn a_named_include_file_is_updated_without_a_full_rescan() {
    let case = project("a_named_include_file_is_updated_without_a_full_rescan");
    scan(&case, &NOTES);
    case.write("notes/later.md", "# Later\n");
    assert_update(&case, &NOTES, &["notes/later.md"], "incremental");
    case.append("notes/later.md", "More.\n");
    assert_update(&case, &NOTES, &["notes/later.md"], "incremental");
    case.rename("notes/later.md", "notes/moved.md");
    assert_update(&case, &NOTES, &["notes/later.md", "notes/moved.md"], "incremental");
    case.remove("notes/moved.md");
    assert_update(&case, &NOTES, &["notes/moved.md"], "incremental");
}

/// A script that no configuration lists is only a file node, as `--include` makes it.
#[test]
fn an_included_script_outside_the_project_stays_a_file() {
    const TOOLS: [&str; 2] = ["--include", "tools/*.ts"];
    let case = project("an_included_script_outside_the_project_stays_a_file");
    scan(&case, &TOOLS);
    case.append("tools/build.ts", "export function more(): void {}\n");
    assert_update(&case, &TOOLS, &["tools/build.ts"], "incremental");
    case.write("tools/check.ts", "export function check(): void {}\n");
    assert_update(&case, &TOOLS, &["src/a.ts"], "incremental");
    case.remove("tools/check.ts");
    assert_update(&case, &TOOLS, &["src/a.ts"], "incremental");
    // A rescan of every file keeps it a file too.
    case.write("package.json", "{ \"name\": \"project\" }\n");
    assert_update(&case, &TOOLS, &["package.json"], "full-rescan");
}

#[test]
fn a_source_file_that_a_pattern_matches_follows_the_disk() {
    const SOURCES: [&str; 2] = ["--include", "src/**/*.ts"];
    let case = project("a_source_file_that_a_pattern_matches_follows_the_disk");
    scan(&case, &SOURCES);
    case.write("src/later.ts", "export function later(): void {}\n");
    assert_update(&case, &SOURCES, &["src/a.ts"], "incremental");
    assert_eq!(case.lines("SELECT name FROM nodes WHERE name = 'later'"), ["later"]);
    case.remove("src/later.ts");
    assert_update(&case, &SOURCES, &["src/a.ts"], "incremental");
}

/// Without a path the update rescans, and it must not reduce the matched sources to bare files.
#[test]
fn an_update_without_files_keeps_the_rows_of_matched_sources() {
    const SOURCES: [&str; 2] = ["--include", "src/**/*.ts"];
    let case = project("an_update_without_files_keeps_the_rows_of_matched_sources");
    scan(&case, &SOURCES);
    assert_update(&case, &SOURCES, &[], "full-rescan");
}

#[test]
fn an_include_file_that_a_source_imports_changes_the_import() {
    const STYLES: [&str; 2] = ["--include", "src/*.css"];
    let case = project("an_include_file_that_a_source_imports_changes_the_import");
    scan(&case, &STYLES);
    case.write("src/theme.css", "a {}\n");
    assert_update(&case, &STYLES, &["src/a.ts"], "incremental");
    case.remove("src/theme.css");
    assert_update(&case, &STYLES, &["src/a.ts"], "incremental");
}

/// A full scan applies the custom edges before it adds the included files.
#[test]
fn custom_edges_leave_the_included_files_alone() {
    const BOTH: [&str; 4] = ["--config", "custom.json", "--include", "notes/*.md"];
    let case = project("custom_edges_leave_the_included_files_alone");
    case.write("custom.json", DOCUMENTS);
    scan(&case, &BOTH);
    case.write("notes/later.md", "# Later\n");
    assert_update(&case, &BOTH, &["notes/later.md"], "incremental");
    case.append("src/a.ts", "export function more(): void {}\n");
    assert_update(&case, &BOTH, &["src/a.ts"], "incremental");
}

fn custom_types(case: &Case) -> Vec<String> {
    case.lines("SELECT DISTINCT type FROM edges WHERE type IN ('documents', 'guards') ORDER BY type")
}

const CUSTOM: [&str; 2] = ["--config", "custom.json"];

#[test]
fn a_removed_configuration_file_takes_its_edges_and_is_reported() {
    let case = project("a_removed_configuration_file_takes_its_edges_and_is_reported");
    case.write("custom.json", DOCUMENTS);
    scan(&case, &CUSTOM);
    assert_eq!(custom_types(&case), ["documents"]);
    case.remove("custom.json");
    let done = assert_update(&case, &CUSTOM, &["src/a.ts"], "full-rescan");
    assert!(done.stderr.contains("Update warning: the --config file of the scan is missing:"), "{}", done.stderr);
    assert!(done.stdout.contains("config-file-changed"), "{}", done.stdout);
    assert_eq!(custom_types(&case), Vec::<String>::new());
    // The graph follows the missing file now, so the next update is bounded, and it still says so.
    let done = assert_update(&case, &CUSTOM, &["src/a.ts"], "incremental");
    assert!(done.stderr.contains("Update warning: the --config file of the scan is missing:"), "{}", done.stderr);
    case.write("custom.json", DOCUMENTS);
    assert_update(&case, &CUSTOM, &["src/a.ts"], "full-rescan");
    assert_eq!(custom_types(&case), ["documents"]);
}

#[test]
fn a_changed_configuration_file_replaces_its_edges() {
    let case = project("a_changed_configuration_file_replaces_its_edges");
    case.write("custom.json", DOCUMENTS);
    scan(&case, &CUSTOM);
    case.write("custom.json", GUARDS);
    assert_update(&case, &CUSTOM, &["src/a.ts"], "full-rescan");
    assert_eq!(custom_types(&case), ["guards"]);
    assert_update(&case, &CUSTOM, &["src/a.ts"], "incremental");
}

#[test]
fn the_default_configuration_file_is_followed_too() {
    let case = project("the_default_configuration_file_is_followed_too");
    scan(&case, &[]);
    case.write("build-graph.config.json", DOCUMENTS);
    assert_update(&case, &[], &["src/a.ts"], "full-rescan");
    assert_eq!(custom_types(&case), ["documents"]);
    case.write("build-graph.config.json", GUARDS);
    assert_update(&case, &[], &["src/a.ts"], "full-rescan");
    assert_eq!(custom_types(&case), ["guards"]);
    case.remove("build-graph.config.json");
    assert_update(&case, &[], &["src/a.ts"], "full-rescan");
    assert_eq!(custom_types(&case), Vec::<String>::new());
}

#[test]
fn a_new_import_makes_an_included_file_a_source() {
    const TOOLS: [&str; 2] = ["--include", "tools/*.ts"];
    let case = project("a_new_import_makes_an_included_file_a_source");
    scan(&case, &TOOLS);
    case.append("src/a.ts", "import { build } from \"../tools/build\";\nexport function c(): void {\n  build();\n}\n");
    assert_update(&case, &TOOLS, &["src/a.ts"], "incremental");
    case.write("tools/check.ts", "export function check(): void {}\n");
    case.append("src/a.ts", "import { check } from \"../tools/check\";\nexport function d(): void {\n  check();\n}\n");
    assert_update(&case, &TOOLS, &["src/a.ts"], "incremental");
}

#[test]
fn an_update_without_files_follows_the_include_files() {
    const BOTH: [&str; 4] = ["--include", "src/*.css", "--include", "src/**/*.ts"];
    let case = project("an_update_without_files_follows_the_include_files");
    scan(&case, &BOTH);
    case.write("src/theme.css", "a {}\n");
    case.write("src/later.ts", "export function later(): void {}\n");
    assert_update(&case, &BOTH, &[], "full-rescan");
    case.remove("src/theme.css");
    case.remove("src/later.ts");
    assert_update(&case, &BOTH, &[], "full-rescan");
}

#[test]
fn a_changed_configuration_file_is_followed_without_files() {
    let case = project("a_changed_configuration_file_is_followed_without_files");
    case.write("custom.json", DOCUMENTS);
    scan(&case, &CUSTOM);
    case.write("custom.json", GUARDS);
    assert_update(&case, &CUSTOM, &[], "full-rescan");
    assert_eq!(custom_types(&case), ["guards"]);
}

#[test]
fn a_package_file_that_a_pattern_matches_still_changes_every_import() {
    const PACKAGES: [&str; 2] = ["--include", "**/package.json"];
    let case = project("a_package_file_that_a_pattern_matches_still_changes_every_import");
    scan(&case, &PACKAGES);
    case.write("lib/package.json", "{ \"name\": \"lib\" }\n");
    assert_update(&case, &PACKAGES, &["src/a.ts"], "full-rescan");
    case.append("lib/package.json", "\n");
    assert_update(&case, &PACKAGES, &["lib/package.json"], "full-rescan");
    case.remove("lib/package.json");
    assert_update(&case, &PACKAGES, &["src/a.ts"], "full-rescan");
}

/// Without a root configuration, a scan reads only the files that the configurations list.
#[test]
fn a_file_that_no_configuration_lists_any_more_stays_a_file() {
    const SOURCES: [&str; 2] = ["--include", "one/**/*.ts"];
    let case = Case::new("s3_scan_options", "a_file_that_no_configuration_lists_any_more_stays_a_file", "");
    case.write("one/tsconfig.json", "{ \"include\": [\"*.ts\"] }\n");
    case.write("one/a.ts", "export function a(): void {}\n");
    case.write("one/b.ts", "export function b(): void {}\n");
    case.write("two/tsconfig.json", "{ \"include\": [\"*.ts\"] }\n");
    case.write("two/c.ts", "export function c(): void {}\n");
    scan(&case, &SOURCES);
    case.write("one/tsconfig.json", "{ \"files\": [\"a.ts\"] }\n");
    assert_update(&case, &SOURCES, &["one/tsconfig.json"], "full-rescan");
}

/// The environment layer makes the file node of `turbo.json`, so a pattern that matches it adds nothing.
#[test]
fn a_file_of_the_environment_layer_is_not_an_included_file() {
    const JSON: [&str; 2] = ["--include", "*.json"];
    let case = project("a_file_of_the_environment_layer_is_not_an_included_file");
    case.write("turbo.json", "{ \"globalEnv\": [\"API_URL\"] }\n");
    scan(&case, &JSON);
    assert_update(&case, &JSON, &["src/a.ts"], "incremental");
    case.append("src/a.ts", "export function more(): void {}\n");
    assert_update(&case, &JSON, &["src/a.ts"], "incremental");
}
