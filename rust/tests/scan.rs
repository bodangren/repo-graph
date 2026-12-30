//! `init` and `scan`.

#[macro_use]
mod common;

use common::{Case, Run};

/// Record the command, the schema and all rows of `graph.db`, and the full-text index.
fn scan_case(name: &'static str, fixture: &str, options: &[&str], terms: &[&str]) {
    let mut case = Case::new("scan", name, fixture);
    record(&mut case, options, terms);
    case.check();
}

fn record(case: &mut Case, options: &[&str], terms: &[&str]) {
    let mut args = vec!["scan", ".", "graph.db"];
    args.extend_from_slice(options);
    let done = case.run(&args);
    assert_eq!(done.code, 0, "{}", done.stderr);
    case.dump("graph.db");
    case.search_index("graph.db", terms);
}

#[test]
fn init() {
    let mut case = Case::new("scan", "init", "");
    case.run(&["init", "graph.db"]);
    case.dump("graph.db");
    case.run(&["init", "graph.db"]);
    case.check();
}

/// `init` and `scan` do not write a database over a `.env*` file, and refuse a link to one.
#[test]
fn env_file_database() {
    let mut case = Case::new("scan", "env_file_database", "small");
    // An empty file opens as an empty database. `init` trims the name.
    case.write(".env", "");
    case.link("linked.db", ".env");
    for name in [".env", " .env ", "linked.db"] {
        case.run(&["init", name]);
        assert_eq!(case.read(".env"), "");
    }
    case.write(".env", "API_KEY=canary-value\n");
    for name in [".env", "linked.db"] {
        case.run(&["scan", ".", name]);
        assert_eq!(case.read(".env"), "API_KEY=canary-value\n");
    }
    case.check();
}

#[test]
fn scan_small() {
    scan_case("scan_small", "small", &[], &["profile", "render"]);
}

#[test]
fn scan_config() {
    scan_case("scan_config", "small", &["--config", "edges.config.json"], &["team"]);
}

#[test]
fn scan_include() {
    scan_case("scan_include", "small", &["--include", "supabase/**/*.json", "--include=edges.*.json"], &["teams"]);
}

#[test]
fn scan_workspace() {
    scan_case("scan_workspace", "workspace", &[], &["format"]);
}

#[test]
fn scan_monorepo() {
    scan_case("scan_monorepo", "monorepo", &[], &["api"]);
}

#[test]
fn scan_broken() {
    scan_case("scan_broken", "broken", &[], &["count"]);
}

#[test]
fn scan_contracts() {
    scan_case("scan_contracts", "contracts", &[], &["users"]);
}

#[test]
fn scan_empty() {
    scan_case("scan_empty", "empty", &[], &["app"]);
}

#[test]
fn scan_empty_directory() {
    scan_case("scan_empty_directory", "", &[], &["app"]);
}

/// A root project reads the files that its imports name outside of `include`.
#[test]
fn scan_import_closure() {
    let mut case = Case::new("scan", "scan_import_closure", "empty");
    case.write("tsconfig.json", "{ \"include\": [\"src/**/*\"] }\n");
    case.write("shared/outside.ts", "export function outside(): void {}\n");
    case.write("src/app.ts", "import { outside } from \"../shared/outside\";\nexport function app(): void { outside(); }\n");
    record(&mut case, &[], &["outside"]);
    case.check();
}

/// One configuration below the root gives one project without batches.
#[test]
fn scan_one_package_config() {
    let mut case = Case::new("scan", "scan_one_package_config", "");
    case.write("web/tsconfig.json", "{ \"include\": [\"src/**/*\"] }\n");
    case.write("web/src/a.ts", "export function alpha(): void {}\n");
    record(&mut case, &[], &["alpha"]);
    case.check();
}

#[test]
fn scan_without_config() {
    let mut case = Case::new("scan", "scan_without_config", "");
    case.write("lib/a.ts", "export function alpha(): void {}\n");
    case.write("lib/b.tsx", "import { alpha } from \"./a\";\nexport const Beta = () => { alpha(); return <div />; };\n");
    case.write("node_modules/dep/index.ts", "export function hidden(): void {}\n");
    record(&mut case, &[], &["alpha"]);
    case.check();
}

