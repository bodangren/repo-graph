---
name: build-graph
description: |
  Build and query a SQLite knowledge graph of a TypeScript codebase. Use this
  skill for structural code questions, callers, dependencies, paths, impact,
  architecture, and documentation-contract audits.
---

# build-graph

`repo-graph` is the canonical executable. It scans TypeScript through the
shared ts-morph AST pipeline and persists one deterministic SQLite graph.

## First-contact workflow

From the repository root:

```bash
test -f graph.db && test "$(find graph.db -mmin -1440 -print)" || repo-graph scan . ./graph.db
repo-graph stats ./graph.db
```

After a small structural edit, update the graph with the changed files:

```bash
repo-graph update ./graph.db src/file1.ts src/file2.ts
```

Use `repo-graph` before grep for structural questions:

```bash
repo-graph search ./graph.db foo
repo-graph callers ./graph.db foo
repo-graph deps ./graph.db module.ts --downstream
repo-graph path ./graph.db A.ts B.ts
repo-graph inspect ./graph.db SymbolName
```

For monorepos, the scanner discovers package `tsconfig.json` boundaries and
stores the owning package in `nodes.package_id`. Use `--from-package=P` and
`--to-package=P` on `deps` and `callers` when narrowing cross-package queries.

## Commands

```bash
repo-graph init <db>
repo-graph scan <project-dir> <db> [--config <path>] [--include <glob>]
repo-graph update <db> [<file> ...] [--json]
repo-graph query [--json] <db> <sql>
repo-graph search <db> <keyword> [--json] [--limit N] [--type=T]
repo-graph deps <db> <node> [--downstream] [--json] [--depth N]
repo-graph callers <db> <function> [--json] [--depth N]
repo-graph path <db> <from> <to> [--json]
repo-graph stats <db> [--json]
repo-graph files <db> [pattern] [--json] [--limit N]
repo-graph inspect <db> <node> [--json]
repo-graph explore <db> <query> [--json] [--limit N] [--depth N] [--include-source]
repo-graph affected <db> [file ...] [--stdin] [--json] [--depth N] [--tests-only]
repo-graph impact <db> <node-or-file> [--json] [--depth N] [--edge-type T]
repo-graph audit <db> [--json] [--docs] [--include-internal]
repo-graph verify <db> <symbol> [--new-sig <signature> | --diff <git-ref>] [--changed <file>...] [--file <path>] [--guards <path>] [--depth N] [--json]
```

`--json` is the machine-readable form. Exit codes are 0 success, 1 not
found/issues, 2 ambiguous, 3 misuse, and 4 runtime failure. `verify` reuses
codes 0, 1, and 2 for pass, fail, and usage error.

`impact` uses a direction-preserving, cycle-safe BFS over persisted edges. A
file root remains a file root and expands to every explicitly contained
symbol; it never chooses one arbitrary child. Each relationship includes its
actual endpoints, traversal direction, depth, and persisted node path.
`affected` traverses only the declared impact edge types and returns only
graph-connected files classified by path-anchored test/route/component/data
access rules.

## Verify

Run `verify` before a commit that changes an exported symbol. The verb reads
the graph and never writes to it. It resolves one function, class, interface,
or type alias. It lists callers to depth 3 from the reach table, or from BFS
when the table is missing. It classifies the change as `additive`, `breaking`,
or `none`. It reports callers in files that are not in `--changed` or `--diff`.
It then evaluates the guard rules and prints each rule as pass or fail.

```bash
repo-graph verify ./graph.db normalizeRole --new-sig "(role: unknown, fallback?: string) => string" --changed src/auth.ts --json
repo-graph verify ./graph.db normalizeRole --diff HEAD~1 --json
```

`--new-sig` takes a signature such as `(a: number, b?: string) => number`.
`--diff <ref>` compares the working tree with a git ref and supplies the changed
files. It replaces `--new-sig` and `--changed`. `--file` resolves an ambiguous
name. `--depth N` defaults to 3. Exit code 0 means pass: additive, or breaking
with every caller changed, and all guards pass. Exit code 1 means fail:
breaking with uncovered callers, or a failed guard. Exit code 2 means usage
error: missing or ambiguous symbol, stale graph, bad guard file, or failed git
diff.

With `--json`, stdout is one JSON object with these stable keys:

```json
{
  "symbol": "normalizeRole",
  "file": "./src/auth.ts",
  "change": "breaking",
  "callers": [{"file": "./src/a.ts", "symbol": "caller", "depth": 1}],
  "uncovered": [{"file": "./src/b.ts", "symbol": "other", "depth": 2}],
  "guards": [{"id": "auth-pair", "kind": "co-change", "pass": true}],
  "verdict": "fail",
  "freshness": {"stale": [], "missing": [], "checkedAt": 1795953425717}
}
```

A usage error emits `{"error": "..."}`. An ambiguous name adds a `candidates`
array.

Guard rules live in `<db-dir>/verify-guards.json` by default. `--guards <path>`
overrides the location.

