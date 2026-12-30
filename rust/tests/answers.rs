//! Answers that the check of 2026-12-30 found wrong
//! (`measure/tracks/run_repo_graph_on_each_of_our_repositori_20261230/findings.md`).

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;

const TSCONFIG: (&str, &str) = (
    "tsconfig.json",
    "{ \"compilerOptions\": { \"strict\": true, \"module\": \"esnext\", \"moduleResolution\": \"bundler\", \"jsx\": \"preserve\" }, \"include\": [\"src\"] }\n",
);

fn project(name: &'static str, files: &[(&str, &str)]) -> Case {
    let case = Case::new("answers", name, "");
    for (path, text) in std::iter::once(&TSCONFIG).chain(files) {
        case.write(path, text);
    }
    case.scan();
    case
}

/// Run a query command with `--json`.
fn json(case: &Case, args: &[&str]) -> Value {
    let mut all = vec![args[0], "graph.db"];
    all.extend_from_slice(&args[1..]);
    all.push("--json");
    let done = case.execute(&all, Run::default());
    serde_json::from_str(&done.stdout).unwrap_or_else(|_| panic!("{all:?}: {}{}", done.stdout, done.stderr))
}

/// The result rows of a query as `type name file edge`, sorted.
fn rows(case: &Case, args: &[&str]) -> Vec<String> {
    let value = json(case, args);
    let text = |row: &Value, key: &str| row[key].as_str().unwrap_or_default().to_string();
    let mut rows: Vec<String> = value["results"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|row| format!("{} {} {} {}", row["type"].as_str().unwrap_or_default(), text(row, "name"), text(row, "file_path"), text(row, "edge_type")))
        .collect();
    rows.sort();
    rows
}

/// The edges of one type, as `source target`, with ids relative to the project.
fn edges(case: &Case, kind: &str) -> Vec<String> {
    let mut lines: Vec<String> = case
        .lines(&format!("SELECT source, target FROM edges WHERE type = '{kind}'"))
        .iter()
        .map(|line| line.replace("<ROOT>/", "").replace(" | ", " "))
        .collect();
    lines.sort();
    lines
}

/// Change files, update them, and compare the database with a full scan.
fn update_equals_full_scan(case: &Case, files: &[&str]) {
    let mut args = vec!["update", "graph.db", "--json"];
    args.extend_from_slice(files);
    let done = case.execute(&args, Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "incremental", "{report}");
    case.assert_equals_full_scan("graph.db");
}

const TOP_LEVEL: [(&str, &str); 9] = [
    ("src/greet.ts", "export function greet(name: string) { return name; }\n"),
    ("src/main.ts", "import { greet } from './greet';\n\ngreet('at module level');\n"),
    ("src/consts.ts", "import { greet } from './greet';\nexport const value = greet('a top-level constant');\n"),
    ("src/greet.test.ts", "import { greet } from './greet';\ntest('greets', () => { greet('in a callback'); });\n"),
    ("src/handler.ts", "import { greet } from './greet';\nexport const handler = wrap(async () => greet('wrapped'));\n"),
    ("src/actions.ts", "import { greet } from './greet';\nexport const actions = { hello() { return greet('object method'); } };\n"),
    ("src/preset.ts", "import { greet } from './greet';\nexport default define({ build: () => greet('default export') });\n"),
    // A declaration at the first byte of a file does not own the code after it.
    ("src/first.ts", "function other() { return 1; }\nimport { greet } from './greet';\ngreet('after a declaration');\n"),
    ("src/local.ts", "test('shadowed', () => { const greet = () => 1; greet(); });\nexport const o = { run() { return this.greet(); } };\n"),
];

#[test]
fn a_call_outside_a_named_declaration_belongs_to_the_file() {
    let case = project("a_call_outside_a_named_declaration_belongs_to_the_file", &TOP_LEVEL);
    let files = ["actions.ts", "consts.ts", "first.ts", "greet.test.ts", "handler.ts", "main.ts", "preset.ts"];
    let calls: Vec<String> = rows(&case, &["callers", "greet"]).into_iter().filter(|row| row.ends_with(" calls")).collect();
    assert_eq!(calls, files.map(|file| format!("file {file} ./src/{file} calls")));
}

#[test]
fn an_unknown_call_outside_a_named_declaration_is_a_row_of_the_file() {
    let case = project("an_unknown_call_outside_a_named_declaration_is_a_row_of_the_file", &TOP_LEVEL);
    let sql = "SELECT expression, line FROM unresolved WHERE source LIKE 'file:%/src/local.ts' ORDER BY expression";
    assert_eq!(case.lines(sql), ["greet | 1", "test | 1", "this.greet | 2"]);
}

