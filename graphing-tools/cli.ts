import type { BenchmarkCommandArgs, DiffCommandArgs, ParsedArgs, Subcommand, VerifyCommandArgs } from "./contract";

function parseFlags(args: string[]): {
  flags: string[];
  json: boolean;
  limit?: number;
  depth?: number;
  fromPackage?: string;
  toPackage?: string;
  type?: string;
  configPath?: string;
  includePatterns?: string[];
  docs: boolean;
  includeInternal: boolean;
} {
  const flags: string[] = [];
  let json = false;
  let limit: number | undefined;
  let depth: number | undefined;
  let fromPackage: string | undefined;
  let toPackage: string | undefined;
  let type: string | undefined;
  let configPath: string | undefined;
  const includePatterns: string[] = [];
  let docs = false;
  let includeInternal = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json" || a === "-j") {
      json = true;
    } else if (a === "--limit" || a === "-l") {
      const next = args[++i];
      if (next === undefined) throw new Error("Usage: --limit requires a number");
      limit = Number(next);
    } else if (a === "--depth" || a === "-d") {
      const next = args[++i];
      if (next === undefined) throw new Error("Usage: --depth requires a number");
      depth = Number(next);
    } else if (a.startsWith("--from-package=")) {
      fromPackage = a.slice("--from-package=".length);
    } else if (a.startsWith("--to-package=")) {
      toPackage = a.slice("--to-package=".length);
    } else if (a.startsWith("--type=")) {
      type = a.slice("--type=".length);
    } else if (a === "--config") {
      const next = args[++i];
      if (next === undefined) throw new Error("Usage: --config requires a path");
      configPath = next;
    } else if (a.startsWith("--config=")) {
      configPath = a.slice("--config=".length);
    } else if (a === "--include") {
      const next = args[++i];
      if (next === undefined) throw new Error("Usage: --include requires a glob pattern");
      includePatterns.push(next);
    } else if (a.startsWith("--include=")) {
      includePatterns.push(a.slice("--include=".length));
    } else if (a === "--docs") {
      docs = true;
    } else if (a === "--include-internal") {
      includeInternal = true;
    } else {
      flags.push(a);
    }
  }

  return { flags, json, limit, depth, fromPackage, toPackage, type, configPath, includePatterns: includePatterns.length > 0 ? includePatterns : undefined, docs, includeInternal };
}

/** Usage line of the verify verb. */
export const VERIFY_USAGE =
  "Usage: repo-graph verify <db> <symbol> [--new-sig <signature> | --diff <git-ref>] [--changed <file>...] [--file <path>] [--guards <path>] [--depth N] [--json]";

/** Usage line of the benchmark verb. */
export const BENCHMARK_USAGE = "Usage: repo-graph benchmark [--output <file>] [--update-baseline] [--files <n>]";

/** Usage line of the diff verb. */
export const DIFF_USAGE =
  "Usage: repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]";

/** Usage line of the DOT export verb. */
export const EXPORT_DOT_USAGE =
  "Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]";

/** Usage line of the HTML export verb. */
export const EXPORT_HTML_USAGE =
  "Usage: repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]";

/**
 * Parse the strict arguments of the DOT export verb.
 *
 * @param rest Arguments after `export-dot`.
 * @returns Validated DOT export arguments.
 * @throws Error whose message starts with `Usage`.
 */
export function parseExportDotArgs(rest: string[]): import("./contract").ExportDotCommandArgs {
  const parsed = parseExportArgs(rest, EXPORT_DOT_USAGE, false);
  return {
    dbPath: parsed.dbPath,
    output: parsed.output,
    packages: parsed.packages,
    nodeTypes: parsed.nodeTypes,
    edgeTypes: parsed.edgeTypes,
    from: parsed.from,
    depth: parsed.depth,
  };
}

/** Parse the strict arguments of the HTML export verb. */
export function parseExportHtmlArgs(rest: string[]): import("./contract").ExportHtmlCommandArgs {
  return parseExportArgs(rest, EXPORT_HTML_USAGE, true);
}

