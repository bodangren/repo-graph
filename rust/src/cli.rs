//! Command-line parsing (`cli.ts`).

use crate::js;
use crate::model::{Result, fail};

/// Usage line of the verify verb.
pub const VERIFY_USAGE: &str = "Usage: repo-graph verify <db> <symbol> [--new-sig <signature> | --diff <git-ref>] [--changed <file>...] [--file <path>] [--guards <path>] [--depth N] [--json]";
/// Usage line of the benchmark verb.
pub const BENCHMARK_USAGE: &str = "Usage: repo-graph benchmark [--output <file>] [--update-baseline] [--files <n>]";
/// Usage line of the diff verb.
pub const DIFF_USAGE: &str = "Usage: repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]";
/// Usage line of the DOT export verb.
pub const EXPORT_DOT_USAGE: &str = "Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]";
/// Usage line of the HTML export verb.
pub const EXPORT_HTML_USAGE: &str = "Usage: repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]";

/// Usage line of the search verb.
pub const SEARCH_USAGE: &str = "Usage: repo-graph search <db> <keyword> [--json] [--limit N] [--type=T]";
/// Usage line of the deps verb.
pub const DEPS_USAGE: &str = "Usage: repo-graph deps <db> <node-name> [--downstream] [--json] [--limit N] [--depth N] [--from-package=P] [--to-package=P]";
/// Usage line of the callers verb.
pub const CALLERS_USAGE: &str = "Usage: repo-graph callers <db> <function-name> [--json] [--limit N] [--depth N] [--from-package=P] [--to-package=P]";
/// Usage line of the inspect verb.
pub const INSPECT_USAGE: &str = "Usage: repo-graph inspect <db> <node-id-or-name> [--json]";
/// Usage line of the explore verb.
pub const EXPLORE_USAGE: &str = "Usage: repo-graph explore <db> <query> [--json] [--limit N] [--depth N] [--type=T] [--include-source]";
/// Usage line of the impact verb.
pub const IMPACT_USAGE: &str = "Usage: repo-graph impact <db> <node-or-file> [--direction callers|in|out|both] [--json] [--limit N] [--depth N] [--edge-type T] [--include-source] [--from-package=P] [--to-package=P]";

/// The queries of `impact --direction`, which are the queries of three old names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Callers,
    In,
    Out,
    Both,
}

impl Direction {
    fn name(self) -> &'static str {
        match self {
            Self::Callers => "callers",
            Self::In => "in",
            Self::Out => "out",
            Self::Both => "both",
        }
    }
}

/// Options shared by the read commands. Numbers keep JavaScript's `Number()` result, which can be NaN.
#[derive(Debug, Default, Clone)]
pub struct Flags {
    pub positional: Vec<String>,
    pub json: bool,
    pub limit: Option<f64>,
    pub depth: Option<f64>,
    pub from_package: Option<String>,
    pub to_package: Option<String>,
    pub kind: Option<String>,
    pub config: Option<String>,
    pub include: Vec<String>,
    pub docs: bool,
    pub include_internal: bool,
}

/// Arguments of the verify verb.
#[derive(Debug, Default, Clone)]
pub struct VerifyArgs {
    pub db: String,
    pub symbol: String,
    pub new_sig: Option<String>,
    pub file: Option<String>,
    pub changed: Vec<String>,
    pub diff: Option<String>,
    pub guards: Option<String>,
    pub json: bool,
    pub depth: Option<f64>,
}

/// Arguments of the benchmark verb.
#[derive(Debug, Default, Clone)]
pub struct BenchmarkArgs {
    pub output: Option<String>,
    pub update_baseline: bool,
    pub files: Option<u64>,
}

/// Arguments of the diff verb.
#[derive(Debug, Default, Clone)]
pub struct DiffArgs {
    pub db: String,
    pub reference: String,
    pub committed: bool,
    pub json: bool,
    pub depth: Option<f64>,
    pub scope: Option<String>,
    pub strict: bool,
}

