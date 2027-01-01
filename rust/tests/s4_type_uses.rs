//! S4: uses of types.
//!
//! Each case works on a copy of the `workspace` fixture, with `rootDir` and `outDir` in the package `@acme/core`, so
//! that its built declarations map to their source.

#[macro_use]
mod common;

use common::{Case, Run};

fn workspace(name: &'static str, files: &[(&str, &str)]) -> Case {
    let case = Case::new("s4_type_uses", name, "workspace");
    case.replace("packages/core/tsconfig.json", "\"skipLibCheck\": true", "\"skipLibCheck\": true, \"rootDir\": \"src\", \"outDir\": \"dist\"");
    for (path, text) in files {
        case.write(&format!("packages/{path}"), text);
    }
    case.scan();
    case
}

/// Ids without the directory of the packages.
fn short(line: &str) -> String {
    line.replace("<ROOT>/packages/", "")
}

fn condition(file: &str) -> String {
    format!("(source LIKE '%/{file}' OR source LIKE '%/{file}:%')")
}

/// The edges of one type out of one file, as `source -> target` and the metadata, if there is any.
fn edges(case: &Case, kind: &str, file: &str) -> Vec<String> {
    let sql = format!("SELECT source, target, metadata FROM edges WHERE type = '{kind}' AND {}", condition(file));
    let mut lines: Vec<String> = case
        .lines(&sql)
        .iter()
        .map(|line| {
            let mut parts = line.splitn(3, " | ").map(short);
            let (source, target, metadata) = (parts.next().unwrap(), parts.next().unwrap(), parts.next().unwrap());
            let metadata = if metadata == "NULL" { String::new() } else { format!(" {metadata}") };
            format!("{source} -> {target}{metadata}")
        })
        .collect();
    lines.sort();
    lines
}

/// The unresolved rows of the three type edges of one file, as `source | type | expression | line | metadata`.
fn rows(case: &Case, file: &str) -> Vec<String> {
    let sql = format!(
        "SELECT source, type, expression, line, metadata FROM unresolved WHERE type IN ('uses_type', 'extends', 'implements') AND {}",
        condition(file)
    );
    let mut lines: Vec<String> = case.lines(&sql).iter().map(|line| short(line)).collect();
    lines.sort();
    lines
}

fn sorted(lines: &[impl ToString]) -> Vec<String> {
    let mut lines: Vec<String> = lines.iter().map(ToString::to_string).collect();
    lines.sort();
    lines
}

/// A source id: `kind:app/src/<file>:<name>`, or the file id for an empty name.
fn id(kind: &str, file: &str, name: &str) -> String {
    if name.is_empty() { format!("{kind}:app/src/{file}") } else { format!("{kind}:app/src/{file}:{name}") }
}

const MARK: (&str, &str) = ("app/src/mark.ts", "export interface Mark { id: string }\n");

const MARK_TARGET: &str = "interface:app/src/mark.ts:Mark";

/// One declaration for each position of a type reference, and no other use of a type in it.
const POSITIONS: &str = r#"import type { Mark } from "./mark";

export function parameter(a: Mark) {}
export function result(): Mark { throw 0; }
export function variable() { let v: Mark; }
export interface Property { value: Mark }
export interface Method { call(a: Mark): void }
export interface CallSignature { (a: number): Mark }
export interface ConstructSignature { new (a: Mark): object }
export interface IndexSignature { [key: string]: Mark }
export type FunctionType = (a: Mark) => void;
export type Literal = { value: Mark };
export type Alias = Mark;
export type Union = Mark | string;
export type Intersection = Mark & { extra: number };
export type Tuple = [string, Mark];
export type ArrayOf = Mark[];
export type Mapped = { [Key in "a"]: Mark };
export type ConditionalCheck<V> = V extends Mark ? 1 : 2;
export type ConditionalBranch<V> = V extends string ? Mark : never;
export type Indexed = Mark["id"];
export type Keys = keyof Mark;
export type Template = `x-${Mark["id"]}`;
export function predicate(value: unknown): value is Mark { return true; }
export function asserted(value: unknown) { return value as Mark; }
export function satisfied(value: any) { return value satisfies Mark; }
export function angle(value: unknown) { return <Mark>value; }
export type TypeArgument = Array<Mark>;
export function callArgument() { identity<Mark>(); }
export function newArgument() { return new Map<string, Mark>(); }
export function constraint<V extends Mark>(a: V) {}
export function fallback<V = Mark>() {}
export interface InterfaceParameter<V extends Mark = any> { value: V }
export type AliasParameter<V = Mark> = V[];
export class ClassParameter<V extends Mark = any> {}
export class Field { value?: Mark; }
"#;

#[test]
fn each_type_position_gives_an_edge() {
    let case = workspace("each_type_position_gives_an_edge", &[MARK, ("app/src/positions.ts", POSITIONS)]);
    let file = "positions.ts";
    let kinds: [(&str, &[&str]); 4] = [
        (
            "function",
            &["parameter", "result", "variable", "predicate", "asserted", "satisfied", "angle", "callArgument", "newArgument", "constraint", "fallback"],
        ),
        ("interface", &["Property", "Method", "CallSignature", "ConstructSignature", "IndexSignature", "InterfaceParameter"]),
        (
            "type_alias",
            &[
                "FunctionType", "Literal", "Alias", "Union", "Intersection", "Tuple", "ArrayOf", "Mapped", "ConditionalCheck", "ConditionalBranch",
                "Indexed", "Keys", "Template", "TypeArgument", "AliasParameter",
            ],
        ),
        ("class", &["ClassParameter", "Field"]),
    ];
    let expected: Vec<String> =
        kinds.iter().flat_map(|(kind, names)| names.iter().map(move |name| format!("{} -> {MARK_TARGET}", id(kind, file, name)))).collect();
    assert_eq!(edges(&case, "uses_type", file), sorted(&expected));
    assert_eq!(rows(&case, file), Vec::<String>::new());
}

#[test]
fn a_type_argument_of_a_jsx_element_is_a_use() {
    let view = "import type { Mark } from \"./mark\";\nimport { List } from \"./list\";\n\nexport function View() { return <List<Mark> />; }\n";
    let case = workspace(
        "a_type_argument_of_a_jsx_element_is_a_use",
        &[MARK, ("app/src/list.tsx", "export function List<V>() { return <ul />; }\n"), ("app/src/view.tsx", view)],
    );
    assert_eq!(edges(&case, "uses_type", "view.tsx"), [format!("function:app/src/view.tsx:View -> {MARK_TARGET}")]);
}

/// The source is the innermost node that holds the position: a function, method, or constructor; a class; an interface
/// or alias; a top-level exported variable or schema; or else the file.
const SOURCES: &str = r#"import type { Mark } from "./mark";
import type { Loose } from "./loose";

export class Service {
  held?: Mark;
  constructor(seed: Mark) {}
  read(): Mark { throw 0; }
}
export const arrow: (a: Mark) => void = () => {};
export const value: Mark = make();
export const noteFields: Mark = { title: z.string() };
export function outer() {
  type Row = Mark;
  function inner(a: Mark) {}
}
const hidden: Loose = make();
"#;

#[test]
fn the_source_is_the_innermost_node_that_holds_the_position() {
    let loose = ("app/src/loose.ts", "export type Loose = string;\n");
    let case = workspace("the_source_is_the_innermost_node_that_holds_the_position", &[MARK, loose, ("app/src/sources.ts", SOURCES)]);
    let file = "sources.ts";
    let mut expected: Vec<String> = [
        ("class", "Service"),
        ("function", "Service.constructor"),
        ("function", "Service.read"),
        ("function", "arrow"),
        ("variable", "value"),
        ("schema", "noteFields"),
        ("function", "outer"),
    ]
    .iter()
    .map(|(kind, name)| format!("{} -> {MARK_TARGET}", id(kind, file, name)))
    .collect();
    expected.push(format!("{} -> type_alias:app/src/loose.ts:Loose", id("file", file, "")));
    assert_eq!(edges(&case, "uses_type", file), sorted(&expected));
}

