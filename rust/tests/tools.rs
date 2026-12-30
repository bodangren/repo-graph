//! `help`, `version`, `install-hooks`, `benchmark`, and the checks over all cases.

#[macro_use]
mod common;

use common::{Case, Run};
use regex::Regex;
use std::collections::BTreeSet;
use std::os::unix::fs::PermissionsExt as _;

cases! { "tools", "";
    help_overview => ["help"] ["--help"] ["-h"] ["help", "zebra"];
    help_commands =>
        ["help", "init"] ["help", "scan"] ["help", "config"] ["config"] ["help", "update"] ["help", "install-hooks"]
        ["help", "query"] ["help", "search"] ["help", "deps"] ["help", "callers"] ["help", "path"] ["help", "stats"]
        ["help", "files"] ["help", "inspect"] ["help", "audit"] ["help", "explore"] ["help", "affected"] ["help", "impact"]
        ["help", "verify"] ["help", "diff"] ["help", "benchmark"] ["help", "export-dot"] ["help", "export-html"]
        ["help", "version"];
    help_flag => ["verify", "--help"] ["scan", "a", "b", "-h"] ["zebra", "--help"];
    version => ["version"] ["--version"] ["-v"];
    version_usage => ["version", "--json"];
    install_hooks_extra_arguments => ["install-hooks", "extra", "--zebra"];
    no_command => [];
    unknown_command => ["zebra"];
    benchmark_usage =>
        ["benchmark", "extra"]
        ["benchmark", "--files", "0"]
        ["benchmark", "--files"]
        ["benchmark", "--output=a.json"]
        ["benchmark", "--output", ""]
        ["benchmark", "--zebra"]
        ["benchmark", "--update-baseline", "--update-baseline"];
}

/// Record both hooks and their permissions.
fn hooks(case: &mut Case, directory: &str) {
    for name in ["pre-commit", "post-checkout"] {
        let path = format!("{directory}/hooks/{name}");
        let mode = std::fs::metadata(case.path(&path)).expect("the hook exists").permissions().mode();
        case.part(&format!("mode {path}"), &format!("{:o}", mode & 0o777));
        case.file_part(&path);
    }
}

#[test]
fn install_hooks() {
    let mut case = Case::new("tools", "install_hooks", "");
    case.run(&["install-hooks"]);
    hooks(&mut case, ".git");
    case.run(&["install-hooks"]);
    case.check();
}

#[test]
fn install_hooks_custom() {
    let mut case = Case::new("tools", "install_hooks_custom", "");
    case.write("repository/hooks/pre-commit", "#!/bin/sh\necho custom\n");
    case.run(&["install-hooks", "--path", "repository"]);
    hooks(&mut case, "repository");
    case.file_part("repository/hooks/pre-commit.bak");
    case.check();
}

#[test]
fn install_hooks_force_json() {
    let mut case = Case::new("tools", "install_hooks_force_json", "");
    case.write("repository/hooks/pre-commit", "#!/bin/sh\necho custom\n");
    case.run(&["install-hooks", "--path", "repository", "--force", "--json"]);
    assert!(!case.path("repository/hooks/pre-commit.bak").exists(), "--force made a backup");
    case.run(&["install-hooks", "--path", "repository", "--json"]);
    case.check();
}

/// A missing value must not select `./.git`, whose hooks the command would replace.
#[test]
fn install_hooks_path_without_value() {
    let mut case = Case::new("tools", "install_hooks_path_without_value", "");
    case.write(".git/hooks/pre-commit", "#!/bin/sh\necho custom\n");
    case.run(&["install-hooks", "--path"]);
    case.run(&["install-hooks", "--path", "--force"]);
    case.run(&["install-hooks", "--path", "", "--json"]);
    case.file_part(".git/hooks/pre-commit");
    assert!(!case.path(".git/hooks/post-checkout").exists(), "a hook was installed");
    assert!(!case.path("--force").exists(), "an option became the directory");
    case.check();
}

