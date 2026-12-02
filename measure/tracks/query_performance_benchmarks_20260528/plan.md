# Implementation Plan: Query Performance Optimization & Benchmarks

Each task follows TDD. The Red task of a phase runs before the code change of that phase. Each phase ends with the user manual verification from `measure/workflow.md`.

---

## Phase 1 — Contract and Red tests for the index set

- [~] Task: Red: write the index-set tests — Evidence: 836d62a
    - [ ] Add: a fresh database holds `idx_edges_source_target` and holds no other new index
    - [ ] Add: an existing database gains `idx_edges_source_target` after the `update` verb runs
    - [ ] Add: a read verb leaves the index list and the database bytes unchanged
    - [ ] Add: the size receipt holds the database bytes before and after the new index on the fixed fixture
- [ ] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md)

---

## Phase 2 — Red tests for the benchmark modules

- [ ] Task: Red: write the benchmark module tests
    - [ ] Add: the generator builds the same project for the same seed and the same file count
    - [ ] Add: the report writer writes the metrics, the seed, the host, the `indexes` section, and the size receipt
    - [ ] Add: the verb exits `0` when every metric stays inside the tolerance of an injected baseline file
    - [ ] Add: the verb exits `1` when a metric is more than `2.0` times the injected baseline value
    - [ ] Add: the verb exits `2` for a wrong command line
    - [ ] Add: `--output` writes the report to the given file, and `--update-baseline` writes `benchmark/baseline.json`
    - [ ] Add: a run without a baseline file states that the baseline is missing and exits `0`
- [ ] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md)

---

## Phase 3 — Green

- [ ] Task: Green: add the path index to `createIndexes` and make the `update` path migrate
    - [ ] Add: `CREATE INDEX IF NOT EXISTS idx_edges_source_target ON edges(source, target)` to `graphing-tools/indexes.ts`
    - [ ] Add: the `update` verb path calls the helper, so an existing database gains the index
    - [ ] Add: the read verbs stay read-only
    - [ ] Run `bun test`; confirm the index-set tests pass
    - [ ] Commit: `perf(schema): Add the path index for the path query`

- [ ] Task: Green: add the benchmark suite and the `repo-graph benchmark` verb
    - [ ] Add: `benchmark/generator.ts` with the seed `20260528` and a file count parameter
    - [ ] Add: `benchmark/suite.ts` with the `scan`, `deps`, `callers`, `path`, and `stats` benchmarks
    - [ ] Add: `benchmark/report.ts` with the JSON report writer, the read-only `indexes` section, and the size receipt
    - [ ] Add: the verb compares each metric with `benchmark/baseline.json` at the tolerance ratio `2.0`
    - [ ] Add: the verb exits `1` only for a metric above the tolerance, and exits `2` for a wrong command line
    - [ ] Add: `--output <file>` and `--update-baseline`
    - [ ] Run `bun test`; confirm the benchmark module tests pass
    - [ ] Commit: `perf(benchmark): Add the benchmark suite and the benchmark verb`

- [ ] Task: Add the package script, the ignore rule, and the verb documentation
    - [ ] Add: the `benchmark` script in `package.json` that runs `bun ./graphing-tools/repo-graph.ts benchmark`
    - [ ] Add: `benchmark/results/` to `.gitignore`
    - [ ] Add: the verb to the usage text in `graphing-tools/repo-graph.ts`
    - [ ] Add: the verb to `README.md` and `graphing-tools/README.md`
    - [ ] Add: the verb to the `Commands` block of `.agents/skills/build-graph/SKILL.md`

- [ ] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md)

---

## Phase 4 — Coverage, generated docs, doctor, and install

- [ ] Task: Verify the coverage of the new modules and refresh the generated docs
    - [ ] `bun test --coverage`
    - [ ] Every new module reaches the coverage floor
    - [ ] `bun run generate`
    - [ ] `git diff --exit-code measure/generated/`

- [ ] Task: Run the doctor script and fix any architectural violation
    - [ ] `bun run doctor`

- [ ] Task: Rebuild the executable, install it to `~/.local/bin/`, and smoke test the verb
    - [ ] `bun run build`
    - [ ] `cp ./bin/repo-graph ~/.local/bin/repo-graph`
    - [ ] Smoke test: run `repo-graph benchmark --output /tmp/opencode/benchmark.json` and confirm the JSON report

- [ ] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md)