#[test]
fn a_type_in_a_callback_outside_a_declaration_belongs_to_the_file() {
    let source = "import type { Mark } from \"./mark\";\n\ntest(\"reads\", () => { let v: Mark; });\n";
    let case = workspace("a_type_in_a_callback_outside_a_declaration_belongs_to_the_file", &[MARK, ("app/src/spec.ts", source)]);
    assert_eq!(edges(&case, "uses_type", "spec.ts"), [format!("file:app/src/spec.ts -> {MARK_TARGET}")]);
}

#[test]
fn a_declaration_has_no_edge_to_itself() {
    let source = r#"export interface Tree { children: Tree[] }
export type Nested = string | Nested[];
export class Chain {
  next?: Chain;
  copy(): Chain { return this; }
}
"#;
    let case = workspace("a_declaration_has_no_edge_to_itself", &[("app/src/own.ts", source)]);
    // The method is another node than its class.
    assert_eq!(edges(&case, "uses_type", "own.ts"), ["function:app/src/own.ts:Chain.copy -> class:app/src/own.ts:Chain"]);
}

/// One type for each name that another test declares in an inner scope.
const HIDDEN_TYPES: &str = r#"export type Param = 1;
export type Item = 2;
export type Key = 3;
export type Loc = 4;
export type Face = 5;
export type Color = 6;
export type Inner = 7;
export type Blocked = 8;
export type Spaced = 9;
export type Source = { a: number };
"#;

fn hidden(name: &'static str, source: &str) -> Case {
    let source = format!("import type {{ Param, Item, Key, Loc, Face, Color, Inner, Blocked, Spaced, Source }} from \"./hidden-types\";\n{source}");
    workspace(name, &[("app/src/hidden-types.ts", HIDDEN_TYPES), ("app/src/hidden.ts", &source)])
}

fn hidden_type(name: &str) -> String {
    format!("type_alias:app/src/hidden-types.ts:{name}")
}

#[test]
fn a_type_parameter_hides_the_name() {
    let case = hidden(
        "a_type_parameter_hides_the_name",
        r#"export function generic<Param>(a: Param): Param { let b: Param; return a; }
export class Holder<Param> {
  value?: Param;
  read(a: Param) {}
}
export interface Box<Param> { value: Param; inner: Param.Member }
export type List<Param> = Param[];
export type Factory = <Param>(a: Param) => Param;
export interface Mapper { map<Param>(a: Param): Param }
export class Own { map<Param>(a: Param) {} }
export function outside(a: Param) {}
"#,
    );
    assert_eq!(edges(&case, "uses_type", "hidden.ts"), [format!("function:app/src/hidden.ts:outside -> {}", hidden_type("Param"))]);
    assert_eq!(rows(&case, "hidden.ts"), Vec::<String>::new());
}

#[test]
fn an_infer_name_hides_the_name_inside_its_conditional_type() {
    let case = hidden(
        "an_infer_name_hides_the_name_inside_its_conditional_type",
        "export type Unwrap<V> = V extends Array<infer Item> ? Item : never;\nexport type Outside = Item;\n",
    );
    assert_eq!(edges(&case, "uses_type", "hidden.ts"), [format!("type_alias:app/src/hidden.ts:Outside -> {}", hidden_type("Item"))]);
}

#[test]
fn the_key_of_a_mapped_type_hides_the_name() {
    let case = hidden(
        "the_key_of_a_mapped_type_hides_the_name",
        "export type Maps = { [Key in keyof Source]: Key };\nexport type Outside = Key;\n",
    );
    assert_eq!(
        edges(&case, "uses_type", "hidden.ts"),
        sorted(&[
            format!("type_alias:app/src/hidden.ts:Maps -> {}", hidden_type("Source")),
            format!("type_alias:app/src/hidden.ts:Outside -> {}", hidden_type("Key")),
        ])
    );
}

#[test]
fn a_local_declaration_hides_the_name_in_its_scope() {
    let case = hidden(
        "a_local_declaration_hides_the_name_in_its_scope",
        r#"export function locals() {
  type Loc = string;
  interface Face {}
  enum Color {}
  class Inner {}
  let a: Loc;
  let b: Face;
  let c: Color;
  let d: Inner;
  const e = new Inner();
  const f = e instanceof Inner;
}
export function insideBlock() {
  { type Blocked = string; let a: Blocked; }
}
export function afterBlock() {
  { type Blocked = string; }
  let b: Blocked;
}
namespace Space { type Spaced = string; let a: Spaced; }
export function outside(a: Loc, b: Face, c: Color, d: Inner, e: Spaced) {}
"#,
    );
    let mut expected: Vec<String> =
        ["Loc", "Face", "Color", "Inner", "Spaced"].iter().map(|name| format!("function:app/src/hidden.ts:outside -> {}", hidden_type(name))).collect();
    expected.push(format!("function:app/src/hidden.ts:afterBlock -> {}", hidden_type("Blocked")));
    assert_eq!(edges(&case, "uses_type", "hidden.ts"), sorted(&expected));
    assert_eq!(rows(&case, "hidden.ts"), Vec::<String>::new());
}

#[test]
fn as_const_and_jsdoc_types_give_nothing() {
    let case = hidden(
        "as_const_and_jsdoc_types_give_nothing",
        r#"export function constant() { return [1] as const; }
/** @type {Item} */
export const documented = 1;
/**
 * @param {Item} a
 * @returns {Item}
 */
export function described(a) {}
export function control(a: Param) {}
"#,
    );
    assert_eq!(edges(&case, "uses_type", "hidden.ts"), [format!("function:app/src/hidden.ts:control -> {}", hidden_type("Param"))]);
    assert_eq!(rows(&case, "hidden.ts"), Vec::<String>::new());
}

const LIBRARY: [(&str, &str); 11] = [
    ("app/src/lib/direct.ts", "export interface Direct {}\nexport interface Dynamic {}\nexport type Clause = 1;\nexport type Inline = 2;\n"),
    ("app/src/lib/named.ts", "export interface Named {}\nexport type Renamed = 1;\n"),
    ("app/src/lib/starred.ts", "export interface Starred {}\n"),
    ("app/src/lib/type-starred.ts", "export class TypeStarred {}\n"),
    ("app/src/lib/relayed.ts", "export interface Relayed {}\nexport class Passed {}\n"),
    ("app/src/lib/main.ts", "export default class Main {}\n"),
    ("app/src/lib/pane.ts", "export default interface Pane {}\n"),
    ("app/src/lib/index.ts", "export { Named } from \"./named\";\nexport type { Renamed as Other } from \"./named\";\n"),
    ("app/src/lib/star.ts", "export * from \"./starred\";\nexport type * from \"./type-starred\";\n"),
    ("app/src/lib/relay.ts", "import { Relayed, Passed } from \"./relayed\";\nexport { Relayed };\nexport type { Passed };\n"),
    ("app/src/lib/lazy.ts", "export interface Lazy {}\n"),
];

const TARGETS: &str = r#"import type { Direct, Clause } from "./lib/direct";
import { type Inline } from "./lib/direct";
import type { Named, Other } from "./lib/index";
import type { Starred, TypeStarred } from "./lib/star";
import type { Relayed, Passed } from "./lib/relay";
import Primary from "./lib/main";
import type Frame from "./lib/pane";
import * as all from "./lib/direct";

