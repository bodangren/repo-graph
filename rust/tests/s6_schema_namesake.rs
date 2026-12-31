//! S6: defect - a namesake inside another expression or function must not take the schema node of a declaration.

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::{Value, json};

/// The namesake is a property of another schema.
const PROPERTY: &str = "import { z } from \"zod\";

export const requestShapes = z.object({ parcelSchema: z.object({ id: z.string() }) });

export const parcelSchema = z.object({ weight: z.number() });
";

/// The namesake is a local constant of a function.
const LOCAL: &str = "import { z } from \"zod\";

export function buildProbe(): unknown {
  const parcelSchema = z.object({ id: z.string() });
  return parcelSchema;
}

export const parcelSchema = z.object({ weight: z.number() });
";

const CALLER: &str = "import { parcelSchema } from \"./shapes\";

export function readParcel(value: unknown): unknown {
  return parcelSchema.parse(value);
}
";

fn project(name: &'static str, shapes: &str) -> Case {
    let case = Case::new("s6_schema_namesake", name, "");
    case.write(
        "tsconfig.json",
        "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n",
    );
    case.write("src/shapes.ts", shapes);
    case.write("src/use.ts", CALLER);
    case.scan();
    // Each shape of namesake: an update that parses the file again gives the rows of a full scan.
    case.append("src/shapes.ts", "\n// Edited.\n");
    let done = case.execute(&["update", "graph.db", "src/shapes.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
    case
}

fn rows(case: &Case, sql: &str) -> Value {
    let done = case.execute(&["query", "--json", "graph.db", sql], Run::default());
    assert_eq!(done.code, 0, "{}", done.stderr);
    serde_json::from_str(&done.stdout).expect("JSON rows")
}

/// The name has one node, the schema, on the lines of the exported declaration, and the call reaches it.
fn assert_one_schema_node(case: &Case, line: u32) {
    let nodes = "SELECT type, line_start FROM nodes WHERE name = 'parcelSchema' AND type IN ('schema', 'variable')";
    assert_eq!(rows(case, nodes), json!([{ "type": "schema", "line_start": line }]));

    let callers = case.execute(&["impact", "graph.db", "parcelSchema", "--direction", "callers"], Run::default());
    assert_eq!(callers.code, 0, "stdout:\n{}\nstderr:\n{}", callers.stdout, callers.stderr);
    assert!(callers.stdout.contains("readParcel"), "{}", callers.stdout);
}

#[test]
fn an_earlier_property_of_the_name_does_not_take_the_schema_node() {
    let case = project("property", PROPERTY);
    assert_one_schema_node(&case, 5);
}

#[test]
fn an_earlier_local_constant_of_the_name_does_not_take_the_schema_node() {
    let case = project("local", LOCAL);
    assert_one_schema_node(&case, 8);
}

#[test]
fn a_declaration_that_is_no_schema_keeps_its_calls() {
    // Two declarations: the exported value is not a schema. The property of the same name is one.
    let shapes = "import { z } from \"zod\";

export const requestShapes = z.object({ parcel: z.object({ id: z.string() }) });

export const parcel = { parse: (value: unknown) => value };
";
    let case = project("two_declarations", shapes);
    case.write("src/use.ts", &CALLER.replace("parcelSchema", "parcel"));
    case.scan();
    let calls = "SELECT n.type FROM edges e JOIN nodes n ON n.id = e.target WHERE e.type = 'calls' AND n.name = 'parcel'";
    assert_eq!(rows(&case, calls), json!([{ "type": "variable" }]));
}

/// A property schema of the name, and an exported value of the name that is no schema.
const PROPERTY_SCHEMA: &str = "const requestShapes = { parcel: z.object({ id: z.string() }) };";
const PLAIN_EXPORT: &str = "export const parcel = { parse: (value: unknown) => value };";

/// The caller of the export reaches the value, wherever the namesake is, on its own line or on the same one.
fn assert_the_value_keeps_its_callers(name: &'static str, first: &str, second: &str, between: &str) {
    let case = project(name, &format!("import {{ z }} from \"zod\";\n\n{first}{between}{second}\n"));
    case.write("src/use.ts", &CALLER.replace("parcelSchema", "parcel"));
    case.scan();
    let calls = "SELECT n.type FROM edges e JOIN nodes n ON n.id = e.target WHERE e.type = 'calls' AND n.name = 'parcel'";
    assert_eq!(rows(&case, calls), json!([{ "type": "variable" }]), "{first} {second}");
}

#[test]
fn a_namesake_before_a_value_on_the_same_line_does_not_take_its_callers() {
    assert_the_value_keeps_its_callers("same_line_before", PROPERTY_SCHEMA, PLAIN_EXPORT, " ");
}

#[test]
fn a_namesake_after_a_value_on_the_same_line_does_not_take_its_callers() {
    assert_the_value_keeps_its_callers("same_line_after", PLAIN_EXPORT, PROPERTY_SCHEMA, " ");
}

#[test]
fn a_namesake_inside_the_declaration_of_a_value_does_not_take_its_callers() {
    let case = project(
        "inside",
        "import { z } from \"zod\";\n\nexport const parcel = wrap({ parcel: z.object({ id: z.string() }) });\n",
    );
    case.write("src/use.ts", &CALLER.replace("parcelSchema", "parcel"));
    case.scan();
    let calls = "SELECT n.type FROM edges e JOIN nodes n ON n.id = e.target WHERE e.type = 'calls' AND n.name = 'parcel'";
    assert_eq!(rows(&case, calls), json!([{ "type": "variable" }]));
}

/// An update after the namesake moves onto the line of the value gives the rows of a full scan.
#[test]
fn an_update_keeps_the_callers_of_a_value_beside_a_namesake() {
    let case = project("update_same_line", &format!("import {{ z }} from \"zod\";\n\n{PROPERTY_SCHEMA}\n{PLAIN_EXPORT}\n"));
    case.write("src/shapes.ts", &format!("import {{ z }} from \"zod\";\n\n{PROPERTY_SCHEMA} {PLAIN_EXPORT}\n"));
    let done = case.execute(&["update", "graph.db", "src/shapes.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
}

const SHAPE: &str = "export const parcel = defineTable({ owner: v.id(\"team\"), weight: v.number() });";
const NAMESAKE: &str = "export function buildProbe(): unknown {
  const parcel = defineTable({ owner: v.id(\"account\"), shadowOnly: v.boolean() });
  return parcel;
}";

fn tables(first: &str, second: &str) -> String {
    format!(
        "import {{ defineTable }} from \"convex/server\";\nimport {{ v }} from \"convex/values\";\n\nexport const team = defineTable({{ label: v.string() }});\nexport const account = defineTable({{ label: v.string() }});\n\n{first}\n\n{second}\n"
    )
}

/// The node's fields, their lines, and what they refer to are those of the declaration at the top of the file.
fn assert_fields_of_the_declaration(case: &Case) {
    let line = 1 + case.read("src/shapes.ts").lines().position(|line| line == SHAPE).expect("the declaration");
    let fields = "SELECT f.name, f.line_start FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes f ON f.id = e.target WHERE e.type = 'has_field' AND s.name = 'parcel' ORDER BY f.name";
    assert_eq!(
        rows(case, fields),
        json!([{ "name": "parcel.owner", "line_start": line }, { "name": "parcel.weight", "line_start": line }]),
    );
    // The table that `v.id` names is kept as written.
    let references = "SELECT expression FROM unresolved WHERE type = 'references' AND source LIKE '%:parcel.%'";
    assert_eq!(rows(case, references), json!([{ "expression": "team" }]));
    let extra = "SELECT name FROM nodes WHERE type = 'field' AND name = 'parcel.shadowOnly'";
    assert_eq!(rows(case, extra), json!([]));
}

#[test]
fn a_later_namesake_does_not_change_the_fields_of_a_declaration() {
    let case = project("fields_later", &tables(SHAPE, NAMESAKE));
    assert_fields_of_the_declaration(&case);
}

#[test]
fn an_earlier_namesake_does_not_change_the_fields_of_a_declaration() {
    let case = project("fields_earlier", &tables(NAMESAKE, SHAPE));
    assert_fields_of_the_declaration(&case);
}

/// The declaration can be an object literal, which is found apart from the calls, and the namesake a property.
#[test]
fn a_property_namesake_does_not_change_the_fields_of_an_object_schema() {
    let shapes = "import { z } from \"zod\";

export const parcelSchema = { weight: z.number() };

export const requestShapes = z.object({ parcelSchema: z.object({ weight: z.string(), extra: z.string() }) });
";
    let case = project("fields_object", shapes);
    let fields = "SELECT name, line_start FROM nodes WHERE type = 'field' AND name LIKE 'parcelSchema.%'";
    assert_eq!(rows(&case, fields), json!([{ "name": "parcelSchema.weight", "line_start": 3 }]));
}

/// Without a declaration at the top of the file, one node holds the fields of all schemas of the name.
#[test]
fn namesakes_without_a_declaration_at_the_top_share_one_node() {
    let shapes = "import { z } from \"zod\";

export const first = z.object({ parcel: z.object({ id: z.string() }) });
export const second = z.object({ parcel: z.object({ weight: z.number() }) });
";
    let case = project("fields_shared", shapes);
    let fields = "SELECT name FROM nodes WHERE type = 'field' AND name LIKE 'parcel.%' ORDER BY name";
    assert_eq!(rows(&case, fields), json!([{ "name": "parcel.id" }, { "name": "parcel.weight" }]));
}

/// An update after a namesake arrives below the declaration gives the rows of a full scan.
#[test]
fn an_update_keeps_the_fields_of_a_declaration() {
    let case = project("fields_update", &tables(SHAPE, ""));
    case.write("src/shapes.ts", &tables(SHAPE, NAMESAKE));
    let done = case.execute(&["update", "graph.db", "src/shapes.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
    assert_fields_of_the_declaration(&case);
}
