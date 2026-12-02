# Test Strategy: Query Performance Optimization & Benchmarks

Track: `query_performance_benchmarks_20260528`. Scope: Phases 1 to 3, with the Phase 4 receipts in section 12.
Spec and plan revision: `11873c9` (spec review passed in round 2). Facts below were checked at `2d2d91b`.
Anti-patterns defended: A3, A4, A5, A6, A7, A9, A10, A11. A1, A2, and A8 target the supervisor and do not apply.

## 1. What the tests prove and what they do not

- The tests prove four things: the index exists, the index set has no other new index, the read verbs stay read-only, and the benchmark verb obeys its exit-code contract.
- The tests prove no speed gain. The spec sets no wall-clock gate, so no test and no registry text may claim a faster path query (A6).
- No test compares a real duration with a constant. Real durations appear only as recorded numbers.
- The Red tests assert behavior of the real SQLite database, the real `main()` dispatch, and one real subprocess. The only stubs are in section 7 (SUI-5).

## 2. Gate commands

Every command runs with `TMPDIR=/home/daniebo/.cache/repo-graph-scratch CI=true` (the project scratch directory; `/tmp` is a tmpfs). The orchestrator runs each command through the heavy-run wrapper that the role gate resolves.

| Phase | RED_TEST_COMMAND | Green gate | Closeout gate |
|-------|------------------|------------|---------------|
| 1 | `bun test graphing-tools/index-set.test.ts` | Not in this phase. Phase 3 Task 1 is the Green. | Section 3 aggregate check, plus the failing set and the passing-guard set of section 6. |
| 2 | `bun test benchmark/generator.test.ts benchmark/suite.test.ts benchmark/baseline.test.ts benchmark/report.test.ts benchmark/verb.test.ts graphing-tools/benchmark-cli.test.ts` | Not in this phase. Phase 3 Tasks 2 and 3 are the Green. | Section 3 aggregate check, plus the failing set and the passing-guard set of section 7. |
| 3 | Not used. The Phase 1 and Phase 2 commands become the Green commands. | After each task: its targeted command (section 8), then `GREEN_TEST_COMMAND`. | `GREEN_TEST_COMMAND`, `bun run typecheck`, `bun run typecheck:compat`, `bun run lint`, `bun run doctor`, and receipts R1, R2, R3, R5, and R6 (section 10). |

`GREEN_TEST_COMMAND` is `bun test` (the full suite, no path filter). The closeout signal is the full suite exit code. A targeted run alone never closes a task (A5).

Phase 1 and Phase 2 end with Red evidence, not a green suite. The Red log must list each failing test by its ID and each passing guard by its ID.

## 3. Intentionally-red aggregate suite

- From the Phase 1 Red commit to the Phase 3 Task 1 commit, `bun test` fails. The only failing files are the new test files:
  `graphing-tools/index-set.test.ts`, `graphing-tools/benchmark-cli.test.ts`, and the five `benchmark/*.test.ts` files.
- Aggregate check at the end of each Red phase: run `bun test`. Every failing test must belong to a new file in this list. Any other failure is a regression and blocks the phase.
- Cross-track risk: another track on `master` that uses full `bun test` as its gate fails while these files are red. The orchestrator must pass `--exclude` for the seven files to that gate, or must run that gate before the Red commit.
- No test of this track stays red after Phase 3. A test that cannot turn green moves to `measure/tech-debt.md` with a reason. The orchestrator records the move in `metadata.json` `deviation_notes`.
- "All existing tests pass without modification" has a receipt: R6.

## 4. Plan amendments (spec and plan edits owed)

The strategy role does not edit `spec.md` or `plan.md`. The orchestrator or a build session applies these edits. If an edit stays undone, the pinned decision in this file is the decision record that a CONTEST may cite.