/// Arguments of both export verbs; only the HTML export accepts a title.
#[derive(Debug, Default, Clone)]
pub struct ExportArgs {
    pub db: String,
    pub output: Option<String>,
    pub packages: Vec<String>,
    pub node_types: Vec<String>,
    pub edge_types: Vec<String>,
    pub from: Option<String>,
    pub depth: Option<f64>,
    pub title: Option<String>,
}

/// A parsed command line.
#[derive(Debug, Clone)]
pub enum Command {
    Init { db: String },
    Scan { project: String, db: String, config: Option<String>, include: Vec<String> },
    Update { db: String, files: Vec<String>, json: bool },
    Query { db: String, sql: String, json: bool },
    Search { db: String, keyword: String, flags: Flags },
    Deps { db: String, name: String, downstream: bool, flags: Flags },
    Callers { db: String, name: String, flags: Flags },
    Path { db: String, from: String, to: String, json: bool },
    Stats { db: String, json: bool },
    Files { db: String, pattern: Option<String>, flags: Flags },
    Inspect { db: String, name: String, json: bool },
    Audit { db: String, flags: Flags },
    Explore { db: String, query: String, include_source: bool, flags: Flags },
    Affected { db: String, files: Vec<String>, stdin: bool, tests_only: bool, filter: Option<String>, flags: Flags },
    Impact { db: String, target: String, direction: Option<Direction>, edge_type: Option<String>, include_source: bool, flags: Flags },
    Verify(VerifyArgs),
    Benchmark(BenchmarkArgs),
    Diff(DiffArgs),
    ExportDot(ExportArgs),
    ExportHtml(ExportArgs),
    Help(Option<String>),
    Version,
    InstallHooks { path: Option<String>, force: bool, json: bool },
}

/// The usage line of an old command name, and the command that replaces it.
pub fn old_name(command: &str, downstream: bool) -> Option<(&'static str, &'static str)> {
    Some(match command {
        "search" => (SEARCH_USAGE, "repo-graph explore <db> <query> --depth 0"),
        "callers" => (CALLERS_USAGE, "repo-graph impact <db> <node> --direction callers"),
        "deps" if downstream => (DEPS_USAGE, "repo-graph impact <db> <node> --direction out"),
        "deps" => (DEPS_USAGE, "repo-graph impact <db> <node> --direction in"),
        "inspect" => (INSPECT_USAGE, "repo-graph impact <db> <node> --direction both"),
        _ => return None,
    })
}

impl Command {
    /// The line that a command under an old name writes to stderr.
    pub fn old_name_note(&self) -> Option<String> {
        let (name, downstream) = match self {
            Self::Search { .. } => ("search", false),
            Self::Callers { .. } => ("callers", false),
            Self::Deps { downstream, .. } => ("deps", *downstream),
            Self::Inspect { .. } => ("inspect", false),
            _ => return None,
        };
        old_name(name, downstream).map(|(_, replacement)| format!("Note: \"{name}\" is an old name. Use: {replacement}"))
    }
}

/// The options of a read command; `None` for another command. `-j`, `-l`, and `-d` go with `--json`, `--limit`, and
/// `--depth`. An option that ends in `=` has its value in the same argument.
fn read_options(command: &str) -> Option<&'static [&'static str]> {
    Some(match command {
        "search" => &["--json", "--limit", "--type="],
        "explore" => &["--json", "--limit", "--depth", "--type=", "--include-source"],
        "impact" => &[
            "--json", "--limit", "--depth", "--edge-type", "--include-source", "--from-package=", "--to-package=", "--direction",
        ],
        "callers" => &["--json", "--limit", "--depth", "--from-package=", "--to-package="],
        "deps" => &["--json", "--limit", "--depth", "--from-package=", "--to-package=", "--downstream"],
        "inspect" | "path" | "stats" => &["--json"],
        "files" => &["--json", "--limit"],
        "audit" => &["--json", "--docs", "--include-internal"],
        "affected" => &["--json", "--depth", "--stdin", "--tests-only", "--filter"],
        _ => return None,
    })
}

