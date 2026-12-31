//! repo-graph: a knowledge graph of a TypeScript codebase in SQLite.

/// Print one line to stderr; a closed pipe drops the line instead of ending the process, as in Bun.
macro_rules! eprintln {
    ($($argument:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stderr(), $($argument)*);
    }};
}

mod affected;
mod audit;
mod benchmark;
mod cli;
mod closure;
mod commands;
mod config;
mod contract_orphans;
mod contracts;
mod db;
mod diff;
mod explore;
mod export;
mod extract;
mod files;
mod git;
mod help;
mod hooks;
mod impact;
mod include;
mod incremental;
mod js;
mod jsdoc;
mod link;
mod memory;
mod meta;
mod model;
mod nextconfig;
mod persist;
mod query;
mod reach;
mod reconcile;
mod refresh;
mod resolve;
mod scan;
mod schema;
mod scope;
mod search;
mod sourcemap;
mod table;
mod text;
mod tree;
mod tsconfig;
mod tsparse;
mod tspath;
mod tsresolve;
mod typeuse;
mod update;
mod uses;
mod verify;
mod watch;

use cli::Command;
use model::{Error, Output, Result, exit, fail};
use std::io::Write as _;

/// Stack for commands that parse source files, whose syntax trees can nest deeply. Untouched stack pages cost no memory.
pub const PARSER_STACK: usize = 256 * 1024 * 1024;

fn main() {
    memory::limit_arenas();
    let run = || {
        let args: Vec<String> = std::env::args_os().skip(1).map(|arg| arg.to_string_lossy().into_owned()).collect();
        let code = execute(&args).unwrap_or_else(|error| {
            let message = error.to_string();
            eprintln!("{message}");
            if message.starts_with("Usage") { exit::MISUSE } else { exit::RUNTIME_ERROR }
        });
        std::process::exit(code);
    };
    let main = std::thread::Builder::new().stack_size(PARSER_STACK).spawn(run).expect("the system can start a thread");
    // Only a panic ends the thread without ending the process.
    if main.join().is_err() {
        std::process::exit(101);
    }
}

/// Print one line to stdout; a closed pipe ends the output quietly.
fn print(text: &str) {
    let mut stdout = std::io::stdout().lock();
    let _ = stdout.write_all(text.as_bytes()).and_then(|()| stdout.write_all(b"\n")).and_then(|()| stdout.flush());
}

fn execute(args: &[String]) -> Result<i32> {
    let (args, is_refresh_off) = cli::take_no_refresh(args);
    let is_refresh_off =
        is_refresh_off || std::env::var_os("REPO_GRAPH_NO_REFRESH").is_some_and(|value| !value.is_empty() && value != "0");
    let args = args.as_slice();
    let wants_json = args.iter().any(|arg| arg == "--json" || arg == "-j");
    let command = match cli::parse(args) {
        Ok(command) => command,
        Err(error) => {
            // These verbs report usage errors with their own exit code.
            let message = error.to_string();
            let name = args.first().map(String::as_str).unwrap_or_default();
            if !message.starts_with("Usage") || !matches!(name, "verify" | "benchmark" | "diff" | "export-dot" | "export-html") {
                return Err(error);
            }
            if name == "verify" && wants_json {
                print(&format!("{{\"error\":{}}}", js::json_string(&message)));
            } else {
                eprintln!("{message}");
            }
            return Ok(exit::AMBIGUOUS);
        }
    };
    if let Some(note) = command.old_name_note() {
        eprintln!("{note}");
    }
    if let Err(error) = memory::limit_mib() {
        eprintln!("{error}");
        return Ok(exit::AMBIGUOUS);
    }
    match run(command, is_refresh_off) {
        Ok(output) => {
            if !output.text.is_empty() {
                print(&output.text);
            }
            Ok(output.code)
        }
        Err(Error::Budget { stage, rss_mib, limit_mib }) => {
            if wants_json {
                print(&format!(
                    "{{\"error\":{{\"code\":\"memory-budget\",\"stage\":{},\"rssMiB\":{rss_mib},\"limitMiB\":{limit_mib}}}}}",
                    js::json_string(&stage)
                ));
            }
            eprintln!("{}", Error::Budget { stage, rss_mib, limit_mib });
            Ok(exit::RUNTIME_ERROR)
        }
        Err(error) => Err(error),
    }
}

