//! `verify` and `diff`.

#[macro_use]
mod common;

use common::{Case, Run};

cases! { "verify", "small";
    verify_unchanged => ["verify", "graph.db", "buildProfile"];
    verify_additive => ["verify", "graph.db", "buildProfile", "--new-sig", "(first: string, last: string, title?: string) => UserProfile"];
    verify_breaking => ["verify", "graph.db", "buildProfile", "--new-sig", "(first: string) => UserProfile"];
    verify_breaking_covered => [
        "verify", "graph.db", "buildProfile", "--new-sig", "(first: string) => UserProfile",
        "--changed", "src/profile.ts", "src/hooks/useProfile.ts",
    ];
    verify_json => ["verify", "graph.db", "buildProfile", "--new-sig", "(first: string) => UserProfile", "--json"];
    verify_depth => ["verify", "graph.db", "formatName", "--depth", "1"] ["verify", "graph.db", "formatName", "-d", "5"];
    // `AdminProfile` is in the defining file, so it counts as changed. `profile.ts` uses the type.
    verify_extender_same_file =>
        ["verify", "graph.db", "UserProfile", "--new-sig", "interface UserProfile { id: string }"]
        ["verify", "graph.db", "UserProfile", "--new-sig", "interface UserProfile { id: string }", "--changed", "src/profile.ts"];
    verify_type_unknown => ["verify", "graph.db", "AdminProfile", "--new-sig", "interface AdminProfile { id: string }"];
    verify_not_a_function => ["verify", "graph.db", "buildProfile", "--new-sig", "string"];
    verify_ambiguous => ["verify", "graph.db", "render"] ["verify", "graph.db", "render", "--json"];
    verify_file => ["verify", "graph.db", "render", "--file", "src/render/html.ts"];
    verify_unknown_symbol => ["verify", "graph.db", "zebra"] ["verify", "graph.db", "zebra", "--json"];
    verify_missing_guards => ["verify", "graph.db", "buildProfile", "--guards", "zebra.json"];
    diff_no_repository => ["diff", "graph.db", "HEAD"];
}

cases! { "verify", "";
    verify_usage =>
        ["verify"]
        ["verify", "a.db"]
        ["verify", "a.db", "x", "y"]
        ["verify", "a.db", "x", "--depth", "0"]
        ["verify", "a.db", "x", "--diff", "HEAD", "--new-sig", "() => void"]
        ["verify", "a.db", "x", "--new-sig=() => void"]
        ["verify", "a.db", "x", "--changed"]
        ["verify", "a.db", "x", "--zebra"];
    verify_empty_value =>
        ["verify", "a.db", "x", "--guards", ""]
        ["verify", "a.db", "x", "--file", ""]
        ["verify", "a.db", "x", "--new-sig", "", "--json"]
        ["verify", "a.db", "x", "--changed", ""];
    verify_usage_json => ["verify", "a.db", "--json"];
    diff_usage =>
        ["diff"]
        ["diff", "a.db"]
        ["diff", "a.db", "HEAD", "extra"]
        ["diff", "a.db", "HEAD", "--depth", "0"]
        ["diff", "a.db", "HEAD", "--json", "-j"]
        ["diff", "a.db", "HEAD", "--scope"]
        ["diff", "a.db", "HEAD", "--depth=2"];
    diff_empty_value => ["diff", "a.db", "HEAD", "--scope", ""];
}

missing_database! { "verify";
    verify_missing_database => ["verify", "missing.db", "a"] ["verify", "missing.db", "a", "--json"];
    diff_missing_database => ["diff", "missing.db", "HEAD"];
}

/// An implementor in another file is a direct caller.
#[test]
fn verify_implementors() {
    let mut case = Case::new("verify", "verify_implementors", "small");
    let source = "import type { Authenticatable } from \"./auth\";\n\nexport class Guest implements Authenticatable {\n  isAuthenticated(): boolean {\n    return false;\n  }\n}\n";
    case.write("src/guest.ts", source);
    case.scan();
    let signature = "interface Authenticatable { isAuthenticated(): string }";
    case.run(&["verify", "graph.db", "Authenticatable", "--new-sig", signature]);
    case.run(&["verify", "graph.db", "Authenticatable", "--new-sig", signature, "--changed", "src/guest.ts"]);
    case.check();
}

