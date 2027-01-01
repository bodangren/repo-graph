//! S2: an update follows re-export files only when the interface of a changed file changes.
//! Each update is compared with a full scan.

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;

const FILES: [(&str, &str); 31] = [
    ("package.json", "{ \"name\": \"demo\", \"private\": true }\n"),
    (
        "tsconfig.json",
        "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\", \"paths\": { \"@tone\": [\"./src/colors\"], \"@late\": [\"./src/late\"], \"@pair\": [\"./src/pair\"] } }, \"include\": [\"src\"] }\n",
    ),
    ("src/shapes.ts", "export function area(side: number): number {\n  return side * side;\n}\n\nexport function unit(): number {\n  return 1;\n}\n"),
    ("src/colors.ts", "export function paint(): string {\n  return \"red\";\n}\n"),
    ("src/tools.ts", "export const none = 0;\n"),
    ("src/extra.ts", "export function extra(): number {\n  return 4;\n}\n"),
    ("src/alias.ts", "function hidden(): number {\n  return 5;\n}\n\nexport { hidden as shown };\n"),
    ("src/starter.ts", "export function one(): number {\n  return 1;\n}\n"),
    ("src/printer.ts", "export class Printer {\n  print(): void {}\n}\n"),
    ("src/service.ts", "import { Printer } from \"./index\";\n\nexport const printer = new Printer();\n"),
    (
        "src/index.ts",
        "export * from \"./shapes\";\nexport * from \"./colors\";\nexport * from \"./tools\";\nexport * from \"./alias\";\nexport * from \"./later\";\nexport * from \"./folder\";\nexport * from \"./printer\";\nexport { default as start } from \"./starter\";\n",
    ),
    ("src/use-area.ts", "import { area } from \"./index\";\n\nexport function useArea(): number {\n  return area(2);\n}\n"),
    ("src/use-unit.ts", "import { unit } from \"./index\";\n\nexport function useUnit(): number {\n  return unit();\n}\n"),
    ("src/use-volume.ts", "import { volume } from \"./index\";\n\nexport function useVolume(): number {\n  return volume();\n}\n"),
    ("src/use-extra.ts", "import { extra } from \"./index\";\n\nexport function useExtra(): number {\n  return extra();\n}\n"),
    ("src/use-other.ts", "import { other } from \"./index\";\n\nexport function useOther(): number {\n  return other();\n}\n"),
    ("src/use-start.ts", "import { start } from \"./index\";\n\nexport function useStart(): number {\n  return start();\n}\n"),
    ("src/use-flush.ts", "import { printer } from \"./service\";\n\nexport function useFlush(): void {\n  printer.flush();\n}\n"),
    ("src/use-later.ts", "import { later } from \"./index\";\n\nexport function useLater(): number {\n  return later();\n}\n"),
    ("src/use-nested.ts", "import { nested } from \"./index\";\n\nexport function useNested(): number {\n  return nested();\n}\n"),
    ("src/use-tone.ts", "import { paint } from \"@tone\";\n\nexport function useTone(): string {\n  return paint();\n}\n"),
    ("src/named.ts", "export { paint as color, brush } from \"./colors\";\n"),
    ("src/use-brush.ts", "import { brush } from \"./named\";\n\nexport function useBrush(): void {\n  brush();\n}\n"),
    ("src/relay.ts", "import { volume } from \"./index\";\n\nexport { volume as loud };\n"),
    ("src/use-loud.ts", "import { loud } from \"./relay\";\n\nexport function useLoud(): number {\n  return loud();\n}\n"),
    ("src/late-barrel.ts", "export * from \"@late\";\n"),
    ("src/use-late-barrel.ts", "import { late } from \"./late-barrel\";\n\nexport function useLateBarrel(): number {\n  return late();\n}\n"),
    ("src/use-late.ts", "import { late } from \"@late\";\n\nexport function useLate(): number {\n  return late();\n}\n"),
    ("src/use-kit.ts", "import { kit } from \"@demo/kit\";\n\nexport function useKit(): number {\n  return kit();\n}\n"),
    ("src/pair/index.ts", "export function pair(): number {\n  return 2;\n}\n"),
    ("src/use-pair.ts", "import { pair } from \"@pair\";\n\nexport function usePair(): number {\n  return pair();\n}\n"),
];

const VOLUME: &str = "\nexport function volume(): number {\n  return 3;\n}\n";

fn linked_workspace(name: &'static str) -> Case {
    let case = Case::new("s2_update", name, "");
    case.write(
        "project/packages/web/tsconfig.json",
        r#"{"compilerOptions":{"moduleResolution":"bundler"},"include":["src"]}"#,
    );
    case.write(
        "project/packages/kit/package.json",
        r#"{"name":"@demo/kit","types":"./dist/index.d.ts"}"#,
    );
    case.write(
        "project/packages/kit/tsconfig.json",
        r#"{"compilerOptions":{"rootDir":"src","outDir":"dist"}}"#,
    );
    case.write(
        "project/packages/kit/dist/index.d.ts",
        "export declare function open(): void;",
    );
    case.write(
        "project/packages/web/src/main.ts",
        "import {open} from '@demo/kit'; export function main(){open()}",
    );
    case.link("project/node_modules/@demo/kit", "../../packages/kit");
    case.link("link", "project");
    case
}

