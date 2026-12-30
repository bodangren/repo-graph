//! S2: calls reach their real target.

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;

fn scanned_s2(name: &'static str) -> Case {
    let case = Case::new("s2_resolution", name, "s2");
    case.link("node_modules/@s2/lib", "../../packages/lib");
    case.link("node_modules/@s2/nosrc", "../../packages/nosrc");
    case.link("node_modules/@s2/sub", "../../packages/sub");
    case.scan();
    case
}

fn query_json(case: &Case, sql: &str) -> Vec<Value> {
    let done = case.execute(&["query", "--json", "graph.db", sql], Run::default());
    assert_eq!(done.code, 0, "query failed: {}{}", done.stdout, done.stderr);
    serde_json::from_str(&done.stdout).expect("json")
}

fn calls_from(case: &Case, file_pattern: &str) -> Vec<Value> {
    query_json(case, &format!(
        "SELECT c.name AS caller, t.name AS callee, t.file_path AS callee_file, \
         json_extract(e.metadata,'$.rule') AS rule, \
         json_extract(e.metadata,'$.mapped_source') AS mapped, \
         json_extract(e.metadata,'$.expression') AS expr \
         FROM edges e JOIN nodes c ON c.id=e.source JOIN nodes t ON t.id=e.target \
         WHERE e.type='calls' AND c.file_path LIKE '%/{file_pattern}' \
         ORDER BY c.name, expr, t.name, t.file_path"
    ))
}

fn assert_call(rows: &[Value], caller: &str, expr: &str, callee: &str, callee_file_suffix: &str, rule: &str, mapped: bool) {
    let found = rows.iter().find(|r| {
        r["caller"].as_str() == Some(caller)
            && r["expr"].as_str() == Some(expr)
            && r["callee"].as_str() == Some(callee)
            && r["callee_file"].as_str().map(|p| p.ends_with(callee_file_suffix)).unwrap_or(false)
    });
    let Some(row) = found else {
        panic!("missing call {caller} -> {expr} => {callee} ({callee_file_suffix}, rule={rule}). Rows: {}", serde_json::to_string_pretty(rows).unwrap());
    };
    assert_eq!(row["rule"].as_str(), Some(rule), "rule for {caller}->{expr}: {row}");
    let mapped_val = row["mapped"].as_i64().unwrap_or(0) == 1 || row["mapped"].as_bool().unwrap_or(false);
    assert_eq!(mapped_val, mapped, "mapped_source for {caller}->{expr}: {row}");
}

/// The call has no edge, and its text is in `unresolved`.
fn assert_unresolved(case: &Case, rows: &[Value], caller: &str, expr: &str) {
    let edges: Vec<_> = rows.iter().filter(|r| r["caller"].as_str() == Some(caller) && r["expr"].as_str() == Some(expr)).collect();
    assert!(edges.is_empty(), "expected no edge for {caller}->{expr}: {}", serde_json::to_string_pretty(&edges).unwrap());
    let found = query_json(case, &format!(
        "SELECT u.expression FROM unresolved u JOIN nodes c ON c.id=u.source \
         WHERE u.type='calls' AND c.name='{caller}' AND u.expression='{expr}'"
    ));
    assert_eq!(found.len(), 1, "one row for {caller}->{expr}");
}

#[test]
fn workspace_named_reexport() {
    let case = scanned_s2("workspace_named_reexport");
    let rows = calls_from(&case, "use-workspace.ts");
    assert_call(&rows, "callGreet", "greet", "greet", "/packages/lib/src/greet.ts", "reexport_named", true);
}

#[test]
fn workspace_default_export() {
    let case = scanned_s2("workspace_default_export");
    let rows = calls_from(&case, "use-default.ts");
    // `export { default as defaultGreet } from "./default-fn"` uses reexport_named and default_export.
    // The total order puts reexport_named first.
    assert_call(&rows, "callDefault", "defaultGreet", "defaultGreet", "/packages/lib/src/default-fn.ts", "reexport_named", true);
}

#[test]
fn default_import_under_another_name() {
    let case = scanned_s2("default_import_under_another_name");
    let rows = calls_from(&case, "use-total.ts");
    assert_call(&rows, "callTotal", "sum", "total", "/packages/app/src/total.ts", "default_export", false);
}

