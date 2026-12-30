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
    Impact { db: String, target: String, edge_type: Option<String>, include_source: bool, flags: Flags },
    Verify(VerifyArgs),
    Benchmark(BenchmarkArgs),
    Diff(DiffArgs),
    ExportDot(ExportArgs),
    ExportHtml(ExportArgs),
    Help(Option<String>),
    Version,
    InstallHooks { path: Option<String>, force: bool, json: bool },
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

/// The rule for `--name=value` in the commands without a strict parser: a command takes the form only for the options that
/// its help writes that way, and `scan` for its two options. Such an argument is never skipped or read as a file name.
fn check_assigned(command: &str, args: &[String]) -> Result<()> {
    let taken: &[&str] = match command {
        "scan" => &["--config", "--include"],
        "search" => &["--type"],
        "deps" | "callers" | "impact" => &["--from-package", "--to-package"],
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
    let json = has(&["--json", "-j"]);
    // Parse the shared flags and require a number of positional arguments.
    let flagged = |args: &[String], required: usize, usage: &str| -> Result<Flags> {
        let flags = parse_flags(args)?;
        if flags.positional.len() < required { fail(format!("Usage: repo-graph {usage}")) } else { Ok(flags) }
    };
    let at = |flags: &Flags, index: usize| flags.positional[index].clone();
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
            match &rest[usize::from(json)..] {
                [db, sql, ..] => Command::Query { db: db.clone(), sql: sql.clone(), json },
                _ => return fail("Usage: repo-graph query <db> <sql>"),
            }
        }
        "search" => {
            let flags = flagged(rest, 2, "search <db> <keyword> [--json] [--limit N] [--type=T]")?;
            Command::Search { db: at(&flags, 0), keyword: at(&flags, 1), flags }
        }
        "deps" => {
            let filtered: Vec<String> = rest.iter().filter(|arg| *arg != "--downstream").cloned().collect();
            let flags = flagged(
                &filtered,
                2,
                "deps <db> <node-name> [--downstream] [--json] [--limit N] [--depth N] [--from-package=P] [--to-package=P]",
            )?;
            Command::Deps { db: at(&flags, 0), name: at(&flags, 1), downstream: has(&["--downstream"]), flags }
        }
        "callers" => {
            let flags = flagged(rest, 2, "callers <db> <function-name> [--json] [--limit N] [--depth N] [--from-package=P] [--to-package=P]")?;
            Command::Callers { db: at(&flags, 0), name: at(&flags, 1), flags }
        }
        "path" => {
            let flags = flagged(rest, 3, "path <db> <from> <to> [--json]")?;
            Command::Path { db: at(&flags, 0), from: at(&flags, 1), to: at(&flags, 2), json: flags.json }
        }
        "stats" => {
            let flags = flagged(rest, 1, "stats <db> [--json]")?;
            Command::Stats { db: at(&flags, 0), json: flags.json }
        }
        "files" => {
            let flags = flagged(rest, 1, "files <db> [pattern] [--json] [--limit N]")?;
            Command::Files { db: at(&flags, 0), pattern: flags.positional.get(1).cloned(), flags }
        }
        "inspect" => {
            let flags = flagged(rest, 2, "inspect <db> <node-id-or-name> [--json]")?;
            Command::Inspect { db: at(&flags, 0), name: at(&flags, 1), json: flags.json }
        }
        "audit" => {
            let flags = flagged(rest, 1, "audit <db> [--json] [--docs] [--include-internal]")?;
            Command::Audit { db: at(&flags, 0), flags }
        }
        "explore" => {
            let flags = flagged(rest, 2, "explore <db> <query> [--json] [--limit N] [--depth N] [--include-source]")?;
            Command::Explore { db: at(&flags, 0), query: at(&flags, 1), include_source: has(&["--include-source"]), flags }
        }
        "affected" => {
            let kept: Vec<String> = rest
                .iter()
                .enumerate()
                .filter(|(index, arg)| {
                    !(matches!(arg.as_str(), "--stdin" | "--tests-only" | "--filter") || *index > 0 && rest[index - 1] == "--filter")
                })
                .map(|(_, arg)| arg.clone())
                .collect();
            let flags = flagged(&kept, 1, "affected <db> [file ...] [--stdin] [--json] [--depth N] [--tests-only] [--filter <glob>]")?;
            Command::Affected {
                db: at(&flags, 0),
                files: flags.positional[1..].to_vec(),
                stdin: has(&["--stdin"]),
                tests_only: has(&["--tests-only"]),
                filter: required_value(rest, "--filter", "pattern")?,
                flags,
            }
        }
        "impact" => {
            let flags = flagged(
                rest,
                2,
                "impact <db> <node-or-file> [--json] [--limit N] [--depth N] [--edge-type T] [--include-source] [--from-package=P] [--to-package=P]",
            )?;
            Command::Impact {
                db: at(&flags, 0),
                target: at(&flags, 1),
                edge_type: required_value(rest, "--edge-type", "type")?,
                include_source: has(&["--include-source"]),
                flags,
            }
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