export function direct(a: Direct) {}
export function clause(a: Clause) {}
export function inline(a: Inline) {}
export function named(a: Named) {}
export function renamed(a: Other) {}
export function starred(a: Starred) {}
export function typeStarred(a: TypeStarred) {}
export function relayed(a: Relayed) {}
export function passed(a: Passed) {}
export function main(a: Primary) {}
export function pane(a: Frame) {}
export function namespaced(a: all.Direct) {}
export function dynamic(a: import("./lib/lazy").Lazy) {}
"#;

fn library(name: &'static str, files: &[(&str, &str)]) -> Case {
    let all: Vec<(&str, &str)> = LIBRARY.into_iter().chain(files.iter().copied()).collect();
    workspace(name, &all)
}

/// The expected edges of [`TARGETS`]: the source function, the kind, file, and name of the target, and the rule.
const TARGET_EDGES: [(&str, &str, &str, &str, &str); 13] = [
    ("direct", "interface", "direct.ts", "Direct", ""),
    ("clause", "type_alias", "direct.ts", "Clause", ""),
    ("inline", "type_alias", "direct.ts", "Inline", ""),
    ("named", "interface", "named.ts", "Named", "reexport_named"),
    ("renamed", "type_alias", "named.ts", "Renamed", "reexport_named"),
    ("starred", "interface", "starred.ts", "Starred", "reexport_star"),
    ("typeStarred", "class", "type-starred.ts", "TypeStarred", "reexport_star"),
    ("relayed", "interface", "relayed.ts", "Relayed", "import_then_export"),
    ("passed", "class", "relayed.ts", "Passed", "import_then_export"),
    ("main", "class", "main.ts", "Main", "default_export"),
    ("pane", "interface", "pane.ts", "Pane", "default_export"),
    ("namespaced", "interface", "direct.ts", "Direct", "namespace_member"),
    ("dynamic", "interface", "lazy.ts", "Lazy", "namespace_member"),
];

#[test]
fn imports_and_reexports_lead_to_the_declaration() {
    let case = library("imports_and_reexports_lead_to_the_declaration", &[("app/src/targets.ts", TARGETS)]);
    let expected: Vec<String> = TARGET_EDGES
        .iter()
        .map(|(source, kind, file, name, rule)| {
            let metadata = if rule.is_empty() { String::new() } else { format!(" {{\"rule\":\"{rule}\"}}") };
            format!("function:app/src/targets.ts:{source} -> {kind}:app/src/lib/{file}:{name}{metadata}")
        })
        .collect();
    assert_eq!(edges(&case, "uses_type", "targets.ts"), sorted(&expected));
    assert_eq!(rows(&case, "targets.ts"), Vec::<String>::new());
}

#[test]
fn an_import_type_is_a_dependency_of_the_file() {
    let source = "export function dynamic(a: import(\"./lib/lazy\").Lazy) {}\n";
    let case = library("an_import_type_is_a_dependency_of_the_file", &[("app/src/only.ts", source)]);
    assert_eq!(edges(&case, "depends_on", "only.ts"), ["file:app/src/only.ts -> file:app/src/lib/lazy.ts"]);
    assert_eq!(
        edges(&case, "uses_type", "only.ts"),
        ["function:app/src/only.ts:dynamic -> interface:app/src/lib/lazy.ts:Lazy {\"rule\":\"namespace_member\"}"]
    );
}

#[test]
fn types_of_a_workspace_package_lead_to_its_source() {
    let consumer = "import type { Direct } from \"@acme/core\";\nexport function direct(a: Direct) {}\n";
    let case = Case::new("s4_type_uses", "types_of_a_workspace_package_lead_to_its_source", "workspace");
    case.replace("packages/core/tsconfig.json", "\"skipLibCheck\": true", "\"skipLibCheck\": true, \"rootDir\": \"src\", \"outDir\": \"dist\"");
    case.append("packages/core/src/index.ts", "export interface Direct {}\n");
    case.write("packages/app/src/consumer.ts", consumer);
    case.scan();
    let core = |kind: &str, name: &str, rule: &str| format!("{kind}:core/src/shapes.ts:{name} {{\"rule\":\"{rule}\",\"mapped_source\":true}}");
    let shape = core("interface", "Shape", "reexport_star");
    let size = core("type_alias", "Size", "reexport_star");
    let app = |kind: &str, name: &str| id(kind, "type-uses.ts", name);
    let panel = app("interface", "Panel");
    assert_eq!(
        edges(&case, "uses_type", "type-uses.ts"),
        sorted(&[
            format!("{panel} -> {shape}"),
            format!("{panel} -> {size}"),
            format!("{} -> {panel}", app("type_alias", "Layout")),
            // `Outline` is `Shape` through `export type { Shape as Outline }`.
            format!("{} -> {shape}", app("type_alias", "Layout")),
            format!("{} -> {panel}", app("function", "measure")),
            format!("{} -> {shape}", app("function", "measure")),
            format!("{} -> {size}", app("function", "measure")),
            format!("{} -> {}", app("function", "measure"), core("class", "Box", "reexport_star")),
        ])
    );
    assert_eq!(
        edges(&case, "uses_type", "consumer.ts"),
        ["function:app/src/consumer.ts:direct -> interface:core/src/index.ts:Direct {\"rule\":\"workspace_source\",\"mapped_source\":true}"]
    );
    // Within one file the result is direct.
    assert_eq!(edges(&case, "uses_type", "shapes.ts"), ["function:core/src/shapes.ts:countSides -> interface:core/src/shapes.ts:Shape"]);
    assert_eq!(edges(&case, "implements", "shapes.ts"), ["class:core/src/shapes.ts:Box -> interface:core/src/shapes.ts:Shape"]);
    assert_eq!(rows(&case, "shapes.ts"), Vec::<String>::new());
}

#[test]
fn one_pair_of_nodes_has_one_edge_with_the_best_metadata() {
    let source = r#"import type { Named as Plain } from "./lib/named";
import type { Named } from "./lib/index";
import * as all from "./lib/named";

export function direct(a: Plain, b: Named) {}
export function both(a: Named, b: all.Named) {}
"#;
    let case = library("one_pair_of_nodes_has_one_edge_with_the_best_metadata", &[("app/src/twice.ts", source)]);
    let target = "interface:app/src/lib/named.ts:Named";
    assert_eq!(
        edges(&case, "uses_type", "twice.ts"),
        [
            // `namespace_member` sorts before `reexport_named`.
            format!("function:app/src/twice.ts:both -> {target} {{\"rule\":\"namespace_member\"}}"),
            format!("function:app/src/twice.ts:direct -> {target}"),
        ]
    );
}

const BOTH: &str = r#"export const Twin = { size: 1 };
export type Twin = typeof Twin;
export function Pair() {}
export interface Pair { left: string }
export function sameType(a: Twin, b: Pair) {}
export function sameValue(a: typeof Twin, b: typeof Pair) {}
"#;

