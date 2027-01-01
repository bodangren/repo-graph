# Incremental updates and large scans

The Rust version of repo-graph is the only maintained version. The TypeScript version for Bun is
deprecated.

## Refresh by a query

A query command runs the bounded update on the files that differ from the graph, when they are 50 or less. See
[Current answers](../README.md#current-answers). Use `update` when you want the report, or when `--no-refresh` is set.

- A refresh writes the graph rows and the records of the files in one transaction. An interrupted refresh leaves the old
  rows, and the next query finds the same files.
- A refresh locks the directory of the database. When another process holds the lock, the query answers from the stored
  graph. `scan` and `update` wait for the lock.
- A refresh prints none of the progress lines or the report of `update`. It can print `Warning:` lines.

## Bounded incremental updates

An explicit changed-file update discovers a bounded closure from the existing
graph. The closure includes changed files, reverse importers, relationship
owners, and the read-only dependency context needed to repair cross-boundary
relationships. The default safety budget is 512 files, reverse-dependency depth
3, and 256 cross-boundary relationship owners.

Rust keeps one edge for each matching rule, even when a scanner edge has the same type and endpoints.
If an importer that `update` rewrites also changed, `update` follows its changes and records its new hash.
Files that only supply context keep their stored hashes.

If the graph has no file at a named source path and the update does not read it, `update` warns on stderr.
Use the path that the graph stores, including any directory or file links.
Hooks can produce one warning per distinct excluded or unknown source path in a bounded update.
Deleting a file that the graph tracked does not cause this warning.

```bash
repo-graph update ./graph.db src/auth.ts src/utils.ts --json \
  >update.json 2>update.stderr
```

The normal result has `mode: "incremental"` and
`fallbackToFullScan: false`. Its receipt includes:

- `changedFiles`: normalized explicit paths;
- `scannedFiles` and `filesScanned`: source files presented to the bounded
  scanner, including read-only context;
- `affectedFiles` and `affectedFileCount`: changed files plus the files whose
  rows the change can alter, which are reconciled;
- `mutations`: `nodesDeleted`, `nodesInserted`, `edgesDeleted`,
  `edgesInserted`, `filesUpdated`, `filesDeleted`, `ftsRowsUpdated`,
  `documentationRowsUpdated`, `placeholdersReconciled`, and
  `packageOwnershipUpdated`. The node and search counts cover every node of the
  rewritten files. A node that does not change keeps its stored row and search
  entry, and the counts include it;
- `benchmark`: `repositoryFileCount`, `graphFileCount`,
  `changedFileCount`, `affectedFileCount`, `scannedFileCount`, `elapsedMs`,
  `peakRssBytes`, persisted `rowCounts` (`nodes`, `edges`, `files`,
  `ftsRows`), `fallback`, `batches`, `maxActiveProjects`, and
  `memoryLimitMiB`;
- `atomicity`: transaction, rollback, unchanged-row, and mutation-count
  receipts.

An update rewrites a changed file, and the other files only when the exports of the changed file change.
Then it rewrites the files that take a changed name, and follows each name through re-export files. A namespace import, `export *`, or `await import()` takes every name.
A change of the `export *` list of a file changes all its names.
These files count against the relationship-owner budget.

The graph stores two kinds of rows in `meta` for this:

- `interface:<path>` holds one digest for each name that a file answers with.
- `uses:<path>` holds the names that a file takes from each module, and its non-relative specifiers.

A file with no stored row counts as using every name.
A changed file with no usable `interface:` row takes every file with an edge into it, to a depth of three.
For a new file, an update resolves the stored non-relative specifiers again.
This finds the files that name the new file through a path alias or a package name.

Large change sets that exceed the relationship-owner budget are scanned in
bounded batches. This can take longer than a small update. Run large scans
inside a memory-capped wrapper.

`REPO_GRAPH_UPDATE_MAX_FILES` sets the update closure limit (default `10000`).
An update above the limit exits with code `4`, leaves the database unchanged;
run repo-graph scan.
`REPO_GRAPH_UPDATE_MAX_FILES` takes a positive whole number. `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS` takes a whole number
of 0 or more. Any other value that is not blank is a usage error with exit code `3`.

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

- `empty-input`: no named files. The update follows `--include` changes and
  `--config` changes. It applies no other unnamed change.
- `missing-required-metadata`: the database metadata is missing. An explicit
  update applies only the named files in place and keeps the database. It does
  not run a project scan. The stored `--config` and `--include` options live
  in the metadata, so the update does not apply them.
- `incompatible-schema`: the database schema version differs. An explicit
  update runs a project scan of the stored `project_root` and replaces the
  database.
- `affected-closure-too-large`: the affected closure exceeded the relationship
  owner budget or the file budget.
- `unsafe-resolution`: a named path is outside the project root, a named path
  is not a source file, or a deleted file keeps edges from files outside the
  scanned closure.
- `config-file-changed`: the content of the configuration file differs from
  the last scan. The update runs a project scan of the stored `project_root`
  and replaces the database.

A project scan uses the stored `project_root` of the database. When the
database has no stored `project_root`, the update keeps its earlier behavior.
A stored schema version mismatch and an outside or unsupported named path
update in place. A `PRAGMA user_version` mismatch or a configuration change
scans the current directory.

In the `affected-closure-too-large` fallback and the stale-edge
`unsafe-resolution` fallback, `mode: "full-rescan"` marks the fallback. The
update scans its in-place file set, not the whole project.

For an outside named path or an unsupported source path, the update runs a
project scan of the stored `project_root`, not a scan of that path. The scan
includes other edits and new files that the project configuration selects.
The `Update fallback — ...` stderr line names the path. A named configuration
file updates the project files in place instead.

The `affected-closure-too-large` fallback scans the complete affected closure
in bounded batches, in place. It stops with exit code 4 when the closure still
exceeds `REPO_GRAPH_UPDATE_MAX_FILES`. The update scans only the closure.
Unnamed changes outside the closure are not applied.

For a deleted file that keeps edges from files outside the closure, the update
scans all indexed files in place. It scans and reconciles those indexed files.
It does not scan an unnamed new file; that change is not applied.

Query refreshes keep the database open and apply changes in a transaction
instead of replacing the database.

`update` repeats the `--config` and `--include` of the scan. It follows new and deleted `--include` matches without their
names. When the content of the config file differs from the content of the last scan, `update` runs a full scan. When the
`--config` file is gone, `update` writes a warning, and the graph has no custom edges until the file returns.

A scan of a root `tsconfig.json` also reads the files that its imports reach. When an `update` takes away the last
import of such a file, it takes the rows of the file away too.

Fallback receipts report the files that the fallback scanned and reconciled in
`scannedFiles` and `affectedFiles`. A project scan reports the project file
set. The closure and indexed fallbacks report their in-place file set. Do not
interpret fallback counts as bounded-update evidence.

## Large monorepo scans

When the root `tsconfig.json` selects files, `repo-graph scan` uses that configuration and the local files it imports.
When there is no root `tsconfig.json` and the repository has several configurations, it assigns each source file to its
deepest configuration. In both cases it processes deterministic batches of at most 32 files. Only one syntax-only Project
is retained at a time; call/import resolution remains global and the final database is promoted atomically.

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

The Rust version prints the same diagnostics, but reads the files of all configurations in parallel.

## Old command names

Old names still work, and each one writes a note that names its replacement.

| Old name | Use |
|---|---|
| `search <db> <query>` | `explore <db> <query> --depth 0` |
| `callers <db> <node>` | `impact <db> <node> --direction callers` |
| `deps <db> <node>` | `impact <db> <node> --direction in` |
| `deps <db> <node> --downstream` | `impact <db> <node> --direction out` |
| `inspect <db> <node>` | `impact <db> <node> --direction both` |
