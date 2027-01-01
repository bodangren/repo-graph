//! S3: an update keeps external nodes and unresolved rows equal to a full scan (NFR-2).

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;

const FILES: [(&str, &str); 9] = [
    ("tsconfig.json", "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\", \"jsx\": \"preserve\" }, \"include\": [\"src\"] }\n"),
    (
        "src/store.ts",
        "import { eq } from \"drizzle-orm\";\nimport { nanoid } from \"nanoid\";\n\nexport function load(): void {\n  eq(1, 2);\n  nanoid();\n  mystery();\n}\n",
    ),
    ("src/other.ts", "import { eq } from \"drizzle-orm\";\n\nexport function other(): void {\n  eq(3, 4);\n}\n"),
    ("src/vendor.ts", "export { z } from \"zod\";\n"),
    ("src/form.ts", "import { z } from \"./vendor\";\n\nexport function form(): void {\n  z.string();\n}\n"),
    ("src/helpers.ts", "export function helper(): void {}\n"),
    ("src/use-helper.ts", "import { helper } from \"./helpers\";\n\nexport function useHelper(): void {\n  helper();\n}\n"),
    ("src/view.tsx", "import { Badge } from \"./badge\";\n\nexport function View() {\n  return <Badge />;\n}\n"),
    ("src/badge.tsx", "export function Badge() {\n  return <b />;\n}\n"),
];

fn project(name: &'static str) -> Case {
    let case = Case::new("s3_update", name, "");
    for (path, text) in FILES {
        case.write(path, text);
    }
    case.scan();
    case
}

fn update_equals_full_scan(case: &Case, files: &[&str]) {
    let mut args = vec!["update", "graph.db", "--json"];
    args.extend_from_slice(files);
    let done = case.execute(&args, Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "incremental", "{report}");
    case.assert_equals_full_scan("graph.db");
}

fn external_ids(case: &Case) -> Vec<String> {
    case.lines("SELECT id FROM nodes WHERE type = 'external' ORDER BY id")
}

/// All unresolved rows as `source | type | expression | line`.
fn rows(case: &Case) -> Vec<String> {
    let mut rows =
        case.lines("SELECT s.name, u.type, u.expression, u.line FROM unresolved u JOIN nodes s ON s.id = u.source");
    rows.sort();
    rows
}

const START: [&str; 3] = ["external:drizzle-orm:eq", "external:nanoid:nanoid", "external:zod:z.string"];

#[test]
fn a_new_unknown_call_adds_a_row_and_a_removed_one_leaves() {
    let case = project("a_new_unknown_call_adds_a_row_and_a_removed_one_leaves");
    assert_eq!(rows(&case), ["load | calls | mystery | 7"]);
    case.replace("src/store.ts", "  mystery();\n", "  puzzle();\n");
    update_equals_full_scan(&case, &["src/store.ts"]);
    assert_eq!(rows(&case), ["load | calls | puzzle | 7"]);
}

#[test]
fn a_moved_unknown_call_gets_its_new_line() {
    let case = project("a_moved_unknown_call_gets_its_new_line");
    assert_eq!(rows(&case), ["load | calls | mystery | 7"]);
    case.replace("src/store.ts", "export function load", "// A note.\n// Another note.\nexport function load");
    update_equals_full_scan(&case, &["src/store.ts"]);
    assert_eq!(rows(&case), ["load | calls | mystery | 9"]);
}

#[test]
fn an_external_node_that_loses_its_last_edge_is_deleted() {
    let case = project("an_external_node_that_loses_its_last_edge_is_deleted");
    assert_eq!(external_ids(&case), START);
    // `other.ts` still calls `eq`, so only `nanoid` loses its last edge.
    case.replace("src/store.ts", "  eq(1, 2);\n  nanoid();\n", "");
    case.replace("src/store.ts", "import { eq } from \"drizzle-orm\";\nimport { nanoid } from \"nanoid\";\n\n", "");
    update_equals_full_scan(&case, &["src/store.ts"]);
    assert_eq!(external_ids(&case), ["external:drizzle-orm:eq", "external:zod:z.string"]);
}