#[test]
fn verify_stale() {
    let mut case = Case::scanned("verify", "verify_stale", "small");
    case.append("src/service.ts", "\nexport const extra = 1;\n");
    case.run(&["verify", "graph.db", "buildProfile"]);
    case.run(&["verify", "graph.db", "buildProfile", "--json"]);
    case.run(&["verify", "graph.db", "buildProfile", "--changed", "src/service.ts"]);
    case.check();
}

/// Without git history, a changed definition has no old signature.
#[test]
fn verify_unknown_baseline() {
    let mut case = Case::scanned("verify", "verify_unknown_baseline", "small");
    case.replace("src/profile.ts", "last: string): UserProfile", "last?: string): UserProfile");
    case.run(&["verify", "graph.db", "buildProfile", "--new-sig", "(first: string) => UserProfile"]);
    case.check();
}

#[test]
fn verify_old_schema() {
    let mut case = Case::scanned("verify", "verify_old_schema", "small");
    case.sql("graph.db", "UPDATE meta SET value = replace(value, '\"5.0.0\"', '\"1.0.0\"') WHERE key = 'graph'");
    case.run(&["verify", "graph.db", "buildProfile"]);
    case.check();
}

/// `verify` never writes, so a database without write permission gives the same answer and the same bytes.
#[test]
fn verify_read_only() {
    use std::os::unix::fs::PermissionsExt as _;
    let mut case = Case::scanned("verify", "verify_read_only", "small");
    std::fs::set_permissions(case.path("graph.db"), std::fs::Permissions::from_mode(0o444)).expect("set permissions");
    let before = std::fs::read(case.path("graph.db")).expect("read the database");
    case.run(&["verify", "graph.db", "buildProfile"]);
    assert!(std::fs::read(case.path("graph.db")).expect("read the database") == before, "verify changed the database");
    case.check();
}

const GUARDS: &str = r#"{ "rules": [
  { "id": "profile-needs-types", "kind": "co-change", "when": "src/profile.ts", "require": ["src/types.ts"] },
  { "id": "profile-no-utils", "kind": "boundary", "when": "src/profile.ts", "deny": "src/utils.ts" },
  { "id": "other", "kind": "co-change", "when": "src/render/**", "require": "src/types.ts" }
] }
"#;

#[test]
fn verify_guards() {
    let mut case = Case::scanned("verify", "verify_guards", "small");
    case.write("verify-guards.json", GUARDS);
    case.run(&["verify", "graph.db", "buildProfile"]);
    case.run(&["verify", "graph.db", "buildProfile", "--json", "--guards", "verify-guards.json"]);
    case.check();
}

#[test]
fn verify_invalid_guards() {
    let mut case = Case::scanned("verify", "verify_invalid_guards", "small");
    for rules in ["{", "{}", r#"{ "rules": [{ "id": "x" }] }"#, r#"{ "rules": [{ "id": "x", "when": "a", "kind": "zebra" }] }"#] {
        case.write("verify-guards.json", rules);
        case.run(&["verify", "graph.db", "buildProfile"]);
    }
    case.check();
}

/// A repository with one commit and its graph.
fn repository(name: &'static str) -> Case {
    let case = Case::new("verify", name, "small");
    case.git_fixture();
    case.scan();
    case
}

#[test]
fn verify_diff_breaking() {
    let mut case = repository("verify_diff_breaking");
    case.replace("src/profile.ts", "last: string): UserProfile", "last: number): UserProfile");
    case.run(&["verify", "graph.db", "buildProfile", "--diff", "HEAD"]);
    case.run(&["verify", "graph.db", "buildProfile", "--diff", "HEAD", "--json"]);
    case.check();
}

