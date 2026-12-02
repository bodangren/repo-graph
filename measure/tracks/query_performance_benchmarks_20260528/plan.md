# Implementation Plan: Query Performance Optimization & Benchmarks

Each task follows TDD. The Red task of a phase runs before the code change of that phase. Each phase ends with the user manual verification from `measure/workflow.md`.

---

## Phase 1 — Contract and Red tests for the index set [checkpoint: be315c4]

- [x] Task: Red: write the index-set tests — Evidence: 836d62a — Gate: mid-red role gate passed
    - [x] Add: a fresh database holds `idx_edges_source_target` and holds no other new index
    - [x] Add: an existing database gains `idx_edges_source_target` after the `update` verb runs
    - [x] Add: a read verb leaves the index list and the database bytes unchanged
    - [x] Add: the size receipt holds the database bytes before and after the new index on the fixed fixture
- [x] Task: Green: stabilize the path index tie behavior — Original index evidence: 40df749 — Fix evidence r2: 856e0b7d0880e657e23b9e7d2108ae64abc64f33
    - [x] Equal-length paths are ordered by hops, then by path ID-chain text; the lowest wins. Set in 856e0b7 with tests `index-set-r2.test.ts` and `index-set-adversarial.test.ts`. The printed route for a planner-chosen tie in an old database can differ. Evidence: 856e0b7
    - [x] Add: `CREATE INDEX IF NOT EXISTS idx_edges_source_target ON edges(source, target)` to `graphing-tools/indexes.ts`
    - [x] Run the Phase 1 test file; confirm all of it passes
    - [x] Run `bun test`
    - [x] Commit: `perf(schema): Add the path index for the path query`
- [x] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md) — Evidence: measure/tracks/query_performance_benchmarks_20260528/verify-notes.md, f87dd2c

---

## Phase 2 — Red tests for the benchmark modules [checkpoint: 6f1904a]

- [x] Task: Red: write the benchmark module tests — Evidence: fab3066c700e46dd4582d775ae180ea4178e8c10
    - [x] Add: the generator builds the same project for the same seed and the same file count — Evidence: fab3066; tests GEN-1 to GEN-5 fail with a missing module `benchmark/generator`
    - [x] Add: the report writer writes the metrics, the seed, the host, the `indexes` section, and the size receipt — Evidence: fab3066; tests REP-1 to REP-4 fail with a missing module `benchmark/report`
    - [x] Add: the verb exits `0` when every metric stays inside the tolerance of an injected baseline file — Evidence: fab3066; tests VRB-1, VRB-4, BAS-1 fail with a missing module `benchmark/verb` or `benchmark/baseline`
    - [x] Add: the verb exits `1` when a metric is more than `2.0` times the injected baseline value — Evidence: fab3066; tests VRB-2, BAS-1 fail with a missing module
    - [x] Add: the verb exits `2` for a wrong command line — Evidence: fab3066; tests CLI-2 (16 rows) and CLI-6 fail with `Unknown subcommand: benchmark`
    - [x] Add: `--output` writes the report to the given file, and `--update-baseline` writes `benchmark/baseline.json` — Evidence: fab3066; tests VRB-5, VRB-7, BAS-4 fail with a missing module
    - [x] Add: `--files <n>` sets the file count of the run — Evidence: fab3066; tests GEN-3, VRB-8, CLI-1 fail with a missing module or `Unknown subcommand: benchmark`
    - [x] Add: a run without a baseline file states that the baseline is missing and exits `0` — Evidence: fab3066; tests VRB-3 and CLI-6 fail with a missing module or a nonzero exit
    - [x] Add: the usage text, `README.md`, `graphing-tools/README.md`, the skill `Commands` block, the package script, and the ignore rule name the verb and its flags — Evidence: fab3066; tests CLI-4, CLI-5, ARC-1 fail; guards CLI-3 and CLI-7 pass; log measure/runs/query_performance_benchmarks_20260528/mid-red-7b19f0a.log
- [x] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md) — Evidence: verify-notes.md, 6590a1a

---

## Phase 3 — Green [checkpoint: 6f1904a]

