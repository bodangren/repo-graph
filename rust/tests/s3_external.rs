//! S3: one node for each external function, and no node for an unknown target.

#[macro_use]
mod common;

use common::Case;

/// Edge types that version 2 pointed at placeholder nodes.
const SYMBOL_EDGES: &str = "'calls', 'renders', 'uses_hook', 'queries', 'mutates', 'references', 'extends', 'implements'";

fn scanned(name: &'static str) -> Case {
    Case::scanned("s3_external", name, "s3")
}

fn sorted(mut lines: Vec<String>) -> Vec<String> {
    lines.sort();
    lines
}

/// The calls of one file to external nodes, as `caller | target | metadata`.
fn external_calls(case: &Case, file: &str, condition: &str) -> Vec<String> {
    sorted(case.lines(&format!(
        "SELECT DISTINCT s.name, e.target, e.metadata FROM edges e JOIN nodes s ON s.id = e.source \
         WHERE e.type = 'calls' AND s.file_path LIKE '%/src/{file}' AND json_extract(e.metadata, '$.resolution') = 'external' \
         AND {condition}"
    )))
}

fn expected_calls(calls: &[(&str, &str, &str)]) -> Vec<String> {
    let line = |(caller, target, expression): &(&str, &str, &str)| {
        format!("{caller} | {target} | {{\"resolution\":\"external\",\"expression\":\"{expression}\"}}")
    };
    sorted(calls.iter().map(line).collect())
}

/// The unresolved rows of one file, as `source | type | expression | line | metadata`.
fn unresolved(case: &Case, file: &str, condition: &str) -> Vec<String> {
    sorted(case.lines(&format!(
        "SELECT s.name, u.type, u.expression, u.line, u.metadata FROM unresolved u JOIN nodes s ON s.id = u.source \
         WHERE s.file_path LIKE '%/src/{file}' AND {condition}"
    )))
}

/// The unresolved calls of one file, as `source | expression`.
fn unknown_calls(case: &Case, file: &str, sources: &str) -> Vec<String> {
    sorted(case.lines(&format!(
        "SELECT s.name, u.expression FROM unresolved u JOIN nodes s ON s.id = u.source \
         WHERE u.type = 'calls' AND s.file_path LIKE '%/src/{file}' AND s.name IN ({sources})"
    )))
}

/// Edges of one source to symbols, as `type | target`.
fn symbol_edges(case: &Case, file: &str, source: &str, types: &str) -> Vec<String> {
    sorted(case.lines(&format!(
        "SELECT DISTINCT e.type, e.target FROM edges e JOIN nodes s ON s.id = e.source \
         WHERE s.file_path LIKE '%/src/{file}' AND s.name = '{source}' AND e.type IN ({types})"
    )))
}

fn count(case: &Case, sql: &str) -> String {
    case.lines(sql).join(",")
}

#[test]
fn calls_to_one_function_reach_one_node() {
    let case = scanned("calls_to_one_function_reach_one_node");
    assert_eq!(
        external_calls(&case, "orm.ts", "s.name IN ('named', 'aliased', 'subpath')"),
        expected_calls(&[
            ("named", "external:drizzle-orm:eq", "eq"),
            ("aliased", "external:drizzle-orm:eq", "same"),
            ("subpath", "external:drizzle-orm/pg-core:eq", "pgEq"),
        ])
    );
    assert_eq!(external_calls(&case, "orm-more.ts", "1"), expected_calls(&[("elsewhere", "external:drizzle-orm:eq", "eq")]));
    assert_eq!(count(&case, "SELECT COUNT(*) FROM nodes WHERE id = 'external:drizzle-orm:eq'"), "1");
}

