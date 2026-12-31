//! DOT and HTML exports (`export-*.ts` and their handlers in `repo-graph.ts`).

mod dot;
mod html;
mod layout;
mod select;

use crate::cli::ExportArgs;
use crate::db;
use crate::files;
use crate::js;
use crate::model::{Error, Output, Result, exit};
use crate::resolve;
use select::{Graph, Selection};
use std::fs;
use std::io;

/// Run the `export-dot` command.
pub fn run_dot(args: &ExportArgs) -> Result<Output> {
    run(args, dot::render)
}

/// Run the `export-html` command.
pub fn run_html(args: &ExportArgs) -> Result<Output> {
    run(args, |graph| html::render(graph, args.title.as_deref()))
}

/// Select the graph read-only, render it, and print it or write it to `--output`.
fn run(args: &ExportArgs, render: impl FnOnce(&Graph) -> String) -> Result<Output> {
    let refuse = |message: String| {
        eprintln!("{message}");
        Ok(Output::new("", exit::AMBIGUOUS))
    };
    if !files::exists(&args.db) {
        return refuse(format!("Database not found: {}", args.db));
    }
    let output = args.output.as_deref().map(js::resolve);
    if let Some(path) = &output
        && let Some(reason) = refusal(&args.db, path)?
    {
        return refuse(format!("Refused --output {path}: {reason}."));
    }
    let database = db::open_readonly(&args.db)?;
    // One state of the graph, also when another process writes it now.
    database.execute_batch("BEGIN")?;
    let selection = select::select(&database, args)?;
    drop(database);
    let (graph, notes) = match selection {
        Selection::Graph { graph, notes } => (graph, notes),
        Selection::None => {
            eprintln!("(no matches): {}", args.from.as_deref().unwrap_or_default());
            return Ok(Output::new("", exit::NOT_FOUND));
        }
        Selection::Ambiguous(matches) => {
            resolve::print_disambiguation(&matches, None);
            return Ok(Output::new("", exit::AMBIGUOUS));
        }
    };
    for note in notes {
        eprintln!("{note}");
    }
    let document = render(&graph);
    let Some(path) = output else { return Ok(Output::success(document)) };
    write_atomically(&path, &document)?;
    eprintln!("Wrote {path}: {} nodes, {} edges", graph.nodes.len(), graph.edges.len());
    Ok(Output::default())
}

fn io_error(error: &io::Error, call: &str, path: &str) -> Error {
    Error::Message(js::io_error(error, call, path))
}

/// Why an export must not replace `path`, or `None` when it may.
fn refusal(db: &str, path: &str) -> Result<Option<&'static str>> {
    const DATABASE: Option<&str> = Some("it is the database file");
    if let Ok(metadata) = fs::metadata(path) {
        if metadata.is_dir() {
            return Ok(Some("it is a directory"));
        }
        let real = |path: &str| fs::canonicalize(path).map_err(|error| io_error(&error, "realpath", path));
        if real(path)? == real(db)? {
            return Ok(DATABASE);
        }
    }
    if path == js::resolve(db) {
        return Ok(DATABASE);
    }
    Ok(files::is_env_file(path).then_some("it is a .env file"))
}

/// Replace the target through a temporary file in its directory, which is created when needed.
fn write_atomically(path: &str, document: &str) -> Result<()> {
    let directory = js::dirname(path);
    fs::create_dir_all(directory).map_err(|error| io_error(&error, "mkdir", directory))?;
    let temporary = js::join(directory, &format!(".repo-graph-{}-{}.tmp", std::process::id(), js::now_ms()));
    let written = fs::write(&temporary, document)
        .map_err(|error| io_error(&error, "open", &temporary))
        .and_then(|()| fs::rename(&temporary, path).map_err(|error| io_error(&error, "rename", &temporary)));
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written
}
