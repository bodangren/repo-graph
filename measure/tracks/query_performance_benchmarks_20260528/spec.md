# Spec: Query Performance Optimization & Benchmarks

## Overview

The `repo-graph` query verbs `deps`, `callers`, `path`, and `stats` read a SQLite graph database. The schema already holds composite edge indexes and a `reach` table. This track adds one missing index for the path query, adds a benchmark suite, and adds a `repo-graph benchmark` verb.

The track drops the query cache. No command issues the same SQL with the same parameters twice in one run.

---

## Functional Requirements

### Q1 — Missing SQLite index for the path query

Add one index. The index matches a real query and does not exist yet.

| Index | Table and columns | Query that needs it | Source |
|-------|-------------------|---------------------|--------|
| `idx_edges_source_target` | `edges(source, target)` | The path query reads `source` and `target` for every row that matches `source = ?` and for every join row that matches `e.source = p.target_id`. | `graphing-tools/commands.ts:369-388` |

The `deps` and `callers` anchors read the same two edge columns (`graphing-tools/commands.ts:146-165`, `graphing-tools/commands.ts:246-284`).

**Dropped candidates and reasons:**

| Candidate | Reason |
|-----------|--------|
| `idx_edges_source_type` on `edges(source, type)` | The index exists (`graphing-tools/schema.ts:87`). |
| `idx_edges_target_type` on `edges(target, type)` | The index exists (`graphing-tools/schema.ts:88`). |
| `idx_nodes_type_package` on `nodes(type, package_id)` | No query filters on `package_id` before the edge lookup (`graphing-tools/commands.ts:94`, `graphing-tools/commands.ts:122`). The `stats` group-by on `type` uses `idx_nodes_type` (`graphing-tools/commands.ts:447`, `graphing-tools/indexes.ts:11`). |
| `idx_nodes_file_path_type` on `nodes(file_path, type)` | The file-scoped queries in `update.ts` and `persistence.ts` filter on `file_path` alone (`graphing-tools/update.ts:140`, `graphing-tools/update.ts:615`, `graphing-tools/persistence.ts:646`, `graphing-tools/persistence.ts:681`). The single-column index `idx_nodes_file_path` serves them (`graphing-tools/indexes.ts:13`). The one query that also reads `type` (`graphing-tools/update.ts:137`) selects every node column, so a composite index saves no row read. |
| `idx_nodes_package_id` on `nodes(package_id)` | No query filters on `package_id` before the edge lookup. |

The column names are the real ones. `edges.type` and `nodes.type` exist (`graphing-tools/schema.ts:149`, `graphing-tools/schema.ts:132`). The columns `edges.edge_type` and `nodes.node_type` do not exist.

**Migration:** The index is added to `createIndexes` in `graphing-tools/indexes.ts:9`. The helper runs `CREATE INDEX IF NOT EXISTS`, so it is idempotent. The callers are `handleInit` (`graphing-tools/repo-graph.ts:195`), `persistGraphFromFiles` (`graphing-tools/persistence.ts:147`), `persistPartialGraph` (`graphing-tools/persistence.ts:235`), `scanAndPersistAtomically` (`graphing-tools/persistence.ts:822`), and `persistSnapshotFromFilesAtomically` (`graphing-tools/persistence.ts:856`). The `scan` verb reaches the helper through `persistSnapshotFromFilesAtomically`. The `update` verb reaches it through `persistSnapshotAtomically` and `persistGraphFromFiles`. The read verbs `query` (`graphing-tools/repo-graph.ts:429`) and `deps` (`graphing-tools/repo-graph.ts:533`) open the database without the helper and stay read-only.

**Missing-index check:** The benchmark report holds a read-only `indexes` section. The section lists the required new indexes that the database misses and the indexes that the database holds. The check reads `sqlite_master` and never writes to the database. No new verb and no `--check-indexes` flag carry this check.

### Q2 — Query result caching

The query cache is dropped from this track. The reason and the evidence are in Out of Scope.

### Q3 — Benchmark Suite

Create a `benchmark/` directory with a generator, five benchmarks, a report writer, and a baseline comparison.

**Generator:** The generator writes a synthetic TypeScript project. The seed is `20260528`. The seed and the file count fully determine the project. The file count is a parameter. The default file count is `500`. The default run stays under one minute on the current host, and the suite records the duration without failing on it. The flag `--files 10000` builds the larger project.

**Measurement:** The suite measures inside one process. The process startup time is excluded from every metric. The report names the excluded part as `startupExcludedMs`.

**Benchmarks:**

| Benchmark | Input | Metric |
|-----------|-------|--------|
| `scan` | The generated project | Duration in ms |
| `deps` | 100 nodes drawn from the seeded graph | P50, P95, P99 in ms |
| `callers` | 100 nodes drawn from the seeded graph | P50, P95, P99 in ms |
| `path` | 20 source and target pairs drawn from the seeded graph | P50, P95, P99 in ms |
| `stats` | The generated graph | Duration in ms |

**Report:** Each run writes `benchmark/results/<timestamp>.json`. The timestamp format is `YYYY-MM-DDTHH-mm-ssZ`. The path `benchmark/results/` is listed in `.gitignore`. The report holds the metrics, the seed, the file count, the host name, the Bun version, the date, the baseline state, the `startupExcludedMs` value, the `indexes` section, and the size receipt.

