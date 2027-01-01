//! Per-file scan metadata.

use crate::js;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

/// Resolve symlinks; a path that does not exist resolves through its nearest existing parent.
pub fn real_path(absolute: &str) -> String {
    match std::fs::canonicalize(absolute) {
        Ok(real) => real.to_string_lossy().into_owned(),
        Err(_) if absolute == "/" => absolute.to_string(),
        Err(_) => js::join(&real_path(js::dirname(absolute)), js::basename(absolute)),
    }
}

/// What a command prints in place of the text of a `.env*` file.
pub const ENV_TEXT: &str = "(text of a .env file is not shown)";

/// Whether a path, or the file that it links to, is a `.env*` file. No command prints the text of such a file or writes over
/// it.
pub fn is_env_file(path: &str) -> bool {
    let is_named = |path: &Path| path.file_name().is_some_and(|name| name.as_encoded_bytes().to_ascii_lowercase().starts_with(b".env"));
    is_named(Path::new(path)) || std::fs::canonicalize(path).is_ok_and(|real| is_named(&real))
}

/// `sha256:<hex>` of a byte string.
pub fn hash_bytes(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(71);
    out.push_str("sha256:");
    for byte in Sha256::digest(bytes) {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// The stored hash of a file that a scan cannot read.
pub const UNREADABLE: &str = "sha256:unreadable";

/// Size and modification time in milliseconds, as `statSync` reports them.
pub fn stat(path: &str) -> Option<(i64, i64)> {
    std::fs::metadata(path).ok().map(|metadata| size_and_time(&metadata))
}

/// The pair of [`stat`] from metadata that is already read.
pub fn size_and_time(metadata: &std::fs::Metadata) -> (i64, i64) {
    let nanos = i128::from(metadata.mtime()) * 1_000_000_000 + i128::from(metadata.mtime_nsec());
    (metadata.size() as i64, nanos.div_euclid(1_000_000) as i64)
}

/// The content of a file. Each read of a source, configuration, or included file goes through this function, and none of
/// them waits: see [`check`].
pub fn read(path: impl AsRef<Path>) -> std::io::Result<Vec<u8>> {
    check(path.as_ref())?;
    std::fs::read(path)
}

/// Refuse to open a pipe, a socket, or a device, to read it or to write it. The open of a pipe waits for the other end,
/// and a device can give bytes without end. A missing path and a directory pass, because the open reports them at once.
pub fn check(path: &Path) -> std::io::Result<()> {
    if std::fs::metadata(path).is_ok_and(|metadata| !metadata.is_file() && !metadata.is_dir()) {
        return Err(std::io::Error::other(format!("{} is not a regular file", path.display())));
    }
    Ok(())
}

/// True when the path, or what it links to, is a regular file. A path that is something else has no content to read,
/// and a graph treats it as deleted.
pub fn is_file(path: &str) -> bool {
    std::fs::metadata(path).is_ok_and(|metadata| metadata.is_file())
}

/// True when the path exists, as `existsSync` reports it.
pub fn exists(path: &str) -> bool {
    std::fs::metadata(path).is_ok()
}