| ID | Source | Required edit | Due before |
|----|--------|---------------|------------|
| P1 | Review F13 | Add `--files <n>` to the Q4 flag list of `spec.md`. The flag takes a whole number of 1 or more. The default stays `500` (Q3). The value `10000` is the documented large run. Add `--files <n>` to the Phase 2 Red verb tests and to the Phase 3 Green verb task of `plan.md`. | Phase 2 Red |
| P2 | Review F14 | Name the wiring files in the Phase 3 verb task: `graphing-tools/repo-graph.ts` (import, `handleBenchmark`, `case "benchmark"` in `main`, the usage-error branch in the `main` catch block, the `printHelp` branch, the Commands row), `graphing-tools/cli.ts` (usage constant, strict parser, `case "benchmark"` in `parseArgs`), and `graphing-tools/contract.ts` (`Subcommand` union, `BenchmarkCommandArgs`, `ParsedArgsHints`, `ParsedArgs` member). The pattern is the `verify` wiring. | Phase 3 Task 2 |
| P3 | Review F15 | Phase 3 Task 1 keeps one code change: the `CREATE INDEX IF NOT EXISTS idx_edges_source_target ON edges(source, target)` line. Drop the bullets "the `update` verb path calls the helper" and "the read verbs stay read-only". Both describe existing behavior. Test IDX-4 and IDX-5 (written in Phase 1) already prove the migration. Test IDX-7 proves the read-only rule. | Phase 3 Task 1 |
| P4 | Strategy | Add two modules to the Phase 3 verb task: `benchmark/baseline.ts` (compare, read, and write the baseline) and `benchmark/verb.ts` (run the suite, compare, write, return the exit code). Spec Q3 lists the baseline comparison, and the plan omits it. Each module gets a test file. | Phase 2 Red |
| P5 | Strategy | Add the documentation artifact tests (usage text, `README.md`, `graphing-tools/README.md`, the skill Commands block, the package script, the ignore rule) to the Phase 2 Red tasks. The plan has no Red test for these criteria. | Phase 2 Red |
| P6 | Strategy | Spec Q4: a run with `--update-baseline` replaces the baseline, skips the comparison, and exits `0`. Spec Q3: the size receipt uses the project of the run (its `fileCount`). The default-count run proves the 30% limit (receipt R1). Define `ratio` as `afterBytes / beforeBytes`; the limit is `ratio <= 1.30`. | Phase 2 Red |
| P7 | Strategy | Phase 3 Task 2 adds `benchmark/**/*.ts` to `include` in `tsconfig.json`. Today `tsc` checks only `graphing-tools/**/*.ts` and the modules that these files import. A type error in a `benchmark/*.test.ts` file passes `bun run typecheck` (probe result, section 11). | Phase 3 Task 2 |

Phase 1 Red needs no amendment. Plan bullet 4 of Phase 1 says "fixed fixture". Phase 1 reads it as the fixed fixture `graphing-tools/fixtures/sample-project`. The spec-level 500-file proof is receipt R1.

## 5. phase_base_sha capture point

- The orchestrator captures `phase_base_sha` with `git rev-parse HEAD` once for each phase. The value never predates the commit `measure(plan): add query_performance_benchmarks test strategy`.
- Phase 1: capture after the strategy commit, before the Mid Red role starts.
- Phase 2: capture after the Phase 1 checkpoint commit and after the commits that apply P1, P4, P5, and P6, before the Mid Red role starts.
- Phase 3: capture after the Phase 2 checkpoint commit, before the Jr Green role starts.
- Do not embed a SHA in this file. Do not reuse a value from an earlier phase.

## 6. Phase 1 — Red: the index set

Risk: `low` (tests only; the migration risk sits in Phase 3 Task 1, class `medium`). Review applicability: security n/a (static DDL, no input); UX/API n/a (no visible surface); adversarial testing applies after Phase 3 Task 1 (legacy database, repeat update, read-only verbs); browser n/a.
Test file: `graphing-tools/index-set.test.ts` (new). No existing test file changes. Titles start with the ID.
Fixtures:
- F-A: `graphing-tools/fixtures/sample-project`, scanned into a temp database with `main(["bun", "repo-graph", "scan", ...])`. Tests that run `update` copy the fixture to a temp directory first.
- F-C (legacy database): a scan of F-A, then `DROP INDEX IF EXISTS idx_edges_source_target`, then `VACUUM`. The recipe is valid before and after Green. Section 7.2 repeats it for the Phase 2 fixture.

| ID | Asserts | Red now | Falsified by |
|----|---------|---------|--------------|
| IDX-1 | `init` on a new path gives `idx_edges_source_target`. `PRAGMA index_info` lists columns `source`, `target` in this order. `PRAGMA index_list(edges)` shows `unique = 0`. | fails | Index absent, wrong columns, wrong order, unique flag. |
| IDX-2 | `scan` gives the same index with the same shape. | fails | A `scan` path that skips the helper. |
| IDX-3 | The sorted names from `sqlite_master WHERE type='index' AND sql IS NOT NULL` equal the 13 baseline names plus `idx_edges_source_target`. The test uses `toEqual` on a literal array. | fails | A missing index, or one stray index such as `idx_nodes_package_id`. |
| IDX-4 | Legacy database (fixture F-C). Precondition: the index is absent. `main(["bun", "repo-graph", "update", db, file])` exits `0` after a real change to `file`. The index is present. A second `update` leaves the list the same and `PRAGMA integrity_check` returns `ok`. | fails | An `update` path that skips `createIndexes`, or a non-idempotent migration. |
| IDX-5 | Same as IDX-4 for the full-scan fallback: `runUpdate(dbPath, project, [file], { fullScan: true })`. Precondition: the result has `fallbackToFullScan === true`. | fails | A fallback path that skips the helper. The precondition stops a test that never reached the fallback. |
| IDX-6 | `init` on an existing legacy database adds the index. The index list and the file bytes differ from before. This is the positive control of IDX-7. | fails | A detector that cannot see a migration. |
| IDX-7 | For each read verb (`query`, `search`, `deps`, `callers`, `path`, `stats`, `files`, `inspect`, `audit`, `explore`, `affected`, `impact`, `verify`) on a legacy copy: the SHA-256 of the database file, the index list, and the directory listing (no `-wal`, `-shm`, `-journal`) stay equal. Each row asserts exit code `0` with arguments that resolve in the fixture. | passes (guard) | A read verb that calls `createIndexes` or `createSchema`. Mutation receipt M1 proves it. |
| IDX-8 | Size mechanism on a scanned fixture copy. `beforeBytes`: drop the index if present, `VACUUM`, read the file size. `afterBytes`: `createIndexes`, `VACUUM`, read the file size. Both are integers. `afterBytes > beforeBytes`. `afterBytes - beforeBytes <= 0.30 * beforeBytes`. A second copy that gets the manual DDL `CREATE INDEX idx_edges_source_target ON edges(source, target)` has the same `afterBytes`. Preconditions: `edges` and `reach` each hold at least one row. | fails | A missing index (equal sizes), a wider index (size differs from the manual DDL), a missing `reach` table (precondition). |

