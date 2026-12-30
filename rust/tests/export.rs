//! `export-dot` and `export-html`.

#[macro_use]
mod common;

use common::Case;

cases! { "export", "small";
    dot_all => ["export-dot", "graph.db"];
    dot_types => ["export-dot", "graph.db", "--node-type", "function", "--node-type", "class", "--edge-type", "calls"];
    dot_from => ["export-dot", "graph.db", "--from", "formatName", "--depth", "1"];
    dot_from_unknown => ["export-dot", "graph.db", "--from", "zebra"];
    dot_from_ambiguous => ["export-dot", "graph.db", "--from", "render"];
    dot_refuse_database => ["export-dot", "graph.db", "-o", "graph.db"];
    dot_refuse_directory => ["export-dot", "graph.db", "-o", "src"];
    dot_empty_selection => ["export-dot", "graph.db", "--package", "zebra"];

    html_all => ["export-html", "graph.db", "--node-type", "function"];
    html_from => ["export-html", "graph.db", "--from", "buildProfile", "--depth", "1", "--title", "A <b> & \"title\""];
    html_refuse_database => ["export-html", "graph.db", "--output", "graph.db"];
}

cases! { "export", "workspace";
    dot_package => ["export-dot", "graph.db", "--package", "core"];
}

cases! { "export", "";
    dot_usage =>
        ["export-dot"]
        ["export-dot", "a.db", "b.db"]
        ["export-dot", "a.db", "--depth", "2"]
        ["export-dot", "a.db", "--from", "x", "--depth", "0"]
        ["export-dot", "a.db", "--from", "x", "--from", "y"]
        ["export-dot", "a.db", "--output"]
        ["export-dot", "a.db", "--title", "t"]
        ["export-dot", "a.db", "--package=core"];
    html_usage => ["export-html"] ["export-html", "a.db", "--title"] ["export-html", "a.db", "--zebra"];
}

missing_database! { "export";
    dot_missing_database => ["export-dot", "missing.db"];
    html_missing_database => ["export-html", "missing.db"];
}

#[test]
fn dot_output() {
    let mut case = Case::scanned("export", "dot_output", "small");
    case.run(&["export-dot", "graph.db", "--from", "greetGuest", "--depth", "1", "--output", "out/graph.dot"]);
    case.file_part("out/graph.dot");
    case.check();
}

#[test]
fn html_output() {
    let mut case = Case::scanned("export", "html_output", "small");
    case.run(&["export-html", "graph.db", "--from", "greetGuest", "--depth", "1", "-o", "out/graph.html"]);
    case.file_part("out/graph.html");
    assert!(case.transcript().contains("<CLIENT>"), "the page holds another script");
    case.check();
}

/// `--output` does not write over a `.env*` file, and refuses a link to one.
#[test]
fn env_file_output() {
    let mut case = Case::scanned("export", "env_file_output", "small");
    case.write(".env", "API_KEY=canary-value\n");
    case.link("linked.html", ".env");
    for args in [["export-dot", ".env"], ["export-html", ".env"], ["export-html", "linked.html"]] {
        case.run(&[args[0], "graph.db", "--output", args[1]]);
        assert_eq!(case.read(".env"), "API_KEY=canary-value\n");
    }
    case.check();
}

/// A graph whose names try to leave a DOT string or an HTML script.
fn hostile(name: &'static str) -> Case {
    let case = Case::new("export", name, "");
    case.prepare(&["init", "graph.db"]);
    case.sql(
        "graph.db",
        "INSERT INTO nodes (id, type, name, file_path, package_id) VALUES
           ('a\"]; x [', 'function', '</script><img src=x onerror=alert(1)>', 'src/<a>.ts', 'p\"q'),
           ('b\\', 'class', 'line' || char(10) || 'break \\\" { }', '', NULL);
         INSERT INTO edges (source, target, type) VALUES ('a\"]; x [', 'b\\', 'calls\"<');",
    );
    case
}

#[test]
fn dot_hostile_names() {
    let mut case = hostile("dot_hostile_names");
    case.run(&["export-dot", "graph.db"]);
    case.check();
}

#[test]
fn html_hostile_names() {
    let mut case = hostile("html_hostile_names");
    case.run(&["export-html", "graph.db", "--title", "</title><script>x</script>"]);
    case.check();
}