- [x] Task: Green: add the benchmark suite and the `repo-graph benchmark` verb — Evidence: 3b71046
    - [x] Add: `benchmark/generator.ts` with the seed `20260528` and a file count parameter — Evidence: 3b71046
    - [x] Add: `benchmark/suite.ts` with the `scan`, `deps`, `callers`, `path`, and `stats` benchmarks — Evidence: 3b71046
    - [x] Add: `benchmark/report.ts` with the JSON report writer, the read-only `indexes` section, and the size receipt — Evidence: 3b71046
    - [x] Add: `benchmark/baseline.ts` to compare, read, and write the baseline — Evidence: 3b71046
    - [x] Add: `benchmark/verb.ts` to run the suite, compare, write, and return the exit code — Evidence: 3b71046
    - [x] Add: the verb compares each metric with `benchmark/baseline.json` at the tolerance ratio `2.0` — Evidence: 3b71046
    - [x] Add: the verb exits `1` only for a metric above the tolerance, and exits `2` for a wrong command line — Evidence: 3b71046
    - [x] Add: `--output <file>`, `--update-baseline`, and `--files <n>` — Evidence: 3b71046
    - [x] Add: the wiring in `graphing-tools/repo-graph.ts` (import, `handleBenchmark`, `case "benchmark"` in `main`, the usage-error branch in the `main` catch block, the `printHelp` branch, the `Commands` row), `graphing-tools/cli.ts` (usage constant, strict parser, `case "benchmark"` in `parseArgs`), and `graphing-tools/contract.ts` (`Subcommand` union, `BenchmarkCommandArgs`, `ParsedArgsHints`, `ParsedArgs` member), following the `verify` wiring — Evidence: 3b71046
    - [x] Add: `benchmark/**/*.ts` to `include` in `tsconfig.json` — Evidence: 3b71046
    - [x] Run `bun test`; confirm the benchmark module tests pass — Evidence: 60 pass, 0 fail; `jr-green-5586d4e.log`
    - [x] Commit: `perf(benchmark): Add the benchmark suite and the benchmark verb` — Evidence: 3b71046

- [x] Task: Add the package script, the ignore rule, and the verb documentation — Evidence: 568d681
    - [x] Add: the `benchmark` script in `package.json` that runs `bun ./graphing-tools/repo-graph.ts benchmark` — Evidence: 568d681
    - [x] Add: `benchmark/results/` to `.gitignore` — Evidence: 568d681
    - [x] Add: the verb to the usage text in `graphing-tools/repo-graph.ts` — Evidence: 3b71046
    - [x] Add: the verb to `README.md` and `graphing-tools/README.md` — Evidence: 568d681
    - [x] Add: the verb to the `Commands` block of `.agents/skills/build-graph/SKILL.md` — Evidence: 568d681

- [x] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md) — Evidence: verify-notes.md, 6590a1a

- [x] Task: Green remediation r2 for the Phase 3 audit findings — Evidence: fix d36fea9, tests 9574cdb; gates: 150 pass 10 skip, defect run 96 pass 4 fail on DECLINEd scope, typecheck, typecheck:compat, doctor
- [x] Task: Green remediation r3: pin the fixed defects in the normal suite — Evidence: tests a43d375; gates: focused 195 pass 7 skip 0 fail, r1 defect run 96 pass 4 known fail, r2 defect run 39 pass 3 known fail, full suite 1096 pass 7 skip 0 fail, typecheck, typecheck:compat, doctor
    - [x] Remove the defect gate from AT-BAS-10, AT-PROC-6, AT-SUI-7, AT-SUI-8, AT-SUI-9, AT-VRB-13
    - [x] Adopt benchmark-adversarial-r2.test.ts with header-only edits after a sha256 check
    - [x] Stop the root suite from collecting the evidence copies under measure/runs
    - [x] Fix B1: the path benchmark draws 20 distinct seeded pairs with no fixed fallback
    - [x] Fix B2: startupExcludedMs carries the measured time from process start to the run entry
    - [x] Fix Review B F1 in part: the baseline read rejects null, negative, and non-finite values with the file path in the error
    - [x] Fix F3 when no Red test changes: the drawn path pairs use reachable seeded pairs
    - [x] Adopt benchmark-adversarial.test.ts with only the three header edits after a sha256 check

---

## Phase 4 — Coverage, generated docs, doctor, and install

- [x] Task: Verify the coverage of the new modules and refresh the generated docs — Evidence: 2814d53
    - [x] `bun test --coverage` — 1096 pass, 7 skip, 0 fail
    - [x] Every new module reaches the coverage floor — baseline 100/100, generator 100/100, report 100/100, suite 100/97.98, verb 100/100; floor 80% lines
    - [x] `bun run generate`
    - [x] `git diff --exit-code measure/generated/` — diff holds generated_at, the new measure/runs entries, and self-reported sizes; committed in 2814d53

- [x] Task: Run the doctor script and fix any architectural violation — Evidence: 83a3ec5
    - [x] `bun run doctor` — exit 0
    - [ ] `bun run doctor`

- [x] Task: Rebuild the executable, install it to `~/.local/bin/`, and smoke test the verb — Evidence: fadbf6d
    - [x] `bun run build` — exit 0 via heavy-run.sh
    - [x] `cp ./bin/repo-graph ~/.local/bin/repo-graph`
    - [x] Smoke test: installed binary `benchmark --files 36` with scratch output — exit 0; report parses with 11 leaf metrics; `help benchmark` exits 0; no `benchmark/results` or `benchmark/baseline.json` in the repo (scratch used instead of /tmp/opencode)
    - [ ] `bun run build`
    - [ ] `cp ./bin/repo-graph ~/.local/bin/repo-graph`
    - [ ] Smoke test: run `repo-graph benchmark --output /tmp/opencode/benchmark.json` and confirm the JSON report

- [x] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md) — Evidence: verify-notes.md, ad40d43
