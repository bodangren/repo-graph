# repo-graph

Knowledge graph builder for TypeScript codebases. Scans your project, extracts files, functions, classes, interfaces, and type aliases into a SQLite database, then lets you query relationships with SQL or convenience commands.

docs/ci-cd.md - CI/CD setup for the repo-graph GitHub Action: add the action, read the impact report, and repair a failed run.

## Installation

```bash
bun run build
# Produces ./bin/repo-graph — a standalone executable
cp ./bin/repo-graph ~/.local/bin/
```

## Quick Start

```bash
# Scan a project
repo-graph scan ./my-project graph.db

# Search for a node
repo-graph search graph.db "auth"

# Run raw SQL
repo-graph query graph.db "SELECT * FROM nodes WHERE type = 'class'"

# See stats
repo-graph stats graph.db
```

## Commands

### Database Setup

| Command | Usage | Description |
|---------|-------|-------------|
| `init` | `repo-graph init <db>` | Create a new graph database with schema and indexes |
| `scan` | `repo-graph scan <project-dir> <db>` | Scan a TypeScript project and populate the database |
| `update` | `repo-graph update <db> <file...>` | Bounded incremental update for changed files, with explicit full-scan fallbacks |

### Querying

| Command | Usage | Description |
|---------|-------|-------------|
| `query` | `repo-graph query [--json] <db> <sql>` | Execute raw SQL against the database |
| `search` | `repo-graph search <db> <keyword> [--json] [--limit N] [--type=T]` | Fuzzy search nodes by name, summary, or tags |
| `deps` | `repo-graph deps <db> <node> [--downstream] [--json] [--limit N] [--depth N] [--from-package=P] [--to-package=P]` | Find who depends on a node (or who it depends on) |
| `callers` | `repo-graph callers <db> <function> [--json] [--limit N] [--depth N] [--from-package=P] [--to-package=P]` | Find functions/files that reference a function |
| `path` | `repo-graph path <db> <from> <to> [--json]` | Trace shortest dependency path between two nodes |
| `stats` | `repo-graph stats <db> [--json]` | Print a codebase dashboard with totals, charts, and top lists |
| `files` | `repo-graph files <db> [pattern] [--json] [--limit N]` | List files with entity counts, optionally filtered by pattern |
| `audit` | `repo-graph audit <db> [--json] [--docs] [--include-internal]` | Cross-reference persisted nodes and edges against live source |
| `inspect` | `repo-graph inspect <db> <node> [--json]` | Show full profile of a node (metadata + all edges) |

Other verbs: `repo-graph explore <db> <query>` for agent graph search, `repo-graph affected <db> [file...]` for changed-file downstream impact, `repo-graph impact <db> <node-or-file>` for symbol blast radius, and `repo-graph install-hooks [--path <git-dir>]` for git hook setup.

### Graph export

Export a selected graph as Graphviz DOT or as an interactive HTML page:

```text
repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]
repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]
```

`--package`, `--node-type`, and `--edge-type` may repeat. Package and node filters select nodes; edge filters select edges between selected nodes. By default, export writes only the document to stdout. `--output` (or `-o`) resolves relative paths from the current directory, creates parent directories, and atomically replaces the target with a same-directory temporary file. It refuses the database file, including a symlink to it, and an existing directory; each refusal exits 2 with `Refused --output <path>: it is the database file.` or `Refused --output <path>: it is a directory.` A successful file write prints `Wrote <absolute-path>: <n> nodes, <m> edges` to stderr.

`--from` accepts a node id, an exact or unique partial name, or a file basename. `--depth` sets the closure distance (default 1; values above 10 clamp to 10). Node labels above 200 code points are truncated to 199 code points plus an ellipsis. HTML export creates one self-contained page with inline code and styles, search, a legend, zoom, pan, and node details. It uses no network, CDN, or external library, so it works offline. Large graphs use a bounded layout.