Notes:
- IDX-7 passes at Red by design. A passing test cannot show Red. Its proof of value is mutation receipt M1 (section 8) and the control IDX-6.
- Measured at `2d2d91b`: all 13 read verbs leave the SHA-256 unchanged on a fixture database. The new index grew a scanned database by 3.5% (5,124 nodes) and 7.7% (29 nodes, page-granular).
- A read verb that resolves no symbol still opens the database. A row with arguments that exit `3` or `4` is wrong, because usage and runtime errors can leave a file unchanged without a query (A4).
- Measured on F-A at `2d2d91b`: `callers <db> super`, `path <db> auth.ts utils.ts`, and `deps <db> utils.ts` exit `0`. `callers <db> formatName` exits `1` (no caller), so Red does not use it.
- The scanned F-A database holds exactly the 13 baseline index names of IDX-3 (`sql IS NOT NULL`): `idx_edges_source`, `idx_edges_source_type`, `idx_edges_target`, `idx_edges_target_type`, `idx_edges_type`, `idx_files_modified_at`, `idx_files_path`, `idx_nodes_file_path`, `idx_nodes_layer_id`, `idx_nodes_name`, `idx_nodes_type`, `idx_reach_source_depth`, `idx_reach_target_depth`.

## 7. Phase 2 — Red: the benchmark modules

Risk: `low` (tests only; the behavior risk sits in Phase 3 Task 2, class `medium`). Review applicability: Review A applies. Security n/a (no product code). UX/API n/a (no product code). Adversarial testing n/a. Browser n/a.
All six files are new. Each test loads its module through a helper with a non-literal specifier, for example `const spec = "./generator"; await import(spec)`. A missing module then fails each test by itself, and `bun run typecheck` stays green. Red records the function names it chooses in each file header (precedent: `verify.test.ts`). Green follows the header. The observable names below are fixed by this strategy.

### 7.1 Observable pins (the spec leaves these names open)

| Item | Pin |
|------|-----|
| Modules | `benchmark/generator.ts`, `suite.ts`, `baseline.ts`, `report.ts`, `verb.ts`. Each has `<name>.test.ts` beside it. |
| Verb flags | `--output <file>`, `--update-baseline`, `--files <n>`. No positional argument. Parsed names: `output`, `updateBaseline`, `files`. |
| Exit codes | `0`, `1`, `2` map to `ExitCode.Success`, `ExitCode.NotFound`, `ExitCode.Ambiguous`. The map of `ExitCode` stays unchanged. |
| Injection | The verb core takes `{ root, now }`. `root` defaults to `process.cwd()`. It locates `<root>/benchmark/baseline.json` and `<root>/benchmark/results/`. `now` defaults to `new Date()`. Code never derives `root` from `import.meta.dir` (the compiled binary has no source tree). The suite takes `{ queries, seed }` (SUI-5). |
| Constants | Generator exports `BENCHMARK_SEED = 20260528` and `DEFAULT_FILE_COUNT = 500`. |
| Project shape | `tsconfig.json` plus `src/**/*.ts`. The file count is the number of `src/**/*.ts` files. A project of 36 files holds at least 150 function nodes. |
| Report keys | Exactly: `metrics`, `seed`, `fileCount`, `host`, `bunVersion`, `date`, `baseline`, `startupExcludedMs`, `totalDurationMs`, `indexes`, `sizeReceipt`. |
| `metrics` | Keys `scan`, `deps`, `callers`, `path`, `stats`. `scan` and `stats` hold `{ durationMs }`. `deps`, `callers`, and `path` hold `{ p50, p95, p99, samples }`. `samples` is `100`, `100`, `20`. |
| Compared names | `scan.durationMs`, `stats.durationMs`, and `p50`, `p95`, `p99` of each of `deps`, `callers`, `path`: 11 names. |
| Percentile | Nearest rank: `sorted[ceil(p/100 * n) - 1]`. |
| `indexes` | `{ missing: string[], present: string[] }`. `missing` holds required new indexes (today only `idx_edges_source_target`). `present` is sorted. |
| `sizeReceipt` | `{ beforeBytes, afterBytes, ratio }`. `ratio = afterBytes / beforeBytes`. Both byte counts follow `VACUUM`. |
| `baseline` | `{ state, path, tolerance, comparisons }`. `state` is `missing`, `within-tolerance`, `exceeded`, or `updated`. `tolerance` is `2`. Each comparison is `{ metric, value, baseline, ratio, status }`. `status` is `ok`, `exceeded`, or `no-baseline`. |
| Baseline file | `{ host, date, metrics }`. `metrics` has the shape of `report.metrics`. |
| Messages | A missing baseline prints the exact lowercase text `baseline is missing`. An exceeded metric prints its compared name and the word `exceeded`. A usage error prints a line that starts with `Usage`. |
| Report path | `<root>/benchmark/results/<YYYY-MM-DDTHH-mm-ssZ>.json` in UTC. |
| Usage line | `main(["bun", "repo-graph", "help", "benchmark"])` prints a line that starts with `Usage: repo-graph benchmark`. |
| Temp directories | The generator project lives in `mkdtemp(join(tmpdir(), "rg-bench-project-"))`. Test roots use the prefix `rg-bench-test-`. |