#[test]
fn linked_root_matches_real_root() {
    let case = linked_workspace("linked_root");
    case.write(
        "project/packages/kit/src/index.ts",
        "export function open(){}",
    );
    let compare = || {
        case.prepare(&["scan", "project", "real.db"]);
        assert_eq!(case.database("graph.db"), case.database("real.db"));
    };
    case.prepare(&["scan", "link", "graph.db"]);
    assert_eq!(
        call_targets(&case, "main.ts"),
        ["open project/packages/kit/src/index.ts"]
    );
    compare();
    for root in ["project", "link", "refresh"] {
        let file = "packages/web/src/main.ts";
        case.write(
            &format!("project/{file}"),
            &format!("import {{open}} from '@demo/kit'; export function {root}(){{open()}}"),
        );
        if root == "refresh" {
            case.prepare(&["query", "graph.db", "SELECT count(*) FROM nodes"]);
        } else {
            update(&case, &[&format!("{root}/{file}")]);
        }
        compare();
    }
}

#[test]
fn named_paths_report_unapplied_files() {
    let case = Case::new("s2_update", "unapplied", "");
    case.write("project/tsconfig.json", r#"{"include":["src"]}"#);
    case.write("project/web-src/main.ts", "export function main(){}");
    case.link("project/src", "web-src");
    case.prepare(&["scan", "project", "graph.db"]);
    case.write("project/web-src/main.ts", "export function changed(){}");
    case.write("project/excluded.ts", "export function excluded(){}");
    for path in ["project/web-src/main.ts", "project/excluded.ts", "project/missing.ts"] {
        let done = case.execute(&["update", "graph.db", "--json", path], Run::default());
        assert_eq!(done.code, 0, "{}", done.stderr);
        assert!(done.stderr.lines().any(|line| line.contains("did not apply") && line.contains(path)), "{}", done.stderr);
        assert!(!done.stderr.contains("Run a full scan"));
    }
}

#[test]
fn unsafe_named_paths_rescan_unnamed_changes() {
    for path in ["outside.ts", "project/other.json"] {
        let case = Case::new("s2_update", "unsafe_named", "");
        case.write("project/tsconfig.json", r#"{"include":["src"]}"#);
        case.write("project/src/main.ts", "export function main(){}");
        case.prepare(&["scan", "project", "graph.db"]);
        case.write(path, "{}");
        case.write("project/src/main.ts", "export function changed(){}");
        case.write("project/src/new.ts", "export function fresh(){}");
        let args = ["update", "graph.db", "--json", path];
        let done = case.execute(&args, Run::default());
        assert_eq!(done.code, 0, "{}", done.stderr);
        let report: Value = serde_json::from_str(&done.stdout).expect("json");
        assert_eq!(report["fallbackReason"], "unsafe-resolution");
        assert_eq!(report["filesScanned"], 2);
        assert!(
            done.stderr.lines().any(|line| line.contains("Update fallback —") && (line.contains("path outside project root") || line.contains("unsupported source path")) && line.contains(path)),
            "{}",
            done.stderr
        );
        case.prepare(&["scan", "project", "real.db"]);
        assert_eq!(case.database("graph.db"), case.database("real.db"));
    }
}

#[test]
fn linked_root_keeps_names_below_the_root() {
    let case = Case::new("s2_update", "linked_names", "");
    case.write("project/tsconfig.json", r#"{"include":["src"]}"#);
    case.write("project/web-src/main.ts", "export function main(){}");
    case.write("project/helper.ts", "export function helper(){}");
    case.link("project/web-src/alias.ts", "../helper.ts");
    case.link("project/src", "web-src");
    case.link("link", "project");
    case.prepare(&["scan", "link", "graph.db"]);
    let compare = || {
        case.prepare(&["scan", "project", "real.db"]);
        assert_eq!(case.database("graph.db"), case.database("real.db"));
    };
    for (index, path) in ["link/src/main.ts", "project/src/main.ts", "link/src/alias.ts", "project/src/alias.ts", "link/src/new.ts"].iter().enumerate() {
        case.write(path, &format!("export function changed{index}(){{}}"));
        let absolute = case.path(path);
        let report = update(&case, &[absolute.to_str().unwrap()]);
        assert_ne!(report["filesUpdated"], 0, "{path}: {report}");
        compare();
    }
    case.write("project/src/alias.ts", "export function relative(){}");
    let db = case.path("graph.db");
    let done = case.execute(&["update", db.to_str().unwrap(), "src/alias.ts"], Run { cwd: "link", ..Run::default() });
    assert_eq!(done.code, 0, "{}", done.stderr);
    compare();
    for path in ["link/src/new.ts", "link/src/alias.ts"] {
        case.remove(path);
        update(&case, &[path]);
        compare();
    }
}

#[test]
fn linked_root_rejects_external_source() {
    let case = linked_workspace("external_source");
    case.write("outside/index.ts", "export function open(){}");
    case.link("project/packages/kit/src", "../../../outside");
    case.prepare(&["scan", "link", "graph.db"]);
    assert!(call_targets(&case, "main.ts").is_empty());
    let db = rusqlite::Connection::open(case.path("graph.db")).unwrap();
    let uses: String = db.query_row("SELECT value FROM meta WHERE key LIKE 'uses:%/main.ts'", [], |row| row.get(0)).unwrap();
    assert!(uses.contains("packages/kit/dist/index.d.ts"), "{uses}");
}

fn project(name: &'static str) -> Case {
    let case = Case::new("s2_update", name, "");
    for (path, text) in FILES {
        case.write(path, text);
    }
    case.write("packages/kit/package.json", "{ \"name\": \"@demo/kit\", \"exports\": { \".\": \"./src/entry.ts\" } }\n");
    case.link("node_modules/@demo/kit", "../../packages/kit");
    case
}

fn scanned(name: &'static str) -> Case {
    scanned_with(name, &[])
}

fn scanned_with(name: &'static str, more: &[(&str, &str)]) -> Case {
    let case = project(name);
    for (path, text) in more {
        case.write(path, text);
    }
    case.scan();
    case
}

fn update(case: &Case, files: &[&str]) -> Value {
    let mut args = vec!["update", "graph.db", "--json"];
    args.extend_from_slice(files);
    let done = case.execute(&args, Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    serde_json::from_str(&done.stdout).expect("json")
}

fn update_equals_full_scan(case: &Case, files: &[&str]) -> Value {
    let report = update(case, files);
    case.assert_equals_full_scan("graph.db");
    report
}

/// The files of the call targets of one caller file, without the test directory.
fn call_targets(case: &Case, file: &str) -> Vec<String> {
    let sql = format!(
        "SELECT t.name || ' ' || t.file_path AS target FROM edges e JOIN nodes c ON c.id = e.source JOIN nodes t ON t.id = e.target \
         WHERE e.type = 'calls' AND c.file_path LIKE '%/{file}' ORDER BY target"
    );
    let done = case.execute(&["query", "--json", "graph.db", &sql], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let rows: Vec<Value> = serde_json::from_str(&done.stdout).expect("json");
    let root = format!("{}/", case.root_str());
    rows.iter().map(|row| row["target"].as_str().expect("a target").replace(&root, "")).collect()
}

/// The unknown calls of one caller file, as `source | expression`.
fn unknown_calls(case: &Case, file: &str) -> Vec<String> {
    case.lines(&format!(
        "SELECT c.name, u.expression FROM unresolved u JOIN nodes c ON c.id = u.source \
         WHERE u.type = 'calls' AND c.file_path LIKE '%/{file}' ORDER BY c.name, u.expression"
    ))
}

fn affected(report: &Value, root: &str) -> Vec<String> {
    let prefix = format!("{root}/");
    report["affectedFiles"].as_array().expect("files").iter().map(|path| path.as_str().expect("a path").replace(&prefix, "")).collect()
}

#[test]
fn body_edit_does_not_follow_reexports() {
    let case = scanned("body_edit_does_not_follow_reexports");
    case.replace("src/colors.ts", "\"red\"", "\"blue\"");
    let report = update_equals_full_scan(&case, &["src/colors.ts"]);
    // No name changes, so no row of another file can change.
    assert_eq!(affected(&report, case.root_str()), ["src/colors.ts"]);
}

#[test]
fn added_private_function_does_not_follow_reexports() {
    let case = scanned("added_private_function_does_not_follow_reexports");
    case.append("src/colors.ts", "\nfunction shade(): number {\n  return 2;\n}\n");
    let report = update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_eq!(affected(&report, case.root_str()), ["src/colors.ts"]);
}

#[test]
fn added_export_reaches_a_new_caller() {
    let case = scanned("added_export_reaches_a_new_caller");
    case.append("src/colors.ts", VOLUME);
    update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_eq!(call_targets(&case, "use-volume.ts"), ["volume src/colors.ts"]);
}

#[test]
fn second_export_of_a_name_makes_the_star_ambiguous() {
    let case = scanned("second_export_of_a_name_makes_the_star_ambiguous");
    case.append("src/colors.ts", "\nexport function area(): number {\n  return 0;\n}\n");
    update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_eq!(call_targets(&case, "use-area.ts"), Vec::<String>::new());
    assert_eq!(unknown_calls(&case, "use-area.ts"), ["useArea | area"]);
}

#[test]
fn removed_export_ends_an_ambiguity() {
    let case = project("removed_export_ends_an_ambiguity");
    case.append("src/colors.ts", "\nexport function unit(): number {\n  return 0;\n}\n");
    case.scan();
    case.replace("src/colors.ts", "export function unit", "function unit");
    update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_eq!(call_targets(&case, "use-unit.ts"), ["unit src/shapes.ts"]);
}

#[test]
fn renamed_export_reaches_a_new_caller() {
    let case = scanned("renamed_export_reaches_a_new_caller");
    case.replace("src/alias.ts", "hidden as shown", "hidden as other");
    update_equals_full_scan(&case, &["src/alias.ts"]);
    assert_eq!(call_targets(&case, "use-other.ts"), ["hidden src/alias.ts"]);
}

#[test]
fn changed_star_export_reaches_a_new_caller() {
    let case = scanned("changed_star_export_reaches_a_new_caller");
    case.write("src/tools.ts", "export * from \"./extra\";\n");
    update_equals_full_scan(&case, &["src/tools.ts"]);
    assert_eq!(call_targets(&case, "use-extra.ts"), ["extra src/extra.ts"]);
}

#[test]
fn added_default_export_reaches_a_new_caller() {
    let case = scanned("added_default_export_reaches_a_new_caller");
    case.append("src/starter.ts", "\nexport default one;\n");
    update_equals_full_scan(&case, &["src/starter.ts"]);
    assert_eq!(call_targets(&case, "use-start.ts"), ["one src/starter.ts"]);
}

#[test]
fn added_method_reaches_an_instance_through_reexports() {
    let case = scanned("added_method_reaches_an_instance_through_reexports");
    case.replace("src/printer.ts", "print(): void {}", "print(): void {}\n  flush(): void {}");
    update_equals_full_scan(&case, &["src/printer.ts"]);
    assert_eq!(call_targets(&case, "use-flush.ts"), ["Printer.flush src/printer.ts"]);
}

#[test]
fn deleted_file_behind_a_reexport() {
    let case = scanned("deleted_file_behind_a_reexport");
    case.remove("src/colors.ts");
    update_equals_full_scan(&case, &["src/colors.ts"]);
}

#[test]
fn renamed_file_behind_a_reexport() {
    let case = scanned("renamed_file_behind_a_reexport");
    case.rename("src/colors.ts", "src/hues.ts");
    case.replace("src/index.ts", "./colors", "./hues");
    case.replace("tsconfig.json", "./src/colors", "./src/hues");
    update_equals_full_scan(&case, &["src/colors.ts", "src/hues.ts", "src/index.ts", "tsconfig.json"]);
}

#[test]
fn new_file_that_a_reexport_already_names() {
    let case = scanned("new_file_that_a_reexport_already_names");
    case.write("src/later.ts", "export function later(): number {\n  return 6;\n}\n");
    update_equals_full_scan(&case, &["src/later.ts"]);
    assert_eq!(call_targets(&case, "use-later.ts"), ["later src/later.ts"]);
}

#[test]
fn new_tsx_file_that_a_reexport_already_names() {
    let case = scanned("new_tsx_file_that_a_reexport_already_names");
    case.write("src/later.tsx", "export function later(): number {\n  return 6;\n}\n");
    update_equals_full_scan(&case, &["src/later.tsx"]);
    assert_eq!(call_targets(&case, "use-later.ts"), ["later src/later.tsx"]);
}

#[test]
fn new_index_file_that_a_reexport_already_names() {
    let case = scanned("new_index_file_that_a_reexport_already_names");
    case.write("src/folder/index.ts", "export function nested(): number {\n  return 7;\n}\n");
    update_equals_full_scan(&case, &["src/folder/index.ts"]);
    assert_eq!(call_targets(&case, "use-nested.ts"), ["nested src/folder/index.ts"]);
}

#[test]
fn changed_path_alias() {
    let case = scanned("changed_path_alias");
    case.write("src/hues.ts", "export function paint(): string {\n  return \"green\";\n}\n");
    case.replace("tsconfig.json", "./src/colors", "./src/hues");
    update_equals_full_scan(&case, &["tsconfig.json", "src/hues.ts"]);
}

/// A file that an update rewrites before the user names it must still count as changed later.
#[test]
fn two_edits_in_two_updates() {
    let case = project("two_edits_in_two_updates");
    case.replace("src/colors.ts", "export function paint", "import { area } from \"./shapes\";\n\nexport function paint");
    case.replace("src/colors.ts", "return \"red\";", "return String(area(1));");
    case.scan();
    case.replace("src/shapes.ts", "side * side", "side ** 2");
    case.append("src/colors.ts", VOLUME);
    update(&case, &["src/shapes.ts"]);
    update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_eq!(call_targets(&case, "use-volume.ts"), ["volume src/colors.ts"]);
}

fn assert_bounded(report: &Value, root: &str, with: &[&str], without: &[&str]) {
    assert_eq!(report["mode"], "incremental", "{report}");
    let affected = affected(report, root);
    for file in with {
        assert!(affected.iter().any(|path| path == file), "{file} is missing from {affected:?}");
    }
    for file in without {
        assert!(!affected.iter().any(|path| path == file), "{file} is in {affected:?}");
    }
}

#[test]
fn unused_new_export_takes_no_importer() {
    let case = scanned("unused_new_export_takes_no_importer");
    case.append("src/colors.ts", "\nexport function unused(): number {\n  return 0;\n}\n");
    let report = update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_eq!(affected(&report, case.root_str()), ["src/colors.ts"]);
}

#[test]
fn new_export_takes_only_the_importers_of_its_name() {
    let case = scanned("new_export_takes_only_the_importers_of_its_name");
    case.append("src/colors.ts", VOLUME);
    let report = update_equals_full_scan(&case, &["src/colors.ts"]);
    // `use-loud` imports the name through `relay`, which passes it on under another name.
    assert_bounded(&report, case.root_str(), &["src/use-volume.ts", "src/use-loud.ts"], &["src/use-area.ts", "src/use-extra.ts"]);
    assert_eq!(call_targets(&case, "use-loud.ts"), ["volume src/colors.ts"]);
}

#[test]
fn query_refresh_over_owner_budget_keeps_the_database_open() {
    let case = scanned("query_refresh_over_owner_budget");
    case.append("src/colors.ts", VOLUME);
    let args = ["query", "graph.db", "SELECT count(*) FROM nodes"];
    let done = case.execute(&args, Run { env: &[("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", "0")], ..Run::default() });
    assert_eq!(done.code, 0, "{}", done.stderr);
    assert!(!done.stderr.contains("Warning:"), "{}", done.stderr);
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn importers_of_a_changed_name_count_against_the_owner_budget() {
    let case = scanned("importers_of_a_changed_name_count_against_the_owner_budget");
    case.append("src/colors.ts", VOLUME);
    let args = ["update", "graph.db", "--json", "src/colors.ts"];
    let done = case.execute(&args, Run { env: &[("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", "1")], ..Run::default() });
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "full-rescan", "{report}");
    assert_eq!(report["fallbackReason"], "affected-closure-too-large", "{report}");
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn over_budget_update_keeps_the_bounded_closure() {
    let case = scanned("over_budget_bounded_closure");
    case.write("src/unnamed.ts", "export function fresh(){}");
    case.append("src/colors.ts", VOLUME);
    let args = ["update", "graph.db", "--json", "src/colors.ts"];
    let done = case.execute(&args, Run { env: &[("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", "1")], ..Run::default() });
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "full-rescan", "{report}");
    assert_eq!(report["fallbackReason"], "affected-closure-too-large", "{report}");
    assert!(!report["scannedFiles"].as_array().unwrap().iter().any(|path| path.as_str().unwrap().ends_with("/unnamed.ts")), "{report}");
    assert!(case.lines("SELECT name FROM nodes WHERE name = 'fresh'").is_empty());
    assert_eq!(call_targets(&case, "use-volume.ts"), ["volume src/colors.ts"]);
}

#[test]
fn over_budget_deletion_matches_full_scan() {
    let case = Case::new("s2_update", "over_budget_deletion", "small");
    case.prepare(&["scan", ".", "graph.db"]);
    case.remove("src/profile.ts");
    let args = ["update", "graph.db", "--json", "src/profile.ts"];
    let done = case.execute(&args, Run { env: &[("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", "0")], ..Run::default() });
    assert_eq!(done.code, 0, "{}", done.stderr);
    assert!(done.stderr.contains("Update fallback — affected closure exceeded safety budget"), "{}", done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "full-rescan", "{report}");
    assert_eq!(report["fallbackReason"], "affected-closure-too-large", "{report}");
    assert!(!report["scannedFiles"].as_array().unwrap().iter().any(|path| path.as_str().unwrap().ends_with("/src/app/users/page.tsx")), "{report}");
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn stale_edge_deletion_scans_indexed_files() {
    let case = Case::new("s2_update", "stale_edge_deletion", "small");
    case.prepare(&["scan", ".", "graph.db"]);
    case.sql(
        "graph.db",
        "INSERT INTO edges (source, target, type) SELECT 'external:convex/server:defineTable', id, 'calls' FROM nodes WHERE file_path LIKE '%/src/render/html.ts' ORDER BY id LIMIT 1",
    );
    case.remove("src/render/html.ts");
    let args = ["update", "graph.db", "--json", "src/render/html.ts"];
    let done = case.execute(&args, Run::default());
    assert_eq!(done.code, 0, "{}", done.stderr);
    assert!(done.stderr.contains("Update fallback — a deleted file keeps edges from files outside the scanned closure"), "{}", done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "full-rescan", "{report}");
    assert_eq!(report["fallbackReason"], "unsafe-resolution", "{report}");
    case.assert_equals_full_scan("graph.db");

    let case = Case::new("s2_update", "stale_edge_deletion_unnamed", "small");
    case.prepare(&["scan", ".", "graph.db"]);
    case.sql(
        "graph.db",
        "INSERT INTO edges (source, target, type) SELECT 'external:convex/server:defineTable', id, 'calls' FROM nodes WHERE file_path LIKE '%/src/render/html.ts' ORDER BY id LIMIT 1",
    );
    case.remove("src/render/html.ts");
    case.write("src/fresh.ts", "export function fresh(){}");
    case.append("src/render/text.ts", "\nexport function upper(): void {}\n");
    let report = update(&case, &["src/render/html.ts"]);
    assert_eq!(report["mode"], "full-rescan", "{report}");
    assert_eq!(report["fallbackReason"], "unsafe-resolution", "{report}");
    assert!(!report["scannedFiles"].as_array().unwrap().iter().any(|path| path.as_str().unwrap().ends_with("/fresh.ts")), "{report}");
    assert!(case.lines("SELECT name FROM nodes WHERE name = 'fresh'").is_empty());
    assert!(!case.lines("SELECT name FROM nodes WHERE name = 'upper'").is_empty());
}

#[test]
fn missing_metadata_applies_only_the_named_file() {
    let case = Case::new("s2_update", "metadata_dropped", "small");
    case.prepare(&["scan", ".", "graph.db"]);
    case.sql("graph.db", "DELETE FROM meta WHERE key = 'graph'");
    case.append("src/utils.ts", "\nexport function namedEdit(): void {}\n");
    case.append("src/render/text.ts", "\nexport function unnamedEdit(): void {}\n");
    case.write("src/fresh.ts", "export function fresh(): void {}\n");
    let report = update(&case, &["src/utils.ts"]);
    assert_eq!(report["mode"], "full-rescan", "{report}");
    assert_eq!(report["fallbackReason"], "missing-required-metadata", "{report}");
    assert_eq!(report["filesScanned"], 1, "{report}");
    assert!(report["scannedFiles"].as_array().unwrap().iter().any(|path| path.as_str().unwrap().ends_with("/src/utils.ts")), "{report}");
    assert_eq!(case.lines("SELECT name FROM nodes WHERE name = 'namedEdit'"), ["namedEdit"]);
    assert!(case.lines("SELECT name FROM nodes WHERE name = 'unnamedEdit'").is_empty());
    assert!(case.lines("SELECT name FROM nodes WHERE name = 'fresh'").is_empty());
}

#[test]
fn schema_version_mismatch_rescans_unnamed_changes() {
    let case = Case::new("s2_update", "schema_version_mismatch", "small");
    case.prepare(&["scan", ".", "graph.db"]);
    case.sql("graph.db", "UPDATE meta SET value = replace(value, '\"6.0.0\"', '\"1.0.0\"') WHERE key = 'graph'");
    case.append("src/utils.ts", "\nexport function namedEdit(): void {}\n");
    case.append("src/render/text.ts", "\nexport function unnamedEdit(): void {}\n");
    case.write("src/fresh.ts", "export function fresh(): void {}\n");
    let report = update(&case, &["src/utils.ts"]);
    assert_eq!(report["mode"], "full-rescan", "{report}");
    assert_eq!(report["fallbackReason"], "incompatible-schema", "{report}");
    assert!(report["scannedFiles"].as_array().unwrap().iter().any(|path| path.as_str().unwrap().ends_with("/fresh.ts")), "{report}");
    case.assert_equals_full_scan("graph.db");
}

/// Missing project_root must never substitute the current directory or clear data.
#[test]
fn missing_project_root_never_substitutes_cwd() {
    for (name, setup, cwd, named) in [
        ("empty_cwd_named", "drop_meta", "empty", Some("../project/src/utils.ts")),
        ("empty_cwd_unnamed", "drop_meta", "empty", None::<&str>),
        ("unrelated_cwd_named", "drop_meta", "other", Some("../project/src/utils.ts")),
        ("unrelated_cwd_unnamed", "drop_meta", "other", None::<&str>),
        ("version_mismatch_missing_root", "version_mismatch", "other", Some("../project/src/utils.ts")),
        ("config_changed_missing_root", "config_changed", "other", Some("../project/src/utils.ts")),
    ] {
        let case = Case::new("s2_update", name, "small");
        case.prepare(&["scan", ".", "graph.db"]);
        std::fs::create_dir_all(case.root.parent().unwrap().join("empty")).unwrap();
        case.write("../other/tsconfig.json", r#"{"include":["src"]}"#);
        case.write("../other/src/other.ts", "export function sibling(): void {}\n");
        let before_files = case.lines("SELECT path FROM files ORDER BY path");
        let before_nodes = case.lines("SELECT count(*) FROM nodes");
        let before_edges = case.lines("SELECT count(*) FROM edges");
        match setup {
            "drop_meta" => case.sql("graph.db", "DROP TABLE meta"),
            "version_mismatch" => {
                case.sql("graph.db", "DELETE FROM meta WHERE key = 'project_root'");
                case.sql("graph.db", "PRAGMA user_version = 1");
            }
            "config_changed" => {
                case.sql("graph.db", "DELETE FROM meta WHERE key = 'project_root'");
                case.sql("graph.db", "UPDATE meta SET value = 'stale' WHERE key = 'config_hash'");
            }
            _ => unreachable!(),
        }
        let mut args = vec!["update", "../project/graph.db", "--json"];
        if let Some(path) = named {
            args.push(path);
        }
        let done = case.execute(&args, Run { cwd: &format!("../{cwd}"), ..Run::default() });
        assert_ne!(done.code, 0, "{name}: expected error\nstdout: {}\nstderr: {}", done.stdout, done.stderr);
        let text = format!("{}\n{}", done.stderr, done.stdout);
        assert!(text.contains("project_root"), "{name}: missing actionable project_root error: {text}");
        assert_eq!(case.lines("SELECT path FROM files ORDER BY path"), before_files, "{name}: files changed");
        assert_eq!(case.lines("SELECT count(*) FROM nodes"), before_nodes, "{name}: nodes changed");
        assert_eq!(case.lines("SELECT count(*) FROM edges"), before_edges, "{name}: edges changed");
        assert!(case.lines("SELECT name FROM nodes WHERE name = 'sibling'").is_empty(), "{name}: foreign data");
    }
}

/// An update from another directory must keep the rows of the database's own project.
#[test]
fn update_from_another_directory_keeps_the_project() {
    let case = Case::new("s2_update", "foreign_cwd_outside_path", "small");
    case.write("../other/tsconfig.json", r#"{"include":["src"]}"#);
    case.write("../other/src/other.ts", "export function sibling(): void {}\n");
    case.prepare(&["scan", ".", "graph.db"]);
    case.append("src/utils.ts", "\nexport function namedEdit(): void {}\n");
    case.append("src/render/text.ts", "\nexport function unnamedEdit(): void {}\n");
    let args = ["update", "project/graph.db", "--json", "other/src/other.ts"];
    let done = case.execute(&args, Run { cwd: "..", ..Run::default() });
    assert_eq!(done.code, 0, "{}", done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    let files = case.lines("SELECT path FROM files ORDER BY path");
    assert!(files.iter().all(|path| path.starts_with("<ROOT>/")), "{files:?}");
    assert!(files.iter().any(|path| path == "<ROOT>/src/utils.ts"), "{files:?}");
    assert_eq!(case.lines("SELECT name FROM nodes WHERE name = 'namedEdit'"), ["namedEdit"]);
    assert_eq!(report["fallbackReason"], "unsafe-resolution", "{report}");
    assert_eq!(case.lines("SELECT value FROM meta WHERE key = 'project_root'"), ["<ROOT>"]);
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn named_reexport_passes_a_new_name() {
    let case = scanned("named_reexport_passes_a_new_name");
    case.append("src/colors.ts", "\nexport function brush(): void {}\n");
    let report = update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_bounded(&report, case.root_str(), &["src/use-brush.ts"], &["src/use-area.ts"]);
    assert_eq!(call_targets(&case, "use-brush.ts"), ["brush src/colors.ts"]);
}

#[test]
fn renamed_name_of_a_reexport_file() {
    let case = scanned("renamed_name_of_a_reexport_file");
    case.replace("src/named.ts", "paint as color, brush", "paint as brush");
    let report = update_equals_full_scan(&case, &["src/named.ts"]);
    assert_bounded(&report, case.root_str(), &["src/use-brush.ts"], &["src/use-area.ts"]);
    assert_eq!(call_targets(&case, "use-brush.ts"), ["paint src/colors.ts"]);
}

#[test]
fn namespace_importer_takes_every_change() {
    let user = "import * as all from \"./index\";\n\nexport function useAll(): number {\n  return all.volume();\n}\n";
    let case = scanned_with("namespace_importer_takes_every_change", &[("src/use-all.ts", user)]);
    case.append("src/colors.ts", VOLUME);
    let report = update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_bounded(&report, case.root_str(), &["src/use-all.ts"], &[]);
    assert_eq!(call_targets(&case, "use-all.ts"), ["volume src/colors.ts"]);
}

#[test]
fn dynamic_importer_takes_every_change() {
    let user = "export async function load(): Promise<number> {\n  const { volume } = await import(\"./index\");\n  return volume();\n}\n";
    let case = scanned_with("dynamic_importer_takes_every_change", &[("src/use-dynamic.ts", user)]);
    case.append("src/colors.ts", VOLUME);
    let report = update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_bounded(&report, case.root_str(), &["src/use-dynamic.ts"], &[]);
    assert_eq!(call_targets(&case, "use-dynamic.ts"), ["volume src/colors.ts"]);
    assert_eq!(unknown_calls(&case, "use-dynamic.ts"), Vec::<String>::new());
}

#[test]
fn removed_star_export_takes_every_importer_of_the_file() {
    let case = scanned("removed_star_export_takes_every_importer_of_the_file");
    case.replace("src/index.ts", "export * from \"./shapes\";\n", "");
    let report = update_equals_full_scan(&case, &["src/index.ts"]);
    assert_bounded(&report, case.root_str(), &["src/use-area.ts", "src/use-unit.ts"], &["src/use-tone.ts"]);
}

#[test]
fn script_file_that_gains_an_export() {
    let script = "function old(): number {\n  return 1;\n}\n";
    let user = "import { old, fresh } from \"./script\";\n\nexport function useScript(): number {\n  return old() + fresh();\n}\n";
    let case = scanned_with("script_file_that_gains_an_export", &[("src/script.ts", script), ("src/use-script.ts", user)]);
    case.append("src/script.ts", "\nexport function fresh(): number {\n  return 2;\n}\n");
    update_equals_full_scan(&case, &["src/script.ts"]);
}

#[test]
fn new_file_named_by_a_path_alias() {
    let case = scanned("new_file_named_by_a_path_alias");
    case.write("src/late.ts", "export function late(): number {\n  return 8;\n}\n");
    update_equals_full_scan(&case, &["src/late.ts"]);
    assert_eq!(call_targets(&case, "use-late.ts"), ["late src/late.ts"]);
    assert_eq!(call_targets(&case, "use-late-barrel.ts"), ["late src/late.ts"]);
}

#[test]
fn new_file_named_by_a_package_name() {
    let case = scanned("new_file_named_by_a_package_name");
    case.write("packages/kit/src/entry.ts", "export function kit(): number {\n  return 9;\n}\n");
    update_equals_full_scan(&case, &["packages/kit/src/entry.ts"]);
    assert_eq!(call_targets(&case, "use-kit.ts"), ["kit packages/kit/src/entry.ts"]);
}

#[test]
fn new_file_that_takes_the_place_of_another_behind_a_path_alias() {
    let case = scanned("new_file_that_takes_the_place_of_another_behind_a_path_alias");
    case.write("src/pair.ts", "export function pair(): number {\n  return 3;\n}\n");
    update_equals_full_scan(&case, &["src/pair.ts"]);
    assert_eq!(call_targets(&case, "use-pair.ts"), ["pair src/pair.ts"]);
}

#[test]
fn new_method_reaches_the_users_of_an_instance_of_another_file() {
    let shop = "import { Printer } from \"./printer\";\n\nexport const office = new Printer();\n";
    let user = "import { office } from \"./shop\";\n\nexport function useOffice(): void {\n  office.flush();\n}\n";
    let case = scanned_with("new_method_reaches_the_users_of_an_instance_of_another_file", &[("src/shop.ts", shop), ("src/use-office.ts", user)]);
    case.replace("src/printer.ts", "print(): void {}", "print(): void {}\n  flush(): void {}");
    update_equals_full_scan(&case, &["src/printer.ts"]);
    assert_eq!(call_targets(&case, "use-office.ts"), ["Printer.flush src/printer.ts"]);
}

#[test]
fn new_method_of_a_class_that_only_an_instance_exports() {
    let shop = "class Till {\n  open(): void {}\n}\n\nexport const till = new Till();\n";
    let user = "import { till } from \"./shop\";\n\nexport function useTill(): void {\n  till.close();\n}\n";
    let case = scanned_with("new_method_of_a_class_that_only_an_instance_exports", &[("src/shop.ts", shop), ("src/use-till.ts", user)]);
    case.replace("src/shop.ts", "open(): void {}", "open(): void {}\n  close(): void {}");
    update_equals_full_scan(&case, &["src/shop.ts"]);
    assert_eq!(call_targets(&case, "use-till.ts"), ["Till.close src/shop.ts"]);
}

#[test]
fn names_pass_through_default_and_renamed_exports_and_a_star_cycle() {
    let more: [(&str, &str); 4] = [
        ("src/hop.ts", "import { volume } from \"./ring\";\n\nexport default volume;\n"),
        ("src/ring.ts", "export * from \"./index\";\nexport * from \"./ring-back\";\n"),
        ("src/ring-back.ts", "export * from \"./ring\";\n"),
        ("src/use-hop.ts", "import hop from \"./hop\";\nimport { volume } from \"./ring-back\";\n\nexport function useHop(): number {\n  return hop() + volume();\n}\n"),
    ];
    let case = scanned_with("names_pass_through_default_and_renamed_exports_and_a_star_cycle", &more);
    case.append("src/colors.ts", VOLUME);
    update_equals_full_scan(&case, &["src/colors.ts"]);
    case.replace("src/colors.ts", "export function volume", "function volume");
    update_equals_full_scan(&case, &["src/colors.ts"]);
}

#[test]
fn new_and_deleted_file_behind_a_named_reexport() {
    let more: [(&str, &str); 2] = [
        ("src/front.ts", "export { late as soon } from \"./late\";\n"),
        ("src/use-front.ts", "import { soon } from \"./front\";\n\nexport function useFront(): number {\n  return soon();\n}\n"),
    ];
    let case = scanned_with("new_and_deleted_file_behind_a_named_reexport", &more);
    case.write("src/late.ts", "export function late(): number {\n  return 8;\n}\n");
    update_equals_full_scan(&case, &["src/late.ts"]);
    assert_eq!(call_targets(&case, "use-front.ts"), ["late src/late.ts"]);
    case.remove("src/late.ts");
    update_equals_full_scan(&case, &["src/late.ts"]);
}

#[test]
fn new_file_earlier_in_the_list_of_a_path_alias() {
    let case = project("new_file_earlier_in_the_list_of_a_path_alias");
    case.replace("tsconfig.json", "\"paths\": {", "\"paths\": { \"@two/*\": [\"./src/first/*\", \"./src/second/*\"],");
    case.write("src/second/thing.ts", "export function thing(): number {\n  return 2;\n}\n");
    case.write("src/use-two.ts", "import { thing } from \"@two/thing\";\n\nexport function useTwo(): number {\n  return thing();\n}\n");
    case.scan();
    case.write("src/first/thing.ts", "export function thing(): number {\n  return 1;\n}\n");
    update_equals_full_scan(&case, &["src/first/thing.ts"]);
    assert_eq!(call_targets(&case, "use-two.ts"), ["thing src/first/thing.ts"]);
}

/// `middle` calls a name that does not change and only gives context to the update of `top`.
#[test]
fn file_that_is_only_read_keeps_its_edges() {
    let more: [(&str, &str); 2] = [
        ("src/middle.ts", "import { volume } from \"./index\";\nimport { paint } from \"./colors\";\n\nexport function middle(): number {\n  paint();\n  return volume();\n}\n"),
        ("src/top.ts", "import { middle } from \"./middle\";\nimport { paint } from \"./named\";\nimport { color } from \"./named\";\n\nexport function top(): number {\n  color();\n  paint();\n  return middle();\n}\n"),
    ];
    let case = project("file_that_is_only_read_keeps_its_edges");
    case.append("src/colors.ts", VOLUME);
    for (path, text) in more {
        case.write(path, text);
    }
    case.scan();
    case.replace("src/named.ts", "paint as color", "paint as color, paint");
    let report = update_equals_full_scan(&case, &["src/named.ts"]);
    assert_bounded(&report, case.root_str(), &["src/top.ts"], &["src/middle.ts"]);
    case.append("src/colors.ts", "\nexport function extra2(): void {}\n");
    update_equals_full_scan(&case, &["src/colors.ts"]);
    case.replace("src/colors.ts", "export function paint", "export function paint2");
    update_equals_full_scan(&case, &["src/colors.ts"]);
}

#[test]
fn export_change_leaves_the_callers_of_other_names() {
    let user = "import { paint } from \"./index\";\n\nexport function useOld(): string {\n  return paint();\n}\n";
    let case = scanned_with("export_change_leaves_the_callers_of_other_names", &[("src/use-old.ts", user)]);
    case.append("src/colors.ts", VOLUME);
    let report = update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_bounded(&report, case.root_str(), &["src/use-volume.ts"], &["src/use-old.ts", "src/use-tone.ts"]);
    case.replace("src/colors.ts", "export function volume", "export function loudness");
    let report = update_equals_full_scan(&case, &["src/colors.ts"]);
    assert_bounded(&report, case.root_str(), &["src/use-volume.ts"], &["src/use-old.ts", "src/use-tone.ts"]);
}

#[test]
fn default_import_of_a_file_without_exports() {
    let user = "import legacy from \"./legacy\";\n\nexport function useLegacy(): number {\n  return legacy();\n}\n";
    let case = scanned_with("default_import_of_a_file_without_exports", &[("src/legacy.ts", "const a = 1;\n"), ("src/use-legacy.ts", user)]);
    case.append("src/legacy.ts", "\nfunction legacy(): number {\n  return 1;\n}\n");
    update_equals_full_scan(&case, &["src/legacy.ts"]);
    case.replace("src/legacy.ts", "function legacy", "function other");
    update_equals_full_scan(&case, &["src/legacy.ts"]);
}

#[test]
fn graph_without_stored_uses_follows_reexports() {
    let case = scanned("graph_without_stored_uses_follows_reexports");
    let db = rusqlite::Connection::open(case.path("graph.db")).expect("open the graph");
    db.execute("DELETE FROM meta WHERE key LIKE 'uses:%'", []).expect("delete the uses");
    drop(db);
    case.append("src/colors.ts", VOLUME);
    update(&case, &["src/colors.ts"]);
    assert_eq!(call_targets(&case, "use-volume.ts"), ["volume src/colors.ts"]);
    assert_eq!(call_targets(&case, "use-loud.ts"), ["volume src/colors.ts"]);
}

/// A graph without stored interfaces comes from an earlier build.
#[test]
fn graph_without_stored_interfaces_follows_reexports() {
    let case = scanned("graph_without_stored_interfaces_follows_reexports");
    let db = rusqlite::Connection::open(case.path("graph.db")).expect("open the graph");
    db.execute("DELETE FROM meta WHERE key LIKE 'interface:%'", []).expect("delete the interfaces");
    drop(db);
    case.append("src/colors.ts", VOLUME);
    update(&case, &["src/colors.ts"]);
    assert_eq!(call_targets(&case, "use-volume.ts"), ["volume src/colors.ts"]);
}
