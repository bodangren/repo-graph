//! Shared harness of the command tests. The rules are in `tests/README.md`.

#![allow(dead_code)]

use regex::Regex;
use rusqlite::{Connection, OpenFlags, types::ValueRef};
use std::collections::BTreeSet;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::LazyLock;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Length of every project path, so that table padding does not depend on the machine.
const ROOT_LENGTH: usize = 64;

/// Parent of every test directory. The full-text index ranks results by the words of the file path, so the parent
/// must not come from `TMPDIR`.
const BASE: &str = "/tmp";

/// Name of every project directory. A `tsconfig.json` in it gives this name as the package id.
const PROJECT: &str = "project";

/// Internal tables of the `nodes_fts` index.
const FTS_INTERNAL: [&str; 5] = ["nodes_fts_config", "nodes_fts_content", "nodes_fts_data", "nodes_fts_docsize", "nodes_fts_idx"];

/// Cases that run one or more commands on a fixture. An empty fixture name gives an empty directory without a scan.
#[allow(unused_macros)]
macro_rules! cases {
    ($area:literal, $fixture:literal; $($name:ident => $([$($arg:expr),* $(,)?])+;)*) => {
        $(
            #[test]
            fn $name() {
                let mut case = common::Case::scanned($area, stringify!($name), $fixture);
                $( case.run(&[$($arg),*]); )+
                case.check();
            }
        )*
    };
}

/// Cases without a database: each records whether the command made the missing file.
#[allow(unused_macros)]
macro_rules! missing_database {
    ($area:literal; $($name:ident => $([$($arg:expr),* $(,)?])+;)*) => {
        $(
            #[test]
            fn $name() {
                let mut case = common::Case::new($area, stringify!($name), "");
                $(
                    case.run(&[$($arg),*]);
                    case.record_created("missing.db");
                )+
                case.check();
            }
        )*
    };
}

static SERIAL: AtomicUsize = AtomicUsize::new(0);

fn manifest() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

pub fn tests_dir() -> PathBuf {
    manifest().join("tests")
}

fn binary() -> PathBuf {
    std::env::var_os("REPO_GRAPH_BIN").map_or_else(|| PathBuf::from(env!("CARGO_BIN_EXE_repo-graph")), PathBuf::from)
}

fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("create a directory");
    for entry in std::fs::read_dir(from).expect("read the fixture") {
        let entry = entry.expect("read a fixture entry");
        let target = to.join(entry.file_name());
        if entry.file_type().expect("read the file type").is_dir() {
            copy_tree(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), &target).expect("copy a fixture file");
        }
    }
}

/// One test case: a private copy of a fixture and the transcript of its commands.
pub struct Case {
    area: &'static str,
    name: &'static str,
    /// The padded directory that holds the project and the home of the case.
    directory: PathBuf,
    pub root: PathBuf,
    home: PathBuf,
    transcript: String,
}

impl Drop for Case {
    fn drop(&mut self) {
        if std::thread::panicking() {
            eprintln!("kept the test directory: {}", self.directory.display());
        } else {
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }
}

/// Options of one command run.
#[derive(Default, Clone, Copy)]
pub struct Run<'a> {
    pub env: &'a [(&'a str, &'a str)],
    pub stdin: Option<&'a str>,
    /// Working directory below the test directory.
    pub cwd: &'a str,
}

/// Result of one command.
pub struct Done {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Case {
    /// Copy `fixtures/<fixture>` into a new directory. An empty fixture name gives an empty directory.
    pub fn new(area: &'static str, name: &'static str, fixture: &str) -> Self {
        let base = Path::new(BASE).canonicalize().expect("the base directory exists");
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        let mut leaf = format!("rg-{}-{serial}-", std::process::id());
        let used = base.as_os_str().len() + 1 + leaf.len() + 1 + PROJECT.len();
        assert!(used <= ROOT_LENGTH, "{} is too long for a test directory", base.display());
        leaf.push_str(&"x".repeat(ROOT_LENGTH - used));
        let directory = base.join(leaf);
        let (root, home) = (directory.join(PROJECT), directory.join("home"));
        let _ = std::fs::remove_dir_all(&directory);
        for part in [&root, &home] {
            std::fs::create_dir_all(part).expect("create the test directory");
        }
        if !fixture.is_empty() {
            copy_tree(&tests_dir().join("fixtures").join(fixture), &root);
        }
        let case = Self { area, name, directory, root, home, transcript: String::new() };
        // Git ignores `node_modules`, so the package links of the workspace are made here.
        if fixture == "workspace" {
            case.link("node_modules/@acme/core", "../../packages/core");
            case.link("node_modules/@acme/app", "../../packages/app");
        }
        case
    }

