//! HTTP and environment contracts without a counterpart (`computeContractOrphans` in `contracts.ts`).

use crate::contracts::{LAYER_META_KEY, UNRESOLVED_META_KEY};
use crate::db;
use crate::js;
use crate::meta;
use crate::model::Result;
use rusqlite::Connection;
use rustc_hash::FxHashMap;
use serde_json::{Map, Value, json};
use std::cmp::Ordering;

/// Shown when the graph predates contract tracking.
pub const NOT_INITIALIZED: &str = "contract layer not initialized: run a full scan before trusting contract orphan reports";

/// One provider without a consumer, or one consumer without a provider.
pub struct Orphan {
    pub kind: &'static str,
    pub contract: String,
    pub file: String,
    pub line: f64,
}

/// The contract section of the audit report.
#[derive(Default)]
pub struct Report {
    /// False when the stored contract data can be partial; every count is then zero.
    pub initialized: bool,
    matched: usize,
    unresolved: f64,
    /// Dead routes, unserved fetches, unread variables, and unset variables.
    orphans: [Vec<Orphan>; 4],
}

impl Report {
    /// Every orphan in report order.
    pub fn orphans(&self) -> impl Iterator<Item = &Orphan> {
        self.orphans.iter().flatten()
    }

    /// The JSON form of the report.
    pub fn to_json(&self) -> Value {
        let mut out = Map::new();
        out.insert("matched".into(), self.matched.into());
        out.insert("unresolved".into(), self.unresolved.into());
        for (key, list) in ["deadRoutes", "unservedFetches", "unreadEnvs", "unsetEnvs"].into_iter().zip(&self.orphans) {
            let list = list.iter().map(|orphan| {
                json!({ "kind": orphan.kind, "contractId": orphan.contract, "file": orphan.file, "line": orphan.line })
            });
            out.insert(key.into(), list.collect());
        }
        out.insert("initialized".into(), self.initialized.into());
        if !self.initialized {
            out.insert("diagnostic".into(), NOT_INITIALIZED.into());
        }
        Value::Object(out)
    }
}

/// File and line of a provider or consumer.
type Site = (String, f64);

/// One contract with the sites of its edges.
#[derive(Default)]
struct Contract {
    id: String,
    providers: Vec<Site>,
    consumers: Vec<Site>,
}

/// Contracts in id order with their sites in edge order.
fn load(db: &Connection) -> Result<Vec<Contract>> {
    let sql = "
    SELECT e.source AS source, e.target AS target, e.type AS type, e.metadata AS metadata,
           n.file_path AS filePath, n.line_start AS lineStart
    FROM edges e
    LEFT JOIN nodes n ON n.id = e.source
    WHERE e.type IN ('provides', 'consumes')
    ORDER BY e.target, e.source, e.type
  ";
    let mut contracts: Vec<Contract> = Vec::new();
    db::rows(db, sql, [], |row| {
        let id = db::required(row, 1)?;
        let recorded = db::text(row, 3)?.and_then(|metadata| js::parse_json::<Value>(&metadata).ok()).and_then(|metadata| {
            Some((metadata.get("file")?.as_str()?.to_string(), metadata.get("line")?.as_f64()?))
        });
        let site = match recorded {
            Some(site) => site,
            None => (db::required(row, 4)?, row.get::<_, Option<f64>>(5)?.unwrap_or(1.0)),
        };
        if contracts.last().is_none_or(|last| last.id != id) {
            contracts.push(Contract { id, ..Contract::default() });
        }
        if let Some(contract) = contracts.last_mut() {
            let sites = if db::required(row, 2)? == "provides" { &mut contract.providers } else { &mut contract.consumers };
            sites.push(site);
        }
        Ok(())
    })?;
    Ok(contracts)
}

