# graphing-tools

> **Deprecated (2026-12-28).** The Rust version of repo-graph is the only maintained version. The TypeScript version for
> Bun is deprecated. It gets no updates. Use the Rust version in [`rust/`](../rust/README.md). This page describes the
> old version only.

Standalone knowledge graph builder for TypeScript codebases.

Scans `.ts`/`.tsx` files via `ts-morph`, extracts structural entities (files, functions, classes, interfaces, imports), and stores them in an indexed SQLite database. Agents query `graph.db` with SQL for fast dependency analysis and code navigation.

## Installation

```bash
bun install
```

## Commands

### Scan a codebase

Full scan from a project directory:

```bash
repo-graph scan <project-dir> <output.db>
```

Example:

```bash
repo-graph scan ./ ./graph.db
```

### Update incrementally

Re-parse only changed files (for git hooks):

```bash
repo-graph update <db> <file1> <file2> ...
```

Example:

```bash
repo-graph update ./graph.db src/auth.ts src/utils.ts
```

Large change sets that exceed the relationship-owner budget are scanned in
bounded batches and may take longer than a small update. Run large scans inside
a memory-capped wrapper.

`REPO_GRAPH_UPDATE_MAX_FILES` limits the update closure (default `10000`).
Above the limit, update exits with code `4`, leaves the database unchanged;
run repo-graph scan.

`REPO_GRAPH_MAX_RSS_MB` sets the process RSS limit in MiB (default `4096`).
Set `0` or `off` to disable the guard. An empty value uses the default; an
invalid value is a usage error with exit code `2`. A guard stop exits with code
`4` and reports:

```text
memory budget exceeded at <stage>: RSS <n> MiB > limit <m> MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope
```

With `--json`, stdout contains
`{ "error": { "code": "memory-budget", "stage": ..., "rssMiB": ..., "limitMiB": ... } }`;
stderr contains the message.

The guard stages are `scan-batch`, `update-load`, `update-scan`,
`reach-rebuild`, `affected-depth`, and `impact-depth`.

The `benchmark` receipt includes `batches`, `maxActiveProjects`, and
`memoryLimitMiB`.

After you change build-graph.config.json or use a custom edge type with the name of a scanner edge type, run a full scan. A bounded update can keep or lose these edges.

### Query the database

Run SQL directly:

```bash
sqlite3 graph.db "SELECT id, name, type FROM nodes WHERE name LIKE '%auth%'"
```

Or use the built-in query command:

```bash
repo-graph query <db> "<sql>"
```

### Search nodes

Fuzzy search across names and summaries:

```bash
repo-graph search <db> <keyword>
```

Other verbs: `repo-graph deps <db> <node> [--downstream]`, `repo-graph callers <db> <function>`, `repo-graph path <db> <from> <to>`, `repo-graph stats <db>`, `repo-graph files <db> [pattern]`, `repo-graph inspect <db> <name>`, and `repo-graph install-hooks [--path <git-dir>]`.

### Diff (changed nodes and blast radius)

Compare changed TypeScript paths with the graph as last scanned:

```text
repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]
```

By default, the command compares the working tree with the git ref. `--committed` compares committed changes only. The verb does not write to the database. It reports changed files, node and edge counts, totals, and dependent files.

With `--scope <dir>`, the verb keeps dependent paths that start with the literal string `<dir>`. This is a literal prefix, so `src` also matches `src2/`. The scope does not filter changed files. `--depth N` sets the dependent traversal depth; the default is 1 and values above 10 clamp to 10.

The JSON report has these top-level keys: `ref`, `committed`, `files`, `unknown`, `ignored`, `totals`, `blastRadius`, `depth`, and `warnings`. It includes `scope` only when `--scope` is set.

Each `files` entry has `path` and `gitStatus`. It can also have `renamedFrom`, `status`, `nodes`, `edges`, and `deltaReason`. Rename targets carry `renamedFrom`. The `nodes` counts are `added`, `removed`, and `changed`; the `edges` counts are `added` and `removed`. Counts are integers or `null`.

`deltaReason` is present when the counts are null. `scan-current` means the graph already reflects the changed file. `over-budget` means the parse budget skipped that stale file. `unsafe-path` means the changed path is unsafe to read. Stale files trigger `--strict`, over-budget files included. Added, removed, scan-current, and unsafe-path files do not trigger it.

Each `blastRadius` entry has `file`, `dependentCount`, and `dependents`. Each dependent has `path` and `group` (`source` or `test`). The count equals the number of listed dependents after scope filtering. The report sorts entries by dependent count, then path.

Example JSON from a scratch repository with one changed file:

```json
{
  "ref": "HEAD",
  "committed": false,
  "files": [{"path": "src/greet.ts", "gitStatus": "M", "status": "modified", "nodes": {"added": 2, "removed": 0, "changed": 1}, "edges": {"added": 2, "removed": 0}}],
  "unknown": 0,
  "ignored": 0,
  "totals": {"nodes": {"added": 2, "removed": 0, "changed": 1}, "edges": {"added": 2, "removed": 0}},
  "blastRadius": [{"file": "src/greet.ts", "dependentCount": 0, "dependents": []}],
  "depth": 1,
  "warnings": ["Diff stale file src/greet.ts; counts: nodes added 2, removed 0, changed 1; edges added 2, removed 0. The graph may miss other changes. Refresh with repo-graph update '/home/daniebo/.cache/repo-graph-scratch/diff-doc-example/graph.db' '/home/daniebo/.cache/repo-graph-scratch/diff-doc-example/project/src/greet.ts'."]
}
```

Run the synthetic benchmarks and compare their metrics with the local baseline:

```bash
repo-graph benchmark [--output <file>] [--update-baseline] [--files <n>]
```

`--output` selects a report path. `--update-baseline` replaces `benchmark/baseline.json`. `--files` sets the source file count; the default is `500`.

### Explore (agent graph query)

Single high-signal graph query for Measure agents. Returns matches, relationships, source snippets, and freshness metadata in one call:

```bash
repo-graph explore <db> "lesson route progress"
repo-graph explore <db> "useLesson" --json --include-source
```

Flags: `--json`, `--limit N`, `--depth N`, `--include-source`.

### Affected (changed-file impact)

Walk reverse dependency edges from changed files to surface downstream tests, routes, components, data-access, and other affected files:

```bash
# From arguments
repo-graph affected <db> src/auth.ts src/db/schema.ts

# From stdin (pipe-friendly)
git diff --name-only HEAD~1 HEAD | repo-graph affected <db> --stdin

# Tests only
repo-graph affected <db> src/auth.ts --tests-only --json
```

Flags: `--stdin`, `--json`, `--depth N`, `--tests-only`, `--filter <glob>`.

### Impact (symbol/file blast radius)

Show the bidirectional blast radius of a single node or file, surfacing routes, components, hooks, schemas, fields, and affected tests:

```bash
repo-graph impact <db> "schema:scienceLessons" --json
repo-graph impact <db> src/db/schema.ts --depth 3
```

Flags: `--json`, `--depth N`, `--edge-type T`, `--include-source`.

### Verify (exported-symbol change check)

Check one exported symbol before a commit. The verb resolves a function, class, interface, or type alias. It lists callers to depth 3 from the reach table, or from BFS when the table is missing. It classifies the change as `additive`, `breaking`, or `none`. It reports direct callers in files that are not in `--changed` or `--diff`. The verb never writes to the database.

```bash
repo-graph verify <db> <symbol> [--new-sig <signature> | --diff <git-ref>] \
  [--changed <file>...] [--file <path>] [--guards <path>] [--depth N] [--json]
```

`--new-sig` takes a signature such as `(a: number, b?: string) => number`. `--diff <ref>` compares the working tree with a git ref and supplies the changed files. `--file` resolves an ambiguous name. `--depth N` defaults to 3.

Verify uses the codes below. Other commands use the general table further down this section.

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

Guard rules live in `<db-dir>/verify-guards.json` by default. `--guards <path>` overrides the location.

### Contracts

The scan stores HTTP and env contracts next to the symbol graph. HTTP ids have
the form `http:<METHOD> <path>`. The segments `[id]`, `:id`, and `${id}` become
`{}`. Env ids have the form `env:<NAME>`. Route handlers and env-file writes
provide contracts. `fetch(...)` call sites and `process.env.NAME` reads consume
them. `provides` and `consumes` edges carry `{ "file": "...", "line": N }`
metadata. Neither edge type enters impact traversal.

`repo-graph audit <db> --json` adds one key, `contractOrphans`. The existing
audit keys keep their shape.

```json
{
  "contractOrphans": {
    "matched": 0,
    "unresolved": 0,
    "deadRoutes": [{"kind": "dead-route", "contractId": "http:GET /api/example", "file": "./app/api/example/route.ts", "line": 12}],
    "unservedFetches": [],
    "unreadEnvs": [],
    "unsetEnvs": [],
    "initialized": true
  }
}
```

Text audit output adds a `contract_orphans` table. A provider without a consumer
is a dead route or an unread env. A consumer without a provider is an unserved
fetch or an unset env. Dynamic fetch targets that cannot be normalized are
counted as `unresolved` and never listed as orphans. Per-file counts sit under
meta key `contract_unresolved`. HTTP matching pairs exact canonical ids first,
then matches a literal fetch segment against a parameter route segment with the
same method and segment count. A graph without the contract-layer
initialization marker reports `initialized: false` with a `diagnostic` instead
of partial orphan results; run a full scan to initialize.