#[test]
fn a_type_reference_takes_the_type_and_typeof_takes_the_value() {
    let consumer = r#"import { Twin, Pair } from "./both";
import * as all from "./both";

export function type(a: Twin, b: Pair) {}
export function value(a: typeof Twin, b: typeof Pair) {}
export function spaceType(a: all.Twin) {}
export function spaceValue(a: typeof all.Pair) {}
"#;
    let case = workspace(
        "a_type_reference_takes_the_type_and_typeof_takes_the_value",
        &[("app/src/both.ts", BOTH), ("app/src/twins.ts", consumer)],
    );
    let both = |kind: &str, name: &str| id(kind, "both.ts", name);
    let (twin, twin_value) = (both("type_alias", "Twin"), both("variable", "Twin"));
    let (pair, pair_value) = (both("interface", "Pair"), both("function", "Pair"));
    assert_eq!(
        edges(&case, "uses_type", "both.ts"),
        sorted(&[
            format!("{twin} -> {twin_value}"),
            format!("{} -> {twin}", both("function", "sameType")),
            format!("{} -> {pair}", both("function", "sameType")),
            format!("{} -> {twin_value}", both("function", "sameValue")),
            format!("{} -> {pair_value}", both("function", "sameValue")),
        ])
    );
    let twins = |name: &str| id("function", "twins.ts", name);
    assert_eq!(
        edges(&case, "uses_type", "twins.ts"),
        sorted(&[
            format!("{} -> {twin}", twins("type")),
            format!("{} -> {pair}", twins("type")),
            format!("{} -> {twin_value} {{\"rule\":\"exported_value\"}}", twins("value")),
            format!("{} -> {pair_value}", twins("value")),
            format!("{} -> {twin} {{\"rule\":\"namespace_member\"}}", twins("spaceType")),
            format!("{} -> {pair_value} {{\"rule\":\"namespace_member\"}}", twins("spaceValue")),
        ])
    );
}

#[test]
fn types_with_one_name_keep_their_own_users() {
    let first = "export interface Config { a: string }\n";
    let second = "export interface Config { b: string }\n";
    let use_first = "import type { Config } from \"./first\";\nexport function one(a: Config) {}\n";
    let use_second = "import type { Config } from \"./second\";\nexport function two(a: Config) {}\nexport class Two implements Config { b = \"\"; }\n";
    let case = workspace(
        "types_with_one_name_keep_their_own_users",
        &[("app/src/first.ts", first), ("app/src/second.ts", second), ("app/src/use-first.ts", use_first), ("app/src/use-second.ts", use_second)],
    );
    assert_eq!(edges(&case, "uses_type", "use-first.ts"), ["function:app/src/use-first.ts:one -> interface:app/src/first.ts:Config"]);
    assert_eq!(edges(&case, "uses_type", "use-second.ts"), ["function:app/src/use-second.ts:two -> interface:app/src/second.ts:Config"]);
    assert_eq!(edges(&case, "implements", "use-second.ts"), ["class:app/src/use-second.ts:Two -> interface:app/src/second.ts:Config"]);
}

#[test]
fn typeof_leads_to_the_node_of_the_value() {
    let values = r#"export function build() {}
export class Engine {}
export const settings = { level: 1 };
export const noteFields = { title: z.string() };
"#;
    let consumer = r#"import { build, Engine, settings, noteFields } from "./values";
import { logger } from "@acme/core";

export function fn(a: typeof build) {}
export function klass(a: typeof Engine) {}
export function variable(a: typeof settings) {}
export function schema(a: typeof noteFields) {}
export function argument(a: ReturnType<typeof build>) {}
export function member(a: typeof logger.warn) {}
export function hidden(build: number) { let a: typeof build; const local = 1; let b: typeof local; }
"#;
    let case = workspace("typeof_leads_to_the_node_of_the_value", &[("app/src/values.ts", values), ("app/src/typeof.ts", consumer)]);
    let from = |name: &str| id("function", "typeof.ts", name);
    let value = |kind: &str, name: &str| id(kind, "values.ts", name);
    assert_eq!(
        edges(&case, "uses_type", "typeof.ts"),
        sorted(&[
            format!("{} -> {}", from("fn"), value("function", "build")),
            format!("{} -> {}", from("klass"), value("class", "Engine")),
            format!("{} -> {} {{\"rule\":\"exported_value\"}}", from("variable"), value("variable", "settings")),
            format!("{} -> {} {{\"rule\":\"exported_value\"}}", from("schema"), value("schema", "noteFields")),
            format!("{} -> {}", from("argument"), value("function", "build")),
            format!("{} -> variable:core/src/logger.ts:logger {{\"rule\":\"object_member\",\"mapped_source\":true}}", from("member")),
        ])
    );
    assert_eq!(rows(&case, "typeof.ts"), Vec::<String>::new());
}

/// `new` gives a `calls` edge and `instanceof` a `references` edge, so a second edge would add nothing (section 14).
/// Their type arguments are types, and a name without a declaration gives no `uses_type` row.
#[test]
fn new_and_instanceof_give_no_uses_type_edge() {
    let classes = "export class Store<V = unknown> {}\nexport class Other {}\n";
    let consumer = r#"import { Store, Other } from "./classes";
import type { Mark } from "./mark";

export function build() { return new Store<Mark>(); }
export function check(x: unknown) { return x instanceof Other; }
export function none(x: unknown) {
  new Missing();
  return x instanceof Absent;
}
"#;
    let case = workspace("new_and_instanceof_give_no_uses_type_edge", &[MARK, ("app/src/classes.ts", classes), ("app/src/make.ts", consumer)]);
    let from = |name: &str| id("function", "make.ts", name);
    let to = |name: &str| id("class", "classes.ts", name);
    assert_eq!(edges(&case, "uses_type", "make.ts"), [format!("{} -> {MARK_TARGET}", from("build"))]);
    let targets = |kind: &str| -> Vec<String> {
        edges(&case, kind, "make.ts").iter().map(|edge| edge.split(" {").next().unwrap().to_string()).collect()
    };
    assert_eq!(targets("calls"), [format!("{} -> {}", from("build"), to("Store"))]);
    assert_eq!(targets("references"), [format!("{} -> {}", from("check"), to("Other"))]);
    assert_eq!(rows(&case, "make.ts"), Vec::<String>::new());
}

#[test]
fn heritage_clauses_lead_to_the_declaration() {
    let bases = r#"export class Base<V = unknown> {}
export class Second {}
export interface Contract<V = unknown> {}
export type Shaped = { a: string };
export interface Parent {}
export const Model = define();
"#;
    let consumer = r#"import { Base, Second, Contract, Shaped, Parent, Model } from "./bases";
import * as all from "./bases";
import type { Mark } from "./mark";

export class Child extends Base<Mark> implements Contract<Mark>, Shaped, Second {}
export class Spaced extends all.Base implements all.Parent {}
export class Modelled extends Model {}
export interface Wide extends Parent, Shaped, Second, Contract<Mark> {}
"#;
    let case = workspace("heritage_clauses_lead_to_the_declaration", &[MARK, ("app/src/bases.ts", bases), ("app/src/heirs.ts", consumer)]);
    let heir = |kind: &str, name: &str| id(kind, "heirs.ts", name);
    let base = |kind: &str, name: &str| id(kind, "bases.ts", name);
    let (child, spaced, wide) = (heir("class", "Child"), heir("class", "Spaced"), heir("interface", "Wide"));
    let space = "{\"rule\":\"namespace_member\"}";
    assert_eq!(
        edges(&case, "extends", "heirs.ts"),
        sorted(&[
            format!("{child} -> {}", base("class", "Base")),
            format!("{spaced} -> {} {space}", base("class", "Base")),
            format!("{} -> {} {{\"rule\":\"exported_value\"}}", heir("class", "Modelled"), base("variable", "Model")),
            format!("{wide} -> {}", base("interface", "Parent")),
            format!("{wide} -> {}", base("type_alias", "Shaped")),
            format!("{wide} -> {}", base("class", "Second")),
            format!("{wide} -> {}", base("interface", "Contract")),
        ])
    );
    assert_eq!(
        edges(&case, "implements", "heirs.ts"),
        sorted(&[
            format!("{child} -> {}", base("interface", "Contract")),
            format!("{child} -> {}", base("type_alias", "Shaped")),
            format!("{child} -> {}", base("class", "Second")),
            format!("{spaced} -> {} {space}", base("interface", "Parent")),
        ])
    );
    // A head name gives its heritage edge only; a type argument is a use.
    assert_eq!(edges(&case, "uses_type", "heirs.ts"), sorted(&[format!("{child} -> {MARK_TARGET}"), format!("{wide} -> {MARK_TARGET}")]));
    assert_eq!(rows(&case, "heirs.ts"), Vec::<String>::new());
}