#[test]
fn a_new_external_call_adds_its_node() {
    let case = project("a_new_external_call_adds_its_node");
    assert_eq!(external_ids(&case), START);
    case.replace("src/other.ts", "import { eq }", "import { eq, and }");
    case.replace("src/other.ts", "  eq(3, 4);\n", "  and(eq(3, 4));\n");
    update_equals_full_scan(&case, &["src/other.ts"]);
    assert_eq!(external_ids(&case), ["external:drizzle-orm:and", "external:drizzle-orm:eq", "external:nanoid:nanoid", "external:zod:z.string"]);
}

#[test]
fn a_deleted_file_takes_its_rows_and_unused_external_nodes() {
    let case = project("a_deleted_file_takes_its_rows_and_unused_external_nodes");
    assert_eq!(external_ids(&case), START);
    case.remove("src/store.ts");
    update_equals_full_scan(&case, &["src/store.ts"]);
    assert_eq!(rows(&case), Vec::<String>::new());
    assert_eq!(external_ids(&case), ["external:drizzle-orm:eq", "external:zod:z.string"]);
}

#[test]
fn a_renamed_file_moves_its_rows() {
    let case = project("a_renamed_file_moves_its_rows");
    case.rename("src/store.ts", "src/shelf.ts");
    update_equals_full_scan(&case, &["src/store.ts", "src/shelf.ts"]);
    assert_eq!(
        case.lines("SELECT source, expression FROM unresolved"),
        ["function:<ROOT>/src/shelf.ts:load | mystery"]
    );
    assert_eq!(external_ids(&case), START);
}

#[test]
fn a_call_changes_between_a_target_and_a_row() {
    let case = project("a_call_changes_between_a_target_and_a_row");
    case.replace("src/helpers.ts", "function helper", "function other");
    update_equals_full_scan(&case, &["src/helpers.ts"]);
    assert_eq!(rows(&case), ["load | calls | mystery | 7", "useHelper | calls | helper | 4"]);
    case.replace("src/helpers.ts", "function other", "function helper");
    update_equals_full_scan(&case, &["src/helpers.ts"]);
    assert_eq!(rows(&case), ["load | calls | mystery | 7"]);
}

#[test]
fn a_reexport_of_another_module_moves_the_external_node() {
    let case = project("a_reexport_of_another_module_moves_the_external_node");
    assert_eq!(external_ids(&case), START);
    case.replace("src/vendor.ts", "\"zod\"", "\"zod/v4\"");
    update_equals_full_scan(&case, &["src/vendor.ts"]);
    assert_eq!(external_ids(&case), ["external:drizzle-orm:eq", "external:nanoid:nanoid", "external:zod/v4:z.string"]);
}

#[test]
fn a_removed_component_turns_a_render_into_a_row() {
    let case = project("a_removed_component_turns_a_render_into_a_row");
    case.replace("src/badge.tsx", "export function Badge", "export function Label");
    update_equals_full_scan(&case, &["src/badge.tsx"]);
    assert_eq!(rows(&case), ["View | renders | Badge | NULL", "load | calls | mystery | 7"]);
}

#[test]
fn heritage_rows_follow_the_file() {
    let case = project("heritage_rows_follow_the_file");
    case.write("src/panel.ts", "export class Panel extends Frame {}\n");
    update_equals_full_scan(&case, &["src/panel.ts"]);
    assert_eq!(rows(&case), ["Panel | extends | Frame | NULL", "load | calls | mystery | 7"]);
    case.write("src/panel.ts", "export class Panel implements Window {}\n");
    update_equals_full_scan(&case, &["src/panel.ts"]);
    assert_eq!(rows(&case), ["Panel | implements | Window | NULL", "load | calls | mystery | 7"]);
}