const VIEWS: [(&str, &str); 3] = [
    ("src/badge.tsx", "export function Badge() { return <b />; }\nexport function useTheme() {}\n"),
    ("src/badge.test.tsx", "import { Badge, useTheme } from './badge';\ntest('draws', () => { useTheme(); render(<Badge />); });\n"),
    ("src/panel.tsx", "import { Badge } from './badge';\nexport class Panel { render() { return <Badge />; } }\n"),
];

#[test]
fn an_element_or_a_hook_outside_a_top_level_function_has_an_edge() {
    let case = project("an_element_or_a_hook_outside_a_top_level_function_has_an_edge", &VIEWS);
    assert_eq!(
        edges(&case, "renders"),
        [
            "file:src/badge.test.tsx function:src/badge.tsx:Badge",
            "function:src/panel.tsx:Panel.render function:src/badge.tsx:Badge",
        ]
    );
    assert_eq!(edges(&case, "uses_hook"), ["file:src/badge.test.tsx function:src/badge.tsx:useTheme"]);
}

#[test]
fn an_update_keeps_the_rows_of_top_level_code() {
    let files: Vec<(&str, &str)> = TOP_LEVEL.into_iter().chain(VIEWS).collect();
    let case = project("an_update_keeps_the_rows_of_top_level_code", &files);
    case.append("src/main.ts", "greet('again');\nmystery();\n");
    case.append("src/badge.test.tsx", "greet('here');\n");
    update_equals_full_scan(&case, &["src/main.ts", "src/badge.test.tsx"]);
    // A change of the target's file rescans the files whose top-level code uses it.
    case.replace("src/greet.ts", "function greet", "function hello");
    update_equals_full_scan(&case, &["src/greet.ts"]);
    case.replace("src/greet.ts", "function hello", "function greet");
    update_equals_full_scan(&case, &["src/greet.ts"]);
    case.replace("src/badge.tsx", "function Badge", "function Chip");
    update_equals_full_scan(&case, &["src/badge.tsx"]);
}

/// The test files that `impact` lists for a target.
fn affected_tests(case: &Case, target: &str) -> Vec<String> {
    let value = json(case, &["impact", target]);
    value["affectedTests"].as_array().into_iter().flatten().filter_map(|path| path.as_str()).map(str::to_string).collect()
}

/// `shared` is below `f`, and `use` is above it. A test of `shared` does not depend on `f`.
const TESTED: [(&str, &str); 6] = [
    ("src/shared.ts", "export function shared() {}\n"),
    ("src/f.ts", "import { shared } from './shared';\nexport function f() { shared(); }\n"),
    ("src/use.ts", "import { f } from './f';\nexport function use() { f(); }\n"),
    ("src/f.test.ts", "import { f } from './f';\nexport function helper() { f(); }\n"),
    ("src/use.test.ts", "import { use } from './use';\nexport function check() { use(); }\n"),
    ("src/shared.test.ts", "import { shared } from './shared';\nexport function other() { shared(); }\n"),
];

#[test]
fn impact_lists_the_tests_that_depend_on_a_symbol() {
    let case = project("impact_lists_the_tests_that_depend_on_a_symbol", &TESTED);
    assert_eq!(affected_tests(&case, "function:f"), ["./src/f.test.ts", "./src/use.test.ts"]);
    assert_eq!(affected_tests(&case, "src/f.ts"), ["./src/f.test.ts", "./src/use.test.ts"]);
    assert_eq!(affected_tests(&case, "function:shared"), ["./src/f.test.ts", "./src/shared.test.ts", "./src/use.test.ts"]);
}

/// The search reads all edges at once when it reaches many nodes. It gives the same tests.
#[test]
fn impact_lists_the_same_tests_for_a_large_set_of_dependents() {
    let callers: String = (0..1100).map(|index| format!("export function c{index}() {{ f(); }}\n")).collect();
    let many = format!("import {{ f }} from './f';\n{callers}");
    let files: Vec<(&str, &str)> = TESTED.into_iter().chain([("src/many.ts", many.as_str())]).collect();
    let case = project("impact_lists_the_same_tests_for_a_large_set_of_dependents", &files);
    assert_eq!(affected_tests(&case, "function:f"), ["./src/f.test.ts", "./src/use.test.ts"]);
}