### 7.2 Fixtures

- F-B: `generateProject(dir, { files: 36 })`, called `TINY_FILES = 36`. Every module and verb test uses it.
- F-C (legacy database): scan F-B (or F-A in Phase 1), `DROP INDEX IF EXISTS idx_edges_source_target`, `VACUUM`. Valid before and after Green.
- F-D (complete database): scan, then `CREATE INDEX IF NOT EXISTS idx_edges_source_target ON edges(source, target)`. Valid before and after Green, because the test does not rely on `createIndexes`.
- F-E (injected baselines, written to `<root>/benchmark/baseline.json` in a temp root): `within` (all 11 names `1e12`), `one-exceeded` (`scan.durationMs` = `1e-9`, the other 10 names `1e12`), `partial` (only `scan.durationMs` = `1e12`), and `missing` (no file). The extreme values make the exit code independent of timing.
- F-F: the fixed instant `new Date("2026-05-28T23:30:30.789Z")`. Local-time formatting differs from the expected UTC text in every time zone except UTC.
- Temp directories use `mkdtempSync(join(tmpdir(), "rg-bench-test-"))` and `afterEach` removes them. No test writes to a tracked path, calls `process.chdir`, or changes `process.env` without restoring it.

### 7.3 Tests

| ID | File | Asserts | Red now | Falsified by |
|----|------|---------|---------|--------------|
| GEN-1 | `generator.test.ts` | Two runs with the same seed and count give the same sorted path list and the same content in every file. | fails | Any use of randomness or the clock. |
| GEN-2 | same | Seed `20260529` with the same count changes the content of at least one file. | fails | A generator that ignores the seed. |
| GEN-3 | same | Counts `24` and `36` give exactly `24` and `36` files under `src/`. This is the `--files <n>` proof at generator level. | fails | A fixed file count. |
| GEN-4 | same | Scan of the 36-file project: exit `0`, at least `150` function nodes, at least `20` distinct `(source, target)` edge pairs. `BENCHMARK_SEED` is `20260528`. `DEFAULT_FILE_COUNT` is `500`. | fails | A graph too small for 100 and 20 draws. |
| GEN-5 | same | Source scan of `benchmark/generator.ts` after comment stripping: no `Math.random(`, `Date.now(`, `new Date(`, `performance.now(`. | fails | Hidden nondeterminism. Comment stripping stops a false hit (A7). |
| SUI-1 | `suite.test.ts` | One run on F-B gives exactly the keys `callers`, `deps`, `path`, `scan`, `stats`. | fails | A missing or extra benchmark. |
| SUI-2 | same | Shapes of section 7.1. Every number is finite and at least `0`. `samples` is `100`, `100`, `20`. `p50 <= p95 && p95 <= p99` as a boolean. The measured `scan.durationMs` is above `0` (clock precondition). | fails | A wrong shape. No test compares time with a constant. |
| SUI-3 | same | Percentile of `[1..100]` gives `50`, `95`, `99`. One sample gives that sample for every `p`. Unsorted input gives the same result. | fails | Interpolation or an off-by-one rank. |
| SUI-4 | same | The same seed gives the same sampled node names and the same 20 pairs. Seed `20260529` gives a different draw. | fails | An unseeded draw. |
| SUI-5 | same | With injected counting stubs for the four query functions: `deps` runs `100` times, `callers` `100`, `path` `20`, `stats` at least once. Each argument is a node name of the F-B database. | fails | A benchmark that measures nothing (A4). |
| SUI-6 | same | `startupExcludedMs` is a finite number at least `0`. | fails | A missing key. The exclusion rule is a design property checked in review, not by a timing test. |
| BAS-1 | `baseline.test.ts` | A value of exactly `2.0 *` baseline gives `ok`. A value of `2.0 *` baseline `* 1.000001` gives `exceeded`. | fails | `>=` instead of `>`, or a wrong ratio. |
| BAS-2 | same | A metric with no baseline value gives `no-baseline` and does not fail the comparison. | fails | A missing metric that fails the run. |
| BAS-3 | same | The comparison lists the 11 names of section 7.1 in a stable order. | fails | A dropped percentile. |
| BAS-4 | same | Write then read of a baseline gives equal data. Writing creates a missing `benchmark/` directory. Comparing a report with its own freshly written baseline gives `ratio` `1` and `ok` for all 11 names. | fails | A lossy file format. |
| REP-1 | `report.test.ts` | `formatTimestamp(F-F)` is `2026-05-28T23-30-30Z`. Single-digit fields are zero-padded (`2026-01-02T03-04-05Z`). | fails | Local time, or a missing padding. |
| REP-2 | same | A written report parses. Its sorted key list equals the 11 keys of section 7.1. `seed` is `20260528`. `host` equals `os.hostname()`. `bunVersion` equals `Bun.version`. `date` equals `now.toISOString()`. Missing parent directories exist after the write. | fails | A missing or extra key. |
| REP-3 | same | On F-C: `indexes.missing` equals `["idx_edges_source_target"]`. On F-D: `missing` equals `[]` and `present` contains `idx_edges_source_target`. The SHA-256 of the checked file and its directory listing stay equal. | fails | A check that writes, or a vacuous empty list. |
| REP-4 | same | The size receipt of a scanned F-B database: integer byte counts, `afterBytes > beforeBytes`, `ratio === afterBytes / beforeBytes`, `ratio <= 1.30`. `beforeBytes` equals the size of an independent copy with the index dropped and `VACUUM` run. The input database bytes stay equal. Precondition: `reach` holds a row. | fails | A constant receipt, a missing `reach` table, a mutated input. |
| VRB-1 | `verb.test.ts` | `within` baseline: exit `0`, `baseline.state` is `within-tolerance`, all comparisons are `ok`. | fails | A wrong gate. |
| VRB-2 | same | `one-exceeded` baseline: exit `1`, state `exceeded`, exactly one comparison is `exceeded` and it names `scan.durationMs`. The captured console output names it. | fails | A gate that ignores a metric or fails them all. |
| VRB-3 | same | `missing` baseline: exit `0`, the captured console output holds `baseline is missing`, `state` is `missing`, `baseline.path` is under the injected `root`, and the report file exists. | fails | A missing-baseline crash. A repo-level `benchmark/baseline.json` cannot change the result (A9). |
| VRB-4 | same | `partial` baseline: exit `0`. The other 10 names are `no-baseline`. | fails | A missing metric that fails. |
| VRB-5 | same | `--output <file>` writes the report to the file. `<root>/benchmark/results/` holds no report. | fails | A report written twice or to the wrong place. |
| VRB-6 | same | The default path holds exactly one file. With `now` = F-F its name is `2026-05-28T23-30-30Z.json`. | fails | A wrong name format. |
| VRB-7 | same | `--update-baseline` writes `<root>/benchmark/baseline.json` with `host`, `date`, and `metrics` equal to `report.metrics`. With an old `one-exceeded` baseline in place it still exits `0` and the file then holds the new metrics (amendment P6). | fails | A stale or missing baseline. |
| VRB-8 | same | `--files 24` gives `report.fileCount` `24`. A run without the flag uses `DEFAULT_FILE_COUNT` (checked by the constant in GEN-4 and by receipt R1, not by a 500-file run in the test suite). | fails | An ignored flag. |
| VRB-9 | same | A run that throws after the generator wrote its project leaves no new `rg-bench-project-*` entry in `tmpdir()`. The test injects a failing query stub and compares the listing before and after. | fails | A leaked temp directory. |
| CLI-1 | `graphing-tools/benchmark-cli.test.ts` | `parseArgs` gives `{ output, updateBaseline, files }`: no flags, each flag alone, all three, `--files 10000` gives `10000` as a number. | fails | A wrong parse. |
| CLI-2 | same | The usage-error table below. Each row: `main` returns exactly `2` (it does not throw), `stderr` holds a line that starts with `Usage`, and the `<cwd>/benchmark/results` listing stays the same. | fails | An exit `3` from the generic handler, or a started run. |
| CLI-3 | same | `ExitCode` deep-equals `{ Success: 0, NotFound: 1, Ambiguous: 2, Misuse: 3, RuntimeError: 4 }`. | passes (guard) | A change to the shared map. |
| CLI-4 | same | `help benchmark` prints a line that starts with `Usage: repo-graph benchmark`. The `help` Commands block has a line that matches `^  benchmark\s+\S` between `Commands:` and `Options:`. | fails | A missing row. |
| CLI-5 | same | Artifact group. `README.md` and `graphing-tools/README.md` each hold a line that matches `^repo-graph benchmark\b` (multiline). The skill `## Commands` section holds the same line. Each of those lines names `--output`, `--update-baseline`, and `--files`. `package.json` `scripts.benchmark` equals `bun ./graphing-tools/repo-graph.ts benchmark`. `git check-ignore -q benchmark/results/x.json` exits `0`. | fails | The word "benchmark" already appears in both READMEs for the `update` JSON field, so the anchored line is the proof (A7, A11). |
| CLI-6 | same | Real CLI through `Bun.spawn` with `cwd` set to a temp root: `repo-graph.ts benchmark --files 36 --output <root>/r.json` exits `0`, prints `baseline is missing`, and writes a report with `fileCount` `36`. A second spawn with `--bogus` exits `2`. | fails | A broken process-level exit path. |
| CLI-7 | same | `git check-ignore -q benchmark/baseline.json` exits `1`: the committed baseline stays trackable. | passes (guard) | An over-broad ignore rule such as `benchmark/` (A7). Mutation receipt M3 proves it. |
| ARC-1 | same | The non-test files of `benchmark/` equal exactly `baseline.ts`, `generator.ts`, `report.ts`, `suite.ts`, `verb.ts`. Each has a sibling `<name>.test.ts`. After comment stripping none imports `repo-graph`. No file in `graphing-tools/` except `repo-graph.ts` and test files imports `../benchmark/`. | fails | An import cycle or a leaked boundary. The exact file list stops a vacuous pass on an empty directory (A4). |