Export exit codes: `0` means success, an empty result, or a depth clamp; `1` means no `--from` match; `2` means a usage error, missing database, ambiguous `--from`, or refused `--output`; `4` means a runtime error, such as a failed write.

### Diff (changed nodes and blast radius)

Compare changed TypeScript paths with the graph as last scanned:

```text
repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]
```

By default, the command compares the working tree with the git ref. `--committed` compares committed changes only. The command uses the current graph and `does not rebuild the graph at <git-ref>`. It reports node and edge deltas, changed paths, and dependent files. `--strict` exits 1 when a changed file is stale. A diff usage error exits 2.

Run the synthetic benchmark suite and compare its metrics with the local baseline:

```bash
repo-graph benchmark [--output <file>] [--update-baseline] [--files <n>]
```

`--output` selects a report path. `--update-baseline` replaces `benchmark/baseline.json`. `--files` sets the source file count; the default is `500`.

### Verify (exported-symbol change check)

Check one exported symbol before a commit. The verb resolves a function, class, interface, or type alias. It lists callers to depth 3 from the reach table, or from BFS when the table is missing. It classifies the change as `additive`, `breaking`, or `none`. It reports direct callers in files that are not in `--changed` or `--diff`. It then evaluates the guard rules. The verb never writes to the database.

```bash
repo-graph verify <db> <symbol> [--new-sig <signature> | --diff <git-ref>] \
  [--changed <file>...] [--file <path>] [--guards <path>] [--depth N] [--json]
```

`--new-sig` takes a function signature such as `(a: number, b?: string) => number`. `--diff <ref>` compares the working tree with a git ref and supplies the changed files. `--file` chooses one symbol when a name is ambiguous. `--depth N` defaults to 3.

Verify reuses the numeric exit codes below with verb-specific meanings:

| Code | Meaning for `verify` |
|------|----------------------|
| `0` | Pass — additive, or breaking with every direct caller changed, and all guards pass. The only exit code that allows a commit |
| `1` | Fail verdict — an uncovered direct caller or implementor, or a failed guard. With the JSON error object, a missing database |
| `2` | No verdict could be established — usage error, unknown symbol, ambiguity, unknown baseline, stale file, bad guard file, failed git diff, or type consumers not in the graph. Never a pass |

With `--json`, stdout is one JSON object with these stable keys:

```json
{
  "symbol": "normalizeRole",
  "file": "./apps/primary-advantage/lib/authorization.ts",
  "change": "breaking",
  "callers": [{"file": "./src/a.ts", "symbol": "caller", "depth": 1}, {"file": "./src/c.ts", "symbol": "indirect", "depth": 2}],
  "uncovered": [{"file": "./src/a.ts", "symbol": "caller", "depth": 1}],
  "uncoveredTransitive": [{"file": "./src/c.ts", "symbol": "indirect", "depth": 2}],
  "guards": [{"id": "auth-pair", "kind": "co-change", "pass": true}],
  "verdict": "fail",
  "freshness": {"stale": [], "missing": [], "checkedAt": 1795953425717}
}
```

A usage error emits `{"error": "..."}`. An ambiguous name adds a `candidates` array.

The verdict is `pass`, `fail`, or `unknown`. An `unknown` verdict means a breaking change to a class, interface, or type alias has no consumer edges in the graph. The scan records `implements` and `extends` edges but no type-use edges, so an empty caller list cannot prove coverage. The JSON adds a `message` field: `type consumers are not in the graph: coverage unknown. Check the type consumers with the compiler (tsc --noEmit)`. The exit code is 2.

The safe call is `repo-graph verify <db> <symbol> --diff <pre-edit-commit-sha> --json`. Only exit 0 allows the commit. Exit 2 is never a pass.