/// The nodes that the relationships of `impact` name, without the project directory.
fn impact_nodes(case: &Case, target: &str) -> Vec<String> {
    let value = json(case, &["impact", target]);
    let root = format!("{}/", case.root_str());
    let mut nodes: Vec<String> = value["relationships"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|row| [&row["sourceId"], &row["targetId"]])
        .filter_map(|id| id.as_str())
        .map(|id| id.replace(&root, ""))
        .collect();
    nodes.sort();
    nodes.dedup();
    nodes
}

/// `ready` shares a file with `useUnrelated`, and its caller `start` shares one with `sibling`.
const SIBLINGS: [(&str, &str); 4] = [
    ("src/state.ts", "export function ready() { return true; }\nexport function useUnrelated() { return 1; }\n"),
    ("src/other.ts", "import { useUnrelated } from './state';\nexport function other() { return useUnrelated(); }\n"),
    ("src/start.ts", "import { ready } from './state';\nexport function start() { return ready(); }\nexport function sibling() {}\n"),
    ("src/box.ts", "import { ready } from './state';\nexport class Box {\n  static make() { return ready(); }\n  static other() {}\n}\nexport function build() { return Box.make(); }\n"),
];

#[test]
fn impact_lists_no_neighbour_that_only_shares_a_file() {
    let case = project("impact_lists_no_neighbour_that_only_shares_a_file", &SIBLINGS);
    assert_eq!(
        impact_nodes(&case, "function:ready"),
        [
            "class:src/box.ts:Box",
            "file:src/state.ts",
            "function:src/box.ts:Box.make",
            "function:src/box.ts:build",
            "function:src/start.ts:start",
            "function:src/state.ts:ready",
        ]
    );
    // The members of a target belong to it, so `impact` follows their callers.
    let nodes = impact_nodes(&case, "class:Box");
    for member in ["function:src/box.ts:Box.make", "function:src/box.ts:Box.other", "function:src/box.ts:build"] {
        assert!(nodes.iter().any(|node| node == member), "{member}: {nodes:?}");
    }
    assert!(!nodes.iter().any(|node| node.ends_with(":sibling") || node.ends_with(":useUnrelated")), "{nodes:?}");
}

/// No edge records a read of `limits` or of a schema, so the importers of the file are the only known users.
const UNRECORDED: [(&str, &str); 6] = [
    ("src/state.ts", "export const limits = 1;\nexport function reset() {}\n"),
    ("src/read.ts", "import { limits } from './state';\nexport const most = limits + 1;\n"),
    ("src/index.ts", "export * from './state';\n"),
    ("src/far.ts", "import { limits } from './index';\nexport const far = limits;\n"),
    ("src/shape.ts", "export class Shape {}\nexport interface Named { name: string }\n"),
    ("src/square.ts", "import { Shape, Named } from './shape';\nexport class Square extends Shape implements Named { name = ''; }\n"),
];

#[test]
fn impact_keeps_the_users_of_a_target_that_no_edge_records() {
    let case = project("impact_keeps_the_users_of_a_target_that_no_edge_records", &UNRECORDED);
    assert_eq!(impact_nodes(&case, "variable:limits"), [
        "file:src/far.ts",
        "file:src/index.ts",
        "file:src/read.ts",
        "file:src/state.ts",
        "variable:src/state.ts:limits",
    ]);
    // A class has uses that no edge records, such as a static member, so the file of a subclass is also a user.
    let nodes = impact_nodes(&case, "class:Shape");
    for user in ["class:src/square.ts:Square", "file:src/square.ts"] {
        assert!(nodes.iter().any(|node| node == user), "{user}: {nodes:?}");
    }
    // An interface is used only as a type. Its recorded user is enough.
    let nodes = impact_nodes(&case, "interface:Named");
    assert!(nodes.iter().any(|node| node == "class:src/square.ts:Square"), "{nodes:?}");
    assert!(!nodes.iter().any(|node| node == "file:src/square.ts"), "{nodes:?}");
    // The uses of a function are recorded, so an importer of its file is not a user.
    assert_eq!(impact_nodes(&case, "function:reset"), ["file:src/state.ts", "function:src/state.ts:reset"]);
}