/// A project of two configurations, so that an update reads only the files that it needs.
const LAZY: [(&str, &str); 14] = [
    ("a/tsconfig.json", "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\", \"jsx\": \"preserve\" }, \"include\": [\"src\"] }\n"),
    ("b/tsconfig.json", "{ \"include\": [\"src\"] }\n"),
    ("b/src/b.ts", "export const b = 1;\n"),
    ("a/src/view.tsx", "export function View() {\n  return <b />;\n}\n"),
    ("a/src/card.tsx", "export function Card() {\n  return <b />;\n}\n"),
    ("a/src/hook.ts", "export function useThing(): void {}\n"),
    ("a/src/read.ts", "export const api = { list: 1 };\n"),
    ("a/src/write.ts", "export const api = { add: 1 };\n"),
    ("a/src/run.ts", "export function run(): void {}\nexport class Box {}\nexport function pass(): void {}\n"),
    ("a/src/base.ts", "export class Base {}\n"),
    ("a/src/shape.ts", "export function shape(): void {}\n"),
    ("a/src/sql.ts", "export function sql(text: TemplateStringsArray): void {}\nexport function eq(a: unknown, b: unknown): void {}\n"),
    ("a/src/flow.tsx", "export function Flow() {\n  return <b />;\n}\n"),
    (
        "a/src/view.test.tsx",
        "export async function test(take: (value: unknown) => void, useQuery: (value: unknown) => void, useMutation: (value: unknown) => void) {
  const { View } = await import(\"./view\");
  const Cards = await import(\"./card\");
  const { Flow } = await import(\"./flow\");
  const { useThing } = await import(\"./hook\");
  const reads = await import(\"./read\");
  const { api } = await import(\"./write\");
  const { run, Box, pass } = await import(\"./run\");
  const { Base } = await import(\"./base\");
  const { shape } = await import(\"./shape\");
  const { sql, eq } = await import(\"./sql\");
  useThing();
  useQuery(reads.api.list);
  useMutation(api.add);
  run();
  new Box();
  take(pass);
  class Child extends Base {}
  let typed: typeof shape;
  eq(take, \"value\");
  sql`select 1`;
  return [<View />, <Cards.Card />, <Flow />, <Child />];
}
",
    ),
];

#[test]
fn an_update_keeps_every_edge_to_a_module_of_a_dynamic_import() {
    let case = Case::new("s3_update", "an_update_keeps_every_edge_to_a_module_of_a_dynamic_import", "");
    for (path, text) in LAZY {
        case.write(path, text);
    }
    case.scan();
    let renders = || {
        let mut rows = case.lines("SELECT target FROM edges WHERE type = 'renders' AND source LIKE '%view.test.tsx%'");
        rows.sort();
        rows
    };
    let targets = ["function:<ROOT>/a/src/card.tsx:Card", "function:<ROOT>/a/src/flow.tsx:Flow", "function:<ROOT>/a/src/view.tsx:View"];
    assert_eq!(renders(), targets);
    case.append("a/src/flow.tsx", "export const added = 1;\n");
    update_equals_full_scan(&case, &["a/src/flow.tsx"]);
    assert_eq!(renders(), targets);
}

#[test]
fn an_update_keeps_the_rows_of_unchanged_nodes() {
    let case = project("an_update_keeps_the_rows_of_unchanged_nodes");
    case.write("src/model.ts", "export function kept() {}\nexport function gone() {}\n");
    case.write("src/user.ts", "import { gone, kept } from \"./model\";\n\nexport function user() {\n  kept();\n  gone();\n}\n");
    update_equals_full_scan(&case, &["src/model.ts", "src/user.ts"]);
    case.sql("graph.db", "CREATE TABLE removed (id TEXT); CREATE TRIGGER removal AFTER DELETE ON nodes BEGIN INSERT INTO removed VALUES (old.id); END");
    case.replace("src/model.ts", "export function gone() {}\n", "");
    let done = case.execute(&["update", "graph.db", "--json", "src/model.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    // The importer is rewritten, but only the removed function and the shorter file have new node rows.
    assert_eq!(report["affectedFiles"].as_array().expect("files").len(), 2, "{report}");
    assert_eq!(case.lines("SELECT id FROM removed ORDER BY id"), ["file:<ROOT>/src/model.ts", "function:<ROOT>/src/model.ts:gone"]);
    // The table holds no text of its own, so only a match and its own check see the index.
    let found = |term: &str| case.lines(&format!("SELECT rowid IN (SELECT rowid FROM nodes) FROM nodes_fts WHERE nodes_fts MATCH 'name:{term}'"));
    assert_eq!(found("kept"), ["1"]);
    assert_eq!(found("user"), ["1", "1"]);
    assert_eq!(found("gone"), Vec::<String>::new());
    case.sql("graph.db", "INSERT INTO nodes_fts(nodes_fts, rank) VALUES ('integrity-check', 1)");
    case.sql("graph.db", "DROP TRIGGER removal; DROP TABLE removed");
    case.assert_equals_full_scan("graph.db");
}