/// The arguments of a read command.
#[derive(Default)]
struct ReadArgs {
    flags: Flags,
    downstream: bool,
    include_source: bool,
    stdin: bool,
    tests_only: bool,
    filter: Option<String>,
    edge_type: Option<String>,
    direction: Option<Direction>,
}

fn direction(value: &str) -> Option<Direction> {
    match value {
        "callers" => Some(Direction::Callers),
        "in" => Some(Direction::In),
        "out" => Some(Direction::Out),
        "both" => Some(Direction::Both),
        _ => None,
    }
}

/// Whether the query of a direction has the option.
fn direction_takes(direction: Direction, option: &str) -> bool {
    match option {
        "--json" | "--direction" => true,
        "--limit" | "--depth" | "--from-package" | "--to-package" => direction != Direction::Both,
        _ => false,
    }
}

/// Read the arguments of a read command from left to right. The first argument that the command cannot take is an error.
fn parse_read(command: &str, options: &[&str], args: &[String]) -> Result<ReadArgs> {
    let refused = |argument: &str| {
        fail::<ReadArgs>(format!("Usage: {command} does not take {argument}; see repo-graph help {command}"))
    };
    let mut read = ReadArgs::default();
    // The direction limits the options, also those before it. The last one wins.
    let limited = match command {
        "impact" => args.windows(2).rev().find(|pair| pair[0] == "--direction").and_then(|pair| direction(&pair[1])),
        _ => None,
    };
    let mut index = 0;
    while let Some(arg) = args.get(index) {
        index += 1;
        if arg.len() < 2 || !arg.starts_with('-') {
            read.flags.positional.push(arg.clone());
            continue;
        }
        let (typed, assigned) = arg.split_once('=').map_or((arg.as_str(), None), |(name, value)| (name, Some(value)));
        let name = match typed {
            "-j" => "--json",
            "-l" => "--limit",
            "-d" => "--depth",
            other => other,
        };
        let is_assigned = options.iter().any(|option| option.strip_suffix('=') == Some(name));
        match assigned {
            Some(_) if !is_assigned => return refused(&format!("{typed}=value")),
            None if is_assigned => return fail(format!("Usage: {name} is written {name}=value")),
            None if !options.contains(&name) => return refused(arg),
            _ => {}
        }
        if let Some(direction) = limited.filter(|direction| !direction_takes(*direction, name)) {
            let value = direction.name();
            return fail(format!("Usage: impact --direction {value} does not take {typed}; see repo-graph help impact"));
        }
        if let Some(value) = assigned {
            if value.is_empty() {
                return fail(format!("Usage: {name} requires a value"));
            }
            let value = Some(value.to_string());
            match name {
                "--from-package" => read.flags.from_package = value,
                "--to-package" => read.flags.to_package = value,
                _ => read.flags.kind = value,
            }
            continue;
        }
        match name {
            "--json" => read.flags.json = true,
            "--downstream" => read.downstream = true,
            "--include-source" => read.include_source = true,
            "--stdin" => read.stdin = true,
            "--tests-only" => read.tests_only = true,
            "--docs" => read.flags.docs = true,
            "--include-internal" => read.flags.include_internal = true,
            "--limit" | "--depth" => {
                let Some(value) = args.get(index) else { return fail(format!("Usage: {name} requires a number")) };
                index += 1;
                let number = Some(count(name, value)?);
                if name == "--limit" {
                    read.flags.limit = number;
                } else {
                    read.flags.depth = number;
                }
            }
            "--direction" => {
                let Some(value) = args.get(index).and_then(|value| direction(value)) else {
                    return fail("Usage: --direction requires callers, in, out, or both");
                };
                index += 1;
                read.direction = Some(value);
            }
            _ => {
                let what = if name == "--filter" { "pattern" } else { "type" };
                let Some(value) = strict_value(args, index - 1) else { return fail(format!("Usage: {name} requires a {what}")) };
                index += 1;
                let slot = if name == "--filter" { &mut read.filter } else { &mut read.edge_type };
                slot.get_or_insert_with(|| value.clone());
            }
        }
    }
    Ok(read)
}

