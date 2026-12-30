//! S3: a root `tsconfig.json` makes a full scan also read the files that the imports of its files reach. An update must
//! drop such a file when nothing reaches it any more, so that it gives the rows of a full scan (NFR-2).

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;

const IMPORT_X: &str = "import { x } from \"../lib/x\";\n\nexport function a(): void {\n  x();\n}\n";
const NO_IMPORT: &str = "export function a(): void {}\n";

fn project(name: &'static str) -> Case {
    let case = Case::new("s3_closure", name, "");
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    case.write("src/a.ts", IMPORT_X);
    case.write("src/b.ts", "export function b(): void {}\n");
    case.write("lib/x.ts", "export function x(): void {}\n");
    case
}

fn scan(case: &Case, options: &[&str]) {
    let mut args = vec!["scan", ".", "graph.db"];
    args.extend_from_slice(options);
    case.prepare(&args);
}

/// Update `files`, expect the given mode, and compare with a full scan with the same options.
fn assert_update_with(case: &Case, options: &[&str], files: &[&str], mode: &str) {
    let mut args = vec!["update", "graph.db", "--json"];
    args.extend_from_slice(files);
    let done = case.execute(&args, Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], mode, "{files:?}: {}", done.stderr);
    let difference = case.full_scan_difference("graph.db", options);
    assert!(difference.is_empty(), "update {files:?} differs from a full scan:\n{}", difference.join("\n"));
}

fn assert_update(case: &Case, files: &[&str]) {
    assert_update_with(case, &[], files, "incremental");
}

/// The functions that the graph holds below `lib`.
fn library(case: &Case) -> Vec<String> {
    case.lines("SELECT name FROM nodes WHERE type = 'function' AND file_path LIKE '%/lib/%' ORDER BY name")
}

#[test]
fn a_file_goes_with_its_last_import() {
    let case = project("a_file_goes_with_its_last_import");
    scan(&case, &[]);
    assert_eq!(library(&case), ["x"]);
    case.write("src/a.ts", NO_IMPORT);
    assert_update(&case, &["src/a.ts"]);
    assert_eq!(library(&case), Vec::<String>::new());
    // And it returns with a new import.
    case.write("src/a.ts", IMPORT_X);
    assert_update(&case, &["src/a.ts"]);
    assert_eq!(library(&case), ["x"]);
}

#[test]
fn a_file_goes_with_its_deleted_importer() {
    let case = project("a_file_goes_with_its_deleted_importer");
    scan(&case, &[]);
    case.remove("src/a.ts");
    assert_update(&case, &["src/a.ts"]);
    assert_eq!(library(&case), Vec::<String>::new());
}

#[test]
fn a_file_stays_while_another_file_imports_it() {
    let case = project("a_file_stays_while_another_file_imports_it");
    case.write("src/b.ts", "import { x } from \"../lib/x\";\n\nexport function b(): void {\n  x();\n}\n");
    scan(&case, &[]);
    case.write("src/a.ts", NO_IMPORT);
    assert_update(&case, &["src/a.ts"]);
    assert_eq!(library(&case), ["x"]);
    case.remove("src/b.ts");
    assert_update(&case, &["src/b.ts"]);
    assert_eq!(library(&case), Vec::<String>::new());
}

/// A scan follows more than the import declarations that have an edge.
#[test]
fn every_kind_of_import_keeps_a_file() {
    for (name, importer) in [
        ("require", "export function b(): void {\n  const { x } = require(\"../lib/x\");\n  x();\n}\n"),
        ("dynamic", "export async function b(): Promise<void> {\n  await import(\"../lib/x\");\n}\n"),
        ("type", "export type B = typeof import(\"../lib/x\");\n"),
        ("reexport", "export { x } from \"../lib/x\";\n"),
        ("star", "export * from \"../lib/x\";\n"),
        ("side_effect", "import \"../lib/x\";\n"),
        ("reference", "/// <reference path=\"../lib/x.ts\" />\nexport function b(): void {}\n"),
    ] {
        let case = project("every_kind_of_import_keeps_a_file");
        case.write("src/b.ts", importer);
        scan(&case, &[]);
        case.write("src/a.ts", NO_IMPORT);
        assert_update(&case, &["src/a.ts"]);
        assert_eq!(library(&case), ["x"], "{name}");
        case.write("src/b.ts", "export function b(): void {}\n");
        assert_update(&case, &["src/b.ts"]);
        assert_eq!(library(&case), Vec::<String>::new(), "{name}");
    }
}

#[test]
fn a_chain_and_a_cycle_go_together() {
    let case = project("a_chain_and_a_cycle_go_together");
    case.write("lib/x.ts", "import { y } from \"./y\";\n\nexport function x(): void {\n  y();\n}\n");
    case.write("lib/y.ts", "import { z } from \"./z\";\n\nexport function y(): void {\n  z();\n}\n");
    case.write("lib/z.ts", "import { y } from \"./y\";\n\nexport function z(): void {\n  y();\n}\n");
    scan(&case, &[]);
    assert_eq!(library(&case), ["x", "y", "z"]);
    case.write("src/a.ts", NO_IMPORT);
    assert_update(&case, &["src/a.ts"]);
    assert_eq!(library(&case), Vec::<String>::new());
}

