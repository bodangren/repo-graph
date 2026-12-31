//! `explore`, `impact`, `affected`, and `audit`.

#[macro_use]
mod common;

use common::{Case, Run};

cases! { "analysis", "small";
    explore_table => ["explore", "graph.db", "buildProfile"];
    explore_json => ["explore", "graph.db", "profile", "--json", "--limit", "2"];
    explore_source => ["explore", "graph.db", "formatName", "--include-source"];
    explore_value_invalid =>
        ["explore", "graph.db", "formatName", "--limit", "1.5"]
        ["explore", "graph.db", "formatName", "--limit", "abc", "--json"]
        ["explore", "graph.db", "formatName", "--limit", "-1"]
        ["explore", "graph.db", "formatName", "--depth", "0.5"];
    impact_depth_invalid =>
        ["impact", "graph.db", "formatName", "--depth", "1.5"]
        ["impact", "graph.db", "formatName", "--depth", "abc", "--json"];
    affected_depth_invalid =>
        ["affected", "graph.db", "src/utils.ts", "--depth", "abc"]
        ["affected", "graph.db", "src/utils.ts", "--depth", "-1", "--tests-only"]
        ["affected", "graph.db", "src/utils.ts", "--depth", "1.5", "--json"]
        ["affected", "graph.db", "src/utils.ts", "--depth", ""];
    affected_filter_without_value =>
        ["affected", "graph.db", "src/utils.ts", "--filter"]
        ["affected", "graph.db", "src/utils.ts", "--filter", "--tests-only"]
        ["affected", "graph.db", "src/utils.ts", "--filter", "", "--json"]
        ["affected", "graph.db", "src/utils.ts", "--filter=*components*"];
    analysis_option_forms =>
        ["affected", "graph.db", "src/utils.ts", "--depth=1"]
        ["affected", "graph.db", "--zebra=1", "src/utils.ts"]
        ["explore", "graph.db", "formatName", "--limit=1"]
        ["audit", "graph.db", "--docs=true"];
    impact_edge_type_without_value =>
        ["impact", "graph.db", "formatName", "--edge-type"]
        ["impact", "graph.db", "formatName", "--edge-type", "--json"]
        ["impact", "graph.db", "formatName", "--edge-type", ""]
        ["impact", "graph.db", "formatName", "--edge-type=calls"];
    explore_depth_zero => ["explore", "graph.db", "formatName", "--depth", "0"];
    explore_none => ["explore", "graph.db", "zebra"] ["explore", "graph.db", "zebra", "--json"];

    impact_function => ["impact", "graph.db", "buildProfile"];
    impact_file => ["impact", "graph.db", "src/utils.ts"];
    impact_json => ["impact", "graph.db", "function:formatName", "--json"];
    impact_depth => ["impact", "graph.db", "formatName", "--depth", "1"];
    impact_edge_type => ["impact", "graph.db", "formatName", "--edge-type", "calls"];
    impact_source => ["impact", "graph.db", "describeProfile", "--include-source"];
    impact_component => ["impact", "graph.db", "src/components/Avatar.tsx"];
    impact_schema => ["impact", "graph.db", "profileSchema"];
    impact_ambiguous => ["impact", "graph.db", "render"] ["impact", "graph.db", "render", "--json"];
    impact_unknown => ["impact", "graph.db", "zebra"] ["impact", "graph.db", "zebra", "--json"];
    impact_unknown_file => ["impact", "graph.db", "src/zebra.ts"];

    affected_table => ["affected", "graph.db", "src/utils.ts"];
    affected_json => ["affected", "graph.db", "src/profile.ts", "--json"];
    affected_depth => ["affected", "graph.db", "src/utils.ts", "--depth", "1"] ["affected", "graph.db", "src/utils.ts", "--depth", "6"];
    affected_tests_only => ["affected", "graph.db", "src/utils.ts", "--tests-only"] ["affected", "graph.db", "src/utils.ts", "--tests-only", "--json"];
    affected_filter => ["affected", "graph.db", "src/utils.ts", "--filter", "*components*"];
    affected_filter_invalid =>
        ["affected", "graph.db", "src/utils.ts", "--filter", "?"]
        ["affected", "graph.db", "src/zebra.ts", "--filter", "a???", "--json"];
    affected_unknown_file => ["affected", "graph.db", "src/zebra.ts"];
    affected_outside_root => ["affected", "graph.db", "../zebra.ts", "src/types.ts"];
    affected_nothing => ["affected", "graph.db"];

    audit_table => ["audit", "graph.db"];
    audit_json => ["audit", "graph.db", "--json"];
    audit_docs => ["audit", "graph.db", "--docs"];
    audit_docs_internal => ["audit", "graph.db", "--docs", "--include-internal", "--json"];
}

cases! { "analysis", "workspace";
    impact_packages => ["impact", "graph.db", "countSides"] ["impact", "graph.db", "countSides", "--from-package=app"] ["impact", "graph.db", "countSides", "--to-package=app"];
    explore_workspace => ["explore", "graph.db", "formatTitle"];
}

cases! { "analysis", "contracts";
    audit_contracts => ["audit", "graph.db"];
    audit_contracts_json => ["audit", "graph.db", "--json"];
    impact_contract => ["impact", "graph.db", "http:GET /api/users"];
}

cases! { "analysis", "";
    explore_usage => ["explore", "missing.db"];
    impact_usage => ["impact", "missing.db"];
    affected_usage => ["affected"] ["affected", "--stdin"] ["affected", "missing.db", "--depth"];
    audit_usage => ["audit"];
}

