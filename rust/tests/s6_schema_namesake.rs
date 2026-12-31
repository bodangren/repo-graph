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