#[test]
fn external_nodes_have_the_columns_of_the_schema() {
    let case = scanned("external_nodes_have_the_columns_of_the_schema");
    let columns = "id, type, name, file_path, line_start, line_end, summary, documentation, tags, complexity, package_id";
    let rows = case.lines(&format!(
        "SELECT {columns} FROM nodes WHERE id IN ('external:drizzle-orm:eq', 'external:express:default', 'external:zod:z.object') ORDER BY id"
    ));
    let row = |id: &str, name: &str| format!("{id} | external | {name} |  | NULL | NULL | NULL | NULL | [\"external\"] | NULL | NULL");
    assert_eq!(
        rows,
        [
            row("external:drizzle-orm:eq", "eq"),
            row("external:express:default", "express"),
            row("external:zod:z.object", "z.object"),
        ]
    );
    let other = "SELECT id FROM nodes WHERE type = 'external' AND NOT (file_path = '' AND tags = '[\"external\"]' \
                 AND COALESCE(line_start, line_end, summary, documentation, complexity, package_id) IS NULL)";
    assert_eq!(case.lines(other), Vec::<String>::new());
}

#[test]
fn member_chains_of_named_and_namespace_imports_stay_distinct() {
    let case = scanned("member_chains_of_named_and_namespace_imports_stay_distinct");
    assert_eq!(
        external_calls(&case, "validate.ts", "s.name NOT IN ('optional', 'asserted')"),
        expected_calls(&[
            ("fromNamed", "external:zod:z.object", "z.object"),
            ("deep", "external:zod:z.coerce.number", "z.coerce.number"),
            ("fromNamespace", "external:zod:object", "zed.object"),
            ("namespaceDeep", "external:zod:coerce.number", "zed.coerce.number"),
            ("namespaceItself", "external:zod:default", "zed"),
        ])
    );
    assert_eq!(case.lines("SELECT name FROM nodes WHERE id = 'external:zod:default'"), ["zod"]);
}

#[test]
fn optional_and_non_null_chains_use_the_same_node() {
    let case = scanned("optional_and_non_null_chains_use_the_same_node");
    assert_eq!(
        external_calls(&case, "validate.ts", "s.name IN ('optional', 'asserted')"),
        expected_calls(&[("optional", "external:zod:z.object", "z?.object"), ("asserted", "external:zod:z.object", "z!.object")])
    );
}

#[test]
fn default_imports_drop_the_word_default_before_a_member() {
    let case = scanned("default_imports_drop_the_word_default_before_a_member");
    assert_eq!(
        external_calls(&case, "web.ts", "1"),
        expected_calls(&[
            ("plain", "external:express:default", "express"),
            ("renamed", "external:express:default", "app"),
            ("asDefault", "external:express:default", "server"),
            ("memberOfDefault", "external:express:Router", "express.Router"),
            ("namedRouter", "external:express:Router", "Router"),
            ("deepMember", "external:express:json.parser", "express.json.parser"),
        ])
    );
}

#[test]
fn built_in_modules_lose_the_node_prefix_with_four_exceptions() {
    let case = scanned("built_in_modules_lose_the_node_prefix_with_four_exceptions");
    assert_eq!(
        external_calls(&case, "builtins.ts", "1"),
        expected_calls(&[
            ("prefixed", "external:path:join", "join"),
            ("bare", "external:path:join", "joinBare"),
            ("subpathOfBuiltin", "external:fs/promises:readFile", "readFile"),
            ("keptPrefix", "external:node:test:test", "test"),
            ("keptPrefix", "external:node:test/reporters:spec", "spec"),
            ("keptPrefix", "external:node:sea:isSea", "isSea"),
            ("keptPrefix", "external:node:sqlite:backup", "backup"),
            ("scoped", "external:@vendor/kit/extra:go", "go"),
        ])
    );
}

#[test]
fn dynamic_imports_reach_external_nodes() {
    let case = scanned("dynamic_imports_reach_external_nodes");
    assert_eq!(
        external_calls(&case, "lazy.ts", "1"),
        expected_calls(&[
            ("picked", "external:nanoid:nanoid", "nanoid"),
            ("whole", "external:nanoid:customAlphabet", "ids.customAlphabet"),
        ])
    );
}