/// A read command from its arguments.
fn read_command(name: &str, options: &[&str], args: &[String]) -> Result<Command> {
    let ReadArgs { mut flags, downstream, include_source, stdin, tests_only, filter, edge_type, direction } =
        parse_read(name, options, args)?;
    let (required, usage) = match name {
        "search" => (2, SEARCH_USAGE),
        "deps" => (2, DEPS_USAGE),
        "callers" => (2, CALLERS_USAGE),
        "inspect" => (2, INSPECT_USAGE),
        "explore" => (2, EXPLORE_USAGE),
        "impact" => (2, IMPACT_USAGE),
        "path" => (3, "Usage: repo-graph path <db> <from> <to> [--json]"),
        "stats" => (1, "Usage: repo-graph stats <db> [--json]"),
        "files" => (1, "Usage: repo-graph files <db> [pattern] [--json] [--limit N]"),
        "audit" => (1, "Usage: repo-graph audit <db> [--json] [--docs] [--include-internal]"),
        _ => (1, "Usage: repo-graph affected <db> [file ...] [--stdin] [--json] [--depth N] [--tests-only] [--filter <glob>]"),
    };
    if flags.positional.len() < required {
        return fail(usage);
    }
    let positional = std::mem::take(&mut flags.positional);
    let at = |index: usize| positional[index].clone();
    let db = at(0);
    Ok(match name {
        "search" => Command::Search { db, keyword: at(1), flags },
        "deps" => Command::Deps { db, name: at(1), downstream, flags },
        "callers" => Command::Callers { db, name: at(1), flags },
        "inspect" => Command::Inspect { db, name: at(1), json: flags.json },
        "explore" => Command::Explore { db, query: at(1), include_source, flags },
        "impact" => Command::Impact { db, target: at(1), direction, edge_type, include_source, flags },
        "path" => Command::Path { db, from: at(1), to: at(2), json: flags.json },
        "stats" => Command::Stats { db, json: flags.json },
        "files" => Command::Files { db, pattern: positional.get(1).cloned(), flags },
        "audit" => Command::Audit { db, flags },
        _ => Command::Affected { db, files: positional[1..].to_vec(), stdin, tests_only, filter, flags },
    })
}

/// Value of `--limit` or `--depth`. Any other value would silently change what a command lists.
fn count(name: &str, value: &str) -> Result<f64> {
    let number = js::to_number(value);
    // JavaScript reads an empty value as 0.
    if !value.trim().is_empty() && number >= 0.0 && number.fract() == 0.0 {
        Ok(number)
    } else {
        fail(format!("Usage: {name} requires a whole number of 0 or more"))
    }
}