#[test]
fn names_of_packages_and_globals_give_nothing_as_types() {
    let source = r#"import type { Kit } from "some-kit";
import { kitValue, KitClass } from "some-kit";
import * as kit from "some-kit";
import type { Mark } from "./mark";

export function packaged(a: Kit, b: typeof kitValue, c: kit.Deep, d: import("some-kit").Other) { new KitClass(); }
export function global(a: Promise<Globalish>, b: typeof globalThis, c: Record<string, number>, d: NodeJS.Timeout) { new WeakMap(); }
export function control(a: Mark) {}
"#;
    let case = workspace("names_of_packages_and_globals_give_nothing_as_types", &[MARK, ("app/src/outside.ts", source)]);
    assert_eq!(edges(&case, "uses_type", "outside.ts"), [format!("function:app/src/outside.ts:control -> {MARK_TARGET}")]);
    assert_eq!(rows(&case, "outside.ts"), Vec::<String>::new());
}

/// `Twice` comes from two `export *` modules, so it has no result. `Gone` is not there.
const AMBIGUOUS: [(&str, &str); 4] = [
    ("app/src/one.ts", "export interface Twice {}\n"),
    ("app/src/two.ts", "export interface Twice {}\n"),
    ("app/src/barrel.ts", "export * from \"./one\";\nexport * from \"./two\";\n"),
    ("app/src/empty.ts", "export const present = 1;\n"),
];

#[test]
fn a_repository_name_without_a_result_gives_a_row() {
    let source = r#"import type { Twice } from "./barrel";
import { Gone, gone } from "./empty";
import * as empty from "./empty";

export function types(a: Twice, b: Gone<string>, c: empty.Missing) {}
export function values(a: typeof gone) {}
export function made(x: unknown) { new Gone(); return x instanceof Gone; }
export class Child extends Gone implements Twice {}
export interface Wide extends empty.Missing {}
"#;
    let all: Vec<(&str, &str)> = AMBIGUOUS.into_iter().chain([("app/src/lost.ts", source)]).collect();
    let case = workspace("a_repository_name_without_a_result_gives_a_row", &all);
    let row = |kind: &str, name: &str, edge: &str, expression: &str| format!("{} | {edge} | {expression} | NULL | NULL", id(kind, "lost.ts", name));
    assert_eq!(edges(&case, "uses_type", "lost.ts"), Vec::<String>::new());
    assert_eq!(
        rows(&case, "lost.ts"),
        sorted(&[
            row("class", "Child", "extends", "Gone"),
            row("class", "Child", "implements", "Twice"),
            row("function", "types", "uses_type", "Gone"),
            row("function", "types", "uses_type", "Twice"),
            row("function", "types", "uses_type", "empty.Missing"),
            row("function", "values", "uses_type", "gone"),
            row("interface", "Wide", "extends", "empty.Missing"),
        ])
    );
}

#[test]
fn heritage_of_a_package_name_is_an_external_edge() {
    let source = r#"import type { Kit } from "some-kit";
import { KitBase } from "some-kit";
import * as kit from "some-kit";

export class Own extends KitBase implements Kit {}
export class Spaced extends kit.Base {}
export interface Wide extends Kit {}
export class Failure extends Error implements Globalish {}
"#;
    let case = workspace("heritage_of_a_package_name_is_an_external_edge", &[("app/src/kits.ts", source)]);
    let targets = |kind: &str| -> Vec<String> {
        let sql = format!("SELECT source, target FROM edges WHERE type = '{kind}' AND {}", condition("kits.ts"));
        sorted(&case.lines(&sql).iter().map(|line| short(line).replace(" | ", " -> ")).collect::<Vec<_>>())
    };
    let from = |kind: &str, name: &str| id(kind, "kits.ts", name);
    assert_eq!(
        targets("extends"),
        sorted(&[
            format!("{} -> external:some-kit:KitBase", from("class", "Own")),
            format!("{} -> external:some-kit:Base", from("class", "Spaced")),
            format!("{} -> external:some-kit:Kit", from("interface", "Wide")),
        ])
    );
    assert_eq!(targets("implements"), [format!("{} -> external:some-kit:Kit", from("class", "Own"))]);
    assert_eq!(targets("uses_type"), Vec::<String>::new());
    assert_eq!(
        rows(&case, "kits.ts"),
        sorted(&[
            format!("{} | extends | Error | NULL | NULL", from("class", "Failure")),
            format!("{} | implements | Globalish | NULL | NULL", from("class", "Failure")),
        ])
    );
    assert_eq!(case.lines("SELECT type FROM nodes WHERE id = 'external:some-kit:Kit'"), ["external"]);
}

/// `direct` and `Impl` use `Card`; `above` calls `direct`. Only types link them to `Card`.
const CARDS: [(&str, &str); 3] = [
    ("app/src/card.ts", "export interface Card { a: string }\nexport class Base {}\n"),
    (
        "app/src/users.ts",
        "import type { Card } from \"./card\";\nimport { Base } from \"./card\";\n\n\
         export function direct(a: Card) {}\nexport function above() { direct({ a: \"\" }); }\n\
         export class Impl extends Base implements Card { a = \"\"; }\n",
    ),
    ("app/src/users.test.ts", "export function check() { let v: import(\"./card\").Card; }\n"),
];

fn stdout(case: &Case, args: &[&str]) -> serde_json::Value {
    let done = case.execute(args, Run::default());
    serde_json::from_str(&done.stdout).unwrap_or_else(|_| panic!("{args:?}: {}{}", done.stdout, done.stderr))
}

/// The relationships of a JSON report as `source type target`.
fn relationships(case: &Case, report: &serde_json::Value) -> Vec<String> {
    let root = format!("{}/packages/", case.root_str());
    let text = |row: &serde_json::Value, key: &str| row[key].as_str().unwrap_or_default().replace(&root, "");
    let rows = report["relationships"].as_array().unwrap_or_else(|| panic!("no relationships: {report}"));
    sorted(&rows.iter().map(|row| format!("{} {} {}", text(row, "sourceId"), text(row, "edgeType"), text(row, "targetId"))).collect::<Vec<_>>())
}

#[test]
fn impact_follows_the_type_edges() {
    let case = workspace("impact_follows_the_type_edges", &CARDS);
    let report = stdout(&case, &["impact", "graph.db", "interface:Card", "--json"]);
    let found = relationships(&case, &report);
    let panel = id("interface", "card.ts", "Card");
    for expected in [
        format!("{} uses_type {panel}", id("function", "users.ts", "direct")),
        format!("{} implements {panel}", id("class", "users.ts", "Impl")),
        format!("{} uses_type {panel}", id("function", "users.test.ts", "check")),
        // The walk goes on from a user of the type.
        format!("{} calls {}", id("function", "users.ts", "above"), id("function", "users.ts", "direct")),
    ] {
        assert!(found.contains(&expected), "{expected}: {found:#?}");
    }
    let heirs = relationships(&case, &stdout(&case, &["impact", "graph.db", "class:Base", "--json"]));
    let expected = format!("{} extends {}", id("class", "users.ts", "Impl"), id("class", "card.ts", "Base"));
    assert!(heirs.contains(&expected), "{heirs:#?}");
    // A change of a type does not change what a test runs.
    assert_eq!(report["affectedTests"], serde_json::json!([]), "{report}");
}

