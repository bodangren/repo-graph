//! Resident-memory guard (`memory-guard.ts`).

use crate::js;
use crate::model::{Error, Result, fail};

const DEFAULT_LIMIT_MIB: u64 = 4096;
const MEBIBYTE: u64 = 1024 * 1024;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// Current resident set size in bytes, or 0 when `/proc` is unavailable.
pub fn rss_bytes() -> u64 {
    std::fs::read_to_string("/proc/self/statm")
        .ok()
        .and_then(|text| text.split_whitespace().nth(1)?.parse::<u64>().ok())
        .map_or(0, |pages| pages * 4096)
}

/// Resident set size rounded to MiB for stage diagnostics.
pub fn rss_mib_rounded() -> u64 {
    (rss_bytes() + MEBIBYTE / 2) / MEBIBYTE
}

/// Return freed heap memory to the system. The allocator otherwise keeps it, and the next stage adds its own on top.
pub fn release_freed() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        unsafe extern "C" {
            safe fn malloc_trim(pad: usize) -> i32;
        }
        malloc_trim(0);
    }
}

/// Let the threads share two allocator arenas. Memory that the extraction threads free stays in their own arena,
/// where the thread that builds the graph cannot use it again. Call this before the first thread starts.
pub fn limit_arenas() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    if std::env::var_os("MALLOC_ARENA_MAX").is_none() {
        unsafe extern "C" {
            safe fn mallopt(parameter: i32, value: i32) -> i32;
        }
        const M_ARENA_MAX: i32 = -8;
        mallopt(M_ARENA_MAX, 2);
    }
}

/// Parse `REPO_GRAPH_MAX_RSS_MB`; `None` means the guard is disabled.
pub fn limit_mib() -> Result<Option<u64>> {
    let raw = std::env::var_os("REPO_GRAPH_MAX_RSS_MB").unwrap_or_default();
    let raw = raw.to_string_lossy();
    if raw.is_empty() {
        return Ok(Some(DEFAULT_LIMIT_MIB));
    }
    let value = js::trim(&raw);
    if value == "0" || value.eq_ignore_ascii_case("off") {
        return Ok(None);
    }
    let parsed = if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) { value.parse::<u64>().ok() } else { None };
    match parsed {
        Some(limit) if (1..=MAX_SAFE_INTEGER).contains(&limit) => Ok(Some(limit)),
        _ => fail("Usage: REPO_GRAPH_MAX_RSS_MB must be a positive integer, 0, or off"),
    }
}

/// Stop work when the resident set reaches the configured limit.
pub fn check(stage: &str) -> Result<()> {
    let Some(limit) = limit_mib()? else { return Ok(()) };
    let rss = rss_bytes();
    if rss < limit.saturating_mul(MEBIBYTE) {
        return Ok(());
    }
    Err(Error::Budget { stage: stage.to_string(), rss_mib: rss.div_ceil(MEBIBYTE), limit_mib: limit })
}