#[test]
fn verify_diff_new_export() {
    let mut case = repository("verify_diff_new_export");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    case.run(&["verify", "graph.db", "added", "--diff", "HEAD"]);
    case.check();
}

#[test]
fn verify_diff_removed_export() {
    let mut case = repository("verify_diff_removed_export");
    case.replace("src/profile.ts", "export function buildProfile", "function buildProfile");
    case.run(&["verify", "graph.db", "buildProfile", "--diff", "HEAD"]);
    case.check();
}

#[test]
fn verify_bad_ref() {
    let mut case = repository("verify_bad_ref");
    case.run(&["verify", "graph.db", "buildProfile", "--diff", "zebra"]);
    case.run(&["verify", "graph.db", "buildProfile", "--diff", "HEAD..HEAD"]);
    case.check();
}

/// The baseline of a proposed signature comes from git `HEAD` when the defining file changed after the scan.
#[test]
fn verify_head_baseline() {
    let mut case = repository("verify_head_baseline");
    case.replace("src/profile.ts", "last: string): UserProfile", "last?: string): UserProfile");
    case.run(&["verify", "graph.db", "buildProfile", "--new-sig", "(first: string, last?: string) => UserProfile"]);
    case.check();
}

/// Change, add, delete, and rename files, and change one file that is not TypeScript.
fn changes(name: &'static str) -> Case {
    let case = repository(name);
    case.replace("src/utils.ts", "return `${first} ${last}`;", "return [first, last].join(\" \");");
    case.append("src/utils.ts", "\nexport function added(): void {}\n");
    case.write("src/extra.ts", "export function extra(): void {}\n");
    case.remove("src/render/html.ts");
    case.rename("src/render/text.ts", "src/render/plain.ts");
    case.append("edges.config.json", "\n");
    case.git(&["add", "-A"]);
    case
}

#[test]
fn diff_text() {
    let mut case = changes("diff_text");
    case.run(&["diff", "graph.db", "HEAD"]);
    case.check();
}

#[test]
fn diff_json() {
    let mut case = changes("diff_json");
    case.run(&["diff", "graph.db", "HEAD", "--json"]);
    case.check();
}

#[test]
fn diff_depth_and_scope() {
    let mut case = changes("diff_depth_and_scope");
    case.run(&["diff", "graph.db", "HEAD", "--depth", "3", "--scope", "src/components"]);
    case.run(&["diff", "graph.db", "HEAD", "--depth", "11", "--json"]);
    case.check();
}

#[test]
fn diff_strict() {
    let mut case = changes("diff_strict");
    case.run(&["diff", "graph.db", "HEAD", "--strict"]);
    case.check();
}

#[test]
fn diff_committed() {
    let mut case = changes("diff_committed");
    case.commit("change");
    case.append("src/types.ts", "\nexport type Later = string;\n");
    case.run(&["diff", "graph.db", "HEAD~1", "--committed"]);
    case.check();
}

#[test]
fn diff_after_scan() {
    let mut case = changes("diff_after_scan");
    case.scan();
    case.run(&["diff", "graph.db", "HEAD", "--strict"]);
    case.check();
}

#[test]
fn diff_no_changes() {
    let mut case = repository("diff_no_changes");
    case.run(&["diff", "graph.db", "HEAD"]);
    case.run(&["diff", "graph.db", "HEAD", "--json"]);
    case.check();
}

#[test]
fn diff_bad_ref() {
    let mut case = repository("diff_bad_ref");
    case.run(&["diff", "graph.db", "zebra"]);
    case.run(&["diff", "graph.db", "-"]);
    case.check();
}

#[test]
fn verify_memory_limit() {
    let mut case = Case::scanned("verify", "verify_memory_limit", "small");
    let limit = Run { env: &[("REPO_GRAPH_MAX_RSS_MB", "much")], ..Run::default() };
    case.run_with(&["verify", "graph.db", "buildProfile"], limit);
    case.check();
}