#[test]
fn workspace_object_member() {
    let case = scanned_s2("workspace_object_member");
    let rows = calls_from(&case, "use-object.ts");
    // Spec: points to the method, or to the object if the method is not known.
    // logger is an exported const object (variable node). warn/info methods are not
    // extracted as nodes, so target is the logger object node.
    assert_call(&rows, "callLogger", "logger.warn", "logger", "/packages/lib/src/logger.ts", "object_member", true);
    assert_call(&rows, "callLogger", "logger.info", "logger", "/packages/lib/src/logger.ts", "object_member", true);
}

#[test]
fn workspace_exported_value() {
    let case = scanned_s2("workspace_exported_value");
    let rows = calls_from(&case, "use-value.ts");
    // join is an exported const (not a function node) - needs variable node.
    // The barrel re-exports it by name, and reexport_named comes before exported_value.
    assert_call(&rows, "callJoin", "join", "join", "/packages/lib/src/value.ts", "reexport_named", true);
}

#[test]
fn direct_exported_value() {
    let case = scanned_s2("direct_exported_value");
    let rows = calls_from(&case, "use-glue.ts");
    assert_call(&rows, "callGlue", "glue", "glue", "/packages/app/src/joiner.ts", "exported_value", false);
}

#[test]
fn reexport_star_and_cycle() {
    let case = scanned_s2("reexport_star_and_cycle");
    let rows = calls_from(&case, "use-cycle.ts");
    assert_call(&rows, "callCycle", "fromA", "fromA", "/packages/lib/src/cycle-a.ts", "reexport_star", true);
    assert_call(&rows, "callCycle", "fromB", "fromB", "/packages/lib/src/cycle-b.ts", "reexport_star", true);
}

#[test]
fn import_then_export() {
    let case = scanned_s2("import_then_export");
    let rows = calls_from(&case, "use-pass-on.ts");
    // hello is imported then exported (pass-on.ts) then re-exported by index.
    // Total order picks import_then_export over reexport_named.
    assert_call(&rows, "callHello", "hello", "greet", "/packages/lib/src/greet.ts", "import_then_export", true);
}

#[test]
fn namespace_import() {
    let case = scanned_s2("namespace_import");
    let rows = calls_from(&case, "use-namespace.ts");
    // import * as lib from "@s2/lib"; lib.greet(...)
    // Total order picks namespace_member (call-site shape) over reexport_named.
    assert_call(&rows, "callNamespace", "lib.greet", "greet", "/packages/lib/src/greet.ts", "namespace_member", true);
}

#[test]
fn dynamic_import_namespace() {
    let case = scanned_s2("dynamic_import_namespace");
    let rows = calls_from(&case, "use-dynamic.ts");
    // const mod = await import("@s2/lib"); mod.greet(...)
    // Total order picks dynamic_import over reexport_named.
    assert_call(&rows, "callDynamic", "mod.greet", "greet", "/packages/lib/src/greet.ts", "dynamic_import", true);
}

#[test]
fn dynamic_import_destruct() {
    let case = scanned_s2("dynamic_import_destruct");
    let rows = calls_from(&case, "use-dynamic-destruct.ts");
    // const { greet } = await import("@s2/lib"); greet(...)
    // Total order picks dynamic_import over reexport_named.
    assert_call(&rows, "callDynamicDestruct", "greet", "greet", "/packages/lib/src/greet.ts", "dynamic_import", true);
}

#[test]
fn local_new_instance() {
    let case = scanned_s2("local_new_instance");
    let rows = calls_from(&case, "use-local-instance.ts");
    assert_call(&rows, "callMailer", "own.send", "Mailer.send", "/packages/app/src/mailer.ts", "local_new_instance", false);
}

#[test]
fn local_new_instance_unknown_method_stays_unresolved() {
    let case = scanned_s2("local_new_instance_unknown_method_stays_unresolved");
    let rows = calls_from(&case, "use-local-unknown.ts");
    assert_unresolved(&case, &rows, "callUnknownMethod", "own.flush");
}

