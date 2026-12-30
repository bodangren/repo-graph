//! S3: a call into a package of the repository reaches its source, or is unresolved; it is never external.
//! Expected output is written from the resolution rules.

#[macro_use]
mod common;

use common::{Case, Run};
use serde_json::Value;

/// The build writes `dist` from `src`.
const BUILD: &str = "{ \"compilerOptions\": { \"outDir\": \"./dist\", \"rootDir\": \"./src\" }, \"include\": [\"src\"] }\n";
/// The editor configuration reaches into other packages, so its `rootDir` is not the one of the build.
const WIDE: &str = "{ \"compilerOptions\": { \"outDir\": \"./dist\", \"rootDir\": \"..\" }, \"include\": [\"src\"] }\n";
/// A configuration that builds nothing.
const PLAIN: &str = "{ \"compilerOptions\": { \"strict\": true }, \"include\": [\"src\"] }\n";

const MAIN: &str = "import { eq, make } from \"lib\";\nimport { extra } from \"lib/extra\";\nimport { third } from \"orm\";\n\n\
                    export function main(): void {\n  make();\n  eq();\n  extra();\n  third();\n}\n";

const PASSED: &str = "export { make as again } from \"lib\";\n";
const LATE: &str = "import { again } from \"./passed\";\n\nexport async function late(): Promise<void> {\n  \
                    const { make } = await import(\"lib\");\n  make();\n  again();\n}\n";

/// An application that uses the package `lib`, whose `exports` name built files. No link and no `dist` yet.
fn workspace(name: &'static str, config: &str, build: Option<&str>) -> Case {
    let case = Case::new("s3_workspace", name, "");
    case.write("package.json", "{ \"name\": \"root\", \"private\": true, \"workspaces\": [\"apps/*\", \"packages/*\"] }\n");
    case.write("apps/web/package.json", "{ \"name\": \"web\" }\n");
    case.write(
        "apps/web/tsconfig.json",
        "{ \"compilerOptions\": { \"module\": \"esnext\", \"moduleResolution\": \"bundler\" }, \"include\": [\"src\"] }\n",
    );
    case.write("apps/web/src/main.ts", MAIN);
    case.write("apps/web/src/passed.ts", PASSED);
    case.write("apps/web/src/late.ts", LATE);
    case.write(
        "packages/lib/package.json",
        "{ \"name\": \"lib\", \"type\": \"module\", \"exports\": { \
         \".\": { \"types\": \"./dist/index.d.ts\", \"default\": \"./dist/index.js\" }, \
         \"./extra\": { \"types\": \"./dist/extra.d.ts\", \"default\": \"./dist/extra.js\" } } }\n",
    );
    case.write("packages/lib/tsconfig.json", config);
    if let Some(build) = build {
        case.write("packages/lib/tsconfig.build.json", build);
    }
    case.write("packages/lib/src/index.ts", "export function make(): void {}\nexport { eq } from \"orm\";\n");
    case.write("packages/lib/src/extra.ts", "export function extra(): void {}\n");
    case
}

fn link(case: &Case) {
    case.link("node_modules/lib", "../packages/lib");
}

fn build_dist(case: &Case) {
    case.write("packages/lib/dist/index.js", "export function make() {}\n");
    case.write("packages/lib/dist/index.d.ts", "export declare function make(): void;\nexport { eq } from \"orm\";\n");
    case.write("packages/lib/dist/extra.js", "export function extra() {}\n");
    case.write("packages/lib/dist/extra.d.ts", "export declare function extra(): void;\n");
}

/// The call targets of one function, without the directory of the case.
fn calls(case: &Case, function: &str) -> Vec<String> {
    let mut targets = case.lines(&format!(
        "SELECT DISTINCT e.target FROM edges e JOIN nodes s ON s.id = e.source WHERE e.type = 'calls' AND s.name = '{function}'"
    ));
    targets.iter_mut().for_each(|target| *target = target.replace("<ROOT>/", ""));
    targets.sort();
    targets
}

fn unknown(case: &Case, function: &str) -> Vec<String> {
    let mut names = case.lines(&format!(
        "SELECT u.expression FROM unresolved u JOIN nodes s ON s.id = u.source WHERE u.type = 'calls' AND s.name = '{function}'"
    ));
    names.sort();
    names
}

fn external_ids(case: &Case) -> Vec<String> {
    case.lines("SELECT id FROM nodes WHERE type = 'external' ORDER BY id")
}

