//! `query`, `search`, `stats`, `files`, `deps`, `callers`, `path`, and `inspect`.

#[macro_use]
mod common;

use common::Case;

const NAMES: &str = "SELECT type, name FROM nodes WHERE type = 'interface' ORDER BY name";

cases! { "query", "small";
    query_table => ["query", "graph.db", NAMES];
    query_json => ["query", "--json", "graph.db", NAMES];
    query_empty => ["query", "graph.db", "SELECT name FROM nodes WHERE 0"] ["query", "-j", "graph.db", "SELECT name FROM nodes WHERE 0"];
    query_values => ["query", "graph.db", "SELECT NULL AS absent, 1.5 AS half, 7 AS seven, x'00ff' AS bytes, 'a' AS twice, 'b' AS twice"];
    query_write_refused => ["query", "graph.db", "DELETE FROM nodes"];
    query_bad_sql => ["query", "graph.db", "SELECT FROM"] ["query", "graph.db", "SELECT * FROM absent"] ["query", "graph.db", ""];

    search_table => ["search", "graph.db", "profile"];
    search_json => ["search", "graph.db", "profile", "--json", "--limit", "3"];
    search_type => ["search", "graph.db", "profile", "--type=function"] ["search", "graph.db", "profile", "--type=interface", "-j"];
    search_substring => ["search", "graph.db", "ofil", "--limit", "3"];
    search_none => ["search", "graph.db", "zebra"] ["search", "graph.db", "zebra", "--json"];

    stats_table => ["stats", "graph.db"];
    stats_json => ["stats", "graph.db", "--json"];

    files_table => ["files", "graph.db"];
    files_pattern => ["files", "graph.db", "components"] ["files", "graph.db", "zebra"];
    files_limit => ["files", "graph.db", "--limit", "3"] ["files", "graph.db", "--limit", "3", "--json"];
    files_limit_invalid =>
        ["files", "graph.db", "--limit", "-1"]
        ["files", "graph.db", "-l", "abc", "--json"]
        ["files", "graph.db", "--limit", ""];
    search_limit_invalid =>
        ["search", "graph.db", "profile", "--limit", "1.5"]
        ["search", "graph.db", "profile", "-l", "-1", "--json"];
    deps_limit_invalid =>
        ["deps", "graph.db", "formatName", "--limit", "1.5"]
        ["deps", "graph.db", "formatName", "--limit", "abc", "--json"]
        ["deps", "graph.db", "formatName", "--limit", "Infinity"];
    callers_limit_invalid =>
        ["callers", "graph.db", "formatName", "--limit", "1.5"]
        ["callers", "graph.db", "formatName", "--limit", "-1", "--json"];
    deps_depth_invalid =>
        ["deps", "graph.db", "formatName", "--depth", "1.5"]
        ["deps", "graph.db", "formatName", "-d", "abc", "--json"];
    callers_depth_invalid =>
        ["callers", "graph.db", "formatName", "--depth", "2.5"]
        ["callers", "graph.db", "formatName", "--depth", "-1"];
    deps_limit_zero => ["deps", "graph.db", "formatName", "--limit", "0", "--depth", "0"];
    files_fraction_limit => ["files", "graph.db", "--limit", "1.5"] ["files", "graph.db", "--limit", "0.5", "--json"];

    deps_upstream => ["deps", "graph.db", "formatName"];
    deps_depth => ["deps", "graph.db", "formatName", "--depth", "3"];
    deps_downstream => ["deps", "graph.db", "greetGuest", "--downstream"] ["deps", "graph.db", "greetGuest", "--downstream", "--depth", "3"];
    deps_json => ["deps", "graph.db", "formatName", "--json", "--depth", "2", "--limit", "2"];
    deps_limit => ["deps", "graph.db", "formatName", "--limit", "1"];
    deps_partial_name => ["deps", "graph.db", "buildProf"];
    deps_ambiguous => ["deps", "graph.db", "render"] ["deps", "graph.db", "render", "--json"];
    deps_unknown => ["deps", "graph.db", "zebra"] ["deps", "graph.db", "zebra", "--json"];
    deps_no_results => ["deps", "graph.db", "unusedHelper", "--downstream"] ["deps", "graph.db", "unusedHelper", "--downstream", "--json"];

    callers_table => ["callers", "graph.db", "buildProfile"];
    callers_depth => ["callers", "graph.db", "formatName", "--depth", "4"];
    callers_json => ["callers", "graph.db", "formatName", "--json", "--depth", "3", "--limit", "2"];
    callers_limit => ["callers", "graph.db", "formatName", "--limit", "1"];
    callers_method => ["callers", "graph.db", "ProfileService.summary"];
    callers_ambiguous => ["callers", "graph.db", "render"];
    callers_unknown => ["callers", "graph.db", "zebra"] ["callers", "graph.db", "zebra", "--json"];

    path_found => ["path", "graph.db", "greetGuest", "formatName"];
    path_json => ["path", "graph.db", "greetGuest", "formatName", "--json"];
    path_not_found => ["path", "graph.db", "formatName", "greetGuest"] ["path", "graph.db", "formatName", "greetGuest", "--json"];
    path_unknown => ["path", "graph.db", "zebra", "formatName"] ["path", "graph.db", "formatName", "zebra", "--json"];
    path_ambiguous => ["path", "graph.db", "render", "formatName"] ["path", "graph.db", "formatName", "render"];

    inspect_table => ["inspect", "graph.db", "buildProfile"];
    inspect_json => ["inspect", "graph.db", "describeProfile", "--json"];
    inspect_class => ["inspect", "graph.db", "ProfileService"];
    inspect_ambiguous => ["inspect", "graph.db", "render"];
    inspect_unknown => ["inspect", "graph.db", "zebra"] ["inspect", "graph.db", "zebra", "--json"];
}

