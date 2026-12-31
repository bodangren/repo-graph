//! Graph rows and the constants shared by every command.

use crate::config;
use crate::persist::ScannedFile;
use std::borrow::Cow;
use std::sync::Arc;

/// Process exit codes (`ExitCode` in `contract.ts`).
pub mod exit {
    pub const SUCCESS: i32 = 0;
    pub const NOT_FOUND: i32 = 1;
    pub const AMBIGUOUS: i32 = 2;
    pub const MISUSE: i32 = 3;
    pub const RUNTIME_ERROR: i32 = 4;
}

/// Edge types that impact, affected, and reach traversals follow.
pub const IMPACT_TRAVERSAL_EDGE_TYPES: [&str; 9] = [
    "imports", "calls", "references", "renders", "queries", "mutates", "param_flow", "uses_hook", "tested_by",
];

/// Edge types from a declaration to the types that it uses. `impact`, `explore`, `callers`, and `verify` follow them.
/// The `reach` table and the affected files do not, because a change of a type does not change what runs.
pub const TYPE_EDGE_TYPES: [&str; 3] = ["uses_type", "extends", "implements"];

/// Edge types that the scanner owns; a configuration cannot claim them.
pub const SCANNER_EDGE_TYPES: [&str; 18] = [
    "contains", "imports", "extends", "implements", "uses_type", "calls", "depends_on", "exports", "tested_by", "has_field",
    "references", "renders", "uses_hook", "queries", "mutates", "param_flow", "provides", "consumes",
];

/// One copy of each repeated text of the rows. Most call metadata, tags, names, and documentation records repeat.
#[derive(Default)]
pub struct Texts(rustc_hash::FxHashSet<Arc<str>>);

impl Texts {
    pub fn get(&mut self, text: &str) -> Arc<str> {
        match self.0.get(text) {
            Some(known) => known.clone(),
            None => {
                let new: Arc<str> = text.into();
                self.0.insert(new.clone());
                new
            }
        }
    }

    /// Replace `text` with the shared copy, which may be `text` itself.
    pub fn share(&mut self, text: &mut Arc<str>) {
        match self.0.get(&**text) {
            Some(known) => *text = known.clone(),
            None => {
                self.0.insert(text.clone());
            }
        }
    }

    pub fn node(&mut self, node: &mut Node) {
        self.share(&mut node.name);
        node.tags.iter_mut().chain(&mut node.documentation).for_each(|text| self.share(text));
    }

    pub fn edge(&mut self, edge: &mut Edge) {
        edge.metadata.iter_mut().for_each(|text| self.share(text));
    }
}

/// One graph node. `documentation` and `tags` hold their serialized JSON.
#[derive(Clone, Debug, Default)]
pub struct Node {
    pub id: Arc<str>,
    pub kind: Cow<'static, str>,
    pub name: Arc<str>,
    pub file_path: Arc<str>,
    pub line_start: Option<u32>,
    pub line_end: Option<u32>,
    pub summary: Option<Box<str>>,
    pub documentation: Option<Arc<str>>,
    pub tags: Option<Arc<str>>,
    pub complexity: Option<&'static str>,
    pub package_id: Option<Arc<str>>,
}

/// One graph edge. Every scanner edge is `forward` with weight 1.
#[derive(Clone, Debug)]
pub struct Edge {
    pub source: Arc<str>,
    pub target: Arc<str>,
    pub kind: Cow<'static, str>,
    pub metadata: Option<Arc<str>>,
}

/// A name that a node uses and that has no target: a row of `unresolved`, not an edge.
#[derive(Debug)]
pub struct Unresolved {
    pub source: Arc<str>,
    /// Type that the edge would have.
    pub kind: Cow<'static, str>,
    pub expression: Arc<str>,
    /// First line, for calls only.
    pub line: Option<u32>,
    /// Literal fields that the edge would have.
    pub metadata: Option<Arc<str>>,
}

/// Scanner output ready for persistence.
#[derive(Default)]
pub struct Snapshot {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    /// Empty when the scan handed its rows to a sink.
    pub unresolved: Vec<Unresolved>,
    /// Unresolved dynamic fetch-target count per absolute file path.
    pub contract_unresolved: Vec<(String, u64)>,
    /// Content hash and interface digest of each read file; see [`crate::link::interface`].
    pub interfaces: Vec<(Arc<str>, String)>,
    /// The stored [`crate::uses::Uses`] of each read file with module statements.
    pub uses: Vec<(Arc<str>, String)>,
    /// The import closure of each read file, for a scan that reads the files that it reaches.
    pub closures: Vec<(Arc<str>, Vec<String>)>,
    /// Each parsed file as it was read, for its freshness record.
    pub records: Vec<ScannedFile>,
    /// The custom edges of a full scan, which follow `edges` in the database.
    pub configured: config::Generator,
}

/// Errors that end a command. `Budget` carries the memory guard's JSON fields.
#[derive(Debug)]
pub enum Error {
    Message(String),
    Budget { stage: String, rss_mib: u64, limit_mib: u64 },
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Message(message) => f.write_str(message),
            Error::Budget { stage, rss_mib, limit_mib } => write!(
                f,
                "memory budget exceeded at {stage}: RSS {rss_mib} MiB > limit {limit_mib} MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope"
            ),
        }
    }
}

impl std::error::Error for Error {}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        // Bun reports the bare SQLite message.
        match error {
            rusqlite::Error::SqliteFailure(_, Some(message)) => Error::Message(message),
            rusqlite::Error::SqlInputError { msg, .. } => Error::Message(msg),
            other => Error::Message(other.to_string()),
        }
    }
}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Error::Message(error.to_string())
    }
}

/// Build an [`Error::Message`].
pub fn fail<T>(message: impl Into<String>) -> Result<T, Error> {
    Err(Error::Message(message.into()))
}

/// Result alias used across the crate.
pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Text for stdout and the exit code of a command. Empty text prints nothing.
#[derive(Debug, Default)]
pub struct Output {
    pub text: String,
    pub code: i32,
}

impl Output {
    /// Output of a command that succeeded.
    pub fn success(text: String) -> Self {
        Self { text, code: exit::SUCCESS }
    }

    /// Output with an explicit exit code.
    pub fn new(text: impl Into<String>, code: i32) -> Self {
        Self { text: text.into(), code }
    }
}