Usage-error table (CLI-2). Each row is a separate argument list:

| Class | Rows |
|-------|------|
| Unknown option | `--bogus` |
| Extra positional | `extra` |
| Missing value | `--output` as last argument; `--output --update-baseline`; `--files` as last argument |
| Bad whole number | `--files abc`, `--files 0`, `--files -5`, `--files 2.5`, `--files 10abc`, `--files 1e3`, `--files ""` |
| Repeated option | `--output a --output b`; `--files 5 --files 6` |
| Equals form | `--output=x`, `--files=5` (the rule of `parseVerifyArgs`) |

### 7.4 Acceptance-criteria matrix

Each row names the test or the receipt that proves one criterion of `spec.md`. A criterion has no other proof.

| # | Criterion (short form) | Proof |
|---|------------------------|-------|
| 1 | A fresh database holds `idx_edges_source_target` and no other new index. | IDX-1, IDX-2, IDX-3 |
| 2 | An existing database gains the index after `update`. | IDX-4 (incremental path), IDX-5 (fallback path), IDX-6 (control) |
| 3 | A read verb leaves the index list and the bytes unchanged. | IDX-7, mutation receipt M1 |
| 4 | The report holds an `indexes` section that lists the missing indexes. | REP-3, REP-2 |
| 5 | The size receipt on the fixed fixture holds both byte counts. Growth is at most 30%. | IDX-8 (mechanism on F-A), REP-4 (receipt in the report, F-B), R1 (default count `500`, the spec fixture) |
| 6 | `bun run benchmark` runs the five benchmarks and writes a JSON report. | SUI-1, SUI-2, SUI-5, VRB-6, CLI-5 (script string), R1 |
| 7 | The verb exits `1` above `2.0` times the baseline. | VRB-2, BAS-1 |
| 8 | The verb exits `0` within the tolerance. | VRB-1, BAS-1 |
| 9 | The verb exits `2` for a wrong command line. | CLI-2, CLI-6, R3 |
| 10 | `--output <file>` writes the report there. `--update-baseline` writes the baseline. | VRB-5, VRB-7, BAS-4 |
| 11 | A checkout without a baseline runs, states it, and exits `0`. | VRB-3, CLI-6, R1 |
| 12 | The usage text, both READMEs, and the skill list the verb. | CLI-4 (usage text), CLI-5 (READMEs and skill) |
| 13 | Every new module has a test file. The exit-code tests use a tiny fixture and an injected baseline. | ARC-1 (module list and sibling test files), VRB-1 to VRB-4 (F-B and F-E) |