Framework-called routes go in `build-graph.config.json` below the project root:

```json
{"contracts": {"allow": ["http:GET /api/health", "http:POST /webhooks/example"]}}
```

Only dead-route orphans use this allow list. Env writes come from `.env`,
`.env.example`, `.env.local`, `turbo.json` (`env`, `globalEnv`, and task-level
`env` lists), docker-compose `environment` sections, and `next.config`
(`js`, `mjs`, `ts`). Only names and lines are stored; values are not stored.
Discovery is project-root only, and an env-file edit alone does not refresh
contracts in a bounded update. Only direct `fetch(...)` call sites and
`process.env.NAME` reads are matched. A fetch whose method cannot be resolved
statically is counted as unresolved. Contract checks are dependency review
evidence, not a security check or a coverage proof.

Orphan output is not reliable for env contracts (next.config providers). Treat unset-env and unread-env results as advisory.

```json
{
  "rules": [
    {"id": "pair-auth", "kind": "co-change", "when": "src/auth.ts", "require": ["src/session.ts", "src/**/auth.ts"]},
    {"id": "no-ui-to-db", "kind": "boundary", "when": "src/ui/**", "deny": "src/db/**"}
  ]
}
```

Each rule needs a text `id` and a `kind` of `co-change` or `boundary`. `when`, `require`, and `deny` take one glob or an array of globs. `co-change` passes when no changed file matches `when`, or when a changed file matches `require`. `boundary` fails when a changed file matches `when` and `deny`, and an impact edge joins the two sets. Verify prints each rule as pass or fail. A `boundary` rule reads edges of the scanned graph. It cannot see a new edge in a pending edit.

## Exit Codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | Not found (no matching nodes) |
| 2 | Ambiguous (multiple matches) |
| 3 | Misuse (missing or wrong arguments) |
| 4 | Runtime error (unknown command, file not found, parse error, SQLite failure) |

The `verify` verb reuses codes 0, 1, and 2 for pass, fail verdict, and no verdict. See the Verify section above.

The `diff` verb uses these codes:

| Code | Meaning for `diff` |
|------|--------------------|
| 0 | `diff` report completed. With `--strict`, no stale changed file was found. |
| 1 | `diff --strict` found a stale changed file. The report is still available. |
| 2 | `diff` usage, git ref, missing database, project root, or parse-closure budget error. |
| 4 | `diff` runtime error or unreadable (corrupt) database. |

Both export verbs use these codes:

| Code | Meaning |
|------|---------|
| 0 | `export-dot` and `export-html`: success, empty result, or depth clamp. |
| 1 | `export-dot` and `export-html`: `--from` has no match. |
| 2 | `export-dot` and `export-html`: usage error, missing database, ambiguous `--from`, or refused `--output`. |
| 4 | `export-dot` and `export-html`: runtime error, such as a failed write. |

## Schema

```sql
nodes(id, type, name, file_path, line_start, line_end, summary, tags, complexity, language_notes, layer_id)
edges(id, source, target, type, direction, weight)
layers(id, name, description, node_ids)
tour_steps(order_index, title, description, node_ids)
```

Indexes on `nodes(type, name, file_path, layer_id)` and `edges(source, target, type)`.

## Input

The scanner reads TypeScript source files directly. No JSON input required. It discovers files via:

1. `tsconfig.json` `include` / `files` (if present)
2. Recursive glob of `.ts`, `.tsx` files (fallback)

## Tests

```bash
bun test
```

## Git Hook

Add to `.git/hooks/post-commit` for incremental updates:

```bash
CHANGED=$(git diff --name-only --diff-filter=ACM HEAD~1 HEAD -- '*.ts' '*.tsx')
if [ -n "$CHANGED" ]; then
  repo-graph update ./graph.db $CHANGED
fi
```

### `export-dot` (Graphviz DOT)

```text
repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]
```

Write a directed Graphviz graph to stdout, or use `--output` / `-o` to create parent folders and atomically replace a file. A successful file write reports the absolute path and node and edge counts on stderr. The command refuses the database file, including a symlink to it, and an existing directory. Repeated package, node-type, and edge-type filters select nodes and edges. `--from` accepts an id, exact or unique partial name, or file basename; `--depth` defaults to 1 and clamps values above 10. Node labels are capped at 200 code points.

### `export-html` (interactive graph)

```text
repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]
```

Write one self-contained HTML page to stdout or an atomically replaced file. The page has inline code and styles, search, a node-type legend, zoom, pan, and node details. It uses no network, CDN, or external library. Large graphs use a bounded layout. The filter and output rules match `export-dot`.
