# Test contract of the Rust version

The Rust version of repo-graph is the only maintained version. The TypeScript version for Bun is
deprecated.

The command tests in this directory protect the behavior of the `repo-graph` binary. They replace the Bun comparison as
the reference.

## 1. Rules

1. A test runs the built binary (`CARGO_BIN_EXE_repo-graph`). It does not call internal functions.
2. A test compares stdout, stderr, the exit code, and, for a command that writes, the database rows.
3. Each test copies a fixture into its own directory under `/tmp`, outside every git checkout. It ignores `TMPDIR`,
   because search results rank by the words of the file path.
   The directory of the copy is always named `project`, and its path is always 64 bytes long. A `tsconfig.json` in it
   gives its name as the package id, and table columns are as wide as the paths.
4. A test clears the environment. It then sets `PATH`, `HOME`, `TZ=UTC`, `LANG=C`, and `GIT_CEILING_DIRECTORIES`.
5. A git fixture sets a fixed author, date, and branch, so that commit ids do not change.
6. The tests need no Bun, no network, and no installed `repo-graph`. They add no dependency to `Cargo.toml`.
7. The tests remove their directories and databases when they pass. A failed test keeps its directory and prints the path.
8. Fixtures hold invented names only. The repository is public.

## 2. Layout

| Path | Content |
|---|---|
| `tests/common/mod.rs` | Run a command, mask output, dump a database, compare with a stored file |
| `tests/scan.rs`, `tests/update.rs`, `tests/query.rs`, `tests/analysis.rs`, `tests/export.rs`, `tests/verify.rs`, `tests/tools.rs` | Test cases by area, as in section 5 |
| `tests/fixtures/<name>/` | Input projects. A test never writes here |
| `tests/expected/<area>/<case>.txt` | One stored result |

A test run uses `cargo test -j 2` in `rust/`.

## 3. Stored output

One expected file holds the command line, the exit code, stdout, and stderr. Each part has a `== <name> ==` header. A
database case adds one `== table <name> ==` part for each table.

- **Compare:** the test fails on the first difference and prints both lines with the file path.
- **Update:** `UPDATE_EXPECTED=1 cargo test` writes the files. The author reviews the diff, and the commit that changes
  behavior also holds the new expected files.
- **CI:** a test fails when `CI` and `UPDATE_EXPECTED` are both set. A test also fails when an expected file is missing.
  A shell or wrapper that sets `CI` needs `env -u CI` for an update.
- **Orphans:** one test fails when an expected file has no case.
- **First output:** it comes from the source of version `005c00b`. `rust/` did not change between `005c00b` and the start
  of this track. `REPO_GRAPH_BIN=<path>` runs the same tests against another binary, for example the installed one.
  Two tests in `update.rs` need a pause that only the debug binary has. They skip under `REPO_GRAPH_BIN`.

### Masks

Only these values are masked. A new mask needs a line here.

| Value | Stored as |
|---|---|
| Directory of the test copy | `<ROOT>` |
| Its parent, which holds what a case puts outside the project | `<TEST>` |
| `<n>ms` in stage lines and in the `Graph refreshed` line; `elapsedMs` | `<MS>` |
| `RSS <n> MiB`, `peakRssBytes`, memory figures in limit messages | `<MEM>` |
| `"rssMiB"` in the JSON of a memory limit error | `<MEM>` |
| Columns `files.modified_at` and `files.indexed_at`; `lastIndexedAt` and each value that comes from it; `checkedAt` | `<TIME>` |
| Column `watched.modified_at`, when it has a value | `<TIME>` |
| Timing and memory metrics of `benchmark`, and `beforeBytes`, `afterBytes`, `ratio` | `<METRIC>` |
| `host` and `date` of `benchmark` | `<METRIC>` |
| The script of `src/export/client.js` inside an HTML export | `<CLIENT>`, after the test checks that it is the same text |

The version number of `version` and the schema version stay visible.

### Database dump

- Tables: every table in `sqlite_master` except the internal tables of `nodes_fts` and `sqlite_sequence`, in name order.
  `sqlite_sequence` only counts the values of `edges.id`.
- Rows: all columns except `edges.id`, sorted by all printed columns. `NULL` prints as `NULL`.
- Schema: the `sql` text of every table and index.
- Search index: an FTS5 `integrity-check` on a copy of the database, and one `MATCH` query for each scan case.

## 4. Fixtures

| Name | Content | Used for |
|---|---|---|
| `small` | Copy of `graphing-tools/fixtures/sample-project`, plus JSDoc, a class, a test file, and `.tsx` components | Queries, analysis, exports, docs audit |
| `workspace` | Root `package.json` with workspaces; two packages whose `exports` and `types` point to built files; built `.d.ts` files; re-exports by name and with `export *` (with one cycle); a default export; an imported object with methods; two functions with the same name; calls to an external package; type uses in every position of story S4 | Package ids, filters, S2 to S4 |
| `monorepo` | Copy of `graphing-tools/fixtures/monorepo`: two `tsconfig.json` files and no workspaces | Batched scan |
| `broken` | Files with syntax errors and one valid file | Recovery parser |
| `contracts` | Routes, client requests, environment reads and providers, one orphan of each kind | `audit`, contract edges |
| `badconfig` | Malformed `tsconfig.json`, malformed `package.json`, malformed `build-graph.config.json`, one case for each | Errors and exit codes |
| `empty` | Copy of `graphing-tools/fixtures/empty-include` | No input files |
| `s3` | Every form of an external import, of an unknown target, and of the names that readers look up | Story S3 |
| `s3_version2.sql` | The database of version 2 for a file of two functions; `__ROOT__` is the project directory | Old databases in S3 |