Non-functional requirements: the deterministic generator is GEN-1 and GEN-2. The in-process measure and `startupExcludedMs` are SUI-6 plus the review of the measuring window. "No wall-clock gate" is receipt R5. "Existing tests pass without modification" is receipt R6 and the full-suite gate. The tiny-fixture rule is F-B.

## 8. Phase 3 — Green

Risk: `medium`. Reason: Task 1 changes every persisted database on the next `init`, `scan`, or `update`. Tasks 2 and 3 add a public verb that writes files.
Review applicability: security applies (the `--output` write target, the baseline JSON read, the temp directory); UX/API review applies (flags, exit codes, messages, docs); adversarial testing applies (section 9); browser review does not apply (no UI).

| Task | Targeted command (before `GREEN_TEST_COMMAND`) | Notes |
|------|------------------------------------------------|-------|
| 1. Path index | `bun test graphing-tools/index-set.test.ts graphing-tools/indexes.test.ts graphing-tools/schema.test.ts graphing-tools/persistence.test.ts graphing-tools/update.test.ts graphing-tools/repo-graph.test.ts` | One code line (P3). IDX-1 to IDX-8 pass with no assertion change. |
| 2. Suite and verb | The Phase 2 RED_TEST_COMMAND with `graphing-tools/benchmark-cli.test.ts` last | Files: five `benchmark/` modules, plus the wiring of P2, plus `tsconfig.json` (P7). Parser: strict, modeled on `parseVerifyArgs`. A usage error returns `2` from `main`, as `verify` does. |
| 3. Script, ignore, docs | `bun test graphing-tools/benchmark-cli.test.ts` | `package.json`, `.gitignore`, usage text, two READMEs, skill Commands block. Run `bun run generate` before the commit (A10). |