function parseExportArgs(
  rest: string[],
  usage: string,
  includeTitle: boolean,
): import("./contract").ExportHtmlCommandArgs {
  const usageError = (problem: string): Error => new Error(`Usage error: ${problem}. ${usage}`);
  const positional: string[] = [];
  const seen = new Set<string>();
  const packages: string[] = [];
  const nodeTypes: string[] = [];
  const edgeTypes: string[] = [];
  let output: string | undefined;
  let from: string | undefined;
  let depth: number | undefined;
  let title: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    const flag = arg === "-o" ? "--output" : arg;
    const list = flag === "--package" ? packages : flag === "--node-type" ? nodeTypes : flag === "--edge-type" ? edgeTypes : undefined;
    if (list !== undefined || flag === "--output" || flag === "--from" || flag === "--depth" || (includeTitle && flag === "--title")) {
      if (list === undefined && seen.has(flag)) throw usageError(`${flag} was given more than once`);
      if (list === undefined) seen.add(flag);
      const value = rest[i + 1];
      if (value === undefined || value === "" || value.startsWith("-")) throw usageError(`${flag} needs a value`);
      i++;
      if (list !== undefined) list.push(value);
      else if (flag === "--output") output = value;
      else if (flag === "--from") from = value;
      else if (flag === "--depth") {
        if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
          throw usageError("--depth needs a whole number of 1 or more");
        }
        depth = Number(value);
      } else title = value;
    } else if (arg.startsWith("-")) {
      throw usageError(arg.includes("=") ? `${arg.split("=")[0]} does not take --flag=value` : `unknown option ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 1) {
    throw usageError(positional.length === 0 ? "a database is required" : `unexpected argument ${positional[1]}`);
  }
  if (depth !== undefined && from === undefined) throw usageError("--depth requires --from");
  return { dbPath: positional[0]!, output, packages, nodeTypes, edgeTypes, from, depth, title };
}

/**
 * Parse benchmark flags strictly.
 *
 * @param rest Arguments after the `benchmark` subcommand.
 * @returns Validated benchmark arguments.
 * @throws Error whose message starts with `Usage`.
 */
export function parseBenchmarkArgs(rest: string[]): BenchmarkCommandArgs {
  const positional: string[] = [];
  const seen = new Set<string>();
  let output: string | undefined;
  let updateBaseline = false;
  let files: number | undefined;
  const usageError = (message: string): Error => new Error(`Usage error: ${message}. ${BENCHMARK_USAGE}`);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--update-baseline") {
      if (seen.has(arg)) throw usageError("--update-baseline was given more than once");
      seen.add(arg);
      updateBaseline = true;
    } else if (arg === "--output" || arg === "--files") {
      if (seen.has(arg)) throw usageError(`${arg} was given more than once`);
      seen.add(arg);
      const value = rest[++i];
      if (value === undefined || value.startsWith("-")) throw usageError(`${arg} needs a value`);
      if (arg === "--output") output = value;
      else {
        if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw usageError("--files needs a whole number of 1 or more");
        files = Number(value);
      }
    } else if (arg.startsWith("-")) {
      throw usageError(arg.includes("=") ? `${arg.split("=")[0]} does not take --flag=value; write --flag value` : `unknown option ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > 0) throw usageError(`unexpected argument ${positional[0]}`);
  return { output, updateBaseline, files };
}

/**
 * Parse diff arguments strictly.
 *
 * @param rest Arguments after the `diff` subcommand.
 * @returns Validated diff arguments.
 * @throws Error whose message starts with `Usage`.
 */