#[test]
fn imported_instance_member() {
    let case = scanned_s2("imported_instance_member");
    let rows = calls_from(&case, "use-instance.ts");
    // A known method is the target. For an unknown method, the target is the object.
    assert_call(&rows, "callInstance", "mailer.send", "Mailer.send", "/packages/app/src/mailer.ts", "object_member", false);
    assert_call(&rows, "callInstance", "mailer.flush", "mailer", "/packages/app/src/mail-service.ts", "object_member", false);
}

#[test]
fn shadowed_object_and_longer_chain_stay_unresolved() {
    let case = scanned_s2("shadowed_object_and_longer_chain_stay_unresolved");
    let rows = calls_from(&case, "negative-objects.ts");
    // A parameter hides the import.
    assert_unresolved(&case, &rows, "callShadowedObject", "logger.warn");
    // `holder.logger` is not the imported `logger`.
    assert_unresolved(&case, &rows, "callOtherMember", "holder.logger.warn");
}

#[test]
fn ambiguous_star_export() {
    let case = scanned_s2("ambiguous_star_export");
    let rows = calls_from(&case, "use-ambig.ts");
    // Two star branches export `clash` with no explicit winner: must stay unresolved.
    let bad: Vec<_> = rows.iter().filter(|r| {
        r["caller"].as_str() == Some("callAmbig")
            && r["expr"].as_str() == Some("clash")
            && r["callee_file"].as_str().map(|p| !p.is_empty()).unwrap_or(false)
    }).collect();
    assert!(bad.is_empty(), "ambiguous clash resolved to a real target: {bad:?}\nall: {}", serde_json::to_string_pretty(&rows).unwrap());
}

#[test]
fn same_name_different_file() {
    let case = scanned_s2("same_name_different_file");
    let rows = calls_from(&case, "same-name.ts");
    // Local greet() must resolve to local greet, not lib greet.
    let found = rows.iter().find(|r| r["caller"].as_str() == Some("callOwnGreet") && r["expr"].as_str() == Some("greet"));
    let Some(row) = found else {
        panic!("missing local call resolution. Rows: {}", serde_json::to_string_pretty(&rows).unwrap());
    };
    assert!(row["callee_file"].as_str().unwrap_or("").ends_with("/packages/app/src/same-name.ts"), "wrong target: {row}");
}

#[test]
fn shadowed_import() {
    let case = scanned_s2("shadowed_import");
    let rows = calls_from(&case, "negatives.ts");
    // Parameter named `greet` shadows the import; call must not resolve to lib greet.
    let bad: Vec<_> = rows.iter().filter(|r| {
        r["caller"].as_str() == Some("callShadowed")
            && r["expr"].as_str() == Some("greet")
            && r["callee_file"].as_str().map(|p| p.contains("/lib/src/greet.ts")).unwrap_or(false)
    }).collect();
    assert!(bad.is_empty(), "shadowed call resolved to imported greet: {bad:?}");
}

#[test]
fn local_same_name_no_cross_file() {
    let case = scanned_s2("local_same_name_no_cross_file");
    // use-workspace.ts imports greet from lib; must resolve to lib, not app/same-name.ts.
    let rows = calls_from(&case, "use-workspace.ts");
    let bad: Vec<_> = rows.iter().filter(|r| {
        r["expr"].as_str() == Some("greet")
            && r["callee_file"].as_str().map(|p| p.contains("same-name.ts")).unwrap_or(false)
    }).collect();
    assert!(bad.is_empty(), "cross-file same-name steal: {bad:?}\nall: {}", serde_json::to_string_pretty(&rows).unwrap());
}

#[test]
fn combined_chain_app_reexport_workspace_second_file() {
    // Baseline shape: app module re-exports from a workspace package that re-exports from a second file.
    let case = scanned_s2("combined_chain_app_reexport_workspace_second_file");
    let rows = calls_from(&case, "use-app-reexport.ts");
    assert_call(&rows, "callReexported", "greet", "greet", "/packages/lib/src/greet.ts", "reexport_named", true);
}

#[test]
fn combined_chain_app_import_then_export_workspace() {
    // Same baseline shape through import-then-export.
    let case = scanned_s2("combined_chain_app_import_then_export_workspace");
    let rows = calls_from(&case, "use-app-pass-on.ts");
    assert_call(&rows, "callPassed", "hello", "greet", "/packages/lib/src/greet.ts", "import_then_export", true);
}