Mutation receipts (run once, then revert; the Green log records the command and the result):
- M1 (Task 1): add `createIndexes(db)` to `handleDeps` in `graphing-tools/repo-graph.ts`. IDX-7 must fail on the `deps` row. Revert, and `git diff` must be empty.
- M2 (Task 1): add `CREATE INDEX IF NOT EXISTS idx_nodes_package_id ON nodes(package_id)` to `createIndexes`. IDX-3 must fail. Revert, and `git diff` must be empty.
- M3 (Task 3): add the line `benchmark/` to `.gitignore`. CLI-7 must fail. Revert, and `git diff` must be empty.

Green rules:
- Green does not edit an assertion of a Red test. A needed change goes back to the orchestrator.
- Green resolves every `benchmark/` path from `root`, never from `import.meta.dir`.
- Green deletes the generator temp directory in a `finally` block.

## 9. Adversarial and boundary cases (input for the adversarial role)

| Case | Expected result | Covered by |
|------|-----------------|------------|
| Index already present, `update` twice | Same list, `integrity_check` is `ok` | IDX-4 |
| Read verb on a legacy database | Bytes and index list unchanged | IDX-7 |
| Wrong command line, every form in the table | Exit `2`, no run | CLI-2 |
| Baseline file with invalid JSON | Not specified. No test. Recommended: the run fails with `ExitCode.RuntimeError`, never exit `0` or `1`. Track as tech debt if the spec stays silent. | none |
| Baseline value `0` or a negative number | Not specified. No test. | none |
| `--output` in a missing directory or an unwritable path | Not specified. Recommended: create parent directories, and report a write failure as `RuntimeError`. | none |
| Two runs in the same second without `--output` | The second file name collides. Not specified. | none |
| `--files` very large (above 10000) | Not specified. Receipt R2 covers 10000 only. | R2 |

Each row that says "Not specified" is a spec gap for the orchestrator. Green chooses a behavior for each row and records the choice in the Green log. No test pins these rows.

## 10. Receipts (commands, not tests)

Run each receipt at the closeout named in section 2, from the repo root. Record the exit code and the output in the role log. The heavy ones run through the heavy-run wrapper.

| ID | Pass condition |
|----|----------------|
| R1 | Exit `0` and the check script prints `OK`. The log records the `time` figure and `totalDurationMs`. No bound applies. The repo holds no `benchmark/baseline.json`, so the report states `baseline is missing`. R1 proves acceptance criteria 5, 6, and 11 at the spec default count. |
| R2 | Exit `0` and `fileCount` is `10000`. The log records the duration. No bound applies. |
| R3 | The command prints `2`. |
| R4 | See section 12 (compiled binary, Phase 4). |
| R5 | Both searches print nothing. Run at the closeout of Phases 1, 2, and 3. The first search skips `generator.test.ts`, because GEN-5 names the banned tokens as text. At the Phase 1 closeout, search only `graphing-tools/index-set.test.ts`. |
| R6 | The `git diff` prints nothing (no existing test file changed or deleted). Both `test` commands exit `0` after the full suite (no test wrote to the repo). |

R1:

```bash
export TMPDIR=/home/daniebo/.cache/repo-graph-scratch
S=$TMPDIR
bash -c "time bun run benchmark --output $S/bench-default.json"
P=$S/bench-default.json bun -e '
const r = await Bun.file(process.env.P!).json();
const keys = Object.keys(r.metrics).sort().join(",");
const ok = keys === "callers,deps,path,scan,stats" && r.fileCount === 500 && r.seed === 20260528
  && r.sizeReceipt.ratio <= 1.3 && r.baseline.state === "missing";
if (!ok) { console.error("FAIL", keys, r.fileCount, r.seed, r.sizeReceipt, r.baseline.state); process.exit(1); }
console.log("OK", r.sizeReceipt, r.totalDurationMs);
'
```

R2:

```bash
TMPDIR=/home/daniebo/.cache/repo-graph-scratch bun run benchmark --files 10000 --output /home/daniebo/.cache/repo-graph-scratch/bench-10000.json
```

R3:

```bash
bun run benchmark --bogus; echo "exit=$?"
```

R5:

```bash
rg -n 'performance\.now|Date\.now|setTimeout|Bun\.sleep' benchmark/*.test.ts graphing-tools/index-set.test.ts graphing-tools/benchmark-cli.test.ts --glob '!benchmark/generator.test.ts'
rg -n '(Ms|duration|p50|p95|p99|elapsed).*toBeLessThan|toBeLessThan.*(Ms|duration|p50|p95|p99|elapsed)' benchmark/*.test.ts graphing-tools/index-set.test.ts graphing-tools/benchmark-cli.test.ts
```

R6:

```bash
git diff --name-status --diff-filter=MD <phase_base_sha>..HEAD -- '*.test.ts'
test ! -e benchmark/baseline.json
test ! -d benchmark/results
```

## 11. Architecture guardrails and changed-contract risks