const PASSED: [(&str, &str); 6] = [
    ("src/log.ts", "export function log() {}\nexport class Failure extends Error {}\nexport const settings = { level: 1 };\n"),
    ("src/server.ts", "import { log } from './log';\ndeclare const router: { use(f: unknown): void };\nrouter.use(log);\n"),
    ("src/math.ts", "export function double(n: number) { return n * 2; }\nexport function all(list: number[]) { return list.map(double); }\n"),
    (
        "src/forms.tsx",
        "import * as tools from './log';\nimport { log, Failure, settings } from './log';\ndeclare function run(value: unknown): void;\n\
         export function short() { run({ log }); }\n\
         export function member() { run(tools.log); }\n\
         export function kind(error: unknown) { return error instanceof Failure; }\n\
         export function button() { return <button onClick={log as () => void}>{settings.level}</button>; }\n\
         export async function later() { const { log: write } = await import('./log'); run(write); }\n",
    ),
    // None of these passes the function on.
    (
        "src/other.ts",
        "import { log } from './log';\n\
         export function shadowed(log: () => void) { run(log); }\n\
         export function called() { log(); }\n\
         export function typed(value: typeof log): ReturnType<typeof log> { return value(); }\n\
         declare function run(value: unknown): void;\n",
    ),
    ("src/barrel.ts", "import { log } from './log';\nexport { log };\nexport default log;\nexport { double } from './math';\n"),
];

#[test]
fn a_function_that_is_passed_as_a_value_is_a_reference() {
    let case = project("a_function_that_is_passed_as_a_value_is_a_reference", &PASSED);
    assert_eq!(
        edges(&case, "references"),
        [
            "file:src/server.ts function:src/log.ts:log",
            "function:src/forms.tsx:button function:src/log.ts:log",
            "function:src/forms.tsx:kind class:src/log.ts:Failure",
            "function:src/forms.tsx:later function:src/log.ts:log",
            "function:src/forms.tsx:member function:src/log.ts:log",
            "function:src/forms.tsx:short function:src/log.ts:log",
            "function:src/math.ts:all function:src/math.ts:double",
        ]
    );
    // A value that names no function or class of the repository gives no row.
    assert!(case.lines("SELECT expression FROM unresolved WHERE type = 'references'").is_empty());
    assert!(rows(&case, &["callers", &format!("function:{}/src/log.ts:log", case.root_str())]).contains(&"file server.ts ./src/server.ts references".to_string()));
    assert_eq!(rows(&case, &["callers", "double"]).into_iter().filter(|row| row.ends_with(" references")).collect::<Vec<_>>(), ["function all ./src/math.ts references"]);
}

#[test]
fn an_update_keeps_the_references_to_a_function() {
    let case = project("an_update_keeps_the_references_to_a_function", &PASSED);
    case.replace("src/log.ts", "function log", "function write");
    update_equals_full_scan(&case, &["src/log.ts"]);
    case.replace("src/log.ts", "function write", "function log");
    update_equals_full_scan(&case, &["src/log.ts"]);
    // A value becomes a function.
    case.replace("src/log.ts", "const settings = { level: 1 }", "function settings() {}");
    update_equals_full_scan(&case, &["src/log.ts"]);
    case.append("src/server.ts", "router.use(log);\nrouter.use(later);\nfunction later() {}\n");
    update_equals_full_scan(&case, &["src/server.ts"]);
}

#[test]
fn impact_lists_as_many_rows_as_the_limit_and_says_that_it_cut_the_list() {
    let mut users = String::from("import { hub } from './hub';\n");
    for index in 0..60 {
        users += &format!("export function user{index}() {{ hub(); }}\n");
    }
    let case = project("impact_lists_as_many_rows_as_the_limit", &[("src/hub.ts", "export function hub() {}\n"), ("src/users.ts", &users)]);
    let text = |args: &[&str]| case.execute(&[&["impact", "graph.db", "hub"], args].concat(), Run::default()).stdout;
    let cut = json(&case, &["impact", "hub"]);
    assert_eq!((cut["relationships"].as_array().map(Vec::len), cut["truncated"].as_bool()), (Some(50), Some(true)));
    assert!(text(&[]).contains("Relationships (first 50; --limit N lists more):"), "{}", text(&[]));
    let whole = json(&case, &["impact", "hub", "--limit", "200"]);
    assert_eq!(whole["truncated"].as_bool(), Some(false));
    let callers: std::collections::BTreeSet<&str> =
        whole["relationships"].as_array().into_iter().flatten().filter_map(|row| row["sourceId"].as_str()).filter(|id| id.contains(":user")).collect();
    assert_eq!(callers.len(), 60);
    let listed = text(&["--limit", "200"]);
    assert!(listed.contains("Relationships (") && !listed.contains("lists more"), "{listed}");
    assert_eq!(json(&case, &["impact", "hub", "--limit", "3"])["relationships"].as_array().map(Vec::len), Some(3));
}