Verify classifies by text. It reports `additive` or `none` only when it can show that every old use stays valid. All other changes are `breaking`. Additive changes are: a new optional trailing parameter or default value, a new export, an interface that gains an optional member, a type literal that gains an optional property, a wider parameter type, and a narrower return type. The rest of the declaration must be unchanged. Breaking changes include: a wider return type (a caller can assign the result to the old type), a changed generic or overload set, a removed return annotation, a class that gains a member, and a wider type alias. `none` means the declaration text is identical after comment and whitespace normalization. A TypeScript-compiler assignability check is the full fix.

The verdict uses direct callers and implementors (depth 1). A direct caller outside the changed set is in `uncovered`. Callers at depth 2 and deeper outside the changed set are in `uncoveredTransitive` as possible impact. They never change the exit code. `callers` lists every caller to `--depth`. The scan records `implements` and `extends` edges, so an implementor or extender of a changed interface or class is a direct caller.

With `--new-sig`, the old declaration comes from git HEAD (or from the graph signature column when a scan stores one). The edited working tree is never the old declaration. When git has no copy and the file changed after the scan, verify exits 2 with `old signature unknown: use --diff <ref>`. A stale file outside the changed set also gives exit 2 and advises `repo-graph update`. The defining file always counts as changed.

`--diff` resolves the ref once to a commit sha with `git rev-parse`. A range, a leading dash, or a ref that is not a commit gives exit 2. Only exported declarations can be verified. `--file` takes the exact path of the defining file, not a suffix. Paths are canonical: `./`, `..`, backslashes, and symlinks resolve to one real path.

The command line is strict. An unknown option, an extra positional, a missing value, a flag given as a value, a repeated option, or the `--flag=value` form gives exit 2 before the database opens. With `--json` the error is one JSON object. A missing database file gives exit 1 with `Database not found`.

Guard rules live in `<db-dir>/verify-guards.json` by default. `--guards <path>` overrides the location. The file has one `rules` array:

```json
{
  "rules": [
    {"id": "pair-auth", "kind": "co-change", "when": "src/auth.ts", "require": ["src/session.ts", "src/**/auth.ts"]},
    {"id": "no-ui-to-db", "kind": "boundary", "when": "src/ui/**", "deny": "src/db/**"}
  ]
}
```

Each rule needs a text `id` and a `kind` of `co-change` or `boundary`. `when`, `require`, and `deny` take one glob or an array of globs. `co-change` passes when no changed file matches `when`, or when a changed file matches `require`. `boundary` fails when a changed file matches `when` and `deny`, and an impact edge joins the two sets. Paths match relative to the project root when they sit inside it. Verify prints each rule as pass or fail. A `boundary` rule reads edges of the scanned graph. It cannot see a new edge in a pending edit.

### Exit Codes

| Code | Meaning |
|------|---------|
| `0` | Success — results found or operation completed |
| `1` | Not found — query ran but matched no nodes |
| `2` | Ambiguous — multiple nodes match; disambiguation on stderr |
| `3` | Misuse — bad arguments or unknown subcommand |
| `4` | Runtime error — unhandled exception or DB error |

### LLM / Scripting Flags

- `--json` / `-j` — Emit machine-readable JSON instead of ASCII tables
- `--limit N` / `-l N` — Cap result sets (default 100; 0 = unlimited)
- `--depth N` / `-d N` — Multi-hop traversal for `deps` and `callers` (default 1, max 10)
- `--from-package=P` — Restrict results to nodes from package `P`
- `--to-package=P` — Restrict results to nodes in package `P`
- `--type=T` — Restrict search to nodes of type `T` (e.g. `route`, `function`, `schema`)

### Examples

```bash
# Who imports the User class?
repo-graph deps graph.db User

# What does the auth module depend on?
repo-graph deps graph.db auth.ts --downstream

# Who calls the validateToken function?
repo-graph callers graph.db validateToken

# Trace a path from auth.ts to utils.ts
repo-graph path graph.db auth.ts utils.ts

# Show a dashboard
repo-graph stats graph.db

# List files matching "auth"
repo-graph files graph.db auth

# Search only route nodes
repo-graph search graph.db "/api" --type=route

# Find all fetch calls to /api/lessons
repo-graph query graph.db "SELECT * FROM edges WHERE metadata LIKE '%/api/lessons%'"
```