```json
{
  "rules": [
    {"id": "pair-auth", "kind": "co-change", "when": "src/auth.ts", "require": ["src/session.ts", "src/**/auth.ts"]},
    {"id": "no-ui-to-db", "kind": "boundary", "when": "src/ui/**", "deny": "src/db/**"}
  ]
}
```

Each rule needs a text `id` and a `kind` of `co-change` or `boundary`. `when`,
`require`, and `deny` take one glob or an array of globs. `co-change` passes
when no changed file matches `when`, or when a changed file matches `require`.
`boundary` fails when a changed file matches `when` and `deny`, and an impact
edge joins the two sets. Paths match relative to the project root when they
sit inside it.

## Schema

```sql
nodes(
  id, type, name, file_path, line_start, line_end, summary,
  documentation, tags, complexity, language_notes, layer_id, package_id
)
edges(id, source, target, type, direction, weight, metadata)
files(path, content_hash, size, modified_at, indexed_at, node_count, errors)
layers(id, name, description, node_ids)
tour_steps(order_index, title, description, node_ids)
meta(key, value)
```

Node types include `file`, `function`, `class`, `interface`, `type_alias`,
`variable`, `schema`, `field`, `route`, and `param`. Edge types include
`contains`, `imports`, `extends`, `implements`, `calls`, `has_field`,
`references`, `renders`, `uses_hook`, `queries`, `mutates`, `param_flow`, and
`tested_by`.

`documentation` is versioned JSON with normalized description, parameter
descriptions, return description, supported tags, and declaration form. The
same payload is available from `inspect`, search JSON, and persisted scans.

## Freshness and audit

Freshness compares the recorded file size, mtime, and SHA-256 content hash to
live files. Touching, editing, moving, or deleting a file is reported as
stale/missing until a successful scan or update. Full and update mutations
refresh `files` and the FTS index atomically with graph rows.

Use the documentation audit for exported/public API contracts:

```bash
repo-graph audit ./graph.db --docs --json
repo-graph audit ./graph.db --docs --include-internal
```

Categories include missing JSDoc/description, missing or mismatched params,
missing returns, duplicate/extra tags, and unsupported declaration forms.
Constructors, `void`, and `Promise<void>` do not require `@returns`.

Standalone audit also reconstructs supported scanner-derived field and route
identities from live source using the shared extractor. It does not require a
full graph rescan. In JSON output:

- `derivedNodes.current` contains persisted field/route identities still
  present in source;
- removed or renamed identities appear in `derivedNodes.stale` and
  `staleSymbols`;
- `unauditedSymbols` and `derivedNodes.unsupported` are only for source forms
  the shared extractor cannot identify, and include a reason.

Supported field/route forms must not be disclosed as unaudited. Unsupported
forms remain explicit audit findings so an audit cannot silently claim complete
coverage. The shared forms include the scanner's `defineTable`, `z.object`,
supported object-schema, and recognized route declaration extraction rules.

Import edges persist `ImportResolutionMetadata` in `edges.metadata`:

| `resolution` | `actionability` | Use |
|---|---|---|
| `resolved-internal` | `non-actionable` | Indexed internal target. |
| `intentionally-excluded` | `non-actionable` | `generated`, `declaration-only`, `non-typescript`, or `excluded-by-config`. |
| `external` | `non-actionable` | `external-package` or another external module. |
| `unresolved` | `actionable` | Missing internal target; `reason: missing-internal-target`. |
| `unresolved` | `non-actionable` | Unresolved package alias/module; `reason: unresolved-module`. |

The complete reason vocabulary is `generated`, `declaration-only`,
`non-typescript`, `excluded-by-config`, `external-package`,
`missing-internal-target`, and `unresolved-module`. Use the persisted metadata
when deciding whether an orphan import is actionable; do not infer it from
paths. Generated declarations and CSS imports are non-actionable, while a
missing internal TypeScript target remains an actionable audit failure.

Expected external and unresolved call targets are represented explicitly and
excluded from broken-internal-edge findings. Duplicate checks are scoped by
declaration identity, so parameters with the same name in different
functions are not false positives.

## Bounded incremental updates

For an explicit changed-file list, use the bounded update path and inspect its
receipt:

```bash
repo-graph update ./graph.db src/file1.ts src/file2.ts --json \
  >update.json 2>update.stderr
```

The default `ReconciliationClosureBudget` is `maxFiles: 512`, `maxDepth: 3`,
and `maxRelationshipOwners: 256`. Closure discovery records changed files,
reverse importers, relationship owners, and package owners with causes. The
normal result is `mode: "incremental"` with `fallbackToFullScan: false`.

Treat these fields as the operational work receipt:

- `changedFiles`, `scannedFiles`, and `affectedFiles` are the normalized path
  lists; `scannedFiles` includes read-only dependency context, while
  `affectedFiles` is the reconciled closure;