/// The import edges of `main.ts`, as `specifier | resolution | reason | mapped | target`.
fn imports(case: &Case) -> Vec<String> {
    let mut rows = case.lines(
        "SELECT json_extract(metadata, '$.specifier'), json_extract(metadata, '$.resolution'), \
         json_extract(metadata, '$.reason'), json_extract(metadata, '$.mapped_source'), target \
         FROM edges WHERE type = 'imports' AND source LIKE '%/src/main.ts'",
    );
    rows.iter_mut().for_each(|row| *row = row.replace("<ROOT>/", ""));
    rows.sort();
    rows
}

const ORM: &str = "orm | external | external-package | NULL | external-module:orm";

fn assert_reaches_the_sources(case: &Case) {
    assert_sources(case, ORM);
}

/// The calls reach the sources of `lib`; `orm` is the import edge of the third-party package.
fn assert_sources(case: &Case, orm: &str) {
    assert_eq!(
        calls(case, "main"),
        [
            "external:orm:eq",
            "external:orm:third",
            "function:packages/lib/src/extra.ts:extra",
            "function:packages/lib/src/index.ts:make",
        ]
    );
    assert_eq!(calls(case, "late"), ["function:packages/lib/src/index.ts:make"]);
    assert_eq!(external_ids(case), ["external:orm:eq", "external:orm:third"]);
    assert_eq!(
        imports(case),
        [
            "lib | resolved-internal | NULL | 1 | file:packages/lib/src/index.ts",
            "lib/extra | resolved-internal | NULL | 1 | file:packages/lib/src/extra.ts",
            orm,
        ]
    );
}

/// No source is reachable: the calls are unknown, and the import edges agree.
fn assert_unresolved(case: &Case) {
    assert_eq!(calls(case, "main"), ["external:orm:third"]);
    assert_eq!(unknown(case, "main"), ["eq", "extra", "make"]);
    assert_eq!(calls(case, "late"), Vec::<String>::new());
    assert_eq!(unknown(case, "late"), ["again", "make"]);
    assert_eq!(external_ids(case), ["external:orm:third"]);
    assert_eq!(
        imports(case),
        [
            "lib | unresolved | unresolved-module | NULL | unresolved-import:apps/web/src/main.ts:lib",
            "lib/extra | unresolved | unresolved-module | NULL | unresolved-import:apps/web/src/main.ts:lib/extra",
            ORM,
        ]
    );
}

#[test]
fn the_build_configuration_names_the_sources() {
    let case = workspace("the_build_configuration_names_the_sources", WIDE, Some(BUILD));
    link(&case);
    case.scan();
    assert_reaches_the_sources(&case);
}

#[test]
fn the_build_configuration_alone_can_name_the_output() {
    let case = workspace("the_build_configuration_alone_can_name_the_output", PLAIN, Some(BUILD));
    link(&case);
    case.scan();
    assert_reaches_the_sources(&case);
}

#[test]
fn a_built_package_reaches_the_same_sources() {
    let case = workspace("a_built_package_reaches_the_same_sources", WIDE, Some(BUILD));
    link(&case);
    build_dist(&case);
    case.scan();
    assert_reaches_the_sources(&case);
}

#[test]
fn a_build_configuration_without_output_leaves_the_other_one() {
    let case = workspace("a_build_configuration_without_output_leaves_the_other_one", BUILD, Some(PLAIN));
    link(&case);
    case.scan();
    assert_reaches_the_sources(&case);
}

#[test]
fn a_package_without_a_link_is_not_external() {
    let case = workspace("a_package_without_a_link_is_not_external", BUILD, None);
    case.scan();
    assert_unresolved(&case);
}

#[test]
fn a_built_package_without_a_link_is_not_external() {
    let case = workspace("a_built_package_without_a_link_is_not_external", BUILD, None);
    build_dist(&case);
    case.scan();
    assert_unresolved(&case);
}

#[test]
fn a_package_whose_sources_are_not_found_is_not_external() {
    let case = workspace("a_package_whose_sources_are_not_found_is_not_external", WIDE, None);
    link(&case);
    case.scan();
    assert_unresolved(&case);
}