fn parse_flags(args: &[String]) -> Result<Flags> {
    let mut flags = Flags::default();
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        let mut value = |name: &str, what: &str| match rest.next() {
            Some(value) => Ok(value.clone()),
            None => fail(format!("Usage: {name} requires {what}")),
        };
        match arg.as_str() {
            "--json" | "-j" => flags.json = true,
            "--limit" | "-l" => flags.limit = Some(count("--limit", &value("--limit", "a number")?)?),
            "--depth" | "-d" => flags.depth = Some(count("--depth", &value("--depth", "a number")?)?),
            name @ ("--config" | "--include") => {
                let what = if name == "--config" { "a path" } else { "a glob pattern" };
                let Some(value) = rest.next().filter(|value| !value.is_empty() && !value.starts_with('-')) else {
                    return fail(format!("Usage: {name} requires {what}"));
                };
                if name == "--config" {
                    flags.config = Some(value.clone());
                } else {
                    flags.include.push(value.clone());
                }
            }
            "--from-package" | "--to-package" | "--type" => return fail(format!("Usage: {arg} is written {arg}=value")),
            "--docs" => flags.docs = true,
            "--include-internal" => flags.include_internal = true,
            other => {
                let assigned = |name: &str| other.strip_prefix(name).map(str::to_string);
                if let Some(value) = assigned("--from-package=") {
                    flags.from_package = Some(value);
                } else if let Some(value) = assigned("--to-package=") {
                    flags.to_package = Some(value);
                } else if let Some(value) = assigned("--type=") {
                    flags.kind = Some(value);
                } else if let Some(value) = assigned("--config=") {
                    flags.config = Some(value);
                } else if let Some(value) = assigned("--include=") {
                    flags.include.push(value);
                } else {
                    flags.positional.push(arg.clone());
                }
            }
        }
    }
    Ok(flags)
}

/// Parse a whole number of 1 or more that JavaScript represents exactly.
fn whole_number(value: &str) -> Option<u64> {
    let is_plain = value.starts_with(|ch: char| ('1'..='9').contains(&ch)) && value.bytes().all(|byte| byte.is_ascii_digit());
    if !is_plain { None } else { value.parse().ok().filter(|number| *number <= 9_007_199_254_740_991) }
}

fn before_equals(arg: &str) -> &str {
    arg.split('=').next().unwrap_or(arg)
}

/// Value of a strict option; a missing or empty value, or another option, is an error.
fn strict_value(args: &[String], index: usize) -> Option<&String> {
    args.get(index + 1).filter(|value| !value.is_empty() && !value.starts_with('-'))
}

fn parse_export(args: &[String], usage: &str, with_title: bool) -> Result<ExportArgs> {
    let error = |problem: String| fail::<ExportArgs>(format!("Usage error: {problem}. {usage}"));
    let mut parsed = ExportArgs::default();
    let mut positional: Vec<&String> = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        let flag = if arg == "-o" { "--output" } else { arg.as_str() };
        let is_list = matches!(flag, "--package" | "--node-type" | "--edge-type");
        if is_list || matches!(flag, "--output" | "--from" | "--depth") || (with_title && flag == "--title") {
            if !is_list && seen.contains(&flag) {
                return error(format!("{flag} was given more than once"));
            }
            seen.push(flag);
            let Some(value) = strict_value(args, index) else {
                return error(format!("{flag} needs a value"));
            };
            index += 1;
            let value = value.clone();
            match flag {
                "--package" => parsed.packages.push(value),
                "--node-type" => parsed.node_types.push(value),
                "--edge-type" => parsed.edge_types.push(value),
                "--output" => parsed.output = Some(value),
                "--from" => parsed.from = Some(value),
                "--depth" => match whole_number(&value) {
                    Some(depth) => parsed.depth = Some(depth as f64),
                    None => return error("--depth needs a whole number of 1 or more".into()),
                },
                _ => parsed.title = Some(value),
            }
        } else if arg.starts_with('-') {
            return error(if arg.contains('=') {
                format!("{} does not take --flag=value", before_equals(arg))
            } else {
                format!("unknown option {arg}")
            });
        } else {
            positional.push(arg);
        }
        index += 1;
    }
    match positional.as_slice() {
        [db] => parsed.db = db.to_string(),
        [] => return error("a database is required".into()),
        [_, extra, ..] => return error(format!("unexpected argument {extra}")),
    }
    if parsed.depth.is_some() && parsed.from.is_none() {
        return error("--depth requires --from".into());
    }
    Ok(parsed)
}