**Size receipt:** The receipt holds the database bytes before and after the new index exists. The size receipt uses the project of the run (its `fileCount`). The default-count run proves the 30% limit (receipt R1 of the test strategy). The baseline is the same project with the same schema, including the `reach` table, without the new index. The receipt holds the two byte counts and the ratio. The ratio is `afterBytes / beforeBytes`. The limit is `ratio <= 1.30`.

**Baseline and tolerance:** The committed baseline file is `benchmark/baseline.json`. The file records the host name and the date beside the metrics. The tolerance ratio is `2.0`. A run fails only when a metric is more than `2.0` times its baseline value. A metric without a baseline value is reported and does not fail the run. The suite holds no absolute wall-clock gate.

**Missing baseline:** A fresh checkout has no `benchmark/baseline.json`. The suite then runs, writes the report, states that the baseline is missing, and exits `0`.

### Q4 — The `repo-graph benchmark` Verb

The verb runs the suite and compares each metric with the baseline.

| Exit code | Meaning |
|-----------|---------|
| `0` | The suite ran. Every metric stayed within the tolerance, or the baseline file is missing. |
| `1` | A metric was more than `2.0` times its baseline value. |
| `2` | The command line was wrong. |

The verb reuses the exit codes of `ExitCode` (`graphing-tools/contract.ts:204`) the way the `verify` verb does (`graphing-tools/verify.ts:22`). The shared exit-code map does not change.

**Flags:**

- `--output <file>` writes the report to that file instead of `benchmark/results/<timestamp>.json`.
- `--update-baseline` writes the current metrics to `benchmark/baseline.json`. A run with `--update-baseline` replaces the baseline, skips the comparison, and exits `0`.
- `--files <n>` sets the file count of the generated project. The value is a whole number of 1 or more. The default is `500`. The value `10000` is the documented large run.

**Documentation:** The verb is listed in the same places as the other verbs. These are the usage text (`graphing-tools/repo-graph.ts:158`), `README.md`, `graphing-tools/README.md`, and the `Commands` block of `.agents/skills/build-graph/SKILL.md`.

**Package script:** `package.json` gains a script named `benchmark` that runs the verb. The script runs `bun ./graphing-tools/repo-graph.ts benchmark`. The script replaces the old `bun benchmark` entry point.

---

## Non-Functional Requirements

- The new index adds at most 30% to the database size. The comparison uses the same-schema baseline from the size receipt. The receipt covers the new index only.
- The `reach` table grew the database from 340,537,344 bytes to 1,039,654,912 bytes (`measure/archive/gortex_ideas_20261129/baseline.md:101`). The 30 percent limit therefore covers the new index alone, measured against a database that holds the same schema.
- The generator is deterministic. The same seed and the same file count produce the same project.
- The suite measures inside the process. The report names the excluded startup time.
- Every new module has a test file. The tests use a tiny fixture of a few dozen files.
- The exit-code tests use the tiny fixture and an injected baseline file. They use no real timing threshold.
- All existing tests pass without modification.

---

## Acceptance Criteria

- [ ] A fresh database holds `idx_edges_source_target` and holds no other new index.
- [ ] An existing database gains `idx_edges_source_target` after the `update` verb runs.
- [ ] A read verb leaves the index list and the database bytes unchanged.
- [ ] The benchmark report holds an `indexes` section that lists the missing indexes of the inspected database.
- [ ] The size receipt on the fixed fixture holds the database bytes before and after the new index. The growth is at most 30% of the same-schema baseline.
- [ ] `bun run benchmark` runs the five benchmarks and writes a JSON report.
- [ ] `repo-graph benchmark` exits `1` when a metric is more than `2.0` times its baseline value.
- [ ] `repo-graph benchmark` exits `0` when every metric stays within the tolerance.
- [ ] `repo-graph benchmark` exits `2` for a wrong command line.
- [ ] `--output <file>` writes the report to that file. `--update-baseline` writes `benchmark/baseline.json`.
- [ ] A checkout without `benchmark/baseline.json` runs, states that the baseline is missing, and exits `0`.
- [ ] The usage text, `README.md`, `graphing-tools/README.md`, and the `build-graph` skill list the `benchmark` verb.
- [ ] Every new module has a test file. The exit-code tests use a tiny fixture and an injected baseline file.

---

## Out of Scope

- **Query result caching (Q2, dropped).** No command issues the same SQL with the same parameters twice in one run. The `deps`, `callers`, `path`, and `stats` verbs prepare each query once (`graphing-tools/commands.ts:142`, `graphing-tools/commands.ts:165`, `graphing-tools/commands.ts:369`, `graphing-tools/commands.ts:443`). The `impact` and `affected` verbs bind other parameters on each turn (`graphing-tools/impact.ts:399`, `graphing-tools/impact.ts:548`). The `audit` verb walks source files (`graphing-tools/audit.ts:242`). A per-process cache cannot reach a hit in real use. The spec review of 2026-12-02 recorded the same evidence as finding F5.
- A persistent query cache across runs.
- Parallel scan across worker threads.
- Database-level query planner hints and virtual tables.
- Real-world monorepo benchmarking. The synthetic project serves this track.
- A `doctor` verb and a `--check-indexes` flag. The missing-index check lives in the benchmark report.
- An index on `nodes.package_id`. No query filters on `package_id` before the edge lookup.