/// The importer is itself a file that only an import reaches.
#[test]
fn an_edit_of_a_reached_file_drops_what_it_reached() {
    let case = project("an_edit_of_a_reached_file_drops_what_it_reached");
    case.write("lib/x.ts", "import { y } from \"./y\";\n\nexport function x(): void {\n  y();\n}\n");
    case.write("lib/y.ts", "export function y(): void {}\n");
    scan(&case, &[]);
    case.write("lib/x.ts", "export function x(): void {}\n");
    assert_update(&case, &["lib/x.ts"]);
    assert_eq!(library(&case), ["x"]);
    case.write("lib/x.ts", "import { y } from \"./y\";\n\nexport function x(): void {\n  y();\n}\n");
    assert_update(&case, &["lib/x.ts"]);
    // Named together with the file that no longer imports it.
    case.write("src/a.ts", NO_IMPORT);
    assert_update(&case, &["lib/x.ts", "lib/y.ts", "src/a.ts"]);
    assert_eq!(library(&case), Vec::<String>::new());
}

#[test]
fn an_import_that_an_update_added_can_go_again() {
    let case = project("an_import_that_an_update_added_can_go_again");
    case.write("src/a.ts", NO_IMPORT);
    scan(&case, &[]);
    case.write("src/a.ts", IMPORT_X);
    assert_update(&case, &["src/a.ts"]);
    assert_eq!(library(&case), ["x"]);
    case.write("src/a.ts", NO_IMPORT);
    assert_update(&case, &["src/a.ts"]);
    assert_eq!(library(&case), Vec::<String>::new());
}

#[test]
fn a_dropped_file_that_a_pattern_matches_stays_a_file() {
    const LIBRARY: [&str; 2] = ["--include", "lib/*.ts"];
    let case = project("a_dropped_file_that_a_pattern_matches_stays_a_file");
    scan(&case, &LIBRARY);
    case.write("src/a.ts", NO_IMPORT);
    assert_update_with(&case, &LIBRARY, &["src/a.ts"], "incremental");
    assert_eq!(library(&case), Vec::<String>::new());
    case.write("src/a.ts", IMPORT_X);
    assert_update_with(&case, &LIBRARY, &["src/a.ts"], "incremental");
    assert_eq!(library(&case), ["x"]);
}

/// A change of the configuration rescans every file, and takes the same files away.
#[test]
fn a_file_that_the_configuration_no_longer_lists_goes() {
    let case = project("a_file_that_the_configuration_no_longer_lists_goes");
    case.write("tsconfig.json", "{ \"include\": [\"src\", \"lib\"] }\n");
    case.write("src/a.ts", NO_IMPORT);
    scan(&case, &[]);
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    assert_update_with(&case, &[], &["tsconfig.json"], "full-rescan");
    assert_eq!(library(&case), Vec::<String>::new());
}

#[test]
fn a_full_rescan_drops_a_file_without_an_import() {
    let case = project("a_full_rescan_drops_a_file_without_an_import");
    scan(&case, &[]);
    case.write("src/a.ts", NO_IMPORT);
    case.write("package.json", "{ \"name\": \"project\" }\n");
    assert_update_with(&case, &[], &["src/a.ts", "package.json"], "full-rescan");
    assert_eq!(library(&case), Vec::<String>::new());
}

/// An update only takes away what it took the last import of. A file that a changed but unnamed configuration no longer
/// lists keeps its rows, also while an import still reaches it.
#[test]
fn an_unnamed_configuration_change_drops_no_imported_file() {
    let case = project("an_unnamed_configuration_change_drops_no_imported_file");
    case.write("tsconfig.json", "{ \"include\": [\"src\", \"lib\"] }\n");
    scan(&case, &[]);
    case.write("tsconfig.json", "{ \"include\": [\"src\"] }\n");
    let done = case.execute(&["update", "graph.db", "src/b.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert_eq!(library(&case), ["x"]);
}

/// A database from before the record does not say which imports reach a file, so a bounded update drops nothing.
#[test]
fn a_database_without_the_record_loses_no_file() {
    let case = project("a_database_without_the_record_loses_no_file");
    case.write("src/b.ts", "import { x } from \"../lib/x\";\n\nexport function b(): void {\n  x();\n}\n");
    scan(&case, &[]);
    let forget = || {
        let db = rusqlite::Connection::open(case.path("graph.db")).expect("open the graph");
        db.execute("DELETE FROM meta WHERE key = 'import_closure'", []).expect("delete the record")
    };
    assert_eq!(forget(), 1);
    // `b.ts` still imports `x`, and only the lost record said so.
    case.write("src/a.ts", NO_IMPORT);
    for files in [["src/a.ts"], ["src/a.ts"]] {
        let done = case.execute(&["update", "graph.db", files[0]], Run::default());
        assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
        case.write("src/a.ts", IMPORT_X);
        case.execute(&["update", "graph.db", files[0]], Run::default());
        case.write("src/a.ts", NO_IMPORT);
    }
    case.execute(&["update", "graph.db", "src/a.ts"], Run::default());
    assert_eq!(library(&case), ["x"]);
}