## Standalone audit

Audit reads the current source for files already represented in the graph; it
does not require a full graph rescan. Field and route identities are derived
with the same extractor used by scanning, so supported `defineTable`, `z.object`,
supported object-schema, and recognized route declaration forms are checked
directly against persisted IDs.

```bash
repo-graph audit ./graph.db
repo-graph audit ./graph.db --json
repo-graph audit ./graph.db --docs --json
```

In JSON output, `derivedNodes.current` contains supported field/route identities
that still exist, while removed or renamed identities appear in both
`derivedNodes.stale` and `staleSymbols`. `unauditedSymbols` and
`derivedNodes.unsupported` are reserved for source forms the shared extractor
does not support yet; each disclosure includes a reason. A supported field or
route must not be reported as unaudited. Unsupported disclosures remain
explicit audit findings, rather than being silently treated as current.

`--docs` adds exported/public JSDoc contract findings. Add `--include-internal`
when internal nodes should be included in that documentation audit.

## Contracts (HTTP and environment)

A scan also records two static dependency families. HTTP contract ids have the
form `http:<METHOD> <path>`. Route parameters written as `[id]`, `:id`, or
`${id}` normalize to `{}`. Env contract ids have the form `env:<NAME>`. A route
handler or an env-file write provides a contract. A `fetch(...)` call site or a
`process.env.NAME` read consumes it. The graph stores `provides` and `consumes`
edges with the source file and line in `edges.metadata`. These edge types stay
outside impact traversal, so `affected` and `impact` output does not change.

`repo-graph audit --json` adds a `contractOrphans` object. It holds `matched`,
`unresolved`, and four lists: `deadRoutes`, `unservedFetches`, `unreadEnvs`, and
`unsetEnvs`. Each orphan entry holds `kind`, `contractId`, `file`, and `line`.
Text output adds a `contract_orphans` table. A provider without a consumer is a
dead route or an unread env. A consumer without a provider is an unserved fetch
or an unset env. Dynamic fetch targets that cannot be normalized are counted as
`unresolved` and never listed as orphans. Their per-file counts sit under meta
key `contract_unresolved`. HTTP matching pairs exact canonical ids first, then
matches a literal fetch segment against a parameter route segment with the same
method and segment count. A graph without the contract-layer initialization
marker (written before contract tracking) reports `initialized: false` with a
diagnostic instead of partial orphan results; run a full scan to initialize.

Framework-called routes can be allowed in `build-graph.config.json` below the
project root:

```json
{"contracts": {"allow": ["http:GET /api/health", "http:POST /webhooks/example"]}}
```

Only dead-route orphans use the allow list. A missing or malformed config gives
an empty list.

Env writes come from `.env`, `.env.example`, `.env.local`, `turbo.json` `env`
and `globalEnv` lists and task-level `env` lists, docker-compose `environment`
sections, and `next.config` (`js`, `mjs`, `ts`) `env` keys. Only variable names
and source lines are stored. Env values are never read into the graph.
Discovery is project-root only. Nested env files are not providers. An env-file
edit alone does not refresh env contracts in a bounded update; run a full scan
for that change. `process.env["NAME"]` and destructured reads are not
extracted. A fetch whose request `method` cannot be resolved statically is
counted as unresolved. Only direct `fetch(...)` call sites are matched.
Wrapper calls, form posts, and external clients are outside the match set.
Contract checks are static dependency evidence. They are not a security check
and not a coverage proof.

Orphan output is not reliable for env contracts (next.config providers). Treat unset-env and unread-env results as advisory.

## Import resolution and actionability

Import edges persist a JSON metadata object in `edges.metadata`. Consumers and
audits must use this metadata instead of path-name heuristics:

| `resolution` | `actionability` | Meaning |
|---|---|---|
| `resolved-internal` | `non-actionable` | Target resolves to an indexed internal source file. |
| `intentionally-excluded` | `non-actionable` | Target is generated, declaration-only, non-TypeScript, or excluded by config. |
| `external` | `non-actionable` | Package or module is outside the indexed source set. |
| `unresolved` | `actionable` | A missing internal TypeScript target; `reason` is `missing-internal-target`. |
| `unresolved` | `non-actionable` | An unresolved module such as a package alias; `reason` is `unresolved-module`. |

The metadata vocabulary is `resolution`, `actionability`, optional
`specifier`, optional `targetPath`, and optional `reason`. Reasons are
`generated`, `declaration-only`, `non-typescript`, `excluded-by-config`,
`external-package`, `missing-internal-target`, and `unresolved-module`.
Generated Convex declarations and CSS imports therefore do not become
actionable orphan edges, while a genuinely missing internal target remains an
audit failure.

## Bounded incremental updates

An explicit changed-file update discovers a bounded closure from the existing
graph. The closure includes changed files, reverse importers, relationship
owners, and the read-only dependency context needed to repair cross-boundary
relationships. The default safety budget is 512 files, reverse-dependency depth
3, and 256 cross-boundary relationship owners.

After you change build-graph.config.json or use a custom edge type with the name of a scanner edge type, run a full scan. A bounded update can keep or lose these edges.

```bash
repo-graph update ./graph.db src/auth.ts src/utils.ts --json \
  >update.json 2>update.stderr
```

The normal result has `mode: "incremental"` and
`fallbackToFullScan: false`. Its receipt includes:

- `changedFiles`: normalized explicit paths;
- `scannedFiles` and `filesScanned`: source files presented to the bounded
  scanner, including read-only context;
- `affectedFiles` and `affectedFileCount`: changed files plus reverse
  importers/relationship owners that are reconciled;
- `mutations`: `nodesDeleted`, `nodesInserted`, `edgesDeleted`,
  `edgesInserted`, `filesUpdated`, `filesDeleted`, `ftsRowsUpdated`,
  `documentationRowsUpdated`, `placeholdersReconciled`, and
  `packageOwnershipUpdated`;
- `benchmark`: `repositoryFileCount`, `graphFileCount`,
  `changedFileCount`, `affectedFileCount`, `scannedFileCount`, `elapsedMs`,
  `peakRssBytes`, persisted `rowCounts` (`nodes`, `edges`, `files`,
  `ftsRows`), `fallback`, `batches`, `maxActiveProjects`, and
  `memoryLimitMiB`;
- `atomicity`: transaction, rollback, unchanged-row, and mutation-count
  receipts.

Large change sets that exceed the relationship-owner budget are scanned in
bounded batches. This can take longer than a small update. Run large scans
inside a memory-capped wrapper.

`REPO_GRAPH_UPDATE_MAX_FILES` sets the update closure limit (default `10000`).
An update above the limit exits with code `4`, leaves the database unchanged;
run repo-graph scan.

`REPO_GRAPH_MAX_RSS_MB` sets the process RSS limit in MiB (default `4096`).
Set it to `0` or `off` to disable the guard. An empty value uses the default;
an invalid value is a usage error with exit code `2`. A memory stop exits with
code `4` and reports `memory budget exceeded at <stage>`.
With `--json`, stdout contains `{ "error": { "code": "memory-budget",
"stage": ..., "rssMiB": ..., "limitMiB": ... } }`; stderr contains the message.

Use the file-count denominators to verify proportional work:
`scannedFileCount` and `affectedFileCount` should reflect the bounded closure,
not the whole repository. `scannedFileCount` may be larger than
`affectedFileCount` because dependency context can be scanned read-only. No
fixed wall-clock SLA is implied; elapsed time and peak RSS are benchmark
measurements, not universal pass/fail thresholds.