#[test]
fn explore_shows_the_type_edges() {
    let case = workspace("explore_shows_the_type_edges", &CARDS);
    let found = relationships(&case, &stdout(&case, &["explore", "graph.db", "Card", "--json"]));
    let panel = id("interface", "card.ts", "Card");
    for expected in [
        format!("{} uses_type {panel}", id("function", "users.ts", "direct")),
        format!("{} implements {panel}", id("class", "users.ts", "Impl")),
    ] {
        assert!(found.contains(&expected), "{expected}: {found:#?}");
    }
    let found = relationships(&case, &stdout(&case, &["explore", "graph.db", "Base", "--json"]));
    let expected = format!("{} extends {}", id("class", "users.ts", "Impl"), id("class", "card.ts", "Base"));
    assert!(found.contains(&expected), "{found:#?}");
}

#[test]
fn callers_lists_the_users_of_a_type() {
    let typed = "import type { Card } from \"./card\";\n\nexport interface Wide extends Card {}\nexport type Pair = [Card, Card];\nexport const cards: Card[] = [];\n";
    let case = workspace("callers_lists_the_users_of_a_type", &[CARDS[0], CARDS[1], CARDS[2], ("app/src/typed.ts", typed)]);
    let found = |args: &[&str]| -> Vec<String> {
        let report = stdout(&case, args);
        let rows = report["results"].as_array().unwrap_or_else(|| panic!("{args:?}: {report}"));
        sorted(&rows.iter().map(|row| format!("{} {}", row["name"].as_str().unwrap(), row["edge_type"].as_str().unwrap())).collect::<Vec<_>>())
    };
    assert_eq!(
        found(&["callers", "graph.db", "Card", "--json"]),
        sorted(&["Impl implements", "Pair uses_type", "Wide extends", "cards uses_type", "check uses_type", "direct uses_type"])
    );
    assert_eq!(found(&["callers", "graph.db", "Base", "--json"]), ["Impl extends"]);
    let deep = found(&["callers", "graph.db", "Card", "--depth", "2", "--json"]);
    assert!(deep.contains(&"above calls".to_string()), "{deep:?}");
}

/// The importers of a type's file are listed only while the graph records no user of the type.
#[test]
fn impact_adds_the_importers_only_of_a_type_without_a_user() {
    let files = [
        ("app/src/card.ts", "export interface Card { a: string }\nexport interface Lost { a: string }\n"),
        ("app/src/users.ts", "import type { Card } from \"./card\";\n\nexport function direct(a: Card) {}\n"),
        ("app/src/other.ts", "import \"./card\";\n"),
    ];
    let case = workspace("impact_adds_the_importers_only_of_a_type_without_a_user", &files);
    let importer = |name: &str| {
        let found = relationships(&case, &stdout(&case, &["impact", "graph.db", &format!("interface:{name}"), "--json"]));
        found.iter().any(|edge| edge.starts_with("file:app/src/other.ts imports "))
    };
    assert!(!importer("Card"));
    assert!(importer("Lost"));
}

#[test]
fn export_holds_the_type_edges() {
    let case = workspace("export_holds_the_type_edges", &CARDS);
    for kind in ["uses_type", "implements", "extends"] {
        let done = case.execute(&["export-dot", "graph.db", "--edge-type", kind], Run::default());
        assert!(done.stdout.contains(&format!("label=\"{kind}\"")), "{kind}: {}{}", done.stdout, done.stderr);
    }
}

#[test]
fn the_type_edges_give_no_reach_row() {
    let case = workspace("the_type_edges_give_no_reach_row", &CARDS);
    let pairs = "SELECT source, target FROM edges e WHERE type IN ('uses_type', 'extends', 'implements') AND source LIKE '%/users.ts:%'";
    assert_eq!(case.lines(pairs).len(), 3, "{:?}", case.lines(pairs));
    let reached = "SELECT n.id FROM reach r JOIN nodes n ON n.rowid = r.target WHERE n.name IN ('Card', 'Base')";
    assert_eq!(case.lines(reached), Vec::<String>::new());
}

/// A rule of the configuration with the name of a scanner edge does not replace the edges of the scanner.
#[test]
fn uses_type_is_an_edge_type_of_the_scanner() {
    let rule = "{ \"customEdges\": [{ \"type\": \"uses_type\", \"sourceType\": \"class\", \"targetType\": \"class\", \"pattern\": {} }] }\n";
    let case = Case::new("s4_type_uses", "uses_type_is_an_edge_type_of_the_scanner", "workspace");
    case.write("build-graph.config.json", rule);
    for (path, text) in CARDS {
        case.write(&format!("packages/{path}"), text);
    }
    case.scan();
    case.append("packages/core/src/cycle-a.ts", "export function later() {}\n");
    update_equals_full_scan(&case, &["packages/core/src/cycle-a.ts"]);
    let users = edges(&case, "uses_type", "users.ts");
    assert!(users.iter().any(|edge| edge.starts_with("function:app/src/users.ts:direct ")), "{users:?}");
}

/// Change files, update them, and compare the database with a full scan.
fn update_equals_full_scan(case: &Case, files: &[&str]) {
    let mut args = vec!["update", "graph.db", "--json"];
    args.extend_from_slice(files);
    let done = case.execute(&args, Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report: serde_json::Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "incremental", "{report}");
    case.assert_equals_full_scan("graph.db");
}

/// The `uses_type` edges of `consumer.ts`, without the source file.
fn consumed(case: &Case) -> Vec<String> {
    edges(case, "uses_type", "consumer.ts").iter().map(|edge| edge.replace("app/src/consumer.ts:", "")).collect()
}

const CHAIN: [(&str, &str); 3] = [
    ("app/src/model.ts", "export interface Model { a: string }\nexport const Kind = { a: 1 };\n"),
    ("app/src/hub.ts", "export { Model, Kind } from \"./model\";\n"),
    (
        "app/src/consumer.ts",
        "import type { Model, Kind } from \"./hub\";\n\nexport function read(a: Model) {}\nexport function kind(a: Kind) {}\n\
         export function lazy(a: import(\"./model\").Model) {}\nexport class Impl implements Model { a = \"\"; }\n",
    ),
];

const READ: &str = "function:read -> interface:app/src/model.ts:Model {\"rule\":\"reexport_named\"}";

#[test]
fn an_update_renames_a_type_and_back() {
    let case = workspace("an_update_renames_a_type_and_back", &CHAIN);
    assert!(consumed(&case).contains(&READ.to_string()), "{:?}", consumed(&case));
    case.replace("packages/app/src/model.ts", "interface Model", "interface Entity");
    update_equals_full_scan(&case, &["packages/app/src/model.ts"]);
    assert_eq!(consumed(&case), Vec::<String>::new());
    assert!(rows(&case, "consumer.ts").iter().any(|row| row.ends_with("read | uses_type | Model | NULL | NULL")), "{:?}", rows(&case, "consumer.ts"));
    case.replace("packages/app/src/model.ts", "interface Entity", "interface Model");
    update_equals_full_scan(&case, &["packages/app/src/model.ts"]);
    assert!(consumed(&case).contains(&READ.to_string()), "{:?}", consumed(&case));
    assert!(!rows(&case, "consumer.ts").iter().any(|row| row.contains("| Model |")), "{:?}", rows(&case, "consumer.ts"));
}

