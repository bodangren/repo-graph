//! Parts of the benchmark report (`report.ts`).

use super::TempDir;
use crate::db;
use crate::js;
use crate::model::{Error, Result};
use crate::schema;
use serde_json::{Value, json};
use std::fs;

const REQUIRED_INDEX: &str = "idx_edges_source_target";

/// `Date.toISOString()` for milliseconds since the Unix epoch.
pub fn iso_date(milliseconds: i64) -> String {
    let (days, time) = (milliseconds.div_euclid(86_400_000), milliseconds.rem_euclid(86_400_000));
    // Civil date from a day count, with years that start in March.
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    let (hour, minute, second) = (time / 3_600_000, time / 60_000 % 60, time / 1000 % 60);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{:03}Z", time % 1000)
}

/// UTC time for report file names, without colons and milliseconds.
pub fn file_stamp(milliseconds: i64) -> String {
    format!("{}Z", iso_date(milliseconds)[..19].replace(':', "-"))
}

/// Name of this machine.
pub fn hostname() -> String {
    fs::read_to_string("/proc/sys/kernel/hostname").map(|name| name.trim_end().to_string()).unwrap_or_default()
}

/// Named indexes of a database and the required ones that it lacks.
pub fn indexes(db_path: &str) -> Result<Value> {
    let db = db::open_readonly(db_path)?;
    let mut present = db::rows(&db, "SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL", [], |row| db::required(row, 0))?;
    present.sort_by(|left, right| js::utf16_compare(left, right));
    let missing: Vec<&str> = if present.iter().any(|name| name == REQUIRED_INDEX) { Vec::new() } else { vec![REQUIRED_INDEX] };
    Ok(json!({ "missing": missing, "present": present }))
}

/// Size of a database without and with the required index, measured on a copy.
pub fn size_receipt(db_path: &str) -> Result<Value> {
    let directory = TempDir::new("rg-bench-size-")?;
    let copy = js::join(&directory.0, "graph.db");
    fs::copy(db_path, &copy).map_err(|error| Error::Message(js::io_error(&error, "copyfile", db_path)))?;
    let db = db::open(&copy)?;
    db.execute_batch(&format!("DROP INDEX IF EXISTS {REQUIRED_INDEX}; VACUUM;"))?;
    let before = fs::metadata(&copy)?.len();
    schema::create_indexes(&db)?;
    db.execute_batch("VACUUM;")?;
    let after = fs::metadata(&copy)?.len();
    Ok(json!({ "beforeBytes": before, "afterBytes": after, "ratio": after as f64 / before as f64 }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_dates_like_javascript() {
        assert_eq!(iso_date(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_date(1_709_210_096_789), "2024-02-29T12:34:56.789Z");
        assert_eq!(iso_date(-1), "1969-12-31T23:59:59.999Z");
        assert_eq!(file_stamp(1_780_011_030_123), "2026-05-28T23-30-30Z");
    }
}