If the bounded path cannot safely proceed, the result uses
`mode: "full-rescan"`, sets `fallbackToFullScan: true`, and includes both
`fallbackReason` and `fallback: { reason, message }`. The stable reasons are:

- `empty-input`;
- `missing-required-metadata`;
- `incompatible-schema`;
- `affected-closure-too-large`;
- `unsafe-resolution`.

Fallback receipts report the full-scan file set in `scannedFiles` and
`affectedFiles`; do not interpret their counts as bounded-update evidence.

## Output

All commands print relative paths (e.g., `./src/auth.ts`) rather than absolute paths for readability.

For `--json` commands, stdout is the machine-readable contract. Long-running
scan and update stage diagnostics are written to stderr, including closure,
bounded-scan, persistence, fallback, and completion events. Redirect or parse
stdout independently; diagnostic text must never be mixed into JSON.

### Large monorepo scans

When a repository has multiple TypeScript configurations and no usable root
`tsconfig.json`, `repo-graph scan` assigns each source file to its deepest
configuration and processes deterministic batches of at most 32 files. Only
one syntax-only Project is retained at a time; call/import resolution remains
global and the final database is promoted atomically.

Scan lifecycle diagnostics are written to stderr for discovery, primary
extraction, schema/framework/string/parameter/route passes, call resolution,
deduplication, and persistence. Machine-readable stdout contracts are
unchanged.

`repo-graph audit` reconstructs supported field and route identities from live
source with the scanner's shared extractor. Removed or renamed supported forms
are reported as stale; only genuinely unsupported forms remain in
`unauditedSymbols`, with an explicit reason. A current successful full scan
should therefore have no missing files, stale symbols, actionable orphan edges,
duplicate nodes, or unsupported disclosures.

## Limitations and release evidence

- The bounded update budget is a safety limit, not a guarantee that every
  repository fits the incremental path. The documented fallback reasons permit
  a full rescan when safe closure reconstruction is not possible.
- `elapsedMs` and `peakRssBytes` are benchmark receipts. There is no fixed,
  machine-dependent wall-clock SLA.
- Source tests exercise the TypeScript entry points; release verification must
  rebuild the canonical `./bin/repo-graph` executable and smoke-test `scan`,
  `update --json`, and `audit --json` separately.
- Reported consumer-repository performance or issue counts remain external
  evidence until the consumer is available for a reproducible run.
- Synchronizing the tracked and installed `build-graph` skill copies and
  proving checksum equality are release-gated operations.

## Schema

The SQLite database contains four tables:

- **`nodes`** — files, functions, classes, interfaces, type aliases, schemas, fields, routes, params, and structured JSDoc
- **`edges`** — relationships: `contains`, `imports`, `extends`, `implements`, `has_field`, `references`, `renders`, `uses_hook`, `queries`, `mutates`, `param_flow`, `calls`
- **`edge metadata`** — JSON blob storing string literals (URLs, column refs, query templates) captured at call sites
- **`layers`** — logical groupings of nodes
- **`meta`** — key/value metadata including `project_root`

## Testing

```bash
bun test --coverage
bun run typecheck
bun run typecheck:compat
```

## Continuous-improvement checkpoint

Every workflow that uses `repo-graph` ends with one explicit checkpoint
outcome. Before creating a report, search both open and closed issues for
duplicates:

```bash
gh issue list --repo bodangren/repo-graph --state open --search "<keywords>"
gh issue list --repo bodangren/repo-graph --state closed --search "<keywords>"
```

Report only an observed defect in the `repo-graph` utility or `build-graph`
skill. Do not report unrelated consumer-repository defects or invent a report.
Record exactly one of `submitted` (with the created issue URL),
`submission-failed` (with the actual underlying error), or
`no-report-warranted` (with a concrete reason). Installed-skill synchronization
and checksum equality are release-gated.

## Development

```bash
bun run lint      # ESLint with boundary checks
bun run doctor    # Full project health check
bun run generate  # Regenerate generated docs
bun run build     # Compile ./bin/repo-graph
```