- `filesScanned` and `affectedFileCount` are the corresponding counts;
- `mutations` contains `nodesDeleted`, `nodesInserted`, `edgesDeleted`,
  `edgesInserted`, `filesUpdated`, `filesDeleted`, `ftsRowsUpdated`,
  `documentationRowsUpdated`, `placeholdersReconciled`, and
  `packageOwnershipUpdated`;
- `benchmark` contains `repositoryFileCount`, `graphFileCount`,
  `changedFileCount`, `affectedFileCount`, `scannedFileCount`, `elapsedMs`,
  `peakRssBytes`, `rowCounts` for nodes/edges/files/FTS rows, and `fallback`;
- `atomicity` asserts transactional publication, rollback on failure,
  preservation of unchanged rows, and repeats the mutation counts.

Benchmark proportionality is established from the repository/graph and
changed/affected/scanned file denominators. `scannedFileCount` can exceed
`affectedFileCount` because read-only context is included. `elapsedMs` and
`peakRssBytes` are receipts, not fixed machine-dependent SLAs.

Only these stable reasons permit an explicit update to fall back to a full
scan: `empty-input`, `missing-required-metadata`, `incompatible-schema`,
`affected-closure-too-large`, and `unsafe-resolution`. A fallback result has
`mode: "full-rescan"`, `fallbackToFullScan: true`, `fallbackReason`, and
`fallback.reason`/`fallback.message`. Its full-project file counts are not
evidence that the normal incremental path was bounded.

Update lifecycle diagnostics are a side channel. The CLI writes closure,
bounded-scan, persistence, fallback, and completion events to stderr; with
`--json`, stdout remains only the JSON result. Parse or redirect the two
streams independently and never accept mixed diagnostic text as JSON.

## Maintenance contract

After changing signatures, imports, schemas, or JSX, refresh the graph:

```bash
repo-graph update ./graph.db path/to/changed.ts
```

## Continuous improvement

When using `repo-graph` reveals a utility or `build-graph` skill problem, or
an improvement worth requesting, capture the observed behavior, expected
behavior, and a minimal reproduction for the required terminal checkpoint.
That checkpoint performs duplicate searches and records whether a report was
submitted, failed, or not warranted. The skill is named `build-graph`; all
executable examples invoke the canonical `repo-graph` binary. Never modify
`measure/automation-supervisor.py`.

## End-of-Workflow Defect/Friction Checkpoint

This is a required end-of-workflow checkpoint. Every workflow using this skill
must finish this checkpoint before it is declared complete, even when no issue
is reported. Record exactly one outcome: `submitted`, `submission-failed`, or
`no-report-warranted`.

1. **Guard the scope.** Report only a concrete defect or friction observed in
   the `repo-graph` utility or the `build-graph` skill during this workflow.
   Reports are limited to observed repo-graph utility or build-graph skill
   defects. Do not report unrelated defects from a consumer repository, and do
   not invent a report merely to satisfy this checkpoint.

2. **Search for duplicates first.** Before any issue creation, search both the
   open and closed issues in `bodangren/repo-graph`:

   ```bash
   gh issue list --repo bodangren/repo-graph --state open --search "<keywords>"
   gh issue list --repo bodangren/repo-graph --state closed --search "<keywords>"
   ```

   Record the searches and their relevant results. Do not create a duplicate;
   a consumer-repository symptom is not a repo-graph report unless this
   workflow observed a corresponding in-scope utility or skill defect.

3. **Record exactly one outcome.**
   - `submitted`: for an observed, in-scope, non-duplicate defect, create the
     issue with the canonical `repo-graph` utility context and record the
     created issue URL (for example, `https://github.com/bodangren/repo-graph/issues/123`):

     ```bash
     gh issue create --repo bodangren/repo-graph --title "<title>" --body "<observed behavior, expected behavior, and minimal reproduction>"
     ```
   - `submission-failed`: if issue creation was attempted but failed, record
     the actual underlying error returned by the submission command.
   - `no-report-warranted`: when no observed in-scope defect remains after the
     duplicate search, record this outcome and the concrete reason. Do not
     invent a report.

4. **Keep synchronization release-gated.** The Phase 1 baseline documents the
   pre-release tracked/installed checksum mismatch:

   | Copy | Path | SHA-256 |
   |---|---|---|
   | Tracked | `.agents/skills/build-graph/SKILL.md` | `dacbc72d35ca918d5765b888f2960c24e4c8141c366185eed77209c8bc880ca3` |
   | Installed | `/home/daniebo/.agents/skills/build-graph/SKILL.md` | `2c51a75013733725697a510a01d29c1abd091b4348866ead5dd1dbff984d1a6b` |

   During explicit release verification, compare both copies with
   `sha256sum` and record both paths, both values, and equality. Do not write
   outside the worktree or synchronize the installed copy during an ordinary
   workflow; installed-skill synchronization is release-gated and may happen
   only in the approved release-verification step. All executable examples in
   this checkpoint continue to use the canonical `repo-graph` name.