fn parse_benchmark(args: &[String]) -> Result<BenchmarkArgs> {
    let error = |problem: String| fail::<BenchmarkArgs>(format!("Usage error: {problem}. {BENCHMARK_USAGE}"));
    let mut parsed = BenchmarkArgs::default();
    let mut positional: Vec<&String> = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        if matches!(arg, "--update-baseline" | "--output" | "--files") {
            if seen.contains(&arg) {
                return error(format!("{arg} was given more than once"));
            }
            seen.push(arg);
        }
        match arg {
            "--update-baseline" => parsed.update_baseline = true,
            "--output" | "--files" => {
                let Some(value) = strict_value(args, index) else { return error(format!("{arg} needs a value")) };
                index += 1;
                if arg == "--output" {
                    parsed.output = Some(value.clone());
                } else {
                    match whole_number(value) {
                        Some(files) => parsed.files = Some(files),
                        None => return error("--files needs a whole number of 1 or more".into()),
                    }
                }
            }
            _ if arg.starts_with('-') => {
                return error(if arg.contains('=') {
                    format!("{} does not take --flag=value; write --flag value", before_equals(arg))
                } else {
                    format!("unknown option {arg}")
                });
            }
            _ => positional.push(&args[index]),
        }
        index += 1;
    }
    match positional.first() {
        Some(extra) => error(format!("unexpected argument {extra}")),
        None => Ok(parsed),
    }
}

fn parse_diff(args: &[String]) -> Result<DiffArgs> {
    let error = |problem: String| fail::<DiffArgs>(format!("Usage error: {problem}. {DIFF_USAGE}"));
    let mut parsed = DiffArgs::default();
    let mut positional: Vec<&String> = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        let key = match arg {
            "-j" => "--json",
            "-d" => "--depth",
            other => other,
        };
        if matches!(key, "--committed" | "--json" | "--strict" | "--depth" | "--scope") {
            if seen.contains(&key) {
                return error(format!("{key} was given more than once"));
            }
            seen.push(key);
        }
        match key {
            "--committed" => parsed.committed = true,
            "--json" => parsed.json = true,
            "--strict" => parsed.strict = true,
            "--depth" | "--scope" => {
                let Some(value) = strict_value(args, index) else { return error(format!("{key} needs a value")) };
                index += 1;
                if key == "--scope" {
                    parsed.scope = Some(value.clone());
                } else {
                    match whole_number(value) {
                        Some(depth) => parsed.depth = Some(depth as f64),
                        None => return error("--depth needs a whole number of 1 or more".into()),
                    }
                }
            }
            _ if arg.starts_with('-') && arg.len() > 1 => {
                return error(if arg.contains('=') {
                    format!("{} does not take --flag=value; write --flag value", before_equals(arg))
                } else {
                    format!("unknown option {arg}")
                });
            }
            _ => positional.push(&args[index]),
        }
        index += 1;
    }
    match positional.as_slice() {
        [db, reference] => {
            parsed.db = db.to_string();
            parsed.reference = reference.to_string();
            Ok(parsed)
        }
        [_, _, extra, ..] => error(format!("unexpected argument {extra}")),
        _ => error("a database and a git ref are required".into()),
    }
}

/// Names that JavaScript's `in` operator finds on every object. The Bun version looks up value options with it, so it
/// takes these words as options and drops their values.
const OBJECT_PROPERTIES: [&str; 12] = [
    "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__", "__proto__", "constructor", "hasOwnProperty",
    "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "toString", "valueOf",
];