/// The installed copy resolves, but it is not the package of the repository.
#[test]
fn an_installed_copy_of_a_package_is_not_external() {
    let case = workspace("an_installed_copy_of_a_package_is_not_external", BUILD, None);
    case.write("node_modules/lib/package.json", "{ \"name\": \"lib\", \"types\": \"index.d.ts\" }\n");
    case.write("node_modules/lib/index.d.ts", "export declare function make(): void;\nexport declare function eq(): void;\n");
    case.write("node_modules/lib/extra.d.ts", "export declare function extra(): void;\n");
    case.scan();
    assert_eq!(external_ids(&case), ["external:orm:third"]);
    assert_eq!(unknown(&case, "main"), ["eq", "extra", "make"]);
    assert!(imports(&case)[0].starts_with("lib | unresolved | unresolved-module |"), "{:?}", imports(&case));
}

/// Every `package.json` of the repository names a package, also one without a configuration outside the workspaces.
#[test]
fn any_package_of_the_repository_counts() {
    let case = workspace("any_package_of_the_repository_counts", BUILD, None);
    link(&case);
    case.write("examples/deep/orm/package.json", "{ \"name\": \"orm\" }\n");
    case.scan();
    assert_eq!(external_ids(&case), Vec::<String>::new());
    assert_eq!(unknown(&case, "main"), ["eq", "third"]);
}

/// Installed packages are not packages of the repository.
#[test]
fn an_installed_package_stays_external() {
    let case = workspace("an_installed_package_stays_external", BUILD, None);
    link(&case);
    case.write("node_modules/orm/package.json", "{ \"name\": \"orm\", \"types\": \"index.d.ts\" }\n");
    case.write("node_modules/orm/index.d.ts", "export declare function eq(): void;\nexport declare function third(): void;\n");
    case.scan();
    assert_sources(&case, "orm | external | external-package | NULL | file:node_modules/orm/index.d.ts");
}

fn update_equals_full_scan(case: &Case, file: &str) {
    let done = case.execute(&["update", "graph.db", file, "--json"], Run::default());
    assert_eq!(done.code, 0, "{}{}", done.stdout, done.stderr);
    let report: Value = serde_json::from_str(&done.stdout).expect("json");
    assert_eq!(report["mode"], "full-rescan", "{report}");
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn a_changed_build_configuration_updates_like_a_full_scan() {
    let case = workspace("a_changed_build_configuration_updates_like_a_full_scan", WIDE, None);
    link(&case);
    case.scan();
    assert_unresolved(&case);
    case.write("packages/lib/tsconfig.build.json", BUILD);
    update_equals_full_scan(&case, "packages/lib/tsconfig.build.json");
    assert_reaches_the_sources(&case);
    case.replace("packages/lib/tsconfig.build.json", "\"rootDir\": \"./src\"", "\"rootDir\": \"..\"");
    update_equals_full_scan(&case, "packages/lib/tsconfig.build.json");
    assert_unresolved(&case);
    case.replace("packages/lib/tsconfig.build.json", "\"rootDir\": \"..\"", "\"rootDir\": \"./src\"");
    update_equals_full_scan(&case, "packages/lib/tsconfig.build.json");
    case.remove("packages/lib/tsconfig.build.json");
    update_equals_full_scan(&case, "packages/lib/tsconfig.build.json");
    assert_unresolved(&case);
}

#[test]
fn a_changed_package_name_updates_like_a_full_scan() {
    let case = workspace("a_changed_package_name_updates_like_a_full_scan", BUILD, None);
    case.scan();
    assert_unresolved(&case);
    // No package of the repository has the name `lib` now, so its imports are external.
    case.replace("packages/lib/package.json", "\"name\": \"lib\"", "\"name\": \"renamed\"");
    update_equals_full_scan(&case, "packages/lib/package.json");
    assert!(external_ids(&case).contains(&"external:lib:make".to_string()), "{:?}", external_ids(&case));
    case.replace("packages/lib/package.json", "\"name\": \"renamed\"", "\"name\": \"lib\"");
    update_equals_full_scan(&case, "packages/lib/package.json");
    assert_unresolved(&case);
    // A package of the repository that takes the name of a third-party package hides it.
    case.write("examples/orm/package.json", "{ \"name\": \"orm\" }\n");
    update_equals_full_scan(&case, "examples/orm/package.json");
    assert_eq!(external_ids(&case), Vec::<String>::new());
    case.remove("examples/orm/package.json");
    update_equals_full_scan(&case, "examples/orm/package.json");
    assert_unresolved(&case);
}