missing_database! { "analysis";
    explore_missing_database => ["explore", "missing.db", "a"] ["explore", "missing.db", "a", "--json"];
    impact_missing_database => ["impact", "missing.db", "a"] ["impact", "missing.db", "a", "--json"];
    affected_missing_database => ["affected", "missing.db", "src/a.ts"] ["affected", "missing.db", "src/a.ts", "--json"];
    audit_missing_database => ["audit", "missing.db"] ["audit", "missing.db", "--json"];
}

#[test]
fn affected_stdin() {
    let mut case = Case::scanned("analysis", "affected_stdin", "small");
    let options = Run { stdin: Some("src/utils.ts\n\n  src/schema.ts  \n"), ..Run::default() };
    case.run_with(&["affected", "graph.db", "--stdin"], options);
    case.check();
}

/// Change one file and delete another after the scan.
fn stale(name: &'static str) -> Case {
    let case = Case::scanned("analysis", name, "small");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    case.remove("src/service.ts");
    case
}

#[test]
fn explore_stale() {
    let mut case = stale("explore_stale");
    case.run(&["explore", "graph.db", "--no-refresh", "formatName", "--limit", "1"]);
    case.run(&["explore", "graph.db", "--no-refresh", "formatName", "--limit", "1", "--json"]);
    case.check();
}

#[test]
fn impact_stale() {
    let mut case = stale("impact_stale");
    case.run(&["impact", "graph.db", "--no-refresh", "formatName"]);
    case.run(&["impact", "graph.db", "--no-refresh", "formatName", "--depth", "1", "--json"]);
    case.check();
}

#[test]
fn stale_json_freshness() {
    let mut case = stale("stale_json_freshness");
    case.run(&["stats", "graph.db", "--no-refresh", "--json"]);
    case.run(&["inspect", "graph.db", "--no-refresh", "formatName", "--json"]);
    case.check();
}

#[test]
fn audit_stale() {
    let mut case = Case::scanned("analysis", "audit_stale", "small");
    case.replace("src/profile.ts", "function unusedHelper", "function renamedHelper");
    case.remove("src/hooks/useProfile.ts");
    case.run(&["audit", "graph.db", "--no-refresh"]);
    case.run(&["audit", "graph.db", "--no-refresh", "--json"]);
    case.check();
}

#[test]
fn audit_clean() {
    let mut case = Case::new("analysis", "audit_clean", "");
    case.write("tsconfig.json", "{ \"include\": [\"src/**/*\"] }\n");
    case.write("src/a.ts", "/** Do nothing. */\nexport function idle(): void {}\n");
    case.scan();
    case.run(&["audit", "graph.db", "--docs"]);
    case.check();
}

#[test]
fn audit_contracts_not_initialized() {
    let mut case = Case::new("analysis", "audit_contracts_not_initialized", "");
    case.prepare(&["init", "graph.db"]);
    case.run(&["audit", "graph.db"]);
    case.run(&["audit", "graph.db", "--json"]);
    case.check();
}

/// No command prints the text of a `.env*` file. Names and line numbers stay.
#[test]
fn env_file_text() {
    let mut case = Case::new("analysis", "env_file_text", "");
    case.write("src/app.ts", "export function readKey(): string {\n  return process.env.API_KEY ?? '';\n}\n");
    for file in [".env", ".env.example", ".env.local", ".env.production", ".envrc", "web/.env"] {
        case.write(file, "API_KEY=canary-value\n");
    }
    // A link has the text of the file that it leads to.
    case.link("src/linked.ts", "../.env");
    // A `.env*` script that the configuration names.
    case.write(".env.config.ts", "export function envShape({ a = 'canary-default' }: { a?: string } = {}): string {\n  return a;\n}\n");
    case.write("tsconfig.json", r#"{ "files": ["src/app.ts", "src/linked.ts", ".env.config.ts"] }"#);
    case.run(&["scan", ".", "graph.db", "--include=.env*", "--include=web/.env"]);

    case.run(&["explore", "graph.db", ".env", "--include-source"]);
    case.run(&["explore", "graph.db", ".env", "--include-source", "--json"]);
    case.run(&["explore", "graph.db", "linked.ts", "--include-source"]);
    case.run(&["impact", "graph.db", "env:API_KEY", "--include-source"]);
    case.run(&["impact", "graph.db", ".env.local", "--include-source", "--json"]);
    case.run(&["impact", "graph.db", "src/linked.ts", "--include-source"]);
    case.run(&["explore", "graph.db", "envShape", "--include-source"]);
    case.run(&["impact", "graph.db", "envShape", "--include-source", "--json"]);

    // The reason of a change quotes the parameters.
    case.git_fixture();
    case.replace(".env.config.ts", " = {}", "");
    case.run(&["verify", "graph.db", "envShape", "--diff", "HEAD"]);
    case.run(&["verify", "graph.db", "envShape", "--diff", "HEAD", "--json"]);

    // A JSON parse error repeats words of the text.
    case.write(".env.token", "canarytoken\n");
    case.run(&["scan", ".", "other.db", "--config=.env.token"]);
    case.link("build-graph.config.json", ".env.token");
    case.run(&["scan", ".", "other.db"]);
    case.remove("build-graph.config.json");
    case.link("benchmark/baseline.json", "../.env.token");
    case.run(&["benchmark", "--files", "10", "--output", "report.json"]);

    let transcript = case.transcript();
    assert!(!transcript.contains("canary"), "a command printed the text of a .env file:\n{transcript}");
    case.check();
}