fn parse_verify(args: &[String]) -> Result<VerifyArgs> {
    let error = |problem: String| fail::<VerifyArgs>(format!("Usage error: {problem}. {VERIFY_USAGE}"));
    let mut parsed = VerifyArgs::default();
    let mut positional: Vec<&String> = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    let mut depth: Option<String> = None;
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        let key = if arg == "-d" { "--depth" } else { arg };
        match key {
            "--json" | "-j" => parsed.json = true,
            _ if matches!(key, "--new-sig" | "--diff" | "--file" | "--guards" | "--depth") || OBJECT_PROPERTIES.contains(&key) => {
                if seen.contains(&key) {
                    return error(format!("{arg} was given more than once"));
                }
                seen.push(key);
                let Some(value) = strict_value(args, index) else { return error(format!("{arg} needs a value")) };
                index += 1;
                let value = Some(value.clone());
                match key {
                    "--new-sig" => parsed.new_sig = value,
                    "--diff" => parsed.diff = value,
                    "--file" => parsed.file = value,
                    "--guards" => parsed.guards = value,
                    "--depth" => depth = value,
                    _ => {}
                }
            }
            "--changed" => {
                if seen.contains(&key) {
                    return error("--changed was given more than once".into());
                }
                seen.push(key);
                while let Some(value) = strict_value(args, index) {
                    parsed.changed.push(value.clone());
                    index += 1;
                }
                if parsed.changed.is_empty() {
                    return error("--changed needs at least one file".into());
                }
            }
            _ if arg.starts_with('-') && arg.len() > 1 => {
                return error(if arg.starts_with("--") && arg.contains('=') {
                    format!("{} does not take --flag=value; write --flag value", before_equals(arg))
                } else {
                    format!("unknown option {arg}")
                });
            }
            _ => positional.push(&args[index]),
        }
        index += 1;
    }
    match positional.as_slice() {
        [db, symbol] => {
            parsed.db = db.to_string();
            parsed.symbol = symbol.to_string();
        }
        [_, _, extra, ..] => return error(format!("unexpected argument {extra}")),
        _ => return error("a database and a symbol are required".into()),
    }
    if let Some(depth) = depth {
        let is_plain = depth.starts_with(|ch: char| ('1'..='9').contains(&ch)) && depth.bytes().all(|byte| byte.is_ascii_digit());
        if !is_plain {
            return error("--depth needs a whole number of 1 or more".into());
        }
        parsed.depth = Some(js::to_number(&depth));
    }
    if parsed.diff.is_some() && (parsed.new_sig.is_some() || !parsed.changed.is_empty()) {
        return error("--diff replaces --new-sig and --changed".into());
    }
    Ok(parsed)
}

/// Value of an option that is written `name value`, anywhere in the arguments. A command must not run without a value that
/// the user meant to give.
fn required_value(args: &[String], name: &str, what: &str) -> Result<Option<String>> {
    let Some(index) = args.iter().position(|arg| arg == name) else { return Ok(None) };
    match strict_value(args, index) {
        Some(value) => Ok(Some(value.clone())),
        None => fail(format!("Usage: {name} requires a {what}")),
    }
}

/// The rule for `--name=value` in the commands without a strict parser and without a list of options: `scan` takes the
/// form for its two options, and the others not at all. Such an argument is never skipped or read as a file name.
fn check_assigned(command: &str, args: &[String]) -> Result<()> {
    let taken: &[&str] = match command {
        "scan" => &["--config", "--include"],
        // `help` accepts every argument.
        "help" => return Ok(()),
        _ => &[],
    };
    for arg in args {
        let Some((name, value)) = arg.split_once('=') else { continue };
        // A SQL comment starts like an option, but has a space before any `=`.
        if !name.starts_with('-') || name.contains(char::is_whitespace) {
            continue;
        }
        if !taken.contains(&name) {
            return fail(format!("Usage: {command} does not take {name}=value; see repo-graph help {command}"));
        }
        if value.is_empty() {
            return fail(format!("Usage: {name} requires a value"));
        }
    }
    Ok(())
}

/// The commands that check the graph against the files before they answer.
const CHECKED: [&str; 14] = [
    "affected", "audit", "callers", "deps", "explore", "export-dot", "export-html", "files", "impact", "inspect", "path",
    "query", "search", "stats",
];

