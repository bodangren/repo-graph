# repo-graph

repo-graph reads a TypeScript codebase and writes a knowledge graph into one SQLite file. Files, functions, classes,
interfaces, types, schemas, fields, routes, and parameters become nodes. Imports, calls, renders, and other
relationships become edges. You then ask questions that text search answers badly: who calls this, what breaks if I
change it, how are these two files connected.

It is built for coding agents and for people: short text output by default, `--json` for scripts, and exit codes that
tell "no match" from "error".

docs/ci-cd.md - CI/CD setup for the repo-graph GitHub Action: add the action, read the impact report, and repair a failed run.

## Quick start

```bash
repo-graph scan . graph.db               # build the graph
repo-graph explore graph.db "session"    # find symbols, with their relationships
repo-graph impact graph.db createUser    # what depends on it, and what it depends on
```

The questions after the scan see your later edits. See [Current answers](#current-answers).

Add `graph.db` to `.gitignore`. It holds only derived data, and you can rebuild it at any time.

## Installation

repo-graph is written in Rust. Build it with Rust 1.94 and a C compiler:

```bash
cargo build --release --manifest-path rust/Cargo.toml
cp rust/target/release/repo-graph ~/.local/bin/
```

The Rust version of repo-graph is the only maintained version. The TypeScript version for Bun is deprecated. It stays in
`graphing-tools/` and gets no updates. The GitHub Action builds the Rust version.

### Speed and memory

| Work | TypeScript on Bun | Rust | Gain |
|---|---|---|---|
| Scan of a monorepo with 94,610 nodes and 132,565 edges | 352 s, 1337 MB | 15.4 s, 137 MB | 22.9x faster, 9.7x less memory |
| 38 update and query measurements on two repositories, geometric mean | | | 33.8x faster, 15.3x less memory |

These numbers are from one 4-core laptop that also did other work. [rust/README.md](rust/README.md) describes the
measurements, how the port works, and the few known differences.

## Commands

Most commands take the database first. `repo-graph help <command>` lists all options.

**Build and refresh**

| Command | Purpose |
|---|---|
| `scan <project-dir> <db>` | Scan a project. `--config <path>` names a config file, `--include <glob>` adds other files. |
| `update <db> [file...]` | Rescan changed files and the files their relationships touch. See [docs/updates.md](docs/updates.md). |
| `install-hooks` | Install git hooks that update `graph.db` for changed, deleted, and renamed source files and do nothing without it. It uses the hooks directory of git, also in a linked worktree; a `core.hooksPath` outside the repository is refused. `--path <git-dir>` names another repository. The hooks are optional, since queries refresh the graph. They also keep it current for `verify` and `diff`. |
| `init <db>` | Create an empty database. |
| `config` | Print the config file format. |

**Find and follow**

Two commands answer most questions. `explore` finds things. `impact` follows their relationships.

| Command | Purpose |
|---|---|
| `explore <db> <query>` | Find nodes by name, path, summary, JSDoc, or tag, with their relationships and, with `--include-source`, code. `--type=route` limits the type. `--depth 0` shows the matches only. A `.env*` file shows a note in place of its text. The best first question. |
| `impact <db> <node-or-file>` | Dependents and dependencies of one symbol or file, and the test files that depend on it. For a class, schema, or variable, also the files that import its file. The same applies to an interface or type alias that no declaration uses. |
| `impact <db> <node> --direction D` | With `callers`, `in`, or `out`, list one side of the relationships. With `both`, show one node with all its direct edges. |

`<node-or-file>` is a file path, a file name, `type:name`, an id, a name, or a part of a name. A file name without a
folder finds the file in any folder. When several folders have that name, `impact` lists them. A path that is not in the
graph and not on disk is not found.

| `--direction` | Result |
|---|---|
| `callers` | Functions and files that call it, import it, render it, or pass it on as a value. For a type, also the declarations that use it, extend it, or implement it. |
| `in` | Every edge into it. |
| `out` | Every edge out of it, with imported external modules. |
| `both` | The node with its lines, documentation, tags, direct edges, and names without a target. |

```bash
repo-graph explore graph.db session --type=function
repo-graph impact graph.db loadUser --direction callers --depth 2
repo-graph impact graph.db UserCard --direction in
repo-graph impact graph.db src/users.ts --direction out
repo-graph impact graph.db UserCard --direction both --json
```

| Command | Purpose |
|---|---|
| `path <db> <from> <to>` | The shortest connection between two nodes. |
| `files <db> [pattern]`, `stats <db>` | List files with entity counts; show totals and top lists. |
| `query <db> <sql>` | Run SQL on the [tables](#database). |

Old names still work, and name their replacement on stderr: `search` is `explore --depth 0`, `callers` is
`impact --direction callers`, `deps` is `impact --direction in` (with `--downstream`, `out`), and `inspect` is
`impact --direction both`.

**Judge a change**

| Command | Purpose |
|---|---|
| `affected <db> [file...]` | Tests, routes, and components downstream of changed files. `--stdin` reads the list. |
| `verify <db> <symbol>` | Classify a signature change and list callers you did not update. See [docs/verify.md](docs/verify.md). |
| `diff <db> <git-ref>` | Changed nodes, edges, and dependents since a git ref. |
| `audit <db>` | Find stale nodes, broken imports, and unused routes. See [docs/audit-and-contracts.md](docs/audit-and-contracts.md). |

**Export and measure**: `export-dot`, `export-html`, and `benchmark`, described below.

## Current answers

A command that answers from the graph first compares the graph with the files. It reads only the files that have another
size or time. This applies to `explore`, `impact`, `path`, `files`, `stats`, `query`, `affected`, `audit`,
`export-dot`, `export-html`, and the old names. `verify` and `diff` never write the database.

| Case | Result |
|---|---|
| No file differs | The command answers and prints no message |
| 1 to 50 files are changed, new, or deleted | The command updates them, prints `Graph refreshed: ...`, and answers |
| More than 50 files differ | The command warns, prints the `scan` command to run, and answers from the stored graph |
| A `package.json`, a `tsconfig*.json`, a file that one of them extends, or the config file differs | The same: a configuration change needs a full scan |
| The database is read-only, or another process writes it | The command warns and answers from the stored graph |
| `--no-refresh`, or `REPO_GRAPH_NO_REFRESH` is set and is not `0` | The command writes nothing, and warns when the graph is out of date |

All these messages go to stderr. The check and the refresh do not change the exit code of a command. A rename counts as
two files. A refresh never runs a full scan.

The check does not see these changes:

- An edit that keeps the size and the time of a file.
- A new file in `node_modules`, in a linked directory, or in a nested checkout that has no file in the graph.
- A new file in `dist`, `build`, `.next`, `.turbo`, `out`, or `coverage`, in the root or beside a `package.json` or
  `tsconfig.json`.
- A change of an `.env*` file, of `turbo.json`, or of a manifest in `node_modules`.

### Common options

| Option | Meaning |
|---|---|
| `--json`, `-j` | One JSON document on stdout. Progress and warnings go to stderr. In `query`, put it before the database. |
| `--no-refresh` | Answer from the stored graph and write nothing. See [Current answers](#current-answers). `verify` and `diff` do not take it. |
| `--direction D` | In `impact`: `callers`, `in`, `out`, or `both`. See [Commands](#commands). |
| `--type=T` | In `explore`: only nodes of this type. |
| `--limit N`, `-l N` | Most results to print, a whole number of 0 or more. `impact` lists at most 50 relationships, also with `0`, and says when it has more. With `--direction callers`, `in`, or `out`, it lists all by default and with `0`, and so does `files`. The old name `search` prints at most 20, also with `0`. `explore` prints at most 20, and none with `0`. |
| `--depth N`, `-d N` | Steps to follow, a whole number. `diff`, `verify`, and the exports need 1 or more; the other commands accept 0 or more. `impact`, `affected`, and `verify` follow 3 steps by default, and `diff` follows 1. `impact --direction callers`, `in`, and `out` follow 1 step by default and with `0`. In `explore`, `0` hides the relationships. `diff` and the exports stop at 10. |
| `--from-package=P`, `--to-package=P` | Limit the results of `impact` to a package of a monorepo. |

Write an option and its value as this document shows them. `--type=`, `--from-package=`, and `--to-package=` take `=`;
`scan` also takes `--config=` and `--include=`. Every other `--name=value` argument is a usage error.

A command that answers from the graph refuses an option that it does not have, as a usage error. `impact --direction`
also refuses options of plain `impact`: `--direction callers`, `in`, and `out` take `--json`, `--limit`, `--depth`, and
the package filters, and `--direction both` takes `--json` only.

### Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | No match in `impact` or `path`; no rows with `impact --direction callers`, `in`, or `out`; findings in `audit`; a database that does not exist (`query` exits 4) |
| `2` | Several nodes match; the candidates are on stderr |
| `3` | Wrong or missing arguments |
| `4` | Unknown command, runtime error, or database error |

`explore`, `files`, and `query` exit 0 without a match, and so does the old name `search`. The other old names exit as
their replacements do. `verify`, `diff`, `benchmark`, and the exports use these codes in their own way, as described
with each. An invalid `REPO_GRAPH_MAX_RSS_MB` exits 2.

### Diff

```text
repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]
```

Compares the working tree with a git ref, or only commits with `--committed`. It uses the graph as last scanned and
`does not rebuild the graph at <git-ref>`. `--strict` exits 1 when a changed file is stale. A usage error exits 2.

### Export

```text
repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]
repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]
```

`export-dot` writes Graphviz. `export-html` writes one self-contained page with search, zoom, and node details. The page
needs no network, CDN, or external library, so it works offline.

- **Selection.** `--package`, `--node-type`, and `--edge-type` can repeat. `--from` takes an id, a name, or a file name and keeps
  the neighborhood of that node. `--depth` sets its size (default 1, at most 10).
- **Output.** The document goes to stdout. With `--output`, missing folders are created, a temporary file replaces the target in one
  step, and stderr shows `Wrote <path>: <n> nodes, <m> edges`.
- **Refusals.** `Refused --output <path>: it is the database file.` or `it is a directory.`
- **Exit codes.** Exit code 0 is success, also for an empty selection. Exit code 1 means that `--from` has no match.
  Exit code 2 is a usage error, a missing database, an ambiguous `--from`, or a refusal. Exit code 4 is a runtime error.

### Benchmark

```bash
repo-graph benchmark [--output <file>] [--update-baseline] [--files <n>]
```

Runs five benchmarks on a generated project (500 files by default) and compares them with `benchmark/baseline.json`.
Without that file it compares nothing; create it with `--update-baseline`. The report goes to `benchmark/results/` or to
`--output`. Exit code 1 means that a metric exceeds the baseline, and exit code 2 is a usage error.

## Configuration

`build-graph.config.json` in the project root adds edge types of your own and lists routes that only a framework calls:

```json
{
  "customEdges": [
    {"type": "validates_with", "sourceType": "route", "targetType": "schema", "pattern": {"targetName": "*Schema"}, "scope": "imported"}
  ],
  "contracts": {"allow": ["http:GET /api/health"]}
}
```

`scope` is `same-file` (default), `imported`, or `all`. An entry with another value gives a warning and no edges.
Run a full scan after you change `customEdges`. `repo-graph config` explains the custom edges.

| Variable | Default | Effect |
|---|---|---|
| `REPO_GRAPH_MAX_RSS_MB` | `4096` | Memory limit in MiB. `0` or `off` disables it. |
| `REPO_GRAPH_UPDATE_MAX_FILES` | `10000` | Most files one update may touch, 1 or more. |

At the memory limit, `scan`, `update`, `impact`, and `affected` stop with exit code 4 and `memory budget exceeded at <stage>`. An update over the file
limit also stops with exit code 4 and leaves the database unchanged; run repo-graph scan instead. The `benchmark` part of
`update --json` reports `batches`, `maxActiveProjects`, and `memoryLimitMiB`.

## Database

| Table | Content |
|---|---|
| `nodes` | `id`, `type`, `name`, `file_path`, `line_start`, `line_end`, `summary`, `documentation` (JSDoc), `tags`, `package_id`, and more |
| `edges` | `source`, `target`, `type`, `metadata` (JSON: how an import or call was resolved, and the text of URLs, columns, and queries at a call) |
| `unresolved` | `source`, `type`, `expression`, `line`, `metadata`: names that a node uses and that have no target |
| `files` | Content hash, size, and scan time of every file |
| `watched` | The configurations of the project, and the files that the scan found and did not read |
| `reach` | Pairs of nodes up to 3 steps apart, for fast impact queries. `source` and `target` are the `rowid` of a node in `nodes` |
| `nodes_fts` | Full-text index of the nodes |
| `meta` | Project root, schema version, and other state |

- **Node types:** `file`, `function`, `class`, `interface`, `type_alias`, `schema`, `field`, `route`, `param`, `contract`
- **Edge types:** `contains`, `imports`, `extends`, `implements`, `uses_type`, `calls`, `has_field`, `references`,
  `renders`, `uses_hook`, `queries`, `mutates`, `param_flow`, `provides`, `consumes`

**Type edges.** A `uses_type` edge goes from a declaration to a type that it names: an interface, type alias, or class.
`typeof x` gives a `uses_type` edge to the value `x`. `extends` and `implements` edges point at the base declaration.
The source is the function, class, interface, type alias, or exported variable that holds the name, or else the file.
`new` and `instanceof` give `calls` and `references` edges, not `uses_type` edges.
`verify`, `impact` with and without `--direction`, and `explore` follow the type edges. `affected` and `reach` do not.
A global name, a local type, and a name from a package give no `uses_type` edge.
A repository name that does not resolve is an `unresolved` row.

A function of a package is a node with the type `external` and the id `external:<module>:<export>`. It has no file.
`impact` and the exports do not pass through such a node to its other users.
A package of the repository is never external. When its source is not found, the call is `unresolved`.
`impact --direction both` lists the `unresolved` rows of a node. `verify` reads the heritage rows and the `uses_type`
rows.

A database of another version of repo-graph is refused. Run `repo-graph scan` again; `update` does this on its own.

```sql
-- The most used functions
SELECT n.name, n.file_path, COUNT(*) AS uses
FROM edges e JOIN nodes n ON n.id = e.target
WHERE e.type = 'calls' GROUP BY n.id ORDER BY uses DESC LIMIT 20;

-- Every call that mentions a URL
SELECT source, metadata FROM edges WHERE metadata LIKE '%/api/lessons%'
UNION ALL
SELECT source, metadata FROM unresolved WHERE metadata LIKE '%/api/lessons%';
```

## Limits

The graph comes from syntax and resolved imports, not from the type checker. Calls through computed names, dependency
injection, or wrappers can be missing. `verify` reports `unknown` for a breaking type change without known users. Treat
an empty result as "nothing found", not as proof.

Most one-file updates take well under 1 s. An update can take about 2 s when a type gets the name of a value, or when
a file with many importers is deleted. A full scan of a very large repository, of about 7,500 TypeScript files, can use
slightly more than 150 MB of memory.

A method on a returned value, as in `box().move()`, is missing. So is the call in `.then((m) => m.load())`. A member of an
`await import()` result counts only when the code calls it.

A TypeScript file that no `tsconfig.json` includes is left out, unless an included file imports it. `scan` says how
many files are left out. `--include` adds such a file as a file node only, without its symbols.

## Development

```bash
cargo test --manifest-path rust/Cargo.toml       # Rust tests
bun test                                         # tests of the documentation, the action, and the deprecated version
```

`rust/` holds the maintained version. `graphing-tools/` holds the deprecated TypeScript version, and its tests still check
the documentation and the GitHub Action.

Found a problem? Search the open and closed [issues](https://github.com/bodangren/repo-graph/issues), then open one with the command, its
output, and `repo-graph version`.
