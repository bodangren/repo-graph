//! S5: configuration changes and the file limit.

#[macro_use]
mod common;

use common::{Case, Run};

const FILES: [(&str, &str); 3] = [
    (
        "tsconfig.json",
        "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n",
    ),
    ("src/a.ts", "export function alpha(): void {}\n"),
    ("src/b.ts", "export function beta(): void {\n  return;\n}\n"),
];

fn project(name: &'static str) -> Case {
    let case = Case::new("s5_config_limit", name, "");
    for (path, text) in FILES {
        case.write(path, text);
    }
    case.scan();
    case
}

fn refreshed(stderr: &str) -> bool {
    stderr.lines().any(|line| line.starts_with("Graph refreshed: "))
}

fn out_of_date(stderr: &str) -> bool {
    stderr.lines().any(|line| line.starts_with("Graph is out of date ("))
}

fn warning_line(stderr: &str) -> String {
    stderr.lines().find(|line| line.starts_with("Graph is out of date (")).unwrap_or("").to_string()
}

#[test]
fn a_changed_tsconfig_warns_and_does_not_change_the_database() {
    let case = project("a_changed_tsconfig_warns_and_does_not_change_the_database");
    case.replace("tsconfig.json", "\"strict\": true", "\"strict\": false");
    let before = case.database("graph.db");

    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("configuration changed:"), "stderr: {}", done.stderr);
    assert!(line.contains("tsconfig.json"), "stderr: {}", done.stderr);
    assert!(line.contains("A configuration change needs a full scan."), "stderr: {}", done.stderr);
    assert!(line.contains("This answer uses the stored graph."), "stderr: {}", done.stderr);
    assert!(line.contains("Run: repo-graph scan "), "stderr: {}", done.stderr);

    let after = case.database("graph.db");
    assert_eq!(before, after, "database must not change on config warning");
}

#[test]
fn a_changed_extends_target_with_another_name_warns() {
    let case = Case::new("s5_config_limit", "a_changed_extends_target_with_another_name_warns", "");
    case.write("base.shared.json", "{ \"compilerOptions\": { \"strict\": true } }\n");
    case.write(
        "tsconfig.json",
        "{ \"extends\": \"./base.shared.json\", \"compilerOptions\": { \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n",
    );
    case.write("src/a.ts", "export function alpha(): void {}\n");
    case.scan();

    case.replace("base.shared.json", "\"strict\": true", "\"strict\": false");
    let before = case.database("graph.db");

    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("configuration changed:"), "stderr: {}", done.stderr);
    assert!(line.contains("base.shared.json"), "stderr: {}", done.stderr);
    assert!(line.contains("A configuration change needs a full scan."), "stderr: {}", done.stderr);
    assert_eq!(before, case.database("graph.db"));
}

#[test]
fn a_changed_package_json_warns_and_does_not_refresh() {
    let case = Case::new("s5_config_limit", "a_changed_package_json_warns_and_does_not_refresh", "");
    case.write("package.json", "{ \"name\": \"demo\", \"version\": \"1.0.0\" }\n");
    case.write("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n");
    case.write("src/a.ts", "export function alpha(): void {}\n");
    case.scan();

    case.replace("package.json", "\"version\": \"1.0.0\"", "\"version\": \"2.0.0\"");
    let before = case.database("graph.db");

    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("configuration changed:"), "stderr: {}", done.stderr);
    assert!(line.contains("package.json"), "stderr: {}", done.stderr);
    assert!(line.contains("A configuration change needs a full scan."), "stderr: {}", done.stderr);
    assert_eq!(before, case.database("graph.db"));
}

#[test]
fn more_than_fifty_files_warns_and_does_not_refresh() {
    let case = project("more_than_fifty_files_warns_and_does_not_refresh");
    for index in 0..51 {
        case.write(&format!("src/new{index}.ts"), &format!("export function f{index}(): void {{}}\n"));
    }
    let before = case.database("graph.db");

    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("More than 50 files differ."), "stderr: {}", done.stderr);
    assert!(line.contains("Run: repo-graph scan "), "stderr: {}", done.stderr);
    assert!(line.contains("This answer uses the stored graph."), "stderr: {}", done.stderr);
    assert_eq!(before, case.database("graph.db"));
}

#[test]
fn fifty_files_refreshes() {
    let case = project("fifty_files_refreshes");
    for index in 0..50 {
        case.write(&format!("src/new{index}.ts"), &format!("export function f{index}(): void {{}}\n"));
    }

    let done = case.execute(&["stats", "graph.db"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = done.stderr.lines().find(|line| line.starts_with("Graph refreshed: ")).unwrap_or("");
    assert!(line.contains("50 new") || line.contains("0 changed, 50 new, 0 deleted"), "stderr: {}", done.stderr);
    assert!(!out_of_date(&done.stderr), "stderr: {}", done.stderr);
}

#[test]
fn a_rename_counts_as_two_files_toward_the_limit() {
    let case = Case::new("s5_config_limit", "a_rename_counts_as_two_files_toward_the_limit", "");
    case.write("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n");
    for index in 0..26 {
        case.write(&format!("src/f{index}.ts"), &format!("export function f{index}(): void {{}}\n"));
    }
    case.scan();

    for index in 0..26 {
        case.rename(&format!("src/f{index}.ts"), &format!("src/g{index}.ts"));
    }
    let before = case.database("graph.db");

    let done = case.execute(&["search", "graph.db", "f0"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("More than 50 files differ."), "stderr: {}", done.stderr);
    assert_eq!(before, case.database("graph.db"), "database must not change when over limit");
}

#[test]
fn a_changed_build_graph_config_warns() {
    let case = Case::new("s5_config_limit", "a_changed_build_graph_config_warns", "");
    case.write("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n");
    case.write("src/a.ts", "export function alpha(): void {}\n");
    case.write("build-graph.config.json", "{ \"include\": [\"extra.ts\"] }\n");
    case.write("extra.ts", "export function extra(): void {}\n");
    case.scan();

    case.replace("build-graph.config.json", "\"extra.ts\"", "\"other.ts\"");
    let before = case.database("graph.db");

    let done = case.execute(&["search", "graph.db", "alpha"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    assert!(!refreshed(&done.stderr), "stderr: {}", done.stderr);
    let line = warning_line(&done.stderr);
    assert!(line.contains("configuration changed:"), "stderr: {}", done.stderr);
    assert!(line.contains("build-graph.config.json"), "stderr: {}", done.stderr);
    assert!(line.contains("A configuration change needs a full scan."), "stderr: {}", done.stderr);
    assert_eq!(before, case.database("graph.db"));
}