/// The arguments without `--no-refresh`, and whether it was there. Only the commands of [`CHECKED`] take it.
pub fn take_no_refresh(args: &[String]) -> (Vec<String>, bool) {
    let is_flag = |arg: &&String| *arg == "--no-refresh";
    if !args.iter().find(|arg| !is_flag(arg)).is_some_and(|name| CHECKED.contains(&name.as_str())) {
        return (args.to_vec(), false);
    }
    (args.iter().filter(|arg| !is_flag(arg)).cloned().collect(), args.iter().any(|arg| is_flag(&arg)))
}

/// Parse the arguments that follow the program name.
pub fn parse(args: &[String]) -> Result<Command> {
    let Some(name) = args.first() else { return fail("Usage: repo-graph <command> [options]") };
    match name.as_str() {
        "--help" | "-h" => return Ok(Command::Help(None)),
        "--version" | "-v" => return Ok(Command::Version),
        _ => {}
    }
    let rest = &args[1..];
    let has = |names: &[&str]| rest.iter().any(|arg| names.contains(&arg.as_str()));
    if has(&["--help", "-h"]) {
        return Ok(Command::Help(Some(name.clone())));
    }
    if let Some(options) = read_options(name) {
        return read_command(name, options, rest);
    }
    let json = has(&["--json", "-j"]);
    let command = match name.as_str() {
        "init" => match rest.first() {
            Some(db) => Command::Init { db: db.clone() },
            None => return fail("Usage: repo-graph init <db>"),
        },
        "scan" => {
            let [project, db, options @ ..] = rest else {
                return fail("Usage: repo-graph scan <project-dir> <db> [--config <path>] [--include <glob>]");
            };
            let flags = parse_flags(options)?;
            Command::Scan { project: project.clone(), db: db.clone(), config: flags.config, include: flags.include }
        }
        "update" => {
            let mut positional = rest.iter().filter(|arg| *arg != "--json" && *arg != "-j").cloned();
            match positional.next() {
                Some(db) => Command::Update { db, files: positional.collect(), json },
                None => return fail("Usage: repo-graph update <db> [<file> ...] [--json]"),
            }
        }
        "query" => {
            let json = rest.first().is_some_and(|arg| arg == "--json" || arg == "-j");
            let [db, sql, after @ ..] = &rest[usize::from(json)..] else {
                check_assigned(name, rest)?;
                return fail("Usage: repo-graph query <db> <sql>");
            };
            // The database and the SQL are read by position, so SQL can start with a comment.
            check_assigned(name, &rest[..rest.len() - after.len() - 1])?;
            if let Some(arg) = after.iter().find(|arg| arg.len() > 1 && arg.starts_with('-')) {
                let argument = arg.split_once('=').map_or_else(|| arg.clone(), |(option, _)| format!("{option}=value"));
                return fail(format!("Usage: query does not take {argument}; see repo-graph help query"));
            }
            return Ok(Command::Query { db: db.clone(), sql: sql.clone(), json });
        }
        // These five have strict parsers, which refuse the form themselves.
        "verify" => return Ok(Command::Verify(parse_verify(rest)?)),
        "benchmark" => return Ok(Command::Benchmark(parse_benchmark(rest)?)),
        "diff" => return Ok(Command::Diff(parse_diff(rest)?)),
        "export-dot" => return Ok(Command::ExportDot(parse_export(rest, EXPORT_DOT_USAGE, false)?)),
        "export-html" => return Ok(Command::ExportHtml(parse_export(rest, EXPORT_HTML_USAGE, true)?)),
        "help" => Command::Help(rest.first().cloned()),
        "config" => Command::Help(Some("config".into())),
        "install-hooks" => Command::InstallHooks { path: required_value(rest, "--path", "path")?, force: has(&["--force"]), json },
        "version" if rest.is_empty() => Command::Version,
        "version" => return fail("Usage: repo-graph version"),
        other => return fail(format!("Unknown subcommand: {other}\nUsage: repo-graph <command> [options]")),
    };
    check_assigned(name, rest)?;
    Ok(command)
}
