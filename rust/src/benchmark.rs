//! Synthetic benchmark suite (`benchmark/`).

mod baseline;
mod generator;
mod report;
mod suite;

use crate::cli::BenchmarkArgs;
use crate::files;
use crate::js;
use crate::model::{Error, Output, Result, exit, fail};
use serde_json::{Map, Value, json};
use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::BuildHasher as _;
use std::os::unix::fs::DirBuilderExt as _;
use std::time::{Duration, Instant};

/// Seed of the generated project and of the query draws.
const SEED: u32 = 20_260_528;
const DEFAULT_FILES: u64 = 500;

/// Run the `benchmark` command: measure a generated project, compare with the baseline, and write a report.
pub fn run(args: &BenchmarkArgs) -> Result<Output> {
    let startup = startup_ms();
    let started = Instant::now();
    let now = js::now_ms();
    let root = js::cwd();
    let output = args.output.as_deref().filter(|output| !output.is_empty()).map(|output| js::resolve_from(&root, output));
    // Refused before the run, so that no baseline is written either.
    if let Some(path) = &output
        && files::is_env_file(path)
    {
        return fail(format!("Refused --output {path}: it is a .env file."));
    }
    let files = args.files.unwrap_or(DEFAULT_FILES);
    let project = TempDir::new("rg-bench-project-")?;
    let db_path = js::join(&project.0, "graph.db");
    generator::generate(&project.0, files, SEED)?;
    let metrics = suite::run(&project.0, &db_path, SEED)?;
    let size_receipt = report::size_receipt(&db_path)?;
    let indexes = report::indexes(&db_path)?;
    let mut code = exit::SUCCESS;
    let (state, comparisons) = if args.update_baseline {
        baseline::write(&root, &metrics, now)?;
        ("updated", Vec::new())
    } else if let Some(stored) = baseline::read(&root)? {
        let comparisons = baseline::compare(&metrics, &stored);
        let exceeded: Vec<&baseline::Comparison> = comparisons.iter().filter(|item| item.is_exceeded()).collect();
        for item in &exceeded {
            eprintln!("{} exceeded", item.metric);
        }
        let state = if exceeded.is_empty() { "within-tolerance" } else { "exceeded" };
        if !exceeded.is_empty() {
            code = exit::NOT_FOUND;
        }
        (state, comparisons)
    } else {
        // Printed at once: a report that cannot be written must not hide it.
        crate::print("baseline is missing");
        ("missing", Vec::new())
    };
    let mut out = Map::new();
    out.insert("metrics".into(), metrics);
    out.insert("seed".into(), json!(SEED));
    out.insert("fileCount".into(), json!(files));
    out.insert("host".into(), json!(report::hostname()));
    // The key is part of the report format; its value names the program that was measured.
    out.insert("bunVersion".into(), json!(concat!("none (repo-graph ", env!("CARGO_PKG_VERSION"), ", Rust)")));
    out.insert("date".into(), json!(report::iso_date(now)));
    out.insert(
        "baseline".into(),
        json!({
            "state": state,
            "path": baseline::path(&root),
            "tolerance": baseline::TOLERANCE,
            "comparisons": comparisons.iter().map(baseline::Comparison::to_json).collect::<Vec<Value>>(),
        }),
    );
    out.insert("startupExcludedMs".into(), json!(startup));
    out.insert("totalDurationMs".into(), json!(milliseconds(started.elapsed())));
    out.insert("indexes".into(), indexes);
    out.insert("sizeReceipt".into(), size_receipt);
    let path = output.unwrap_or_else(|| js::join(&root, &format!("benchmark/results/{}.json", report::file_stamp(now))));
    write_json(&path, &Value::Object(out))?;
    Ok(Output::new("", code))
}

fn milliseconds(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

/// Processor time that the process used before the command started, or 0 when `/proc` is unavailable.
fn startup_ms() -> f64 {
    let text = fs::read_to_string("/proc/self/schedstat").unwrap_or_default();
    text.split_whitespace().next().and_then(|nanoseconds| nanoseconds.parse::<f64>().ok()).unwrap_or(0.0) / 1e6
}

/// Write formatted JSON, creating the directory when needed.
fn write_json(path: &str, value: &Value) -> Result<()> {
    let directory = js::dirname(path);
    fs::create_dir_all(directory).map_err(|error| Error::Message(js::io_error(&error, "mkdir", directory)))?;
    fs::write(path, js::stringify_pretty(value) + "\n").map_err(|error| Error::Message(js::io_error(&error, "open", path)))
}

/// A private directory that is removed when the value is dropped.
struct TempDir(String);

impl TempDir {
    fn new(prefix: &str) -> Result<Self> {
        const NAME_CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        let base = ["TMPDIR", "TMP", "TEMP"].iter().find_map(|name| std::env::var(name).ok().filter(|value| !value.is_empty()));
        let base = js::resolve(base.as_deref().unwrap_or("/tmp"));
        loop {
            let mut random = RandomState::new().hash_one(prefix);
            let suffix: String = std::iter::repeat_with(|| {
                let ch = NAME_CHARS[random as usize % NAME_CHARS.len()];
                random /= NAME_CHARS.len() as u64;
                char::from(ch)
            })
            .take(6)
            .collect();
            let path = js::join(&base, &format!("{prefix}{suffix}"));
            match fs::DirBuilder::new().mode(0o700).create(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(Error::Message(js::io_error(&error, "mkdtemp", &path))),
            }
        }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