/// The database that a command reads or changes, whether the command reports in JSON, and the exit code of a database that
/// it refuses. `update` replaces a database of another version, and `scan` replaces every database.
fn opened_database(command: &Command) -> Option<(&str, bool, i32)> {
    match command {
        Command::Update { .. } => None,
        Command::Query { db, json, .. } => Some((db, *json, exit::RUNTIME_ERROR)),
        Command::Init { db } => Some((db, false, exit::RUNTIME_ERROR)),
        Command::ExportDot(args) | Command::ExportHtml(args) => Some((&args.db, false, exit::RUNTIME_ERROR)),
        Command::Verify(args) => Some((&args.db, args.json, exit::AMBIGUOUS)),
        Command::Diff(args) => Some((&args.db, args.json, exit::AMBIGUOUS)),
        _ => required_database(command).map(|(db, json)| (db, json, exit::RUNTIME_ERROR)),
    }
}

/// Whether the file holds a graph of another version. The command itself reports a file that cannot be read.
fn is_other_version(db: &str) -> bool {
    files::exists(js::trim(db)) && db::open_readonly(db).and_then(|db| schema::is_other_version(&db)).unwrap_or(false)
}

/// The database that a command needs to exist, and whether the command reports in JSON. `verify`, `diff`, and the exports
/// check it themselves.
fn required_database(command: &Command) -> Option<(&str, bool)> {
    match command {
        Command::Update { db, json, .. }
        | Command::Path { db, json, .. }
        | Command::Stats { db, json }
        | Command::Inspect { db, json, .. } => Some((db, *json)),
        Command::Search { db, flags, .. }
        | Command::Deps { db, flags, .. }
        | Command::Callers { db, flags, .. }
        | Command::Files { db, flags, .. }
        | Command::Audit { db, flags }
        | Command::Explore { db, flags, .. }
        | Command::Affected { db, flags, .. }
        | Command::Impact { db, flags, .. } => Some((db, flags.json)),
        _ => None,
    }
}

/// The database of a command that answers from the graph, and so checks it first.
fn checked_database(command: &Command) -> Option<&str> {
    match command {
        Command::Query { db, .. } => Some(db),
        Command::ExportDot(args) | Command::ExportHtml(args) => Some(&args.db),
        Command::Update { .. } => None,
        _ => required_database(command).map(|(db, _)| db),
    }
}

/// A connection that reads one state of the graph until it closes.
fn reading(db: rusqlite::Connection) -> Result<rusqlite::Connection> {
    db.execute_batch("BEGIN")?;
    Ok(db)
}