#[test]
fn an_update_follows_a_changed_barrel() {
    let case = workspace("an_update_follows_a_changed_barrel", &CHAIN);
    assert!(consumed(&case).contains(&READ.to_string()), "{:?}", consumed(&case));
    case.write("packages/app/src/other.ts", "export interface Model { b: string }\nexport type Kind = 1;\n");
    case.write("packages/app/src/hub.ts", "export { Model, Kind } from \"./other\";\n");
    update_equals_full_scan(&case, &["packages/app/src/hub.ts", "packages/app/src/other.ts"]);
    let moved = "function:read -> interface:app/src/other.ts:Model {\"rule\":\"reexport_named\"}";
    assert!(consumed(&case).contains(&moved.to_string()), "{:?}", consumed(&case));
}

#[test]
fn an_update_takes_a_new_type_beside_a_value() {
    let case = workspace("an_update_takes_a_new_type_beside_a_value", &CHAIN);
    // A type reference cannot take the value `Kind`.
    assert!(!consumed(&case).iter().any(|edge| edge.starts_with("function:kind ")), "{:?}", consumed(&case));
    case.append("packages/app/src/model.ts", "export type Kind = keyof typeof Kind;\n");
    update_equals_full_scan(&case, &["packages/app/src/model.ts"]);
    let typed = "function:kind -> type_alias:app/src/model.ts:Kind {\"rule\":\"reexport_named\"}";
    assert!(consumed(&case).contains(&typed.to_string()), "{:?}", consumed(&case));
    case.replace("packages/app/src/model.ts", "export type Kind = keyof typeof Kind;\n", "");
    update_equals_full_scan(&case, &["packages/app/src/model.ts"]);
    assert!(!consumed(&case).iter().any(|edge| edge.starts_with("function:kind ")), "{:?}", consumed(&case));
}

/// One value name, its users as a value, and its users as a type.
const BESIDE: [(&str, &str); 14] = [
    ("app/src/model.ts", "export const Kind = make();\nexport const Other = 1;\nfunction make() { return () => 1; }\n"),
    ("app/src/hub.ts", "export { Kind, Kind as Alias } from \"./model\";\n"),
    ("app/src/star.ts", "export * from \"./model\";\n"),
    ("app/src/space.ts", "export * as space from \"./model\";\n"),
    ("app/src/called.ts", "import { Kind } from \"./hub\";\n\nexport function called() { Kind(); Kind.more(); return [Kind]; }\n"),
    ("app/src/queried.ts", "import { Kind } from \"./star\";\nimport { space } from \"./space\";\n\nexport function queried(a: typeof Kind, b: typeof space.Kind) { space.Kind(); }\n"),
    ("app/src/typed.ts", "import type { Kind } from \"./hub\";\n\nexport function typed(a: Kind) {}\n"),
    ("app/src/renamed.ts", "import { Alias as Local } from \"./hub\";\n\nexport class Impl implements Local {}\n"),
    ("app/src/spaced.ts", "import * as all from \"./star\";\n\nexport interface Wide extends all.Kind {}\n"),
    ("app/src/passed.ts", "import { space } from \"./space\";\n\nexport function passed(a: space.Kind) {}\n"),
    ("app/src/relay.ts", "import { Kind } from \"./star\";\nexport { Kind as Relayed };\n"),
    ("app/src/relayed.ts", "import { Relayed } from \"./relay\";\n\nexport function relayed(a: Relayed) { Relayed(); }\n"),
    ("app/src/awaited.ts", "export async function awaited(a: typeof import(\"./model\")) { const model = await import(\"./model\"); model.Kind(); }\n"),
    ("app/src/lazy.ts", "export function lazy(a: import(\"./model\").Kind) {}\n"),
];

