//! Per-file scan metadata.

use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::os::unix::fs::MetadataExt;

/// `sha256:<hex>` of a byte string.
pub fn hash_bytes(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(71);
    out.push_str("sha256:");
    for byte in Sha256::digest(bytes) {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// Size and modification time in milliseconds, as `statSync` reports them.
pub fn stat(path: &str) -> Option<(i64, i64)> {
    let metadata = std::fs::metadata(path).ok()?;
    let nanos = i128::from(metadata.mtime()) * 1_000_000_000 + i128::from(metadata.mtime_nsec());
    Some((metadata.size() as i64, nanos.div_euclid(1_000_000) as i64))
}

/// True when the path exists, as `existsSync` reports it.
pub fn exists(path: &str) -> bool {
    std::fs::metadata(path).is_ok()
}