#[test]
fn scan_batches() {
    let mut case = Case::new("scan", "scan_batches", "");
    case.write("tsconfig.json", "{ \"include\": [\"src/**/*\"] }\n");
    case.write("src/f00.ts", "export function f00(): void {}\n");
    for index in 1..40 {
        let previous = index - 1;
        let source = format!("import {{ f{previous:02} }} from \"./f{previous:02}\";\nexport function f{index:02}(): void {{ f{previous:02}(); }}\n");
        case.write(&format!("src/f{index:02}.ts"), &source);
    }
    case.run(&["scan", ".", "graph.db"]);
    case.run(&["query", "graph.db", "SELECT type, COUNT(*) AS rows FROM nodes GROUP BY type ORDER BY type"]);
    case.run(&["query", "graph.db", "SELECT type, COUNT(*) AS rows FROM edges GROUP BY type ORDER BY type"]);
    case.run(&["query", "graph.db", "SELECT depth, COUNT(*) AS rows FROM reach GROUP BY depth ORDER BY depth"]);
    case.check();
}

/// A second scan replaces the database. A repository gives the commit id.
#[test]
fn scan_again_in_git() {
    let mut case = Case::new("scan", "scan_again_in_git", "monorepo");
    case.git_fixture();
    case.scan();
    case.remove("convex/src/api.ts");
    record(&mut case, &[], &["api"]);
    case.check();
}

#[test]
fn scan_bad_tsconfig() {
    let mut case = Case::new("scan", "scan_bad_tsconfig", "badconfig");
    case.run(&["scan", "tsconfig", "graph.db"]);
    case.record_created("graph.db");
    case.check();
}

#[test]
fn scan_bad_package_json() {
    let mut case = Case::new("scan", "scan_bad_package_json", "badconfig");
    case.write("package/src/b.ts", "import { ping } from \"./a\";\nimport { other } from \"other-package\";\nexport const twice = () => ping() + other();\n");
    case.run(&["scan", "package", "graph.db"]);
    case.run(&["query", "graph.db", "SELECT type, name FROM nodes ORDER BY type, name"]);
    case.check();
}

#[test]
fn scan_bad_config() {
    let mut case = Case::new("scan", "scan_bad_config", "badconfig");
    case.run(&["scan", "config", "graph.db"]);
    case.record_created("graph.db");
    case.write("config/build-graph.config.json", "3\n");
    case.run(&["scan", "config", "graph.db"]);
    case.record_created("graph.db");
    case.check();
}

#[test]
fn scan_bad_import() {
    let mut case = Case::new("scan", "scan_bad_import", "broken");
    case.write("src/specifier.ts", "import value from 123;\n");
    case.run(&["scan", ".", "graph.db"]);
    case.record_created("graph.db");
    case.check();
}

#[test]
fn scan_memory_limit() {
    let mut case = Case::new("scan", "scan_memory_limit", "small");
    let limit = Run { env: &[("REPO_GRAPH_MAX_RSS_MB", "1")], ..Run::default() };
    case.run_with(&["scan", ".", "graph.db"], limit);
    case.record_created("graph.db");
    case.check();
}

#[test]
fn scan_invalid_memory_limit() {
    let mut case = Case::new("scan", "scan_invalid_memory_limit", "small");
    let limit = Run { env: &[("REPO_GRAPH_MAX_RSS_MB", "much")], ..Run::default() };
    case.run_with(&["scan", ".", "graph.db"], limit);
    case.record_created("graph.db");
    case.check();
}

cases! { "scan", "";
    init_usage => ["init"];
    scan_usage => ["scan"] ["scan", "."] ["scan", ".", "graph.db", "--include"] ["scan", ".", "graph.db", "--config"];
    scan_missing_project => ["scan", "nowhere", "graph.db"];
}

/// An option of `scan` without a usable value, and a `--name=value` form that a command does not take. Nothing is written.
#[test]
fn scan_option_values() {
    let mut case = Case::new("scan", "scan_option_values", "small");
    for options in [
        &["--config"][..],
        &["--config", ""],
        &["--config="],
        &["--include", "--docs"],
        &["--include="],
        &["--depth=1"],
    ] {
        case.run(&[&["scan", ".", "new.db"], options].concat());
        case.record_created("new.db");
    }
    case.run(&["init", "--path=new.db"]);
    case.record_created("--path=new.db");
    case.check();
}