#[test]
fn a_dynamic_import_is_not_a_call() {
    let case = scanned("a_dynamic_import_is_not_a_call");
    assert_eq!(count(&case, "SELECT COUNT(*) FROM unresolved WHERE expression = 'import'"), "0");
    assert_eq!(count(&case, "SELECT COUNT(*) FROM nodes WHERE name = 'import'"), "0");
}

#[test]
fn reexports_and_import_then_export_reach_external_nodes() {
    let case = scanned("reexports_and_import_then_export_reach_external_nodes");
    assert_eq!(
        external_calls(&case, "use-vendor.ts", "1"),
        expected_calls(&[
            ("relayed", "external:zod:z.string", "z.string"),
            ("relayed", "external:drizzle-orm:eq", "equals"),
            ("relayed", "external:express:default", "server"),
            ("relayed", "external:path:join", "join"),
        ])
    );
}

#[test]
fn an_installed_package_is_external() {
    let case = Case::new("s3_external", "an_installed_package_is_external", "s3");
    case.write("node_modules/installed-kit/package.json", "{ \"name\": \"installed-kit\", \"types\": \"index.d.ts\" }\n");
    case.write("node_modules/installed-kit/index.d.ts", "export declare function helper(): void;\n");
    case.write("src/installed.ts", "import { helper } from \"installed-kit\";\n\nexport function useInstalled(): void {\n  helper();\n}\n");
    case.scan();
    assert_eq!(external_calls(&case, "installed.ts", "1"), expected_calls(&[("useInstalled", "external:installed-kit:helper", "helper")]));
}

#[test]
fn literal_calls_reach_external_nodes_and_keep_their_fields() {
    let case = scanned("literal_calls_reach_external_nodes_and_keep_their_fields");
    let fields = "json_extract(e.metadata, '$.string_literal'), json_extract(e.metadata, '$.column_ref'), \
                  json_extract(e.metadata, '$.value_ref'), json_extract(e.metadata, '$.query_template')";
    let rows = sorted(case.lines(&format!(
        "SELECT s.name, e.type, e.target, {fields} FROM edges e JOIN nodes s ON s.id = e.source \
         WHERE s.name IN ('columns', 'raw', 'pushed') AND COALESCE({fields}) IS NOT NULL"
    )));
    assert_eq!(
        rows,
        [
            "columns | calls | external:drizzle-orm:eq | NULL | users.id | wanted | NULL",
            "pushed | calls | external:next/router:push | /pets | NULL | NULL | NULL",
            "raw | calls | external:drizzle-orm:sql | NULL | NULL | NULL | select 1",
        ]
    );
    assert_eq!(count(&case, "SELECT COUNT(*) FROM unresolved u JOIN nodes s ON s.id = u.source WHERE s.name IN ('columns', 'raw', 'pushed')"), "0");
}

#[test]
fn an_unknown_call_gives_one_row_for_each_source_and_text() {
    let case = scanned("an_unknown_call_gives_one_row_for_each_source_and_text");
    let first = case.line_of("src/unknown.ts", "mystery();");
    let again: usize = case.line_of("src/unknown.ts", "function again").parse::<usize>().expect("a number") + 1;
    assert_eq!(
        unresolved(&case, "unknown.ts", "u.expression = 'mystery'"),
        [format!("again | calls | mystery | {again} | NULL"), format!("twice | calls | mystery | {first} | NULL")]
    );
}

#[test]
fn an_import_that_a_declaration_hides_is_unknown() {
    let case = scanned("an_import_that_a_declaration_hides_is_unknown");
    assert_eq!(unknown_calls(&case, "unknown.ts", "'parameter', 'inner'"), ["inner | make", "inner | z.object", "parameter | eq"]);
    assert_eq!(external_calls(&case, "unknown.ts", "s.name IN ('parameter', 'inner')"), Vec::<String>::new());
}