cases! { "query", "workspace";
    workspace_stats => ["stats", "graph.db"];
    workspace_deps_packages => ["deps", "graph.db", "countSides"] ["deps", "graph.db", "countSides", "--from-package=app"] ["deps", "graph.db", "countSides", "--from-package=core"];
    workspace_downstream_packages => ["deps", "graph.db", "main", "--downstream", "--to-package=app"] ["deps", "graph.db", "main", "--downstream", "--depth", "2", "--to-package=core"];
    workspace_callers_packages => ["callers", "graph.db", "formatTitle"] ["callers", "graph.db", "helper", "--depth", "2", "--from-package=app", "--to-package=app"] ["callers", "graph.db", "helper", "--from-package=core"];
    workspace_inspect_main => ["inspect", "graph.db", "main"];
}

cases! { "query", "";
    query_usage => ["query"] ["query", "missing.db"] ["query", "--json", "missing.db"];
    search_usage => ["search", "missing.db"] ["search", "missing.db", "a", "--limit"];
    stats_usage => ["stats"];
    files_usage => ["files"] ["files", "missing.db", "--depth"];
    deps_usage => ["deps", "missing.db"] ["deps", "missing.db", "a", "--depth"];
    callers_usage => ["callers", "missing.db"];
    path_usage => ["path", "missing.db", "a"];
    inspect_usage => ["inspect", "missing.db"];
}

cases! { "query", "small";
    search_option_forms =>
        ["search", "graph.db", "profile", "--limit=1"]
        ["search", "graph.db", "profile", "--type", "function"]
        ["search", "graph.db", "profile", "--type="]
        ["search", "graph.db", "profile", "--from-package=app", "--json"];
    deps_option_forms =>
        ["deps", "graph.db", "formatName", "--depth=2"]
        ["deps", "graph.db", "formatName", "-l=1", "--json"]
        ["deps", "graph.db", "formatName", "--from-package", "app"]
        ["deps", "graph.db", "formatName", "--to-package"]
        ["deps", "graph.db", "formatName", "--from-package="]
        ["deps", "graph.db", "formatName", "--edge-type=calls"];
    read_option_forms =>
        ["callers", "graph.db", "formatName", "--limit=1"]
        ["files", "graph.db", "--limit=1"]
        ["stats", "graph.db", "--from-package=app"]
        ["path", "graph.db", "formatName", "buildProfile", "--depth=1"]
        ["inspect", "graph.db", "formatName", "--type=function"]
        ["query", "--json=1", "graph.db", "SELECT 1"];
    query_sql_comment => ["query", "graph.db", "-- a comment = kept\nSELECT 1 AS one"];
}

missing_database! { "query";
    query_missing_database => ["query", "missing.db", "SELECT 1"];
    search_missing_database => ["search", "missing.db", "a"] ["search", "missing.db", "a", "--json"];
    stats_missing_database => ["stats", "missing.db"] ["stats", "missing.db", "--json"];
    files_missing_database => ["files", "missing.db"] ["files", "missing.db", "--json"];
    deps_missing_database => ["deps", "missing.db", "a"] ["deps", "missing.db", "a", "--json"];
    callers_missing_database => ["callers", "missing.db", "a"] ["callers", "missing.db", "a", "--json"];
    path_missing_database => ["path", "missing.db", "a", "b"] ["path", "missing.db", "a", "b", "--json"];
    inspect_missing_database => ["inspect", "missing.db", "a"] ["inspect", "missing.db", "a", "--json"];
}

/// An id names one node, where the name is ambiguous because of a placeholder.
#[test]
fn workspace_deps_by_id() {
    let mut case = Case::scanned("query", "workspace_deps_by_id", "workspace");
    let id = format!("function:{}/packages/core/src/shapes.ts:countSides", case.root_str());
    case.run(&["deps", "graph.db", &id]);
    case.run(&["deps", "graph.db", &id, "--from-package=app"]);
    case.run(&["deps", "graph.db", &id, "--downstream", "--to-package=core"]);
    case.check();
}

#[test]
fn inspect_by_id() {
    let mut case = Case::scanned("query", "inspect_by_id", "small");
    let id = format!("file:{}/src/utils.ts", case.root_str());
    case.run(&["inspect", "graph.db", &id]);
    case.check();
}
