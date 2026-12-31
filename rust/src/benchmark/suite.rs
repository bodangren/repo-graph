//! The five timed workloads (`suite.ts`).

use super::milliseconds;
use crate::cli::Flags;
use crate::commands;
use crate::db;
use crate::js;
use crate::model::Result;
use crate::persist;
use crate::resolve;
use crate::scan;
use rustc_hash::FxHashSet;
use serde_json::{Value, json};
use std::time::Instant;

const QUERY_SAMPLES: usize = 100;
const PATH_SAMPLES: usize = 20;

/// Scan a generated project into `db_path` and time the queries on it.
pub fn run(project: &str, db_path: &str, seed: u32) -> Result<Value> {
    let started = Instant::now();
    let config = js::join(project, "tsconfig.json");
    let (snapshot, files) = scan::scan_configured(Some(&config), None)?;
    persist::write_atomically(db_path, snapshot, None, files, &[], project, &[], Default::default())?;
    let scan_ms = milliseconds(started.elapsed());

    let db = db::open_readonly(db_path)?;
    let names = db::rows(&db, "SELECT name FROM nodes WHERE type = 'function' ORDER BY name", [], |row| db::required(row, 0))?;
    let draws = Draws::new(names, seed);
    let flags = Flags::default();
    let deps = measure(QUERY_SAMPLES, |sample| {
        let found = resolve::resolve_node(&db, cycle::<String>(&draws.deps, sample))?;
        commands::deps(&db, found, false, &flags).map(drop)
    })?;
    let callers = measure(QUERY_SAMPLES, |sample| {
        let found = resolve::resolve_node(&db, cycle::<String>(&draws.callers, sample))?;
        commands::callers(&db, found, &flags).map(drop)
    })?;
    let path = measure(PATH_SAMPLES, |sample| {
        let (from, to) = cycle(&draws.paths, sample);
        commands::path(&db, from, to, false).map(drop)
    })?;
    let started = Instant::now();
    commands::stats(&db, &Default::default(), false)?;
    let stats_ms = milliseconds(started.elapsed());
    Ok(json!({ "scan": { "durationMs": scan_ms }, "deps": deps, "callers": callers, "path": path, "stats": { "durationMs": stats_ms } }))
}

fn cycle<T>(items: &[T], index: usize) -> &T {
    &items[index % items.len()]
}

/// Function names and connected pairs that the queries use.
struct Draws {
    deps: Vec<String>,
    callers: Vec<String>,
    paths: Vec<(String, String)>,
}

impl Draws {
    fn new(names: Vec<String>, seed: u32) -> Self {
        let known: FxHashSet<&str> = names.iter().map(String::as_str).collect();
        // Every generated `evaluateN` reaches `valueN` through the calls of its module.
        let mut reachable: Vec<u64> = names
            .iter()
            .filter_map(|name| name.strip_prefix("value"))
            .filter(|number| known.contains(format!("evaluate{number}").as_str()))
            .filter_map(|number| number.parse().ok())
            .collect();
        reachable.sort_unstable();
        let paths = sample(reachable, PATH_SAMPLES, seed).into_iter().map(|index| (format!("evaluate{index}"), format!("value{index}"))).collect();
        let picked = sample(names, 240, seed);
        let deps: Vec<String> = picked.iter().take(100).cloned().collect();
        let callers: Vec<String> = picked.iter().skip(100).take(100).cloned().collect();
        Self { callers: if callers.is_empty() { picked } else { callers }, deps, paths }
    }
}

/// Up to `count` different items in the draw order of a seeded linear congruential generator.
fn sample<T>(mut pool: Vec<T>, count: usize, seed: u32) -> Vec<T> {
    let mut state = seed;
    (0..count.min(pool.len()))
        .map(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            pool.remove(state as usize % pool.len())
        })
        .collect()
}

fn measure(samples: usize, mut run: impl FnMut(usize) -> Result<()>) -> Result<Value> {
    let mut durations = Vec::with_capacity(samples);
    for sample in 0..samples {
        let started = Instant::now();
        run(sample)?;
        durations.push(milliseconds(started.elapsed()));
    }
    durations.sort_by(f64::total_cmp);
    Ok(json!({ "p50": percentile(&durations, 50), "p95": percentile(&durations, 95), "p99": percentile(&durations, 99), "samples": samples }))
}

/// Nearest-rank percentile of sorted values.
fn percentile(sorted: &[f64], percent: usize) -> f64 {
    sorted[(percent * sorted.len()).div_ceil(100) - 1]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_the_pairs_of_the_bun_version() {
        assert_eq!(sample((0..500).collect(), 8, 20_260_528), [231, 67, 435, 113, 390, 135, 457, 422]);
        assert_eq!(sample(vec![0, 1, 2], 20, 20_260_528), [2, 0, 1]);
    }

    #[test]
    fn ranks_percentiles() {
        let values: Vec<f64> = (1..=20).map(f64::from).collect();
        assert_eq!([50, 95, 99].map(|percent| percentile(&values, percent)), [10.0, 19.0, 20.0]);
        assert_eq!(percentile(&[7.0], 50), 7.0);
    }
}
