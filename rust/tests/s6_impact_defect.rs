//! S6: defect - impact must resolve a bare file name inside src/ like deps does.

#[macro_use]
mod common;

use common::{Case, Run};

fn project() -> Case {
    let case = Case::new("s6_impact_defect", "bare_filename", "");
    case.write(
        "tsconfig.json",
        "{ \"compilerOptions\": { \"strict\": true, \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n",
    );
    case.write("src/users.ts", "export function loadUser(): string {\n  return \"ok\";\n}\n");
    case.write(
        "src/app.ts",
        "import { loadUser } from \"./users\";\n\nexport function main(): string {\n  return loadUser();\n}\n",
    );
    case.scan();
    case
}

#[test]
fn impact_resolves_bare_filename_inside_src() {
    let case = project();
    // deps finds the importer by name.
    let deps = case.execute(&["deps", "graph.db", "users.ts"], Run::default());
    assert_eq!(deps.code, 0, "stdout:\n{}\nstderr:\n{}", deps.stdout, deps.stderr);
    assert!(deps.stdout.contains("app.ts"), "deps should find importer, stdout:\n{}", deps.stdout);

    // impact must also resolve users.ts (a file in src/) and show its relationships.
    let impact = case.execute(&["impact", "graph.db", "users.ts"], Run::default());
    assert_eq!(impact.code, 0, "stdout:\n{}\nstderr:\n{}", impact.stdout, impact.stderr);
    assert!(
        !impact.stdout.contains("(no relationships)"),
        "impact must not answer (no relationships) for a file that exists in src/\nstdout:\n{}\nstderr:\n{}",
        impact.stdout,
        impact.stderr
    );
    assert!(impact.stdout.contains("main"), "stdout:\n{}", impact.stdout);
    assert!(impact.stdout.contains("app.ts"), "stdout:\n{}", impact.stdout);
}

#[test]
fn impact_asks_which_file_when_two_folders_have_the_name() {
    let case = project();
    case.write("src/admin/users.ts", "export function removeUser(): void {}\n");
    let impact = case.execute(&["impact", "graph.db", "users.ts"], Run::default());
    assert_eq!(impact.code, 2, "stdout:\n{}\nstderr:\n{}", impact.stdout, impact.stderr);
    assert!(impact.stderr.contains("src/admin/users.ts") && impact.stderr.contains("src/users.ts"), "{}", impact.stderr);
}

#[test]
fn impact_resolves_a_file_name_with_the_file_prefix() {
    let case = project();
    let plain = case.execute(&["impact", "graph.db", "users.ts"], Run::default());
    let prefixed = case.execute(&["impact", "graph.db", "file:users.ts"], Run::default());
    assert_eq!(prefixed.code, 0, "stderr:\n{}", prefixed.stderr);
    assert_eq!(prefixed.stdout, plain.stdout);
}

/// Paths that name no node and no file.
const MISSING: [&str; 4] = ["lib/nothing.ts", "src/nothing.ts", "nothing.ts", "file:lib/nothing.ts"];

#[test]
fn impact_reports_a_path_that_does_not_exist_as_not_found() {
    let case = project();
    for target in MISSING {
        let text = case.execute(&["impact", "graph.db", target], Run::default());
        assert_eq!((text.code, text.stdout.as_str()), (1, "(no matches)\n"), "{target}: {}", text.stderr);
        let json = case.execute(&["impact", "graph.db", target, "--json"], Run::default());
        let expected = format!("{{\"root\":\"{target}\",\"found\":false}}\n");
        assert_eq!((json.code, json.stdout), (1, expected), "{target}: {}", json.stderr);
    }
}

#[test]
fn each_direction_reports_a_path_that_does_not_exist_as_not_found() {
    let case = project();
    for (direction, json_answer) in
        [("callers", "{\"results\":[]}\n"), ("in", "{\"results\":[]}\n"), ("out", "{\"results\":[]}\n"), ("both", "{\"node\":null}\n")]
    {
        for target in MISSING {
            let text = case.execute(&["impact", "graph.db", target, "--direction", direction], Run::default());
            assert_eq!((text.code, text.stdout.as_str()), (1, "(no matches)\n"), "{direction} {target}: {}", text.stderr);
            let json = case.execute(&["impact", "graph.db", target, "--direction", direction, "--json"], Run::default());
            assert_eq!((json.code, json.stdout.as_str()), (1, json_answer), "{direction} {target}: {}", json.stderr);
        }
    }
}

#[test]
fn impact_answers_for_a_file_on_disk_that_the_graph_does_not_know() {
    let case = project();
    // The project includes only `src`.
    case.write("lib/outside.ts", "export const outside = 1;\n");
    for target in ["lib/outside.ts", "file:lib/outside.ts"] {
        let done = case.execute(&["impact", "graph.db", target], Run::default());
        assert_eq!(done.code, 0, "{target}: {}", done.stderr);
        assert!(done.stdout.contains("(no relationships)"), "{target}: {}", done.stdout);
    }
}