    /// A copy of the fixture with its graph in `graph.db`. An empty fixture name gives an empty directory.
    pub fn scanned(area: &'static str, name: &'static str, fixture: &str) -> Self {
        let case = Self::new(area, name, fixture);
        if !fixture.is_empty() {
            case.scan();
        }
        case
    }

    /// Record whether a file is there now, and remove it for the next command.
    pub fn record_created(&mut self, path: &str) {
        let created = self.path(path).exists();
        self.part(&format!("created {path}"), if created { "yes" } else { "no" });
        if created {
            self.remove(path);
        }
    }

    pub fn path(&self, relative: &str) -> PathBuf {
        self.root.join(relative)
    }

    pub fn root_str(&self) -> &str {
        self.root.to_str().expect("the path is UTF-8")
    }

    pub fn link(&self, path: &str, target: &str) {
        let link = self.path(path);
        std::fs::create_dir_all(link.parent().expect("a link has a parent")).expect("create a directory");
        std::os::unix::fs::symlink(target, link).expect("create a link");
    }

    pub fn write(&self, path: &str, content: &str) {
        let file = self.path(path);
        std::fs::create_dir_all(file.parent().expect("a file has a parent")).expect("create a directory");
        std::fs::write(file, content).expect("write a file");
    }

    /// Replace one text in a file; the text must be there.
    pub fn replace(&self, path: &str, from: &str, to: &str) {
        let text = self.read(path);
        assert!(text.contains(from), "{path} does not hold {from:?}");
        self.write(path, &text.replacen(from, to, 1));
    }

    pub fn append(&self, path: &str, content: &str) {
        let text = self.read(path);
        self.write(path, &(text + content));
    }

    pub fn read(&self, path: &str) -> String {
        std::fs::read_to_string(self.path(path)).expect("read a file")
    }

    pub fn remove(&self, path: &str) {
        std::fs::remove_file(self.path(path)).expect("remove a file");
    }

    pub fn rename(&self, from: &str, to: &str) {
        std::fs::rename(self.path(from), self.path(to)).expect("rename a file");
    }

    /// Make the binary under test the `repo-graph` of the path, as the installed hooks call it.
    pub fn binary_on_path(&self) {
        let directory = self.home.join("bin");
        std::fs::create_dir_all(&directory).expect("create a directory");
        let target = binary().canonicalize().expect("the binary exists");
        std::os::unix::fs::symlink(target, directory.join("repo-graph")).expect("create a link");
    }

    fn environment(&self, command: &mut Command) {
        let path = std::env::var_os("PATH").unwrap_or_default();
        let path = std::env::join_paths(std::iter::once(self.home.join("bin")).chain(std::env::split_paths(&path)));
        command
            .env_clear()
            .env("PATH", path.expect("join the path"))
            .env("HOME", &self.home)
            .env("TZ", "UTC")
            .env("LANG", "C")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CEILING_DIRECTORIES", self.root.parent().expect("the test directory has a parent"));
    }