/// `--path=<dir>` must not be skipped, which would replace the hooks of `./.git`.
#[test]
fn install_hooks_path_with_equals() {
    let mut case = Case::new("tools", "install_hooks_path_with_equals", "");
    case.write(".git/hooks/pre-commit", "#!/bin/sh\necho custom\n");
    case.run(&["install-hooks", "--path=repository"]);
    case.run(&["install-hooks", "--path=", "--force", "--json"]);
    case.file_part(".git/hooks/pre-commit");
    assert!(!case.path(".git/hooks/post-checkout").exists(), "a hook was installed");
    assert!(!case.path("repository").exists(), "the value was used");
    case.check();
}

/// The installed hooks as git runs them, in a repository with and without `graph.db`.
#[test]
fn hooks_run() {
    let mut case = Case::new("tools", "hooks_run", "small");
    case.binary_on_path();
    case.git_fixture();
    case.run(&["install-hooks"]);

    // Without a graph a staged change must not stop the commit, and no database appears.
    case.write("src/first.ts", "export function first(): void {}\n");
    case.git(&["add", "-A"]);
    case.run_hook(".git/hooks/pre-commit", &[]);
    case.record_created("graph.db");
    case.run_hook(".git/hooks/post-checkout", &["HEAD", "HEAD"]);

    // With a graph the hook updates it.
    case.scan();
    case.write("src/second.ts", "export function second(): void {}\n");
    case.git(&["add", "-A"]);
    case.run_hook(".git/hooks/pre-commit", &[]);
    case.run(&["search", "graph.db", "second", "--type=function"]);

    // Nothing to update.
    case.commit("two files");
    case.run_hook(".git/hooks/pre-commit", &[]);
    case.run_hook(".git/hooks/post-checkout", &["HEAD", "HEAD"]);
    case.run_hook(".git/hooks/post-checkout", &["HEAD~1", "HEAD"]);

    // A new worktree has the hooks of the repository and no graph.
    case.git(&["worktree", "add", "-q", "../worktree"]);
    case.write("../worktree/src/third.ts", "export function third(): void {}\n");
    case.git(&["-C", "../worktree", "add", "-A"]);
    case.git(&["-C", "../worktree", "commit", "-q", "--no-gpg-sign", "-m", "from the worktree"]);
    assert!(!case.path("../worktree/graph.db").exists(), "the hook made a database");

    // A failed update stops the commit and says why.
    case.write("graph.db", "not a database\n");
    case.write("src/fourth.ts", "export function fourth(): void {}\n");
    case.git(&["add", "-A"]);
    case.run_hook(".git/hooks/pre-commit", &[]);
    case.check();
}

/// In a linked worktree `.git` is a file, and git runs the hooks that all worktrees of the repository share.
#[test]
fn install_hooks_linked_worktree() {
    let mut case = Case::new("tools", "install_hooks_linked_worktree", "small");
    case.binary_on_path();
    case.git_fixture();
    case.write(".git/hooks/pre-commit", "#!/bin/sh\necho custom\n");
    case.git(&["worktree", "add", "-q", "../worktree"]);
    case.run_with(&["install-hooks"], Run { cwd: "../worktree", ..Run::default() });
    case.file_part(".git/hooks/pre-commit.bak");
    case.run_with(&["install-hooks", "--json"], Run { cwd: "src", ..Run::default() });
    assert!(!case.path("src/.git").exists(), "a subdirectory got its own hooks");

    // The worktree has no graph, so the shared hook lets the commit pass.
    case.write("../worktree/src/first.ts", "export function first(): void {}\n");
    case.git(&["-C", "../worktree", "add", "-A"]);
    case.git(&["-C", "../worktree", "commit", "-q", "--no-gpg-sign", "-m", "from the worktree"]);
    assert!(!case.path("../worktree/graph.db").exists(), "the hook made a database");

    // The same hook updates the graph of the main checkout.
    case.scan();
    case.write("src/second.ts", "export function second(): void {}\n");
    case.git(&["add", "-A"]);
    case.commit("from the main checkout");
    case.run(&["search", "graph.db", "second", "--type=function"]);

    // A hooks directory in the main checkout belongs to the repository too.
    let hooks = case.path(".githooks");
    case.git(&["config", "core.hooksPath", hooks.to_str().expect("the path is UTF-8")]);
    case.run_with(&["install-hooks", "--json"], Run { cwd: "../worktree", ..Run::default() });
    case.check();
}