#[test]
fn workspace_subpath_and_pattern_exports() {
    let case = scanned_s2("workspace_subpath_and_pattern_exports");
    let rows = calls_from(&case, "use-subpath.ts");
    assert_call(&rows, "callSubpath", "utilFn", "utilFn", "/packages/sub/src/util.ts", "workspace_source", true);
    assert_call(&rows, "callSubpath", "flagFn", "flagFn", "/packages/sub/src/features/flag.ts", "workspace_source", true);
}

#[test]
fn workspace_imports_edge_points_to_source() {
    // Story S2: imports and calls resolve to the source file and symbol.
    let case = scanned_s2("workspace_imports_edge_points_to_source");
    let rows = query_json(&case, "SELECT n.file_path AS source_file, e.target AS target, e.metadata FROM edges e JOIN nodes n ON n.id = e.source WHERE e.type='imports' AND n.file_path LIKE '%/use-workspace.ts' AND e.target LIKE '%packages/lib%' ORDER BY e.target");
    assert!(!rows.is_empty(), "no import edge found for use-workspace.ts -> lib");
    for row in &rows {
        let target = row["target"].as_str().unwrap_or("");
        assert!(target.contains("/packages/lib/src/"), "import edge should point to source, got: {row}");
        assert!(!target.contains("/dist/"), "import edge must not point to dist: {row}");
    }
}

#[test]
fn workspace_no_source_keeps_declaration_target() {
    // No source file matches the declaration export; keep declaration file as target.
    let case = scanned_s2("workspace_no_source_keeps_declaration_target");
    let rows = calls_from(&case, "use-nosrc.ts");
    // No configuration lists dist/index.d.ts, so the graph has no `ghost` symbol to point to.
    // The import keeps the declaration file as its target, and the call gets no target.
    assert_unresolved(&case, &rows, "callGhost", "ghost");
    let imports = query_json(&case, "SELECT e.target AS target FROM edges e JOIN nodes s ON s.id=e.source \
        WHERE e.type='imports' AND s.file_path LIKE '%/use-nosrc.ts'");
    assert_eq!(imports.len(), 1, "{imports:?}");
    let target = imports[0]["target"].as_str().unwrap_or("");
    assert!(target.ends_with("/packages/nosrc/dist/index.d.ts"), "unexpected import target: {target}");
}

fn setup_s2_links(case: &Case) {
    case.link("node_modules/@s2/lib", "../../packages/lib");
    case.link("node_modules/@s2/nosrc", "../../packages/nosrc");
    case.link("node_modules/@s2/sub", "../../packages/sub");
}