export function parseDiffArgs(rest: string[]): DiffCommandArgs {
  const usageError = (problem: string): Error => new Error(`Usage error: ${problem}. ${DIFF_USAGE}`);
  const positional: string[] = [];
  const seen = new Set<string>();
  let committed = false;
  let json = false;
  let strict = false;
  let depth: number | undefined;
  let scope: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--committed" || arg === "--json" || arg === "-j" || arg === "--strict") {
      const key = arg === "-j" ? "--json" : arg;
      if (seen.has(key)) throw usageError(`${key} was given more than once`);
      seen.add(key);
      if (key === "--committed") committed = true;
      else if (key === "--strict") strict = true;
      else json = true;
    } else if (arg === "--depth" || arg === "-d" || arg === "--scope") {
      const key = arg === "-d" ? "--depth" : arg;
      if (seen.has(key)) throw usageError(`${key} was given more than once`);
      seen.add(key);
      const value = rest[i + 1];
      if (value === undefined || value.startsWith("-")) throw usageError(`${key} needs a value`);
      i++;
      if (key === "--depth") {
        if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
          throw usageError("--depth needs a whole number of 1 or more");
        }
        depth = Number(value);
      } else {
        scope = value;
      }
    } else if (arg.startsWith("-") && arg.length > 1) {
      throw usageError(arg.includes("=") ? `${arg.split("=")[0]} does not take --flag=value; write --flag value` : `unknown option ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length < 2) throw usageError("a database and a git ref are required");
  if (positional.length > 2) throw usageError(`unexpected argument ${positional[2]}`);
  return { dbPath: positional[0]!, ref: positional[1]!, committed, json, depth, scope, strict };
}

/**
 * Parse the arguments of the verify verb strictly. An unknown option, an extra
 * positional, a missing option value, a flag given as a value, a repeated value
 * option, or the `--flag=value` form is a usage error.
 *
 * @param rest Arguments after the `verify` subcommand name.
 * @returns The parsed verify arguments.
 * @throws Error whose message starts with `Usage`.
 */
export function parseVerifyArgs(rest: string[]): VerifyCommandArgs {
  const usageError = (problem: string): Error => new Error(`Usage error: ${problem}. ${VERIFY_USAGE}`);
  const positional: string[] = [];
  const changed: string[] = [];
  const seen = new Set<string>();
  const values: Record<string, string> = {};
  let json = false;
  let changedSeen = false;
  const valueFlags: Record<string, string> = {
    "--new-sig": "newSig",
    "--diff": "diff",
    "--file": "file",
    "--guards": "guards",
    "--depth": "depth",
    "-d": "depth",
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json" || a === "-j") {
      json = true;
    } else if (a in valueFlags) {
      const key = valueFlags[a];
      if (seen.has(key)) throw usageError(`${a} was given more than once`);
      seen.add(key);
      const value = rest[i + 1];
      if (value === undefined || value.startsWith("-")) throw usageError(`${a} needs a value`);
      values[key] = value;
      i++;
    } else if (a === "--changed") {
      if (changedSeen) throw usageError("--changed was given more than once");
      changedSeen = true;
      while (i + 1 < rest.length && !rest[i + 1].startsWith("-")) changed.push(rest[++i]);
      if (changed.length === 0) throw usageError("--changed needs at least one file");
    } else if (a.startsWith("-") && a.length > 1) {
      throw usageError(a.startsWith("--") && a.includes("=") ? `${a.split("=")[0]} does not take --flag=value; write --flag value` : `unknown option ${a}`);
    } else {
      positional.push(a);
    }
  }
  if (positional.length < 2) throw usageError("a database and a symbol are required");
  if (positional.length > 2) throw usageError(`unexpected argument ${positional[2]}`);
  if (values.depth !== undefined && !/^[1-9]\d*$/.test(values.depth)) throw usageError("--depth needs a whole number of 1 or more");
  if (values.diff !== undefined && (values.newSig !== undefined || changed.length > 0)) {
    throw usageError("--diff replaces --new-sig and --changed");
  }
  return {
    dbPath: positional[0],
    symbol: positional[1],
    newSig: values.newSig,
    file: values.file,
    changed: changed.length > 0 ? changed : undefined,
    diff: values.diff,
    guardsPath: values.guards,
    json,
    depth: values.depth === undefined ? undefined : Number(values.depth),
  };
}

/**
 * Parse command-line arguments into the shared CLI contract.
 *
 * @param argv Process argument vector.
 * @returns Validated subcommand and arguments.
 */
export function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);

  if (args.length === 0) {
    throw new Error("Usage: repo-graph <command> [options]");
  }

  if (args[0] === "--help" || args[0] === "-h") {
    return { subcommand: "help", args: {} };
  }

  if (args[0] === "--version" || args[0] === "-v") {
    return { subcommand: "version", args: {} };
  }

  const subcommand = args[0] as Subcommand;

  if (args.slice(1).includes("--help") || args.slice(1).includes("-h")) {
    return { subcommand: "help", args: { subcommand } };
  }

  switch (subcommand) {
    case "init": {
      if (args.length < 2) throw new Error("Usage: repo-graph init <db>");
      return { subcommand: "init", args: { dbPath: args[1] } };
    }
    case "scan": {
      if (args.length < 3) throw new Error("Usage: repo-graph scan <project-dir> <db> [--config <path>] [--include <glob>]");
      const { configPath, includePatterns } = parseFlags(args.slice(3));
      return { subcommand: "scan", args: { projectDir: args[1], dbPath: args[2], configPath, includePatterns } };
    }
    case "update": {
      const json = args.slice(1).includes("--json") || args.slice(1).includes("-j");
      const positional = args.slice(1).filter((arg) => arg !== "--json" && arg !== "-j");
      if (positional.length < 1) throw new Error("Usage: repo-graph update <db> [<file> ...] [--json]");
      return {
        subcommand: "update",
        args: { dbPath: positional[0], filePaths: positional.slice(1), json },
      };
    }
    case "query": {
      let offset = 1;
      const json = args[offset] === "--json" || args[offset] === "-j";
      if (json) offset++;
      if (args.length < offset + 2) throw new Error("Usage: repo-graph query <db> <sql>");
      return { subcommand: "query", args: { dbPath: args[offset], sql: args[offset + 1], json } };
    }
    case "search": {
      const { flags, json, limit, type } = parseFlags(args.slice(1));
      if (flags.length < 2) throw new Error("Usage: repo-graph search <db> <keyword> [--json] [--limit N] [--type=T]");
      return { subcommand: "search", args: { dbPath: flags[0], keyword: flags[1], json, limit, type } };
    }
    case "deps": {
      const downstream = args.includes("--downstream");
      const filtered = args.filter((a) => a !== "--downstream");
      const { flags, json, limit, depth, fromPackage, toPackage } = parseFlags(filtered.slice(1));
      if (flags.length < 2) throw new Error("Usage: repo-graph deps <db> <node-name> [--downstream] [--json] [--limit N] [--depth N] [--from-package=P] [--to-package=P]");
      return { subcommand: "deps", args: { dbPath: flags[0], name: flags[1], downstream, json, limit, depth, fromPackage, toPackage } };
    }
    case "callers": {
      const { flags, json, limit, depth, fromPackage, toPackage } = parseFlags(args.slice(1));
      if (flags.length < 2) throw new Error("Usage: repo-graph callers <db> <function-name> [--json] [--limit N] [--depth N] [--from-package=P] [--to-package=P]");
      return { subcommand: "callers", args: { dbPath: flags[0], name: flags[1], json, limit, depth, fromPackage, toPackage } };
    }
    case "path": {
      const { flags, json } = parseFlags(args.slice(1));
      if (flags.length < 3) throw new Error("Usage: repo-graph path <db> <from> <to> [--json]");
      return { subcommand: "path", args: { dbPath: flags[0], from: flags[1], to: flags[2], json } };
    }
    case "stats": {
      const { flags, json } = parseFlags(args.slice(1));
      if (flags.length < 1) throw new Error("Usage: repo-graph stats <db> [--json]");
      return { subcommand: "stats", args: { dbPath: flags[0], json } };
    }
    case "files": {
      const { flags, json, limit } = parseFlags(args.slice(1));
      if (flags.length < 1) throw new Error("Usage: repo-graph files <db> [pattern] [--json] [--limit N]");
      return { subcommand: "files", args: { dbPath: flags[0], pattern: flags[1], json, limit } };
    }
    case "inspect": {
      const { flags, json } = parseFlags(args.slice(1));
      if (flags.length < 2) throw new Error("Usage: repo-graph inspect <db> <node-id-or-name> [--json]");
      return { subcommand: "inspect", args: { dbPath: flags[0], name: flags[1], json } };
    }
    case "audit": {
      const { flags, json, docs, includeInternal } = parseFlags(args.slice(1));
      if (flags.length < 1) throw new Error("Usage: repo-graph audit <db> [--json] [--docs] [--include-internal]");
      return { subcommand: "audit", args: { dbPath: flags[0], json, docs, includeInternal } };
    }
    case "explore": {
      const { flags, json, limit, depth } = parseFlags(args.slice(1));
      const includeSource = args.slice(1).includes("--include-source");
      if (flags.length < 2) throw new Error("Usage: repo-graph explore <db> <query> [--json] [--limit N] [--depth N] [--include-source]");
      return { subcommand: "explore", args: { dbPath: flags[0], query: flags[1], json, limit, depth, includeSource } };
    }
    case "affected": {
      const stdin = args.includes("--stdin");
      const testsOnly = args.includes("--tests-only");
      const filterIdx = args.indexOf("--filter");
      let filter: string | undefined;
      if (filterIdx >= 0 && filterIdx + 1 < args.length) filter = args[filterIdx + 1];
      const { flags, json, depth } = parseFlags(args.slice(1).filter((a, i, arr) => {
        if (a === "--stdin" || a === "--tests-only") return false;
        if (a === "--filter" || (i > 0 && arr[i - 1] === "--filter")) return false;
        return true;
      }));
      if (flags.length < 1) throw new Error("Usage: repo-graph affected <db> [file ...] [--stdin] [--json] [--depth N] [--tests-only] [--filter <glob>]");
      return { subcommand: "affected", args: { dbPath: flags[0], files: flags.slice(1), stdin, json, depth, testsOnly, filter } };
    }
    case "impact": {
      const { flags, json, depth, fromPackage, toPackage } = parseFlags(args.slice(1));
      const includeSource = args.slice(1).includes("--include-source");
      const edgeTypeIdx = args.indexOf("--edge-type");
      let edgeType: string | undefined;
      if (edgeTypeIdx >= 0 && edgeTypeIdx + 1 < args.length) edgeType = args[edgeTypeIdx + 1];
      if (flags.length < 2) throw new Error("Usage: repo-graph impact <db> <node-or-file> [--json] [--depth N] [--edge-type T] [--include-source] [--from-package=P] [--to-package=P]");
      return { subcommand: "impact", args: { dbPath: flags[0], nodeOrFile: flags[1], json, depth, edgeType, includeSource, fromPackage, toPackage } };
    }
    case "verify":
      return { subcommand: "verify", args: parseVerifyArgs(args.slice(1)) };
    case "benchmark":
      return { subcommand: "benchmark", args: parseBenchmarkArgs(args.slice(1)) };
    case "diff":
      return { subcommand: "diff", args: parseDiffArgs(args.slice(1)) };
    case "export-dot":
      return { subcommand: "export-dot", args: parseExportDotArgs(args.slice(1)) };
    case "export-html":
      return { subcommand: "export-html", args: parseExportHtmlArgs(args.slice(1)) };
    case "help": {
      return { subcommand: "help", args: { subcommand: args[1] as Subcommand | undefined } };
    }
    case "config": {
      return { subcommand: "config", args: {} };
    }
    case "install-hooks": {
      const pathIdx = args.indexOf("--path");
      let hookPath: string | undefined;
      if (pathIdx >= 0 && pathIdx + 1 < args.length) hookPath = args[pathIdx + 1];
      const force = args.includes("--force");
      const json = args.includes("--json") || args.includes("-j");
      return {
        subcommand: "install-hooks",
        args: { path: hookPath, force, json },
      };
    }
    case "version": {
      if (args.length !== 1) throw new Error("Usage: repo-graph version");
      return { subcommand: "version", args: {} };
    }
    default:
      throw new Error(`Unknown subcommand: ${subcommand}\nUsage: repo-graph <command> [options]`);
  }
}
