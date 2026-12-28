//! Read-only git access (`git.ts`).

use crate::js;
use std::process::{Command, Stdio};

/// Run git with an argument vector; `None` when git fails.
pub fn run(args: &[&str], cwd: &str) -> Option<String> {
    let output = Command::new("git").args(args).current_dir(cwd).stdin(Stdio::null()).output().ok()?;
    if !output.status.success() || output.stdout.len() > 64 * 1024 * 1024 {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Resolve one user-supplied revision to a commit sha; `Err` holds the message to print.
pub fn resolve_ref(reference: &str, cwd: &str) -> Result<String, String> {
    if reference.is_empty() || reference.starts_with('-') || reference.contains("..") || reference.contains(js::is_js_space) {
        return Err(format!("The git ref is not valid: {reference}. Use one revision, not a range."));
    }
    let out = run(&["rev-parse", "--verify", "--end-of-options", &format!("{reference}^{{commit}}")], cwd).unwrap_or_default();
    let sha = js::trim(&out);
    if !(40..=64).contains(&sha.len()) || !sha.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(format!("The git ref does not name a commit: {reference}."));
    }
    Ok(sha.to_string())
}