const CONSTRUCTED: [(&str, &str); 2] = [
    ("src/store.ts", "export class Store {}\nexport class Other {}\n"),
    (
        "src/open.ts",
        "import { Store } from './store';\nimport * as all from './store';\n\
         export function open() { return new Store(); }\n\
         export function second() { return new all.Other(); }\n\
         export function external() { return new Map(); }\n\
         export const first = new Store();\n",
    ),
];

#[test]
fn a_new_expression_is_a_call_of_the_class() {
    let case = project("a_new_expression_is_a_call_of_the_class", &CONSTRUCTED);
    assert_eq!(rows(&case, &["callers", "Store"]).into_iter().filter(|row| row.ends_with(" calls")).collect::<Vec<_>>(), [
        "file open.ts ./src/open.ts calls",
        "function open ./src/open.ts calls",
    ]);
    assert!(rows(&case, &["callers", "Other"]).contains(&"function second ./src/open.ts calls".to_string()));
    // A class of the language or of a package gives no row.
    assert!(case.lines("SELECT expression FROM unresolved WHERE expression = 'Map'").is_empty());
    case.replace("src/store.ts", "class Store", "class Shop");
    update_equals_full_scan(&case, &["src/store.ts"]);
    case.replace("src/store.ts", "class Shop", "class Store");
    update_equals_full_scan(&case, &["src/store.ts"]);
}

#[test]
fn a_new_expression_of_a_package_class_is_a_call_of_it() {
    let case = project(
        "a_new_expression_of_a_package_class_is_a_call_of_it",
        &[("src/vector.ts", "import { Vector3 } from 'three';\nimport * as three from 'three';\nexport function one() { return new Vector3(); }\nexport function two() { return new three.Euler(); }\n")],
    );
    assert_eq!(edges(&case, "calls"), ["function:src/vector.ts:one external:three:Vector3", "function:src/vector.ts:two external:three:Euler"]);
}

const NAMESPACES: [(&str, &str); 6] = [
    ("src/parse.ts", "export function parse() {}\n"),
    ("src/index.ts", "export * as tools from './parse';\n"),
    ("src/run.ts", "import { tools } from './index';\nexport function run() { tools.parse(); }\n"),
    ("src/lib.ts", "import * as parsing from './parse';\nexport { parsing };\n"),
    ("src/use.ts", "import { parsing } from './lib';\nexport function use() { parsing.parse(); }\n"),
    ("src/far.ts", "export * from './index';\n"),
];

#[test]
fn a_call_through_a_namespace_re_export_reaches_the_function() {
    let case = project("a_call_through_a_namespace_re_export_reaches_the_function", &NAMESPACES);
    case.write("src/away.ts", "import { tools } from './far';\nexport function away() { tools.parse(); }\n");
    case.scan();
    let callers = || rows(&case, &["callers", "parse"]).into_iter().filter(|row| row.ends_with(" calls")).collect::<Vec<_>>();
    assert_eq!(callers(), ["function away ./src/away.ts calls", "function run ./src/run.ts calls", "function use ./src/use.ts calls"]);
    case.replace("src/parse.ts", "function parse", "function read");
    update_equals_full_scan(&case, &["src/parse.ts"]);
    case.replace("src/parse.ts", "function read", "function parse");
    update_equals_full_scan(&case, &["src/parse.ts"]);
    case.replace("src/index.ts", "export * as tools", "export * as other");
    update_equals_full_scan(&case, &["src/index.ts"]);
}

#[test]
fn callers_lists_the_components_that_render_a_component() {
    let case = project(
        "callers_lists_the_components_that_render_a_component",
        &[
            ("src/badge.tsx", "export function Badge() { return <span />; }\n"),
            ("src/card.tsx", "import { Badge } from './badge';\nexport function Card() { return <Badge />; }\n"),
            ("src/page.tsx", "import { Card } from './card';\nexport function Page() { return <Card />; }\n"),
        ],
    );
    let renders = |args: &[&str]| rows(&case, args).into_iter().filter(|row| row.ends_with(" renders")).collect::<Vec<_>>();
    assert_eq!(renders(&["callers", "Badge"]), ["function Card ./src/card.tsx renders"]);
    assert_eq!(renders(&["callers", "Badge", "--depth", "2"]), ["function Card ./src/card.tsx renders", "function Page ./src/page.tsx renders"]);
}