/// The files that an update of `model.ts` rewrote, without the directory of the sources.
fn rewritten(case: &Case) -> Vec<String> {
    let done = case.execute(&["update", "graph.db", "--json", "packages/app/src/model.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report: serde_json::Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "incremental", "{report}");
    case.assert_equals_full_scan("graph.db");
    let prefix = format!("{}/packages/app/src/", case.root_str());
    report["affectedFiles"].as_array().expect("files").iter().map(|path| path.as_str().expect("a path").replace(&prefix, "")).collect()
}

/// A type beside a value of the same name changes nothing for the files that use only the value.
#[test]
fn a_type_beside_a_value_rewrites_only_its_type_users() {
    let case = workspace("a_type_beside_a_value_rewrites_only_its_type_users", &BESIDE);
    let type_users = ["lazy.ts", "model.ts", "passed.ts", "relayed.ts", "renamed.ts", "spaced.ts", "typed.ts"];
    case.append("packages/app/src/model.ts", "export type Kind = 1;\n");
    assert_eq!(rewritten(&case), type_users);
    // Another body keeps the id of the type, so no edge of another file changes.
    case.replace("packages/app/src/model.ts", "type Kind = 1", "type Kind = 2");
    assert_eq!(rewritten(&case), ["model.ts"]);
    case.replace("packages/app/src/model.ts", "export type Kind = 2;", "export interface Kind {}");
    assert_eq!(rewritten(&case), type_users);
    case.replace("packages/app/src/model.ts", "export interface Kind {}\n", "");
    assert_eq!(rewritten(&case), type_users);
}

/// A file without export statements answers a call of a name with any of its declarations, also with a type.
#[test]
fn a_type_in_a_file_without_exports_rewrites_the_value_users() {
    let case = workspace(
        "a_type_in_a_file_without_exports_rewrites_the_value_users",
        &[
            ("app/src/model.ts", "const Kind = 1;\n"),
            ("app/src/called.ts", "import { Kind } from \"./model\";\n\nexport function called() { Kind(); }\n"),
        ],
    );
    case.append("packages/app/src/model.ts", "type Kind = 1;\n");
    assert_eq!(rewritten(&case), ["called.ts", "model.ts"]);
}

/// An exported type can be the first export of a name, which then hides the value of an `export *`.
#[test]
fn a_type_that_hides_a_starred_value_rewrites_the_value_users() {
    let case = workspace(
        "a_type_that_hides_a_starred_value_rewrites_the_value_users",
        &[
            ("app/src/model.ts", "export * from \"./values\";\n"),
            ("app/src/values.ts", "export function Kind() {}\n"),
            ("app/src/called.ts", "import { Kind } from \"./model\";\n\nexport function called() { Kind(); }\n"),
        ],
    );
    case.append("packages/app/src/model.ts", "export type Kind = 1;\n");
    assert_eq!(rewritten(&case), ["called.ts", "model.ts"]);
}

#[test]
fn an_update_follows_a_file_behind_an_import_type() {
    let lazy = "export function lazy(a: import(\"./model\").Model) {}\n";
    let case = workspace(
        "an_update_follows_a_file_behind_an_import_type",
        &[CHAIN[0], ("app/src/consumer.ts", lazy)],
    );
    let found = ["function:lazy -> interface:app/src/model.ts:Model {\"rule\":\"namespace_member\"}"];
    assert_eq!(consumed(&case), found);
    case.replace("packages/app/src/model.ts", "interface Model", "interface Entity");
    update_equals_full_scan(&case, &["packages/app/src/model.ts"]);
    assert_eq!(consumed(&case), Vec::<String>::new());
    case.replace("packages/app/src/model.ts", "interface Entity", "interface Model");
    update_equals_full_scan(&case, &["packages/app/src/model.ts"]);
    assert_eq!(consumed(&case), found);
}

#[test]
fn an_update_rewrites_the_type_edges_of_a_changed_file() {
    let case = workspace("an_update_rewrites_the_type_edges_of_a_changed_file", &CHAIN);
    case.replace("packages/app/src/consumer.ts", "implements Model { a = \"\"; }", "{ a = \"\"; }");
    case.replace("packages/app/src/consumer.ts", "read(a: Model)", "read(a: string)");
    update_equals_full_scan(&case, &["packages/app/src/consumer.ts"]);
    assert_eq!(edges(&case, "implements", "consumer.ts"), Vec::<String>::new());
    assert!(!consumed(&case).iter().any(|edge| edge.starts_with("function:read ")), "{:?}", consumed(&case));
    assert!(consumed(&case).iter().any(|edge| edge.starts_with("function:lazy ")), "{:?}", consumed(&case));
}

/// A database that was built without type edges would let `verify` pass with users missing.
#[test]
fn a_database_without_type_edges_is_refused() {
    let case = workspace("a_database_without_type_edges_is_refused", &[]);
    case.sql("graph.db", "PRAGMA user_version = 4");
    let done = case.execute(&["stats", "graph.db"], Run::default());
    assert_eq!(done.code, 4, "{}{}", done.stdout, done.stderr);
    assert!(done.stderr.contains("another version") || done.stdout.contains("another version"), "{}{}", done.stdout, done.stderr);
}

const BREAKING: &str = "interface Card { a: number }";

/// The verdict and the exit code of `verify` with `--json`.
fn verdict(case: &Case, args: &[&str]) -> (String, i32, serde_json::Value) {
    let mut all = vec!["verify", "graph.db"];
    all.extend_from_slice(args);
    all.push("--json");
    let done = case.execute(&all, Run::default());
    let report: serde_json::Value = serde_json::from_str(&done.stdout).unwrap_or_else(|_| panic!("{all:?}: {}{}", done.stdout, done.stderr));
    (report["verdict"].as_str().unwrap_or_default().to_string(), done.code, report)
}

fn symbols(report: &serde_json::Value, list: &str) -> Vec<String> {
    let rows = report[list].as_array().unwrap_or_else(|| panic!("no {list}: {report}"));
    sorted(&rows.iter().map(|row| row["symbol"].as_str().unwrap_or_default().to_string()).collect::<Vec<_>>())
}

const TYPED: [(&str, &str); 2] = [
    ("app/src/card.ts", "export interface Card { a: string }\n"),
    ("app/src/users.ts", "import type { Card } from \"./card\";\n\nexport function direct(a: Card) {}\nexport function above() { direct({ a: \"\" }); }\n"),
];

/// A type without a user stays `unknown`.
#[test]
fn verify_fails_for_a_used_type_and_is_unknown_for_an_unused_one() {
    let unused = ("app/src/unused.ts", "export interface Unused { a: string }\n");
    let case = workspace("verify_fails_for_a_used_type_and_is_unknown_for_an_unused_one", &[TYPED[0], TYPED[1], unused]);
    let (found, code, report) = verdict(&case, &["Card", "--file", "packages/app/src/card.ts", "--new-sig", BREAKING]);
    assert_eq!((found.as_str(), code), ("fail", 1), "{report}");
    assert_eq!(symbols(&report, "uncovered"), ["direct"], "{report}");
    let (found, code, report) = verdict(&case, &["Unused", "--new-sig", "interface Unused { a: number }"]);
    assert_eq!((found.as_str(), code), ("unknown", 2), "{report}");
}

#[test]
fn verify_passes_when_each_user_of_a_type_is_changed() {
    let case = workspace("verify_passes_when_each_user_of_a_type_is_changed", &TYPED);
    let (found, code, report) = verdict(
        &case,
        &["Card", "--file", "packages/app/src/card.ts", "--new-sig", BREAKING, "--changed", "packages/app/src/users.ts"],
    );
    assert_eq!((found.as_str(), code), ("pass", 0), "{report}");
    assert!(symbols(&report, "callers").contains(&"direct".to_string()), "{report}");
}

#[test]
fn verify_fails_for_an_uncovered_user_of_an_alias_and_of_a_class() {
    let files = [
        ("app/src/kinds.ts", "export type Kind = string;\nexport class Engine {}\n"),
        (
            "app/src/users.ts",
            "import type { Kind, Engine } from \"./kinds\";\n\nexport function kind(a: Kind) {}\nexport function engine(a: Engine) {}\n",
        ),
    ];
    let case = workspace("verify_fails_for_an_uncovered_user_of_an_alias_and_of_a_class", &files);
    for (name, signature, user) in [("Kind", "type Kind = number", "kind"), ("Engine", "class Engine extends Other {}", "engine")] {
        let (found, code, report) = verdict(&case, &[name, "--new-sig", signature]);
        assert_eq!((found.as_str(), code), ("fail", 1), "{name}: {report}");
        assert_eq!(symbols(&report, "uncovered"), [user], "{name}: {report}");
    }
}

/// Every known user is changed, but the declaration is in a `.d.ts` file, so other users can be anywhere.
#[test]
fn verify_is_unknown_for_a_declaration_file() {
    let files = [
        ("app/src/card.d.ts", "export interface Card { a: string }\n"),
        ("app/src/users.ts", "import type { Card } from \"./card\";\n\nexport function direct(a: Card) {}\n"),
    ];
    let case = workspace("verify_is_unknown_for_a_declaration_file", &files);
    let file = ["Card", "--file", "packages/app/src/card.d.ts", "--new-sig", BREAKING];
    let (found, code, report) = verdict(&case, &file);
    assert_eq!((found.as_str(), code), ("fail", 1), "{report}");
    let (found, code, report) = verdict(&case, &[&file[..], &["--changed", "packages/app/src/users.ts"]].concat());
    assert_eq!((found.as_str(), code), ("unknown", 2), "{report}");
}

/// A change that breaks nothing stays `pass`, whatever users the graph cannot show.
#[test]
fn verify_passes_a_type_change_that_breaks_nothing() {
    let files = [("app/src/card.d.ts", "export interface Card { a: string }\n")];
    let case = workspace("verify_passes_a_type_change_that_breaks_nothing", &files);
    let (found, code, report) =
        verdict(&case, &["Card", "--file", "packages/app/src/card.d.ts", "--new-sig", "interface Card { a: string }"]);
    assert_eq!((found.as_str(), code), ("pass", 0), "{report}");
}

/// A `uses_type` row with the name of the symbol, or with a qualified form of it, can be a user. It names no caller.
/// A heritage row still does.
#[test]
fn verify_is_unknown_when_a_row_can_name_the_type() {
    for (name, user) in [
        ("plain", "import type { Twice } from \"./barrel\";\nexport function lost(a: Twice) {}\n"),
        ("qualified", "import * as empty from \"./empty\";\nexport function lost(a: empty.Twice) {}\n"),
    ] {
        let known = "import type { Twice } from \"./one\";\nexport function direct(a: Twice) {}\n";
        let all: Vec<(&str, &str)> = AMBIGUOUS.into_iter().chain([("app/src/known.ts", known), ("app/src/lost.ts", user)]).collect();
        let case = workspace("verify_is_unknown_when_a_row_can_name_the_type", &all);
        let args = [
            "Twice", "--file", "packages/app/src/one.ts", "--new-sig", "interface Twice { a: number }", "--changed", "packages/app/src/known.ts",
        ];
        let (found, code, report) = verdict(&case, &args);
        assert_eq!((found.as_str(), code), ("unknown", 2), "{name}: {report}");
        assert_eq!(symbols(&report, "callers"), ["direct"], "{name}: {report}");
        case.append("packages/app/src/lost.ts", "export class Heir implements Twice {}\n");
        case.scan();
        let (found, code, report) = verdict(&case, &args);
        assert_eq!((found.as_str(), code), ("fail", 1), "{name}: {report}");
        assert_eq!(symbols(&report, "uncovered"), ["Heir"], "{name}: {report}");
    }
}