#[test]
fn update_changed_reexport_source_equals_full_scan() {
    // NFR-2: changing a re-exported source file must give same rows as full scan.
    let case = Case::new("s2_resolution", "update_changed_reexport_source_equals_full_scan", "s2");
    setup_s2_links(&case);
    case.scan();
    case.write("packages/lib/src/greet.ts", "export function greet(name: string): string {\n  return name + \"!\";\n}\n");
    let done = case.execute(&["update", "graph.db", "--json", "packages/lib/src/greet.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
    // After update, the resolved call must still point at source greet.
    let rows = calls_from(&case, "use-workspace.ts");
    assert_call(&rows, "callGreet", "greet", "greet", "/packages/lib/src/greet.ts", "reexport_named", true);
}

#[test]
fn update_changed_barrel_equals_full_scan() {
    // NFR-2: changing a barrel (re-export hub) must give same rows as full scan.
    let case = Case::new("s2_resolution", "update_changed_barrel_equals_full_scan", "s2");
    setup_s2_links(&case);
    case.scan();
    // Add a comment-only change to the barrel; re-export structure remains.
    case.write("packages/lib/src/index.ts", "export { greet } from \"./greet\";\nexport { default as defaultGreet } from \"./default-fn\";\nexport { logger } from \"./logger\";\nexport { join } from \"./value\";\nexport * from \"./cycle-a\";\nexport { hello } from \"./pass-on\";\nexport { clash } from \"./ambig-barrel\";\n// barrel touched\n");
    let done = case.execute(&["update", "graph.db", "--json", "packages/lib/src/index.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
    let rows = calls_from(&case, "use-workspace.ts");
    assert_call(&rows, "callGreet", "greet", "greet", "/packages/lib/src/greet.ts", "reexport_named", true);
}

#[test]
fn update_moved_barrel_name_equals_full_scan() {
    // NFR-2: the barrel now takes `greet` from another file. Only the barrel is in the update.
    let case = Case::new("s2_resolution", "update_moved_barrel_name_equals_full_scan", "s2");
    setup_s2_links(&case);
    case.scan();
    case.replace("packages/lib/src/index.ts", "export { greet } from \"./greet\";", "export { greet } from \"./greet-formal\";");
    let done = case.execute(&["update", "graph.db", "--json", "packages/lib/src/index.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
    let moved = "/packages/lib/src/greet-formal.ts";
    assert_call(&calls_from(&case, "use-workspace.ts"), "callGreet", "greet", "greet", moved, "reexport_named", true);
    // Two barrels lie between this caller and the declaration.
    assert_call(&calls_from(&case, "use-app-reexport.ts"), "callReexported", "greet", "greet", moved, "reexport_named", true);
    assert_call(&calls_from(&case, "use-dynamic.ts"), "callDynamic", "mod.greet", "greet", moved, "dynamic_import", true);
}

#[test]
fn update_new_method_of_an_instance_equals_full_scan() {
    // NFR-2: the class gains the method that the caller of the instance already calls.
    let case = Case::new("s2_resolution", "update_new_method_of_an_instance_equals_full_scan", "s2");
    setup_s2_links(&case);
    case.scan();
    case.replace("packages/app/src/mailer.ts", "  send(to: string): string {", "  flush(): void {}\n  send(to: string): string {");
    let done = case.execute(&["update", "graph.db", "--json", "packages/app/src/mailer.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
    let rows = calls_from(&case, "use-instance.ts");
    assert_call(&rows, "callInstance", "mailer.flush", "Mailer.flush", "/packages/app/src/mailer.ts", "object_member", false);
}

#[test]
fn update_moved_package_export_equals_full_scan() {
    // NFR-2: `exports` now points to another built file. Only package.json is in the update.
    let case = Case::new("s2_resolution", "update_moved_package_export_equals_full_scan", "s2");
    setup_s2_links(&case);
    case.scan();
    case.replace("packages/lib/package.json", "\".\": { \"types\": \"./dist/index.d.ts\"", "\".\": { \"types\": \"./dist/greet-formal.d.ts\"");
    let done = case.execute(&["update", "graph.db", "--json", "packages/lib/package.json"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
    let rows = calls_from(&case, "use-workspace.ts");
    assert_call(&rows, "callGreet", "greet", "greet", "/packages/lib/src/greet-formal.ts", "workspace_source", true);
}

#[test]
fn update_changed_package_export_equals_full_scan() {
    // NFR-2: changing package exports/types mapping must give same rows as full scan.
    let case = Case::new("s2_resolution", "update_changed_package_export_equals_full_scan", "s2");
    setup_s2_links(&case);
    case.scan();
    // Touch package.json but keep the same mapping.
    case.write("packages/lib/package.json", "{\n  \"name\": \"@s2/lib\",\n  \"version\": \"1.0.1\",\n  \"types\": \"./dist/index.d.ts\",\n  \"exports\": { \".\": { \"types\": \"./dist/index.d.ts\", \"default\": \"./dist/index.js\" } }\n}\n");
    let done = case.execute(&["update", "graph.db", "--json", "packages/lib/package.json", "packages/lib/src/greet.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
    let rows = calls_from(&case, "use-workspace.ts");
    assert_call(&rows, "callGreet", "greet", "greet", "/packages/lib/src/greet.ts", "reexport_named", true);
}

#[test]
fn update_file_outside_tsconfig_equals_full_scan() {
    // Recorded NFR-2 case: `update` adds a file that no tsconfig.json lists,
    // while a full scan skips it. Desired end state: same rows as full scan.
    let case = Case::new("s2_resolution", "update_file_outside_tsconfig_equals_full_scan", "s2");
    setup_s2_links(&case);
    case.scan();
    // File outside packages/*/src include patterns.
    case.write("packages/app/orphan.ts", "export function orphan(): string { return \"x\"; }\n");
    let done = case.execute(&["update", "graph.db", "--json", "packages/app/orphan.ts"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    case.assert_equals_full_scan("graph.db");
}