#[test]
fn a_call_that_is_not_a_chain_of_identifiers_is_unknown() {
    let case = scanned("a_call_that_is_not_a_chain_of_identifiers_is_unknown");
    assert_eq!(
        unknown_calls(&case, "unknown.ts", "'chained', 'Box.save'"),
        ["Box.save | super.lost", "Box.save | this.missing", "chained | z.string().min"]
    );
    assert_eq!(
        external_calls(&case, "unknown.ts", "s.name IN ('chained', 'Box.save')"),
        expected_calls(&[("chained", "external:zod:z.string", "z.string")])
    );
}

#[test]
fn path_aliases_relative_and_hash_imports_are_never_external() {
    let case = scanned("path_aliases_relative_and_hash_imports_are_never_external");
    assert_eq!(
        unknown_calls(&case, "unknown.ts", "'aliases'"),
        ["aliases | cn", "aliases | gone", "aliases | internal", "aliases | tilde"]
    );
    let external = "SELECT id FROM nodes WHERE type = 'external' AND (id LIKE 'external:@/%' OR id LIKE 'external:~/%' \
                    OR id LIKE 'external:.%' OR id LIKE 'external:#%')";
    assert_eq!(case.lines(external), Vec::<String>::new());
}

#[test]
fn globals_require_and_export_star_are_unknown() {
    let case = scanned("globals_require_and_export_star_are_unknown");
    assert_eq!(
        unknown_calls(&case, "unknown.ts", "'globals', 'required'"),
        ["globals | console.log", "required | all.go", "required | legacy", "required | require"]
    );
    assert_eq!(unknown_calls(&case, "use-vendor.ts", "'throughStar'"), ["throughStar | starred"]);
    let external = "SELECT id FROM nodes WHERE type = 'external' AND (id LIKE 'external:legacy-kit:%' OR id LIKE 'external:star-kit:%')";
    assert_eq!(case.lines(external), Vec::<String>::new());
}

#[test]
fn no_unknown_target_creates_a_node_or_an_edge() {
    let case = scanned("no_unknown_target_creates_a_node_or_an_edge");
    let placeholders =
        "SELECT id FROM nodes WHERE id LIKE 'unresolved-call:%' OR instr(id, ':*:') > 0 OR instr(COALESCE(tags, ''), 'unresolved') > 0";
    assert_eq!(case.lines(placeholders), Vec::<String>::new());
    let dangling = format!("SELECT type, target FROM edges WHERE type IN ({SYMBOL_EDGES}) AND target NOT IN (SELECT id FROM nodes)");
    assert_eq!(case.lines(&dangling), Vec::<String>::new());
    assert_eq!(count(&case, "SELECT COUNT(*) > 0 FROM unresolved"), "1");
}

#[test]
fn renders_and_hooks_reach_repository_and_external_nodes() {
    let case = scanned("renders_and_hooks_reach_repository_and_external_nodes");
    assert_eq!(
        symbol_edges(&case, "page.tsx", "Page", "'renders', 'uses_hook'"),
        [
            "renders | external:ui-kit:Button",
            "renders | external:ui-kit:Panel",
            "renders | function:<ROOT>/src/card.tsx:Card",
            "uses_hook | external:next/navigation:useRouter",
            "uses_hook | function:<ROOT>/src/hooks.ts:useLocal",
        ]
    );
    assert_eq!(
        unresolved(&case, "page.tsx", "s.name = 'Page' AND u.type IN ('renders', 'uses_hook')"),
        ["Page | renders | Ghost | NULL | NULL", "Page | uses_hook | useMissing | NULL | NULL"]
    );
}