fn run(command: Command, is_refresh_off: bool) -> Result<Output> {
    // Opening a database creates it, so a mistyped path would leave an empty file behind.
    if let Some((db, json)) = required_database(&command)
        && !files::exists(js::trim(db))
    {
        let message = format!("Database not found: {db}");
        if json {
            return Ok(Output::new(format!("{{\"error\":{}}}", js::json_string(&message)), exit::NOT_FOUND));
        }
        eprintln!("{message}");
        return Ok(Output::new("", exit::NOT_FOUND));
    }
    if let Some((db, json, code)) = opened_database(&command)
        && is_other_version(db)
    {
        let message = format!("Database {db} was built by another version of repo-graph. Run repo-graph scan again.");
        if json {
            return Ok(Output::new(format!("{{\"error\":{}}}", js::json_string(&message)), code));
        }
        eprintln!("{message}");
        return Ok(Output::new("", code));
    }
    // These two write a database over the file that they are given.
    if let Command::Init { db } | Command::Scan { db, .. } = &command
        && files::is_env_file(js::trim(db))
    {
        return fail(format!("Database {db} cannot be a .env file"));
    }
    // Writers wait for each other here, and only here.
    let _lock = match &command {
        Command::Scan { db, .. } | Command::Update { db, .. } => Some(refresh::Lock::wait(db)),
        _ => None,
    };
    let checked = match checked_database(&command) {
        Some(db) if files::exists(js::trim(db)) => refresh::run(db, is_refresh_off),
        _ => refresh::Report::default(),
    };
    let open = |db: &str| reading(db::open(db)?);
    match command {
        Command::Init { db } => {
            let connection = db::open(&db)?;
            schema::create_schema(&connection)?;
            schema::create_indexes(&connection)?;
            eprintln!("Initialized {db}");
            Ok(Output::default())
        }
        Command::Scan { project, db, config, include } => {
            scan::run(&project, &db, config.as_deref(), &include)?;
            Ok(Output::default())
        }
        Command::Update { db, files, json } => update::run(&db, &files, json),
        // An empty result still prints a line, so these outputs never go through `Output`.
        Command::Query { db, sql, json } => {
            print(&query::run(&reading(db::open_readonly(&db)?)?, &sql, json)?);
            Ok(Output::default())
        }
        Command::Search { db, keyword, flags } => {
            print(&search::run(&open(&db)?, &keyword, &flags)?);
            Ok(Output::default())
        }
        Command::Deps { db, name, downstream, flags } => {
            let db = open(&db)?;
            commands::deps(&db, resolve::resolve_node(&db, &name)?, downstream, &flags)
        }
        Command::Callers { db, name, flags } => {
            let db = open(&db)?;
            commands::callers(&db, resolve::resolve_node(&db, &name)?, &flags)
        }
        Command::Path { db, from, to, json } => commands::path(&open(&db)?, &from, &to, json),
        Command::Stats { db, json } => Ok(Output::success(commands::stats(&open(&db)?, &checked, json)?)),
        Command::Files { db, pattern, flags } => Ok(Output::success(commands::files(&open(&db)?, pattern.as_deref(), &flags)?)),
        Command::Inspect { db, name, json } => {
            let db = open(&db)?;
            commands::inspect(&db, &checked, resolve::resolve_node(&db, &name)?, json)
        }
        Command::Audit { db, flags } => audit::run(&open(&db)?, &flags),
        Command::Explore { db, query, include_source, flags } => explore::run(&open(&db)?, &checked, &query, include_source, &flags),
        Command::Affected { db, files, stdin, tests_only, filter, flags } => {
            affected::run(&open(&db)?, &files, stdin, tests_only, filter.as_deref(), &flags)
        }
        Command::Impact { db, target, direction: None, edge_type, include_source, flags } => {
            impact::run(&open(&db)?, &checked, &target, edge_type.as_deref(), include_source, &flags)
        }
        Command::Impact { db, target, direction: Some(direction), flags, .. } => {
            impact::follow(&open(&db)?, &checked, &target, direction, &flags)
        }
        Command::Verify(args) => verify::run(&args),
        Command::Benchmark(args) => benchmark::run(&args),
        Command::Diff(args) => diff::run(&args),
        Command::ExportDot(args) => export::run_dot(&args),
        Command::ExportHtml(args) => export::run_html(&args),
        Command::Help(subcommand) => Ok(Output::success(help::text(subcommand.as_deref()))),
        Command::Version => Ok(Output::success("0.1.0".into())),
        Command::InstallHooks { path, force, json } => hooks::run(path.as_deref(), force, json),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_reads_inside_one_transaction() {
        let connection = reading(db::open(":memory:").unwrap()).unwrap();
        assert!(!connection.is_autocommit());
    }
}