/// `core.hooksPath` is followed inside the repository only. A directory outside it can serve other repositories.
#[test]
fn install_hooks_core_hooks_path() {
    let mut case = Case::new("tools", "install_hooks_core_hooks_path", "");
    case.git(&["init", "-q", "-b", "main"]);
    case.part("setup", "core.hooksPath = .githooks, in the repository");
    case.git(&["config", "core.hooksPath", ".githooks"]);
    case.run(&["install-hooks"]);
    case.file_part(".githooks/pre-commit");
    case.file_part(".githooks/post-checkout");
    assert!(!case.path(".git/hooks/pre-commit").exists(), "git does not run this hook");

    case.write("../shared-hooks/pre-commit", "#!/bin/sh\necho shared\n");
    let shared = case.root.parent().expect("the project has a parent").join("shared-hooks");
    let shared = shared.to_str().expect("the path is UTF-8");

    case.part("setup", "core.hooksPath = a shared directory, in the repository");
    case.git(&["config", "core.hooksPath", shared]);
    case.run(&["install-hooks", "--force"]);
    case.git(&["config", "--unset", "core.hooksPath"]);

    case.part("setup", "core.hooksPath = a shared directory, in the global configuration");
    case.write("../home/.gitconfig", &format!("[core]\n\thooksPath = {shared}\n"));
    case.run(&["install-hooks", "--force", "--json"]);
    case.remove("../home/.gitconfig");

    case.part("setup", "core.hooksPath = a link to a shared directory");
    case.link(".linked-hooks", "../shared-hooks");
    case.git(&["config", "core.hooksPath", ".linked-hooks"]);
    case.run(&["install-hooks", "--force"]);

    case.file_part("../shared-hooks/pre-commit");
    assert!(!case.path("../shared-hooks/post-checkout").exists(), "a hook was installed in the shared directory");
    case.check();
}

/// Names with a space, a letter outside ASCII, or a `*` reach `update` as git stores them.
#[test]
fn hooks_file_names() {
    let mut case = Case::new("tools", "hooks_file_names", "small");
    case.binary_on_path();
    case.git_fixture();
    case.run(&["install-hooks"]);
    case.scan();
    let files = [("src/with space.ts", "spaced"), ("src/ünïcode.ts", "accented"), ("src/star*.ts", "starred")];
    let names = "SELECT name FROM nodes WHERE type = 'function' AND name LIKE '%\\_%' ESCAPE '\\' ORDER BY name";

    for (file, name) in files {
        case.write(file, &format!("export function {name}_staged(): void {{}}\n"));
    }
    case.git(&["add", "-A"]);
    case.run_hook(".git/hooks/pre-commit", &[]);
    case.run(&["query", "graph.db", names]);

    case.git(&["commit", "-q", "--no-verify", "--no-gpg-sign", "-m", "three files"]);
    for (file, name) in files {
        case.write(file, &format!("export function {name}_checked_out(): void {{}}\n"));
    }
    case.git(&["commit", "-q", "--no-verify", "--no-gpg-sign", "-a", "-m", "three changes"]);
    case.run_hook(".git/hooks/post-checkout", &["HEAD~1", "HEAD"]);
    case.run(&["query", "graph.db", names]);
    case.check();
}

/// A repository whose graph and hooks match the committed files: `src/gone.ts`, and `src/old.ts` with its importer.
fn hooked(name: &'static str) -> Case {
    let case = Case::new("tools", name, "small");
    case.binary_on_path();
    case.write("src/gone.ts", "export function gone(): void {}\n");
    case.write("src/old.ts", "export function moved(): void {}\n");
    case.write("src/user.ts", "import { moved } from './old';\nexport function user(): void {\n  moved();\n}\n");
    case.git_fixture();
    case.prepare(&["install-hooks"]);
    case.scan();
    case
}

/// Move `src/old.ts`, which git then reports as a rename.
fn rename_old(case: &Case) {
    case.git(&["mv", "src/old.ts", "src/new.ts"]);
    case.replace("src/user.ts", "./old", "./new");
}