#[test]
fn queries_and_mutations_reach_a_node_or_a_row() {
    let case = scanned("queries_and_mutations_reach_a_node_or_a_row");
    let edges = symbol_edges(&case, "page.tsx", "Page", "'queries', 'mutates'");
    assert_eq!(edges.len(), 1, "{edges:?}");
    // The text of the name is not fixed: version 2 leaves out the first identifier.
    assert!(edges[0].starts_with("queries | external:backend-sdk:") && edges[0].ends_with("tasks.list"), "{edges:?}");
    let rows = unresolved(&case, "page.tsx", "u.type IN ('queries', 'mutates')");
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert!(rows[0].starts_with("Page | mutates | ") && rows[0].ends_with("tasks.add | NULL | NULL"), "{rows:?}");
}

#[test]
fn a_component_that_a_parameter_hides_is_unknown() {
    let case = scanned("a_component_that_a_parameter_hides_is_unknown");
    assert_eq!(symbol_edges(&case, "page.tsx", "Shadowed", "'renders'"), Vec::<String>::new());
    assert_eq!(
        unresolved(&case, "page.tsx", "s.name = 'Shadowed' AND u.type = 'renders'"),
        ["Shadowed | renders | Button | NULL | NULL", "Shadowed | renders | Card | NULL | NULL"]
    );
}

#[test]
fn unknown_literal_calls_keep_their_fields_in_the_row() {
    let case = scanned("unknown_literal_calls_keep_their_fields_in_the_row");
    let line = |needle: &str| case.line_of("src/literals.ts", needle);
    let mut expected = vec![
        format!("requested | calls | fetch | {} | NULL", line("fetch(")),
        "requested | calls | fetch | NULL | {\"string_literal\":\"/api/pets\"}".to_string(),
        format!("localRouter | calls | makeRouter | {} | NULL", line("makeRouter()")),
        format!("localRouter | calls | router.push | {} | NULL", line("\"/toys\"")),
        "localRouter | calls | router.push | NULL | {\"string_literal\":\"/toys\"}".to_string(),
        format!("localEq | calls | eq | {} | NULL", line("eq(users.id")),
        "localEq | calls | eq | NULL | {\"column_ref\":\"users.id\",\"value_ref\":\"open\"}".to_string(),
        "localSql | calls | sql | NULL | {\"query_template\":\"select 2\"}".to_string(),
    ];
    expected.sort();
    assert_eq!(unresolved(&case, "literals.ts", "1"), expected);
    assert_eq!(external_calls(&case, "literals.ts", "s.name != 'pushed'"), Vec::<String>::new());
}

/// S4: a heritage clause gives one edge or one row, never both.
#[test]
fn extends_and_implements_give_an_edge_or_a_row() {
    let case = scanned("extends_and_implements_give_an_edge_or_a_row");
    assert_eq!(unresolved(&case, "heritage.ts", "u.type IN ('extends', 'implements')"), ["Panel | implements | Absent | NULL | NULL"]);
    let edges = sorted(case.lines(
        "SELECT s.name, e.type, e.target FROM edges e JOIN nodes s ON s.id = e.source \
         WHERE e.type IN ('extends', 'implements') AND s.file_path LIKE '%/src/heritage.ts'",
    ));
    assert_eq!(
        edges,
        [
            "Button | extends | class:<ROOT>/src/heritage.ts:Base",
            "Button | implements | interface:<ROOT>/src/heritage.ts:Clickable",
            "Hoverable | extends | interface:<ROOT>/src/heritage.ts:Clickable",
            "Panel | extends | external:react:Component",
        ]
    );
    assert_eq!(case.lines("SELECT type, name FROM nodes WHERE id LIKE 'external:react:%'"), ["external | Component"]);
}

#[test]
fn a_reference_to_an_unknown_table_is_a_row() {
    let case = scanned("a_reference_to_an_unknown_table_is_a_row");
    assert_eq!(unresolved(&case, "tables.ts", "u.type = 'references'"), ["pets.owner | references | zebras | NULL | NULL"]);
    assert_eq!(count(&case, "SELECT COUNT(*) FROM edges WHERE type = 'references'"), "0");
}