/// Total of the stored per-file counts of fetch targets that are not static.
fn unresolved_count(db: &Connection) -> Result<f64> {
    let counts = meta::get(db, UNRESOLVED_META_KEY)?.and_then(|raw| js::parse_json::<Value>(&raw).ok());
    Ok(match counts {
        Some(Value::Object(counts)) => counts.values().filter_map(Value::as_f64).sum(),
        Some(Value::Array(counts)) => counts.iter().filter_map(Value::as_f64).sum(),
        _ => 0.0,
    })
}

/// Method and path segments of an `http:<METHOD> /path` id.
fn http_pattern(id: &str) -> Option<(&str, Vec<&str>)> {
    let (method, path) = id.strip_prefix("http:")?.split_once(' ')?;
    (!method.is_empty() && path.starts_with('/')).then(|| (method, path.split('/').filter(|segment| !segment.is_empty()).collect()))
}

/// Pair each HTTP contract that has only consumers with the most literal route pattern that serves it.
fn match_patterns(contracts: &[Contract]) -> Vec<bool> {
    struct Route<'c> {
        index: usize,
        segments: Vec<&'c str>,
        literals: usize,
    }
    let mut routes: FxHashMap<(&str, usize), Vec<Route>> = FxHashMap::default();
    for (index, contract) in contracts.iter().enumerate().filter(|(_, contract)| !contract.providers.is_empty()) {
        if let Some((method, segments)) = http_pattern(&contract.id) {
            let literals = segments.iter().filter(|segment| **segment != "{}").count();
            routes.entry((method, segments.len())).or_default().push(Route { index, segments, literals });
        }
    }
    let mut matched = vec![false; contracts.len()];
    for (index, contract) in contracts.iter().enumerate().filter(|(_, contract)| contract.providers.is_empty()) {
        let Some((method, segments)) = http_pattern(&contract.id) else { continue };
        let best = routes
            .get(&(method, segments.len()))
            .into_iter()
            .flatten()
            .filter(|route| segments.iter().zip(&route.segments).all(|(used, served)| used == served || *served == "{}"))
            .min_by(|left, right| {
                let by_id = || js::utf16_compare(&contracts[left.index].id, &contracts[right.index].id);
                right.literals.cmp(&left.literals).then_with(by_id)
            });
        if let Some(route) = best {
            matched[index] = true;
            matched[route.index] = true;
        }
    }
    matched
}

/// Match providers with consumers and report the rest. Contracts in `allow` are never dead routes.
pub fn compute(db: &Connection, allow: &[String]) -> Result<Report> {
    if meta::get(db, LAYER_META_KEY)?.is_none() {
        return Ok(Report::default());
    }
    let contracts = load(db)?;
    let mut report = Report { initialized: true, unresolved: unresolved_count(db)?, ..Report::default() };
    let matched = match_patterns(&contracts);
    for (contract, matched) in contracts.into_iter().zip(matched) {
        if matched || (!contract.providers.is_empty() && !contract.consumers.is_empty()) {
            report.matched += 1;
            continue;
        }
        let is_http = contract.id.starts_with("http:");
        let is_provided = !contract.providers.is_empty();
        if is_provided && is_http && allow.contains(&contract.id) {
            continue;
        }
        let (list, kind) = match (is_provided, is_http) {
            (true, true) => (0, "dead-route"),
            (false, true) => (1, "unserved-fetch"),
            (true, false) => (2, "unread-env"),
            (false, false) => (3, "unset-env"),
        };
        let sites = if is_provided { contract.providers } else { contract.consumers };
        report.orphans[list].extend(sites.into_iter().map(|(file, line)| Orphan { kind, contract: contract.id.clone(), file, line }));
    }
    for list in &mut report.orphans {
        list.sort_by(|left, right| {
            js::locale_compare(&left.contract, &right.contract)
                .then_with(|| js::locale_compare(&left.file, &right.file))
                .then_with(|| left.line.partial_cmp(&right.line).unwrap_or(Ordering::Equal))
        });
    }
    Ok(report)
}