    /// Run git with a fixed author and date, so that commit ids do not change.
    pub fn git(&self, args: &[&str]) {
        let mut command = Command::new("git");
        self.environment(&mut command);
        for role in ["AUTHOR", "COMMITTER"] {
            command
                .env(format!("GIT_{role}_NAME"), "Fixture Author")
                .env(format!("GIT_{role}_EMAIL"), "author@example.invalid")
                .env(format!("GIT_{role}_DATE"), "2020-01-02T03:04:05Z");
        }
        let output = command.args(args).current_dir(&self.root).output().expect("git starts");
        assert!(output.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
    }

    /// Make the test directory a repository with one commit. Databases stay untracked.
    pub fn git_fixture(&self) {
        self.git(&["init", "-q", "-b", "main"]);
        self.write(".git/info/exclude", "*.db\n*.db-*\nnode_modules/\n");
        self.commit("fixture");
    }

    pub fn commit(&self, message: &str) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "--no-gpg-sign", "-m", message]);
    }

    /// Run the binary without adding to the transcript.
    pub fn execute(&self, args: &[&str], options: Run) -> Done {
        let mut command = Command::new(binary());
        self.environment(&mut command);
        command.envs(options.env.iter().copied()).args(args).current_dir(self.path(options.cwd));
        command.stdin(if options.stdin.is_some() { Stdio::piped() } else { Stdio::null() });
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command.spawn().expect("the binary starts");
        if let Some(input) = options.stdin {
            child.stdin.take().expect("stdin is piped").write_all(input.as_bytes()).expect("write stdin");
        }
        let output = child.wait_with_output().expect("the binary ends");
        Done {
            code: output.status.code().expect("the binary ends with an exit code"),
            stdout: String::from_utf8(output.stdout).expect("stdout is UTF-8"),
            stderr: String::from_utf8(output.stderr).expect("stderr is UTF-8"),
        }
    }

    /// [`Case::execute`] with a time limit. `None` when the command did not end within it; the command is killed then.
    pub fn execute_within(&self, args: &[&str], limit: std::time::Duration) -> Option<Done> {
        let mut command = Command::new(binary());
        self.environment(&mut command);
        command.args(args).current_dir(&self.root).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let child = command.spawn().expect("the binary starts");
        let id = child.id().to_string();
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || sender.send(child.wait_with_output()));
        let Ok(output) = receiver.recv_timeout(limit) else {
            assert!(Command::new("kill").args(["-9", &id]).status().expect("run kill").success());
            let _ = receiver.recv();
            return None;
        };
        let output = output.expect("the binary ends");
        Some(Done {
            code: output.status.code().expect("the binary ends with an exit code"),
            stdout: String::from_utf8(output.stdout).expect("stdout is UTF-8"),
            stderr: String::from_utf8(output.stderr).expect("stderr is UTF-8"),
        })
    }

    /// Run a command and read its highest resident memory, in kB, while it runs. Linux only. Its output must be small,
    /// because it is read after the command ends.
    pub fn peak_memory(&self, args: &[&str]) -> (Done, u64) {
        let mut command = Command::new(binary());
        self.environment(&mut command);
        command.args(args).current_dir(&self.root).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command.spawn().expect("the binary starts");
        let status = format!("/proc/{}/status", child.id());
        let mut peak = 0;
        while child.try_wait().expect("the state of the binary").is_none() {
            let text = std::fs::read_to_string(&status).unwrap_or_default();
            let found = text.lines().find_map(|line| line.strip_prefix("VmHWM:")?.trim().strip_suffix(" kB")?.parse::<u64>().ok());
            peak = peak.max(found.unwrap_or(0));
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        let output = child.wait_with_output().expect("the binary ends");
        let done = Done {
            code: output.status.code().expect("the binary ends with an exit code"),
            stdout: String::from_utf8(output.stdout).expect("stdout is UTF-8"),
            stderr: String::from_utf8(output.stderr).expect("stderr is UTF-8"),
        };
        (done, peak)
    }

    /// Run a command that prepares the case and must succeed. It is not recorded.
    pub fn prepare(&self, args: &[&str]) {
        let done = self.execute(args, Run::default());
        assert_eq!(done.code, 0, "{args:?}: {}{}", done.stdout, done.stderr);
    }

    /// Scan the test directory into `graph.db`.
    pub fn scan(&self) {
        self.prepare(&["scan", ".", "graph.db"]);
    }

    /// Run a command and record it.
    pub fn run(&mut self, args: &[&str]) -> Done {
        self.run_with(args, Run::default())
    }

    pub fn run_with(&mut self, args: &[&str], options: Run) -> Done {
        let done = self.execute(args, options);
        let mut line = String::new();
        if !options.cwd.is_empty() {
            line.push_str(&format!("cd {} && ", options.cwd));
        }
        for (name, value) in options.env {
            line.push_str(&format!("{name}={value} "));
        }
        line.push_str("repo-graph");
        for arg in args {
            line.push(' ');
            if arg.is_empty() || arg.contains(|ch: char| ch.is_whitespace() || "'\"()<>|&;*?$".contains(ch)) {
                line.push_str(&format!("'{}'", arg.replace('\'', "'\\''")));
            } else {
                line.push_str(arg);
            }
        }
        if let Some(input) = options.stdin {
            line.push_str(&format!(" <<< {input:?}"));
        }
        self.part("command", &line);
        self.part("exit", &done.code.to_string());
        self.part("stdout", &done.stdout);
        self.part("stderr", &done.stderr);
        done
    }

    /// Run an installed hook as git does, from the top of the work tree, and record it.
    pub fn run_hook(&mut self, hook: &str, args: &[&str]) {
        let mut command = Command::new(self.path(hook));
        self.environment(&mut command);
        let output = command.args(args).current_dir(&self.root).output().expect("the hook starts");
        self.part("command", &[&[hook], args].concat().join(" "));
        self.part("exit", &output.status.code().expect("the hook ends with an exit code").to_string());
        self.part("stdout", &String::from_utf8_lossy(&output.stdout));
        self.part("stderr", &String::from_utf8_lossy(&output.stderr));
    }

    /// Add one `== <name> ==` part to the transcript.
    pub fn part(&mut self, name: &str, content: &str) {
        self.transcript.push_str(&format!("== {name} ==\n{content}"));
        if !content.is_empty() && !content.ends_with('\n') {
            self.transcript.push('\n');
        }
    }

    /// Record the content of a file that a command wrote.
    pub fn file_part(&mut self, path: &str) {
        let content = self.read(path);
        self.part(&format!("file {path}"), &content);
    }

    /// Open a copy of a database, so that the check cannot change what the test reads later.
    fn copy_of(&self, database: &str) -> (Connection, PathBuf) {
        let copy = self.home.join(format!("copy-{}.db", SERIAL.fetch_add(1, Ordering::Relaxed)));
        std::fs::copy(self.path(database), &copy).expect("copy the database");
        for suffix in ["-wal", "-journal"] {
            let side = self.path(&format!("{database}{suffix}"));
            if side.exists() {
                std::fs::copy(side, format!("{}{suffix}", copy.display())).expect("copy a database side file");
            }
        }
        let db = Connection::open_with_flags(&copy, OpenFlags::SQLITE_OPEN_READ_WRITE).expect("open the database copy");
        (db, copy)
    }

    /// Change a database with SQL, to prepare a state that no command makes.
    pub fn sql(&self, database: &str, sql: &str) {
        let db = Connection::open(self.path(database)).expect("open the database");
        db.execute_batch(sql).expect("run the SQL");
    }

    /// Remove a difference from a full scan that version `005c00b` already has. The SQL must change rows, so the test
    /// fails when the defect is fixed, until the call is removed.
    pub fn known_difference(&self, database: &str, sql: &str) {
        let db = Connection::open(self.path(database)).expect("open the database");
        let changed = db.execute(sql, []).expect("run the SQL");
        assert!(changed > 0, "the known difference is gone: {sql}");
    }

    /// Rows of a query on `graph.db` as masked `a | b` lines.
    pub fn lines(&self, sql: &str) -> Vec<String> {
        let db = Connection::open_with_flags(self.path("graph.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).expect("open the graph");
        query_lines(&db, sql, &[]).iter().map(|line| self.mask(line)).collect()
    }

    /// Number of the first line of a file that holds `needle`, as text.
    pub fn line_of(&self, path: &str, needle: &str) -> String {
        let text = self.read(path);
        let found = text.lines().position(|line| line.contains(needle));
        (found.unwrap_or_else(|| panic!("{path} does not hold {needle:?}")) + 1).to_string()
    }

    /// Schema and all rows of a database as named parts with masked, sorted rows.
    pub fn database(&self, database: &str) -> Vec<(String, Vec<String>)> {
        let (db, copy) = self.copy_of(database);
        let mut parts = Vec::new();
        let mut schema = query_lines(&db, "SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'index')", &[]);
        schema.sort();
        parts.push(("schema".to_string(), schema));
        let tables: Vec<String> = {
            let mut statement = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").expect("list tables");
            let names = statement.query_map([], |row| row.get(0)).expect("list tables");
            names.map(|name| name.expect("read a table name")).filter(|name: &String| !FTS_INTERNAL.contains(&name.as_str())).collect()
        };
        for table in tables {
            // `sqlite_sequence` only counts the values of `edges.id`, which the dump leaves out.
            if table == "sqlite_sequence" {
                continue;
            }
            let columns: Vec<String> = {
                let mut statement = db.prepare(&format!("PRAGMA table_info(\"{table}\")")).expect("list columns");
                let names = statement.query_map([], |row| row.get::<_, String>(1)).expect("list columns");
                names.map(|name| name.expect("read a column name")).filter(|name| !(table == "edges" && name == "id")).collect()
            };
            let selected: Vec<String> = columns
                .iter()
                .map(|column| match (table.as_str(), column.as_str()) {
                    ("files", "modified_at" | "indexed_at") => format!("'<TIME>' AS \"{column}\""),
                    ("watched", "modified_at") => format!("CASE WHEN \"{column}\" IS NOT NULL THEN '<TIME>' END AS \"{column}\""),
                    // `reach` names nodes by key, and two databases of one graph can give a node two keys.
                    ("reach", "source" | "target") => format!("(SELECT id FROM nodes WHERE nodes.rowid = reach.\"{column}\") AS \"{column}\""),
                    _ => format!("\"{column}\""),
                })
                .collect();
            let mut rows: Vec<String> = query_lines(&db, &format!("SELECT {} FROM \"{table}\"", selected.join(", ")), &[])
                .into_iter()
                .map(|row| self.mask(&row))
                .collect();
            rows.sort();
            rows.insert(0, columns.join(" | "));
            parts.push((format!("table {table}"), rows));
        }
        drop(db);
        std::fs::remove_file(copy).expect("remove the database copy");
        parts
    }

    /// Record the schema and all rows of a database.
    pub fn dump(&mut self, database: &str) {
        for (name, rows) in self.database(database) {
            self.part(&name, &rows.join("\n"));
        }
    }

    /// Check the full-text index and record one `MATCH` query for each term.
    pub fn search_index(&mut self, database: &str, terms: &[&str]) {
        let (db, copy) = self.copy_of(database);
        let check = db.execute("INSERT INTO nodes_fts(nodes_fts, rank) VALUES('integrity-check', 1)", []);
        let check = check.map_or_else(|error| error.to_string(), |_| "ok".to_string());
        self.part("fts integrity-check", &check);
        for term in terms {
            let mut ids: Vec<String> = query_lines(&db, "SELECT id FROM nodes_fts WHERE nodes_fts MATCH ?1", &[&format!("\"{term}\"")])
                .into_iter()
                .map(|id| self.mask(&id))
                .collect();
            ids.sort();
            self.part(&format!("match {term}"), &ids.join("\n"));
        }
        drop(db);
        std::fs::remove_file(copy).expect("remove the database copy");
    }

    /// Lines that differ between `database` and a fresh scan of the same files: `-` only in the fresh scan, `+` only in
    /// `database`.
    pub fn full_scan_difference(&self, database: &str, scan_options: &[&str]) -> Vec<String> {
        let mut args = vec!["scan", ".", "full-scan.db"];
        args.extend_from_slice(scan_options);
        self.prepare(&args);
        let lines = |parts: Vec<(String, Vec<String>)>| -> Vec<String> {
            parts.into_iter().flat_map(|(name, rows)| rows.into_iter().map(move |row| format!("{name}: {row}"))).collect()
        };
        let mut fresh = lines(self.database("full-scan.db"));
        let mut own = Vec::new();
        for line in lines(self.database(database)) {
            match fresh.iter().position(|other| *other == line) {
                Some(index) => {
                    fresh.swap_remove(index);
                }
                None => own.push(format!("+ {line}")),
            }
        }
        std::fs::remove_file(self.path("full-scan.db")).expect("remove the second database");
        let mut difference: Vec<String> = fresh.into_iter().map(|line| format!("- {line}")).chain(own).collect();
        difference.sort();
        difference
    }

    /// NFR-2: an updated database holds the same rows as a full scan.
    pub fn assert_equals_full_scan(&self, database: &str) {
        let difference = self.full_scan_difference(database, &[]);
        assert!(difference.is_empty(), "the update differs from a full scan:\n{}", difference.join("\n"));
    }

    fn mask(&self, text: &str) -> String {
        static STAGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^(?:Stage |Batch |Scanned \d+ nodes|Graph refreshed: ).*$").unwrap());
        static MILLISECONDS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b\d+ms\b").unwrap());
        static NUMBERS: LazyLock<[(Regex, &str); 5]> = LazyLock::new(|| {
            [
                (r"RSS \d+ MiB", "<MEM>"),
                (r#"("elapsedMs": ?)\d+"#, "${1}<MS>"),
                (r#"("peakRssBytes": ?)\d+"#, "${1}<MEM>"),
                (r#"("rssMiB": ?)\d+"#, "${1}<MEM>"),
                (r#"("(?:lastIndexedAt|checkedAt)": ?)\d+"#, "${1}<TIME>"),
            ]
            .map(|(pattern, with)| (Regex::new(pattern).unwrap(), with))
        });
        let text = text.replace(self.root_str(), "<ROOT>");
        let text = text.replace(self.directory.to_str().expect("the path is UTF-8"), "<TEST>");
        let text = STAGE.replace_all(&text, |line: &regex::Captures| MILLISECONDS.replace_all(&line[0], "<MS>").into_owned());
        NUMBERS.iter().fold(text.into_owned(), |text, (pattern, with)| pattern.replace_all(&text, *with).into_owned())
    }

    /// The masked transcript.
    pub fn transcript(&self) -> String {
        let mut text = self.mask(&self.transcript);
        let client = std::fs::read_to_string(manifest().join("src/export/client.js")).expect("read the client script");
        text = text.replace(&client, "<CLIENT>");
        static UNMASKED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b1[6-9]\d{11}\b|rg-\d+-\d+|RSS \d").unwrap());
        if let Some(found) = UNMASKED.find(&text) {
            panic!("unmasked value {:?} in {}/{}", found.as_str(), self.area, self.name);
        }
        text
    }

    /// Compare the transcript with the stored file, or write the file when `UPDATE_EXPECTED` is set.
    pub fn check(self) {
        let file = tests_dir().join("expected").join(self.area).join(format!("{}.txt", self.name));
        let actual = self.transcript();
        let update = std::env::var_os("UPDATE_EXPECTED").is_some_and(|value| !value.is_empty() && value != "0");
        if update {
            assert!(std::env::var_os("CI").is_none(), "CI and UPDATE_EXPECTED are both set");
            std::fs::create_dir_all(file.parent().expect("a file has a parent")).expect("create a directory");
            std::fs::write(&file, actual).expect("write the expected file");
            return;
        }
        let Ok(expected) = std::fs::read_to_string(&file) else { panic!("missing expected file {}", file.display()) };
        if expected == actual {
            return;
        }
        let (mut left, mut right) = (expected.split('\n'), actual.split('\n'));
        for number in 1.. {
            let (expected, actual) = (left.next(), right.next());
            if expected != actual {
                panic!(
                    "{}:{number}\n  expected: {}\n  actual:   {}",
                    file.display(),
                    expected.unwrap_or("<end of file>"),
                    actual.unwrap_or("<end of output>")
                );
            }
        }
    }
}

/// Rows of a query as `a | b` lines; `NULL` prints as `NULL`, and line breaks are escaped.
fn query_lines(db: &Connection, sql: &str, params: &[&str]) -> Vec<String> {
    let mut statement = db.prepare(sql).expect("prepare a query");
    let columns = statement.column_count();
    let mut rows = statement.query(rusqlite::params_from_iter(params)).expect("run a query");
    let mut lines = Vec::new();
    while let Some(row) = rows.next().expect("read a row") {
        let cells: Vec<String> = (0..columns)
            .map(|index| match row.get_ref(index).expect("read a cell") {
                ValueRef::Null => "NULL".to_string(),
                ValueRef::Integer(value) => value.to_string(),
                ValueRef::Real(value) => format!("{value:?}"),
                ValueRef::Text(bytes) => String::from_utf8_lossy(bytes).replace('\\', "\\\\").replace('\n', "\\n").replace('\r', "\\r"),
                ValueRef::Blob(bytes) => format!("x'{}'", bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>()),
            })
            .collect();
        lines.push(cells.join(" | "));
    }
    lines
}

/// Names of the expected files of one area that no case in `tests/<area>.rs` names.
pub fn orphans() -> BTreeSet<String> {
    let mut orphans = BTreeSet::new();
    let expected = tests_dir().join("expected");
    for area in std::fs::read_dir(&expected).into_iter().flatten() {
        let area = area.expect("read an entry");
        let name = area.file_name().to_string_lossy().into_owned();
        let source = std::fs::read_to_string(tests_dir().join(format!("{name}.rs"))).unwrap_or_default();
        for file in std::fs::read_dir(area.path()).expect("read an area") {
            let file = file.expect("read an entry").file_name().to_string_lossy().into_owned();
            let case = file.strip_suffix(".txt").unwrap_or(&file);
            let named = Regex::new(&format!(r#""{0}"|\b{0} =>\s*\["#, regex::escape(case))).expect("the pattern is valid");
            if !named.is_match(&source) {
                orphans.insert(format!("{name}/{file}"));
            }
        }
    }
    orphans
}