#[test]
fn deps_lists_the_packages_that_a_file_imports() {
    // The declarations of `typed` put its import into `node_modules`.
    let case = project(
        "deps_lists_the_packages_that_a_file_imports",
        &[
            ("node_modules/@types/typed/index.d.ts", "export declare function check(): void;\n"),
            ("src/read.ts", "import { readFileSync } from 'node:fs';\nimport pkg from 'some-package/sub';\nimport { check } from 'typed';\nexport function read(path: string) { check(); return pkg(readFileSync(path)); }\n"),
        ],
    );
    for args in [&["deps", "read.ts", "--downstream"][..], &["deps", "read.ts", "--downstream", "--depth", "2"]] {
        let found = rows(&case, args);
        for package in ["node:fs", "some-package/sub", "typed"] {
            assert!(found.contains(&format!("external {package}  imports")), "{args:?}: {found:?}");
        }
    }
}

#[test]
fn each_form_of_import_call_is_a_file_dependency() {
    let case = project(
        "each_form_of_import_call_is_a_file_dependency",
        &[
            ("src/db.ts", "export const db = 1;\n"),
            ("src/all.ts", "export async function b() { const [x] = await Promise.all([import('./db')]); return x.db; }\n"),
            ("src/member.ts", "export async function c() { return (await import('./db')).db; }\n"),
            ("src/assign.ts", "export async function d() { let x: unknown; x = await import('./db'); return x; }\n"),
            ("src/lazy.ts", "export const load = () => import('./db');\n"),
            ("src/then.ts", "export function e() { return import(`./db`).then((m) => m.db); }\n"),
        ],
    );
    let files = ["all", "assign", "lazy", "member", "then"];
    assert_eq!(edges(&case, "depends_on"), files.map(|file| format!("file:src/{file}.ts file:src/db.ts")));
    case.write("src/db.ts", "export const other = 1;\n");
    update_equals_full_scan(&case, &["src/db.ts"]);
}

#[test]
fn impact_takes_a_file_with_its_prefix() {
    let case = project(
        "impact_takes_a_file_with_its_prefix",
        &[("src/hub.ts", "export function hub() {}\n"), ("src/user.ts", "import { hub } from './hub';\nexport function user() { hub(); }\n")],
    );
    let plain = impact_nodes(&case, "src/hub.ts");
    assert!(plain.iter().any(|node| node == "function:src/user.ts:user"), "{plain:?}");
    assert_eq!(impact_nodes(&case, "file:src/hub.ts"), plain);
    assert_eq!(impact_nodes(&case, &format!("file:{}/src/hub.ts", case.root_str())), plain);
}

#[test]
fn a_plain_exported_object_is_no_schema() {
    let case = project(
        "a_plain_exported_object_is_no_schema",
        &[(
            "src/notes.ts",
            "declare const z: { string(): unknown };\n\
             export const notes: Record<string, string> = { a: 'first', b: 'second' };\n\
             export const noteFields = { title: z.string() };\n\
             export const noteSchema = { type: 'object' };\n",
        )],
    );
    let found = case.lines("SELECT type, name FROM nodes WHERE type IN ('schema', 'variable', 'field') ORDER BY type, name");
    assert_eq!(
        found,
        ["field | noteFields.title", "field | noteSchema.type", "schema | noteFields", "schema | noteSchema", "variable | notes"]
    );
}

#[test]
fn scan_says_how_many_typescript_files_no_configuration_includes() {
    let case = Case::new("answers", "scan_counts_unlisted_files", "");
    case.write(TSCONFIG.0, TSCONFIG.1);
    case.write("src/a.ts", "export const a = 1;\n");
    let scan = || case.execute(&["scan", ".", "graph.db"], Run::default()).stderr;
    assert!(!scan().contains("no tsconfig.json"), "{}", scan());
    for path in ["scripts/tool.ts", "scripts/more.tsx", "server.mts"] {
        case.write(path, "export const b = 1;\n");
    }
    // Declarations, installed packages, build output, and another checkout are not counted.
    for path in ["types.d.ts", "node_modules/x/index.ts", "dist/out.ts", "copy/other.ts", "script.js"] {
        case.write(path, "export const c = 1;\n");
    }
    case.write("copy/.git", "gitdir: elsewhere\n");
    assert!(scan().contains("3 TypeScript files are in no tsconfig.json and are not in the graph."), "{}", scan());
}