- Additive schema only. The new index uses `CREATE INDEX IF NOT EXISTS`. The `edges` and `nodes` columns and the schema version stay unchanged.
- The shared `ExitCode` map stays unchanged (CLI-3). The verb reuses the numeric values as `VerifyExit` does.
- `bun run lint` runs ESLint on `graphing-tools/`. The default ESLint config ignores `.ts` files, so it checks only JavaScript files such as `graphing-tools/legacy/*.mjs`. It gives no boundary check for `benchmark/`. ARC-1 is the boundary guard.
- Probe result at `2d2d91b`: a type error in `benchmark/x.test.ts` passed `tsc --noEmit`, because `tsconfig.json` includes only `graphing-tools/**/*.ts`. P7 closes the gap. Both `bun run typecheck` and `bun run typecheck:compat` run at the Phase 3 closeout.
- Compiled binary: `bun build --compile` follows the import from `graphing-tools/repo-graph.ts` into `benchmark/`. A source-relative path breaks inside the binary. Only receipt R4 proves this.
- Generated facts: `bun run generate` before each commit under `measure/`. `git diff --exit-code measure/generated/` is part of the closeout gate.
- Doctor: `bun run doctor` runs lint and the generated-docs check.
- Query cache: out of scope. No test, doc, or registry line may mention a cache as delivered.

## 12. Artifact tests, live-behavior tests, and Phase 4 receipts

| Kind | Tests | What a pass proves |
|------|-------|--------------------|
| Live behavior | IDX-1 to IDX-8, GEN-1 to GEN-4, SUI-1 to SUI-6, BAS-1 to BAS-4, REP-1 to REP-4, VRB-1 to VRB-9, CLI-1 to CLI-4, CLI-6 | The code does what the spec says, against a real database and a real process. |
| Static or artifact | GEN-5, ARC-1, CLI-5 | A file holds a line, a script, or a rule. A pass does not prove behavior. CLI-5 uses anchored lines and `git check-ignore`, not the word "benchmark". |
| Receipt | R1 to R6 | A recorded command result. A receipt does not run in `bun test`. |

Phase 4 (receipts only; refresh this file when the phase starts):
- Coverage: `bun test --coverage`. Each new module reaches the project floor of 80% lines.
- Generated facts: `bun run generate`, then `git diff --exit-code measure/generated/`.
- Doctor: `bun run doctor`.
- R4, compiled binary: `bun run build`, then `cp ./bin/repo-graph ~/.local/bin/repo-graph`, then from a scratch directory with no `benchmark/` folder run `repo-graph benchmark --files 36 --output /home/daniebo/.cache/repo-graph-scratch/smoke.json; echo $?`. Pass: exit `0`, the output holds `baseline is missing`, the JSON parses with the five metric keys, no `rg-bench-project-*` directory stays in the temp path. `repo-graph benchmark --bogus; echo $?` prints `2`. The binary install writes outside the repo, so it is a receipt and never a test.

## 13. Anti-pattern coverage per phase

| Anti-pattern | Phase 1 | Phase 2 | Phase 3 |
|--------------|---------|---------|---------|
| A3 labeled integers | Byte counts are integers from `statSync` (IDX-8). Index lists use `toEqual` on literal arrays, never a digit regex. | Counts come from named fields: `samples`, `fileCount`, `beforeBytes`. `toEqual` on literal key lists. No `toMatch(/\d+/)`. | R1 parses `sizeReceipt` by key. |
| A4 vacuous pass | IDX-4 asserts the absent index first. IDX-5 asserts the fallback ran. IDX-7 asserts exit `0` and has the control IDX-6. IDX-8 asserts `edges` and `reach` rows. | GEN-4 and REP-4 assert preconditions. SUI-5 stubs prove the benchmarks run. ARC-1 lists exact files. REP-3 asserts `present` holds the index. | Mutation receipts M1 to M3 prove the three tests that pass at Red. |
| A5 false claim | Red log lists failing and passing IDs from a real run. | Same. | A task becomes `[x]` only after `GREEN_TEST_COMMAND` exits `0`. Plan text cites the log, never a count. |
| A6 registry overstatement | No claim. | No claim. | The registry note says the index exists, stays within 30%, and the suite runs. It claims no speedup and no cache. |
| A7 over-broad filter | The index query uses `sql IS NOT NULL`, not a name pattern. | GEN-5 strips comments before it scans. CLI-5 and CLI-4 use anchored lines. The ignore test uses `git check-ignore` for both paths. | R5 targets timing tokens next to metric names, not bare words. |
| A9 archived-path reference | No test reads `measure/tracks/<id>/`. | Same. Tests read no repo-level `benchmark/baseline.json` (VRB-3 uses an injected root). | The closeout moves this track to `measure/archive/`. R6 keeps the test files stable. |
| A10 generated drift | `bun run generate` before the strategy and Red commits. | Same. | `bun run generate`, then `git diff --exit-code measure/generated/`, then `bun run doctor`. |
| A11 doc drift | n/a | CLI-5 checks that each documented line names all three flags. | Docs and the usage constant list the same flags; CLI-4 and CLI-5 fail on a mismatch. |

## 14. Falsification summary

Every test in sections 6 and 7 names its falsifying condition in the column "Falsified by". The three tests that pass at Red (IDX-7, CLI-3, and CLI-7) and the static tests (GEN-5, ARC-1, CLI-5) get their proof from mutation receipts M1 to M3, the control IDX-6, and the exact-list assertions. A test without a falsifying condition is a defect of this strategy and goes back to the Strategy role.