The Bun fixtures stay unchanged. `workspace` records today's wrong or missing targets on purpose, so that S2 to S4 show
their changes as a diff of expected files.

## 5. Behavior to cover

"Source" names the Bun tests in `graphing-tools/`. "Changes" names the later story that will change the expected output on
purpose. A dash means that S2 to S6 must keep the behavior.

| Area (test file) | Behavior | Source (`*.test.ts`) | Changes |
|---|---|---|---|
| scan | `init`, `scan`; node and edge types; schema, route, and framework edges; package labels | `scanner`, `scanner-index-regression`, `monorepo`, `integration`, `build-graph`, `layout` | S2 targets, S3 placeholders and schema, S4 type uses |
| scan | Batched scan of package projects and root projects | `batched-scan`, `batched-scan-independent` | — |
| scan | Config file, custom edges, route mode tags, `--include` | `config`, `include` | — |
| scan | Tables, indexes, FTS, meta keys, file rows, reach rows | `schema`, `indexes`, `index-set*`, `meta`, `persistence`, `reach` | S3 tables, columns, indexes, version |
| update | See section 6 | `update*`, `incremental-edge-loss`, `partial-edge-replacement*`, `reach-exactness`, `reach-regression`, `memory-guard` | S2 re-export callers, S3 external nodes, S4 type users |
| query | `query`, `search`, `stats`, `files`; table and JSON forms; `--limit` | `query`, `search`, `commands`, `files`, `cli` | S3 counts and results without placeholders; S5 refresh notes |
| query | `deps`, `callers`, `path`, `inspect`; `--depth`, `--downstream`, package filters; ambiguous and unknown names; the note of an old name; refused options | `commands`, `resolve`, `paths`, `cli` | S2 more callers, S3, S6 stderr note and refused options |
| analysis | `explore` (`--type=`, `documentation`), `impact` (`--direction` against the old names, file names), `affected` (`--stdin`, `--tests-only`, `--filter`); stale-file warnings; refused options | `explore`, `impact`, `affected`, `meta` | S2, S3, S4 more users; S5 refresh; S6 new options |
| analysis | `audit`, `audit --docs`, contract audit | `audit`, `contract*`, `contract-env-scanner*` | S3 readers; S2 makes wrapped calls visible, but the audit rules stay |
| export | `export-dot`, `export-html`: filters, `--from`, `--output`, refusals, escaping of hostile names | `export*` | S3 `unresolved` nodes and filter |
| verify | `verify` and `diff`: signature classes, uncovered callers, guards, `--diff`, `--committed`, `--strict`, read-only database | `verify*`, `diff*` | S4 answers for types, S3 readers, S5 keeps `verify` read-only |
| tools | `help`, `help <command>`, `version`, `install-hooks`, `benchmark` with few files | `cli`, `hooks`, `benchmark-cli`, `repo-graph` | S5 `install-hooks` decision, S6 `help` |
| every file | Usage errors and exit codes 0 to 4 | `cli`, `contract` | — |

Each command has at least one success case, one usage error, and, where it reads a database, one missing database case.
`help` has no usage error: it accepts every argument. `install-hooks` ignores unknown arguments without `=`; its usage
errors are `--path` without a path and a `--name=value` argument. A case that runs an installed hook puts the binary under test on `PATH` as
`repo-graph`.

### Not ported

- Tests of TypeScript internals (types of `contract.ts`, `createProject`, module boundaries).
- Action tests (`action-*`). The action task of S1 decides their future.
- Tests that check sentences in documents (`*-docs`). They stay in the Bun suite.
- Page behavior of the HTML export script (pointer events, colors). `<CLIENT>` keeps the script text fixed.

## 6. Update tests

Each case scans, changes files, runs `update`, and compares the report and all database rows.

| Case | Also checked |
|---|---|
| Changed, added, deleted, and renamed file; several files; no change | Rows equal a full scan of the same files |
| Chain of importers longer than the reverse-depth budget | The closure stops at depth 3, the update stays incremental, and rows equal a full scan |
| Relationship owner budget reached | Full-rescan fallback and its reason |
| Import gained and import lost; configured custom edges | Rows equal a full scan |
| Database of another schema version or another state (conflict) | Full-scan fallback |
| Memory limit reached (`REPO_GRAPH_MAX_RSS_MB=1`) | Exit code, message, and unchanged database |
| Invalid limit values in environment variables | Usage error and unchanged database |
| Failure during persistence (a trigger in the test database raises an error) | Unchanged database (rollback) |
| `--json` | stdout holds only the JSON document |
| A one-file update of a graph with many custom edges | Peak memory within 50 MB, read from `/proc` (`s3_custom_edges.rs`) |

**Equality with a full scan (NFR-2):** one helper dumps the updated database and a fresh scan of the same files, with the
same masks. S2 to S4 use this helper for each new kind of edge. A difference that exists at `005c00b` is recorded in the
test with its reason. It is not masked.

## 7. Done when

- `cargo test -j 2` passes on a machine without Bun.
- Every command of `Command` in `src/cli.rs` has a case; one test fails when a command name has none.
- Two runs in a row give the same results.
- A deliberate change of one output line in the source makes a test fail.