#[test]
fn hooks_delete() {
    let case = hooked("hooks_delete");
    case.git(&["rm", "-q", "src/gone.ts"]);
    case.commit("delete a file");
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn hooks_rename() {
    let case = hooked("hooks_rename");
    rename_old(&case);
    case.commit("rename a file");
    case.assert_equals_full_scan("graph.db");
}

#[test]
fn hooks_branch_switch() {
    let case = hooked("hooks_branch_switch");
    // The branches are prepared without hooks, so that only the switches update the graph.
    let without_hooks = |args: &[&str]| case.git(&[&["-c", "core.hooksPath=/dev/null"], args].concat());
    without_hooks(&["switch", "-q", "-c", "renamed"]);
    rename_old(&case);
    without_hooks(&["commit", "-q", "--no-gpg-sign", "-a", "-m", "rename a file"]);
    without_hooks(&["switch", "-q", "-c", "deleted", "main"]);
    without_hooks(&["rm", "-q", "src/gone.ts"]);
    without_hooks(&["commit", "-q", "--no-gpg-sign", "-m", "delete a file"]);
    without_hooks(&["switch", "-q", "main"]);

    // Each switch runs post-checkout. The first pair changes a name, and the second only removes and restores a file.
    for branch in ["renamed", "main", "deleted", "main"] {
        case.git(&["switch", "-q", branch]);
        case.assert_equals_full_scan("graph.db");
    }
}

/// A custom hook is replaced only after its backup exists.
#[test]
fn install_hooks_backup_fails() {
    let mut case = Case::new("tools", "install_hooks_backup_fails", "");
    case.write("repository/hooks/pre-commit", "#!/bin/sh\necho custom\n");
    // A directory in the place of the backup makes the copy fail.
    case.write("repository/hooks/pre-commit.bak/keep", "");
    case.run(&["install-hooks", "--path", "repository"]);
    case.file_part("repository/hooks/pre-commit");
    assert!(!case.path("repository/hooks/post-checkout").exists(), "a hook was installed");

    // The second backup fails, so the first hook stays too.
    case.write("other/hooks/pre-commit", "#!/bin/sh\necho first\n");
    case.write("other/hooks/post-checkout", "#!/bin/sh\necho second\n");
    case.write("other/hooks/post-checkout.bak/keep", "");
    case.run(&["install-hooks", "--path", "other", "--json"]);
    case.file_part("other/hooks/pre-commit");
    case.file_part("other/hooks/post-checkout");
    case.check();
}

/// A repository that git cannot read is not the same as no repository.
#[test]
fn install_hooks_git_fails() {
    let mut case = Case::new("tools", "install_hooks_git_fails", "");
    case.git(&["init", "-q", "-b", "main"]);
    case.write(".git/config", "[core\n");
    case.write("sub/file", "");
    case.run(&["install-hooks"]);
    case.run_with(&["install-hooks", "--json"], Run { cwd: "sub", ..Run::default() });
    assert!(!case.path("sub/.git").exists(), "a subdirectory got its own hooks");
    assert!(!case.path(".git/hooks/pre-commit").exists(), "a hook was installed");

    // The `.git` file of a worktree whose repository is gone.
    case.write("sub/worktree/.git", "gitdir: /nonexistent/repository\n");
    case.run_with(&["install-hooks"], Run { cwd: "sub/worktree", ..Run::default() });
    case.check();
}

/// Git before 2.31 prints `--path-format=absolute` back, so it cannot say where its hooks are.
#[test]
fn install_hooks_old_git() {
    let mut case = Case::new("tools", "install_hooks_old_git", "");
    case.git(&["init", "-q", "-b", "main"]);
    let path = std::env::var_os("PATH").expect("a path");
    let git = std::env::split_paths(&path).map(|directory| directory.join("git")).find(|git| git.is_file()).expect("git on the path");
    case.write(
        "../home/bin/git",
        &format!(
            "#!/bin/sh\nfor arg do\n  shift\n  if [ \"$arg\" = --path-format=absolute ]; then echo \"$arg\"; else set -- \"$@\" \"$arg\"; fi\ndone\nexec '{}' \"$@\"\n",
            git.display()
        ),
    );
    std::fs::set_permissions(case.path("../home/bin/git"), std::fs::Permissions::from_mode(0o755)).expect("make git executable");
    case.run(&["install-hooks"]);
    case.run(&["install-hooks", "--json"]);
    assert!(!case.path(".git/hooks/pre-commit").exists(), "a hook was installed");

    // The way out that the message names needs no git.
    case.run(&["install-hooks", "--path", ".git"]);
    case.check();
}

/// A hook backup that links to a `.env*` file would write the hook over that file.
#[test]
fn install_hooks_backup_is_env_file() {
    let mut case = Case::new("tools", "install_hooks_backup_is_env_file", "");
    case.write(".env", "API_KEY=canary-value\n");
    case.write("repository/hooks/pre-commit", "#!/bin/sh\necho custom\n");
    case.link("repository/hooks/pre-commit.bak", "../../.env");
    case.run(&["install-hooks", "--path", "repository"]);
    assert_eq!(case.read(".env"), "API_KEY=canary-value\n");
    case.file_part("repository/hooks/pre-commit");
    assert!(!case.path("repository/hooks/post-checkout").exists(), "a hook was installed");
    case.check();
}

/// A backup of a hook that is a `.env*` file would copy its text. Nothing is copied, also not the other hook.
#[test]
fn install_hooks_env_file_hook() {
    let mut case = Case::new("tools", "install_hooks_env_file_hook", "");
    case.write(".env", "API_KEY=canary-value\n");
    for (directory, custom, linked) in [("first", "post-checkout", "pre-commit"), ("second", "pre-commit", "post-checkout")] {
        let hook = |name: &str| format!("{directory}/hooks/{name}");
        case.write(&hook(custom), "#!/bin/sh\necho custom\n");
        case.link(&hook(linked), "../../.env");
        case.run(&["install-hooks", "--path", directory]);
        assert_eq!(case.read(".env"), "API_KEY=canary-value\n");
        assert_eq!(case.read(&hook(custom)), "#!/bin/sh\necho custom\n");
        assert!(case.path(&hook(linked)).is_symlink(), "a hook was installed");
        assert!(!case.path(&hook("pre-commit.bak")).exists(), "a hook was copied");
        assert!(!case.path(&hook("post-checkout.bak")).exists(), "a hook was copied");
    }

    // The backup of the second hook is refused before the first hook is copied.
    case.write("third/hooks/pre-commit", "#!/bin/sh\necho first\n");
    case.write("third/hooks/post-checkout", "#!/bin/sh\necho second\n");
    case.link("third/hooks/post-checkout.bak", "../../.env");
    case.run(&["install-hooks", "--path", "third"]);
    assert_eq!(case.read(".env"), "API_KEY=canary-value\n");
    assert!(!case.path("third/hooks/pre-commit.bak").exists(), "a hook was copied");
    case.check();
}

#[test]
fn install_hooks_refused() {
    let mut case = Case::new("tools", "install_hooks_refused", "");
    case.write("file", "");
    case.run(&["install-hooks", "--path", "../elsewhere"]);
    case.run(&["install-hooks", "--path", "file"]);
    case.check();
}

/// Replace the measured values of a benchmark report.
fn metrics(text: &str) -> String {
    let number = r"-?\d+(?:\.\d+)?(?:e-?\d+)?";
    let measured = format!(r#"("(?:durationMs|p50|p95|p99|startupExcludedMs|totalDurationMs|beforeBytes|afterBytes|ratio|value)": ){number}"#);
    let text = Regex::new(&measured).expect("the pattern is valid").replace_all(text, "${1}<METRIC>");
    Regex::new(r#"("(?:host|date)": )"[^"]*""#).expect("the pattern is valid").replace_all(&text, "${1}\"<METRIC>\"").into_owned()
}

/// A benchmark with few files. The report and the baseline are recorded without their measured values.
fn benchmark(case: &mut Case, options: &[&str]) {
    let mut args = vec!["benchmark", "--files", "10", "--output", "report.json"];
    args.extend_from_slice(options);
    case.run(&args);
    let report = metrics(&case.read("report.json"));
    case.part("file report.json", &report);
}

/// A baseline that gives every metric the same value.
fn baseline(value: &str) -> String {
    let percentiles = format!(r#"{{ "p50": {value}, "p95": {value}, "p99": {value} }}"#);
    let duration = format!(r#"{{ "durationMs": {value} }}"#);
    format!(
        r#"{{ "metrics": {{ "scan": {duration}, "deps": {percentiles}, "callers": {percentiles}, "path": {percentiles}, "stats": {duration} }} }}"#
    )
}

#[test]
fn benchmark_missing_baseline() {
    let mut case = Case::new("tools", "benchmark_missing_baseline", "");
    benchmark(&mut case, &[]);
    case.check();
}

#[test]
fn benchmark_update_baseline() {
    let mut case = Case::new("tools", "benchmark_update_baseline", "");
    benchmark(&mut case, &["--update-baseline"]);
    let stored = metrics(&case.read("benchmark/baseline.json"));
    case.part("file benchmark/baseline.json", &stored);
    case.check();
}

#[test]
fn benchmark_within_tolerance() {
    let mut case = Case::new("tools", "benchmark_within_tolerance", "");
    case.write("benchmark/baseline.json", &baseline("1000000000"));
    benchmark(&mut case, &[]);
    case.check();
}

#[test]
fn benchmark_exceeded() {
    let mut case = Case::new("tools", "benchmark_exceeded", "");
    case.write("benchmark/baseline.json", &baseline("0.0000001"));
    benchmark(&mut case, &[]);
    case.check();
}

#[test]
fn benchmark_invalid_baseline() {
    let mut case = Case::new("tools", "benchmark_invalid_baseline", "");
    for stored in ["{", "null", r#"{ "metrics": { "scan": { "durationMs": -1 } } }"#] {
        case.write("benchmark/baseline.json", stored);
        case.run(&["benchmark", "--files", "10", "--output", "report.json"]);
    }
    case.check();
}

/// `benchmark` writes neither the baseline nor the report over a `.env*` file.
#[test]
fn benchmark_env_file() {
    let mut case = Case::new("tools", "benchmark_env_file", "");
    case.write(".env", "API_KEY=canary-value\n");
    case.link("benchmark/baseline.json", "../.env");
    for options in [&["--update-baseline", "--output", "report.json"][..], &["--output", ".env"], &["--output", "benchmark/baseline.json"]] {
        case.run(&[&["benchmark", "--files", "10"], options].concat());
        assert_eq!(case.read(".env"), "API_KEY=canary-value\n");
    }
    assert!(!case.path("report.json").exists(), "a report was written");
    case.check();
}

#[test]
fn benchmark_invalid_memory_limit() {
    let mut case = Case::new("tools", "benchmark_invalid_memory_limit", "");
    let limit = Run { env: &[("REPO_GRAPH_MAX_RSS_MB", "much")], ..Run::default() };
    case.run_with(&["benchmark"], limit);
    case.check();
}

#[test]
fn every_expected_file_has_a_case() {
    assert_eq!(common::orphans(), BTreeSet::new(), "expected files without a case");
}

/// The command names of the `Command` enum in `src/cli.rs`, in kebab case.
fn command_names() -> Vec<String> {
    let source = std::fs::read_to_string(common::tests_dir().join("../src/cli.rs")).expect("read src/cli.rs");
    let body = source.split_once("pub enum Command {\n").and_then(|(_, rest)| rest.split_once("\n}")).expect("cli.rs holds the enum").0;
    let variant = Regex::new(r"(?m)^    ([A-Z][A-Za-z]*)").expect("the pattern is valid");
    let boundary = Regex::new(r"([a-z])([A-Z])").expect("the pattern is valid");
    variant.captures_iter(body).map(|found| boundary.replace_all(&found[1], "$1-$2").to_lowercase()).collect()
}

#[test]
fn every_command_has_a_case() {
    let mut recorded = String::new();
    for area in std::fs::read_dir(common::tests_dir().join("expected")).expect("read the expected files") {
        for file in std::fs::read_dir(area.expect("read an entry").path()).expect("read an area") {
            recorded.push_str(&std::fs::read_to_string(file.expect("read an entry").path()).expect("read an expected file"));
        }
    }
    let names = command_names();
    assert!(names.len() >= 23, "cli.rs gave {names:?}");
    let missing: Vec<&String> = names
        .iter()
        .filter(|name| {
            let line = Regex::new(&format!(r"(?m)^== command ==\n(?:\S+=\S+ )*repo-graph {name}(?: |$)")).expect("the pattern is valid");
            !line.is_match(&recorded)
        })
        .collect();
    assert!(missing.is_empty(), "commands without a case: {missing:?}");
}
