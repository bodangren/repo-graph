//! Stored metrics and their comparison with a run (`baseline.ts`).

use super::{report, write_json};
use crate::files;
use crate::js;
use crate::model::{Result, fail};
use serde_json::{Value, json};
use std::io::ErrorKind;

/// Largest allowed multiple of a baseline metric.
pub const TOLERANCE: f64 = 2.0;

const METRICS: [(&str, &str); 11] = [
    ("scan", "durationMs"),
    ("deps", "p50"),
    ("deps", "p95"),
    ("deps", "p99"),
    ("callers", "p50"),
    ("callers", "p95"),
    ("callers", "p99"),
    ("path", "p50"),
    ("path", "p95"),
    ("path", "p99"),
    ("stats", "durationMs"),
];

/// One metric next to its baseline value, which is absent when the baseline has no usable number.
pub struct Comparison {
    pub metric: String,
    value: f64,
    baseline: Option<f64>,
}

impl Comparison {
    fn ratio(&self) -> Option<f64> {
        self.baseline.map(|baseline| match baseline {
            0.0 if self.value > 0.0 => f64::INFINITY,
            0.0 => 1.0,
            _ => self.value / baseline,
        })
    }

    /// Whether the value is above the tolerance.
    pub fn is_exceeded(&self) -> bool {
        self.ratio().is_some_and(|ratio| ratio > TOLERANCE)
    }

    /// Report entry; an infinite ratio becomes `null`.
    pub fn to_json(&self) -> Value {
        let status = match self.baseline {
            None => "no-baseline",
            Some(_) if self.is_exceeded() => "exceeded",
            Some(_) => "ok",
        };
        json!({ "metric": self.metric, "value": self.value, "baseline": self.baseline, "ratio": self.ratio(), "status": status })
    }
}

/// Compare every metric with a baseline file, in a fixed order.
pub fn compare(metrics: &Value, stored: &Value) -> Vec<Comparison> {
    let number = |metrics: &Value, section: &str, name: &str| metrics.get(section)?.get(name)?.as_f64();
    METRICS
        .iter()
        .map(|(section, name)| Comparison {
            metric: format!("{section}.{name}"),
            value: number(metrics, section, name).unwrap_or(0.0),
            baseline: stored.get("metrics").and_then(|metrics| number(metrics, section, name)).filter(|value| *value >= 0.0),
        })
        .collect()
}

/// Baseline file of a project root.
pub fn path(root: &str) -> String {
    js::join(root, "benchmark/baseline.json")
}

/// Replace the baseline with the metrics of this run.
pub fn write(root: &str, metrics: &Value, now: i64) -> Result<()> {
    let path = path(root);
    if files::is_env_file(&path) {
        return fail(format!("Invalid baseline file {path}: it is a .env file"));
    }
    if let Err(error) = files::check(path.as_ref()) {
        return fail(format!("Invalid baseline file {path}: {error}"));
    }
    write_json(&path, &json!({ "host": report::hostname(), "date": report::iso_date(now), "metrics": metrics }))
}

/// Read the baseline; `None` when there is no file.
pub fn read(root: &str) -> Result<Option<Value>> {
    let path = path(root);
    if !files::exists(&path) {
        return Ok(None);
    }
    let invalid = |problem: String| fail(format!("Invalid baseline file {path}: {problem}"));
    // A JSON parse error quotes the text.
    if files::is_env_file(&path) {
        return invalid("it is a .env file".into());
    }
    let text = match files::read(&path) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        // A directory opens and then fails to read; that message has no path.
        Err(error) if error.kind() == ErrorKind::IsADirectory => return invalid("EISDIR: illegal operation on a directory, read".into()),
        Err(error) => return invalid(js::io_error(&error, "open", &path)),
    };
    let message = js::json_parse_error(&text);
    if !message.is_empty() {
        return invalid(message);
    }
    let stored: Value = match js::parse_json(&strict_json(&text)) {
        Ok(stored) => stored,
        Err(error) => return invalid(error.to_string()),
    };
    if stored.is_null() {
        return invalid("expected an object that holds a metrics object".into());
    }
    for (section, name) in METRICS {
        let value = stored.get("metrics").and_then(|metrics| metrics.get(section)?.get(name)?.as_f64());
        if value.is_some_and(|value| value < 0.0) {
            return fail(format!("Invalid baseline value for {section}.{name} in {path}: expected a finite number of 0 or more"));
        }
    }
    Ok(Some(stored))
}

/// Rewrite the parts of valid JSON that `JSON.parse` accepts and `serde_json` does not.
///
/// A number beyond the range of a double is infinite in JavaScript and thus an invalid metric, like the -1 that replaces it.
/// Escaped lone surrogates cannot be part of a metric name, so any surrogate escape can become U+FFFD.
fn strict_json(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    let mut in_string = false;
    while let Some(ch) = rest.chars().next() {
        let mut length = ch.len_utf8();
        if in_string && ch == '\\' {
            length = if rest[1..].starts_with('u') { 6 } else { 2 };
            if length == 6 && matches!(&rest[2..4], "d8" | "d9" | "da" | "db" | "dc" | "dd" | "de" | "df") {
                out.push_str("\\ufffd");
                rest = &rest[length..];
                continue;
            }
        } else if ch == '"' {
            in_string = !in_string;
        } else if !in_string && matches!(ch, '-' | '0'..='9') {
            length = rest.find(|ch: char| !matches!(ch, '-' | '+' | '.' | 'e' | 'E' | '0'..='9')).unwrap_or(rest.len());
            if rest[..length].parse::<f64>().is_ok_and(f64::is_infinite) {
                out.push_str("-1");
                rest = &rest[length..];
                continue;
            }
        }
        out.push_str(&rest[..length]);
        rest = &rest[length..];
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compare_one(value: f64, baseline: Value) -> Value {
        compare(&json!({ "scan": { "durationMs": value } }), &json!({ "metrics": { "scan": { "durationMs": baseline } } }))[0].to_json()
    }

    #[test]
    fn exceeds_only_above_the_tolerance() {
        assert_eq!(compare_one(3.0, json!(1.5))["status"], "ok");
        assert_eq!(compare_one(3.0, json!(1.5f64.next_down()))["status"], "exceeded");
        assert_eq!(compare_one(0.0, json!(0))["ratio"], 1.0);
        let infinite = compare_one(1.0, json!(0));
        assert_eq!((&infinite["status"], &infinite["ratio"]), (&json!("exceeded"), &Value::Null));
        assert_eq!(compare_one(1.0, json!("1"))["status"], "no-baseline");
    }

    #[test]
    fn accepts_javascript_json() {
        assert_eq!(strict_json(r#"{"a\\":1e999,"1e999\"":"\uD83D\ude00","b":[-1e999,1.5e3]}"#), r#"{"a\\":-1,"1e999\"":"\uD83D\ufffd","b":[-1,1.5e3]}"#);
    }
}
