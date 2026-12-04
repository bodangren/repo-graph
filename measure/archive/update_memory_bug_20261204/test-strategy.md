# Test Strategy: update memory bug — bounded updates and a memory guard

Track: `update_memory_bug_20261204`. Lane: light. Scope: Phases 1 to 4.
Role baseline: `3369281` (full `336928178ac58a85c73b7fb8daf90410add4f2ae`), verified with `git rev-parse HEAD`.
Spec and plan were read at that baseline. `spec.md` Root cause was filled at `b76f5e2`.
Anti-patterns defended: A3, A4, A5, A6, A7, A9, A10, A11. A1, A2, and A8 target the supervisor and do not apply.
`measure/anti-patterns.md` lists A1 to A10. A11 comes from the canonical catalog. Section 18 maps each phase.

The gate phase argument is the exact plan heading. Phase 1 is `Phase 1 — Investigation`.

## 1. What the tests prove and what they do not

- The tests prove the fallback is bounded, the `benchmark` receipt exposes the batch shape, the guard reads and validates its variable, the guard stops with exit 4, and the database stays unchanged.
- The tests prove the guard message and the exit codes.
- The tests do not reproduce the 12.3 GB kill on a generated fixture. The fixture is too small. Receipts R1 and R2 on the monorepo prove the memory ceilings.
- The fixture reproduces the **mechanism**: a hub file that exceeds the owner cap and takes the full-scan fallback.
- Every test runs the real `main()`, real SQLite, real ts-morph, and a real child process. No test uses a stub or a mock.
- Test helpers live inside the `*.test.ts` files. The mid-red gate treats a helper without that suffix as production code. No waiver is requested.

## 2. Gate commands

`H` is the heavy wrapper: `TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "<cmd>"`.
Tests use `tmpdir()`, never `/tmp`.

Baseline `FULL` at `3369281` through `H`: `1439 pass`, `7 skip`, `0 fail`, 70 files, 140 s.
The `skip` count must stay `7` (A4: no new `it.skip`).

`EXISTING_SET` is the guard against collateral change:

```
bun test graphing-tools/update.test.ts graphing-tools/contract-layer.test.ts \
  graphing-tools/reach.test.ts graphing-tools/reach-exactness.test.ts graphing-tools/reach-regression.test.ts \
  graphing-tools/persistence.test.ts graphing-tools/incremental-edge-loss.test.ts \
  graphing-tools/partial-edge-replacement.test.ts graphing-tools/partial-edge-replacement-r2.test.ts \
  graphing-tools/partial-edge-replacement-r3.test.ts \
  graphing-tools/scanner.test.ts graphing-tools/scanner-index-regression.test.ts \
  graphing-tools/batched-scan.test.ts graphing-tools/batched-scan-independent.test.ts \
  graphing-tools/cli.test.ts graphing-tools/contract.test.ts graphing-tools/repo-graph.test.ts \
  graphing-tools/benchmark-cli.test.ts \
  graphing-tools/diff.test.ts graphing-tools/diff-cli.test.ts graphing-tools/diff-classify.test.ts \
  graphing-tools/diff-blast.test.ts graphing-tools/diff-guard.test.ts \
  graphing-tools/export-dot.test.ts graphing-tools/export-html.test.ts graphing-tools/export-cli.test.ts \
  graphing-tools/export-cli-common.test.ts graphing-tools/export-filter.test.ts \
  graphing-tools/export-fixtures.test.ts graphing-tools/export-html-cli.test.ts
```

`update.test.ts`, `contract-layer.test.ts`, and `reach.test.ts` call `updateFiles`. They keep that function alive (section 6, RA-3).

| Phase | Targeted Red command (through `H`) | Green gate | Closeout gate |
|-------|------------------------------------|------------|---------------|
| 1 | no new test; the strategy is an artifact | `FULL` | `FULL`; `bun run typecheck`; `bun run typecheck:compat`; `bun run lint`; `bun run generate`; commit; `bun run doctor` |
| 2 | `bun test graphing-tools/update-memory.test.ts` | The Red command, then `EXISTING_SET` | Same as Phase 1; receipts R1, R2; mutations MU1 to MU5 |
| 3 | `bun test graphing-tools/memory-guard.test.ts` | Phases 2 and 3 files, then `EXISTING_SET` | Same as Phase 2; receipt R3; mutations MU6 to MU10 |
| 4 | `bun test graphing-tools/update-memory-docs.test.ts` (Red first, then the docs) | `FULL` | `bun run check`; receipts R1 to R4; `git diff --exit-code measure/generated/` judged by moved paths |

A targeted run alone never closes a task. A task becomes `[x]` only after `FULL` exits `0` with `skip` equal to `7` (A5).

## 3. Intentionally-red aggregate suite

- From a Red commit to the Green commit of a phase, `FULL` fails. The only failing files are the new test files of that phase.
- The aggregate check at the end of each Red role runs `FULL`. Every failing test must sit in a new file of the phase. Any other failure blocks the phase.
- No other track has a task in progress at `3369281`. The visualization track holds only untracked run logs. A concurrent session can still run tests, so the Red role records the full failing file list.
- Tests that pass at Red by design: FX-M1 (fixture control), G3 (default limit, exit 0), G4 (`0` and `off`), and DOC-1's negative controls. Mutations MU6 and MU8 prove G3 and G4.
- No test of this track stays red after its own Green. A test that cannot turn green moves to `measure/tech-debt.md` with a reason. The orchestrator records the move in `metadata.json` `deviation_notes`.

## 4. phase_base_sha capture points

The orchestrator captures `phase_base_sha` with `git rev-parse HEAD`, once for each phase.
The value never predates the commit that adds this file. Do not embed a SHA in this file. Do not reuse a value.

- Phase 1: capture after the strategy commit (this file plus its log) and after the plan commit that applies P1 and P2, before the Phase 1 manual verification and before Phase 2 Red.
- Phase 2: capture after the Phase 1 checkpoint commit and the commit that applies P3, before the Phase 2 Red role starts.
- Phase 3: capture after the Phase 2 checkpoint commit and the commit that applies P4, before the Phase 3 Red role starts.
- Phase 4: capture after the Phase 3 checkpoint commit and the commit that applies P5, before the Phase 4 Red role starts.

## 5. Measurements (evidence for Q1 to Q4)

All monorepo measurements ran through `H` on the worktree sources, read-only. The worktree is `/home/daniebo/Desktop/rama-worktrees/reading-standard-base`. No `build-graph` or `repo-graph` process ran there during the runs.

### 5.1 Q1 — what accumulates across the 220 batches

Monorepo full scan, HEAD `bun`, 4G cap. Planned files 6,052 in 53 tsconfigs, 220 batches, plan time 1.6 s.

| Point | RSS MiB | Heap MiB | External MiB |
|-------|---------|----------|--------------|
| start | 127.1 | — | — |
| batch 1 (32 files) | 404.6 | 48.9 | 20.9 |
| batch 10 | 330.9 | 66.1 | 29.7 |
| batch 20 | 350.8 | 70.2 | 33.6 |
| batch 50 | 480.1 | 128.2 | 61.1 |
| batch 100 | 595.1 | 183.6 | 90.6 |
| batch 150 (7 files) | 752.7 | 263.4 | 129.0 |
| batch 200 (23 files) | 977.2 | 365.8 | 169.0 |
| batch 220 (2 files) | 702.9 | 365.8 | 174.4 |
| call resolution | 966.4 | 365.8 | 174.4 |
| deduplication | 1,825.0 | 487.9 | 299.9 |
| pre-persist | 1,825.0 | 487.9 | 299.9 |
| post-persist (insert + FTS + reach) | 3,090.4 | 487.9 | 300.8 |

`/usr/bin/time -v` maximum RSS: 3,165,080 kB (3.02 GiB). Scan 66.5 s. Persist 27.8 s.

The transient per-batch Project is flat at 280-390 MiB. The retained state is not flat.
The structures that grow with the batch count:

- `nodeMap` and `edgeMap` in `scanProjectBatches` (`batched-scan.ts:334-335`): one JS object per node and edge, 170,969 nodes and 229,699 edges at the end. Heap 49 to 366 MiB and external 21 to 174 MiB.
- `symbolLookups`, `importBindings`, and `deferredCalls` in `combined` (`batched-scan.ts:336-343`), pushed per batch at `mergeFragment` (`:296-298`).
- `finalizeProjectGraph` copies: `resolveDeferredCalls` builds a lookup map and a bindings map; `[...fragment.nodes, ...calls.nodes]` copies both full arrays; `deduplicateAndSort` builds two more Maps and two arrays. RSS at dedup is 1,825 MiB.
- The persist step keeps the whole snapshot live while it inserts every row, syncs FTS, and calls `buildReachTable` in one transaction (`persistence.ts:158-213`). This stage holds the peak: 3,090 MiB after persist.

Verdict: the peak is the `persist` stage, not the per-batch scan. The accumulated snapshot plus the finalize copies plus the open transaction hold the peak. `buildReachTable` alone is not the cause (5.2).

This repo has a root `tsconfig.json`, so `scan` of this repo takes the monolithic path, not the batched path. Its scan is 7,476 nodes and 9,710 edges, 3.96 s, peak 934 MiB. It gives no batch curve. The monorepo is the batch curve.

### 5.2 Q2 — the fallback decision and the reach table

The fallback decides in three places:

- `incremental.ts:106` and `:112` stop the owner walk above `budget.maxRelationshipOwners`; `:164` sets `withinBudget = false`.
- `update.ts:315-316` maps that to `affected-closure-too-large`; `update.ts:344-360` calls `runFullScanUpdate`.
- `contract.ts:399-403` sets the default budget `{ maxFiles: 512, maxDepth: 3, maxRelationshipOwners: 256 }`.
- `update.ts:581-589` (`ensureFullProject`) builds the one monolithic `Project` over `**/*.ts` and `**/*.tsx`.

Measured reach rebuild on the 1.2 GB DB copy: 170,969 nodes, 229,699 edges, 727,427 reach rows.
`buildReachTable` rebuilds the whole table in 11.2 s. RSS moves from 297.4 to 304.4 MiB. Maximum RSS is 332 MiB.
The reach rebuild is whole-table but it is bounded in JS memory. `persistPartialGraph` already refreshes only up to `REACH_REFRESH_MAX_SOURCES = 4096` sources and rebuilds the full table otherwise (`persistence.ts:564-569`; `reach.ts:215`). Do not rebuild only "the affected closure" for the update: the existing 4,096-source refresh is the bound, and the full rebuild is cheap in RSS.

Smallest sound fix for D1:

1. In `runFullScanUpdate`, never call `ensureFullProject`. Pass the over-budget closure's `scannedFiles` to the fallback. Scan it in batches of 32 through the `scanProjectBatches` shape (`useInMemoryFileSystem: true`, `skipFileDependencyResolution: true`, `skipLoadingLibFiles: true`, one Project at a time, `releaseProject` and `Bun.gc` per batch).
2. Merge the AST-free fragments. Persist the compact snapshot once through `persistPartialGraph` (the closure is bounded by the ceiling). If the compact snapshot still passes 1 GB, persist per batch through the existing partial persist path.
3. Keep one full reach rebuild at the end. It costs 11.2 s and +7 MiB.

Hard ceiling: the repository file count is the natural bound. Propose `REPO_GRAPH_UPDATE_MAX_FILES`, default `10000`.
Measured file counts: the batch planner sees 6,052 files; the fallback glob sees 7,210. A 7-file update with a 468-file closure passes 468 < 10,000. When the closure exceeds 10,000, stop with exit 4 and the message `update closure exceeds REPO_GRAPH_UPDATE_MAX_FILES=<n>; run repo-graph scan`.
The test lowers the ceiling with `REPO_GRAPH_UPDATE_MAX_FILES=32` on a 64-file closure.

Expected 7-file update peak after the fix: fixed overhead about 134 MiB (5.4), a 32-file monorepo batch about 50-100 MiB transient, a compact snapshot for 468 files (about 13K nodes) tens of MiB, and a reach rebuild +7 MiB. Expected peak 400-600 MiB, under the 1 GB target. The 23-file bounded update is 442 MiB today and includes about 150 MiB fixed overhead, so batches are essential.

### 5.3 Q3 — the regression fixture and the ceiling

Generated fixture: `mkdtempSync(join(tmpdir(), "rg-update-mem-"))`, one `hub.ts` imported by `N` `leafNNN.ts` files, no root `tsconfig.json` so the pre-fix glob path runs. A scanned `graph.db` in the fixture. The generator and the RSS sampler live in the `*.test.ts` file.

Measured on the 302-file fixture (301 leaves plus hub):

- `scan` gives 304 nodes and 303 edges in 0.5 s, peak 296 MiB.
- Pre-fix `update <db> hub.ts --json`: exit 0, `mode: "full-rescan"`, `fallbackReason: "affected-closure-too-large"`, `scannedFileCount: 302`, peak 306,908 kB (307 MiB), 0.71 s.
- The pre-fix JSON has no `batches` field.

A 40-file fixture cannot exceed the 256-owner cap by itself. The spec D4 fixture uses a hub and a lowered owner cap. Name the hook: `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS` (environment) and the existing `closureBudget.maxRelationshipOwners` (options). The child-process test sets the environment variable; the in-process unit test passes the options field.

The pre-fix code does not exceed a sane memory ceiling on a 302-file fixture (307 MiB). Do not make the RSS ceiling the Red falsifier. Use the structural property, and keep the VmHWM check as a second, looser assertion:

- Structural: `benchmark.batches >= 2`, `benchmark.maxActiveProjects === 1`, `benchmark.scannedFileCount >= 302` (or the lowered-cap fixture's count). Pre-fix has no `batches`, so the test fails at Red. Post-fix passes.
- Memory: parent samples `/proc/<pid>/status` `VmHWM` every 50 ms; assert peak below 800 MiB and exit 0. This is a loose guard. The monorepo receipts R1 and R2 are the memory proof.

A 600-file fixture is not needed. The structural assertion proves the mechanism at 40 to 302 files within 60 s and 1 GB.

### 5.4 Q4 — the guard

Measured CLI baseline: `bun graphing-tools/repo-graph.ts version` peaks at 137,400 kB (134 MiB). The 302-file scan peaks at 296 MiB.

- `REPO_GRAPH_MAX_RSS_MB=64` is reliably below the baseline. The first check fires and exits 4. Use 64 for the D4 exit-4 test.
- A limit above 134 MiB, for example 160 MiB, fires after the work starts. Use 160 only if a test must prove the mid-scan check.
- The default 4096 is safe.
- Cost: one `process.memoryUsage().rss` read per check. A check runs per batch, so 220 reads for a full scan. The read costs microseconds.

Validation contract (proposed):

| Input | Result |
|-------|--------|
| unset | limit 4096 MiB |
| `0` or `off` (case-insensitive, trimmed) | guard disabled |
| positive integer | that many MiB |
| non-numeric, negative, fractional, or whitespace-only | usage error, exit 2, stderr starts with `Usage:` |
| empty string | treated as unset; default 4096 |

Exit 2 needs a `main()` branch, as `benchmark`, `diff`, and `export-dot` do (`repo-graph.ts:908-923`). A thrown `Usage` error from the wrapper gives 3, so Green must validate the variable in `main()` or return 2 from the verb.

Stop contract (exact, from `spec.md:57`):

```
memory budget exceeded at <stage>: RSS <n> MiB > limit <m> MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope
```

The stop uses exit 4 (`ExitCode.RuntimeError`). It fires before the next batch and before the persist transaction opens.
Stages: `scan-batch`, `update-load`, `update-scan`, `reach-rebuild`, `affected-depth`, `impact-depth`.
Proposed `--json` field: `{ "error": { "code": "memory-budget", "stage": "<stage>", "rssMiB": <n>, "limitMiB": <m> } }` on stdout. Stderr holds the exact message.

## 6. Resolved ambiguities

These readings are the smallest that fit `spec.md`. "PM" marks a choice the PM can reverse. Each row names its test.

| ID | Question | Resolution | Spec basis | Test | PM |
|----|----------|------------|------------|------|----|
| RA-1 | What is the hard file ceiling? | The ceiling is the repository file count. Propose `REPO_GRAPH_UPDATE_MAX_FILES` default `10000`; the measured monorepo is 6,052 planned or 7,210 globbed, and a 468-file closure passes. Exceed it: exit 4 and `run repo-graph scan`. | `spec.md:38-47` | M1, M7 | Yes |
| RA-2 | Is the reach rebuild unbounded? | No. It rebuilds 727,427 rows in 11.2 s and +7 MiB. Keep the existing 4,096-source refresh; one full rebuild at the end is sound. | `spec.md:48-51`, `:58-60` | R2 | No |
| RA-3 | Is `updateFiles` dead? | No. `update.test.ts`, `contract-layer.test.ts`, and `reach.test.ts` import it. D5's condition fails. Do not delete it. | `spec.md:68-69` | EXISTING_SET | Yes |
| RA-4 | What is the per-batch growth? | The measured curve is not flat (351 MiB at batch 20, 977 MiB at batch 200, 3,090 MiB after persist). D2's "flat after batch 20" refers to the transient Project. The fix must also cap the retained snapshot. Test the post-fix curve: RSS at batch 200 at most RSS at batch 20 + 150 MiB. | `spec.md:48-51` | R2, MU3 | No |
| RA-5 | Which stage holds the full-scan peak? | Persist, at 3,090 MiB (3,165 MiB max). Not the batch scan (977 MiB) and not dedup (1,825 MiB). | `spec.md:108-110` | R2 | No |
| RA-6 | What lowers the owner cap for the test? | `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS` for a child process; `closureBudget.maxRelationshipOwners` for an in-process call. | `spec.md:66-67` | G1, FX-M1 | Yes |
| RA-7 | Is the VmHWM ceiling the Red falsifier? | No. The structural `benchmark.batches` field is the falsifier. The ceiling is a second, loose assertion at 800 MiB. | `spec.md:61-64`, `:73-75` | M1, M2, M3 | Yes |
| RA-8 | Invalid variable: exit 2 or 3? | Exit 2 with the `Usage:` style. The wrapper maps a thrown `Usage` error to 3, so Green validates in `main()`. | Brief; `repo-graph.ts:908-923` | G5 | Yes |
| RA-9 | Empty `REPO_GRAPH_MAX_RSS_MB` value | Treat as unset, default 4096. Only a non-empty invalid value is a usage error. | `spec.md:52-57` | G5 | Yes |
| RA-10 | Stage strings in the message | Propose `scan-batch`, `update-load`, `update-scan`, `reach-rebuild`, `affected-depth`, `impact-depth`. The spec names the sites, not the strings. | `spec.md:58-60` | G1, G7 | Yes |
| RA-11 | Where does the `--json` error go? | Stdout `{ error: { code, stage, rssMiB, limitMiB } }`; stderr holds the exact message. | Brief | G1 | Yes |
| RA-12 | Is `benchmark.batches` a spec field? | No. It is an additive receipt field needed for the structural assertion. `update.test.ts` uses `toMatchObject`, so the addition is safe. | `spec.md:61-67` | M1, M4 | Yes |

## 7. Observable pins

### 7.1 `benchmark` receipt additions

| Key | Type | Rule |
|-----|------|------|
| `batches` | integer | Scanner batches used to build the snapshot. Bounded path: 1. Fallback: at least 2 for more than 32 files. Pre-fix: absent. |
| `maxActiveProjects` | integer | Maximum Projects open at one time. Always 1 after the fix. Pre-fix: absent. |
| `memoryLimitMiB` | integer | Effective limit, or `null` when disabled. |

### 7.2 Guard and environment pins

| Item | Pin |
|------|-----|
| Default | 4096 MiB |
| Disable | `0` or `off`, case-insensitive, trimmed |
| Stop exit | 4 |
| Stop message | Exact `spec.md:57` text |
| Invalid value | exit 2, stderr starts with `Usage:` |
| Guard sites | `extractProjectGraph` per batch; `runBoundedUpdate` and the fallback after load; after `scanProject`; before the reach rebuild; `handleScan` per batch; `affected` and `impact` per depth |
| DB after stop | SHA-256 and mtime unchanged; no `-journal`, `-wal`, or `-shm`; `files` count unchanged |
| Cost | One `process.memoryUsage().rss` per check |

## 8. Fixtures

All fixtures use `mkdtempSync(join(tmpdir(), "rg-update-mem-"))`. `afterAll` removes them. No test writes to a tracked path or changes `process.cwd()`.

- `makeHubFixture(count)` in `update-memory.test.ts`: writes `hub.ts` and `count` leaf files that import it. No root `tsconfig.json`. Scans the fixture into a `graph.db`. Files are tiny, so the fixture runs in about 1 s.
- Phase 2 fixture: `count = 301`. The natural owner cap (256) triggers the fallback.
- Phase 3 fixture: `count = 39` plus `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS=8`. The lowered cap triggers the fallback.
- `runChild(argv, env, ceilingMb)` in each test file: `Bun.spawn([process.execPath, "graphing-tools/repo-graph.ts", ...argv])`, samples `/proc/<pid>/status` `VmHWM` every 50 ms, kills on ceiling or 60 s, returns exit code, stdout, stderr, and peak. This follows `diff-guard.test.ts:252-309`, with `VmHWM` instead of `VmRSS`.
- Database snapshot: `sha256(readFileSync(db))`, `statSync(db).mtimeMs`, and the sidecar check `db-journal`, `db-wal`, `db-shm`.
- No monorepo fixture inside `bun test`. The monorepo runs only in receipts.

## 9. Phase 1 — Investigation (strategy artifact)

Risk: `low` (documentation and measure artifacts only).
Security: not applicable. UX/API: applies to the proposed contracts (advisory). Adversarial: not applicable. Browser: not applicable.

Phase 1 has no executable test. The strategy is the artifact. The closeout gate is `FULL` plus the type, lint, generate, and doctor commands. The orchestrator marks the strategy task `[x]` with the strategy commit and this file.

## 10. Phase 2 — Fix the unbounded growth

Risk: `high` (core scanner and persistence memory; additive receipt; a wrong change can corrupt the graph).
Security: applies (resource exhaustion, path handling, the hard ceiling). UX/API: applies (additive `benchmark` fields). Adversarial: applies (oversized closure, cap bypass). Browser: not applicable.

| ID | File | Asserts | Red now | Falsified by |
|----|------|---------|---------|--------------|
| FX-M1 | update-memory.test.ts | Fixture control: the scan holds a `file:hub.ts` node with 301 incoming `imports` edges; `discoverIncrementalClosure` returns `withinBudget: false` and an owner count above 256. | passes (control) | A fixture that does not trigger the fallback (A4). |
| M1 | update-memory.test.ts | Child `update <db> hub.ts --json` with the default limit: exit 0; `mode: "full-rescan"`; `fallbackReason: "affected-closure-too-large"`; `benchmark.batches >= 2`; `benchmark.maxActiveProjects === 1`; `benchmark.scannedFileCount >= 302`. | fails (no `batches`) | `ensureFullProject` still builds one Project (MU1); `batches` is hard-coded to 1 (MU2). |
| M2 | update-memory.test.ts | The batch count matches the chunking: `batches === Math.ceil(scannedFileCount / 32)` (or `<=`), and `batches <= scannedFileCount`. Labeled integers parsed from JSON, not a digit search. | fails | A wrong batch size or a missing count (MU2). |
| M3 | update-memory.test.ts | Child VmHWM peak below 800 MiB and exit 0 on the 302-file fixture. Loose second assertion (pre-fix 307 MiB). | passes (loose) | A regression above 800 MiB (MU5). |
| M4 | update-memory.test.ts | A 1-file bounded update on the same fixture: `mode: "incremental"`, `batches === 1`, `maxActiveProjects === 1`, exit 0. | fails (no `batches`) | The bounded path lacks the field (MU4). |
| M5 | update-memory.test.ts | Static check after comment stripping: `update.ts` still exports `updateFiles`; the fallback body holds no `ensureFullProject` call and no `addSourceFilesAtPaths`. | fails | D5 applied and its tests removed (RA-3); the monolithic path restored (MU1). |
| M6 | update-memory.test.ts | Ceiling: `REPO_GRAPH_UPDATE_MAX_FILES=32` on a 64-file closure gives exit 4, stderr holds the ceiling name and `repo-graph scan`, and the DB hash is unchanged. | fails (no ceiling) | A ceiling that does not fire or that writes first (MU6). |

Mutation receipts (Green runs each once, then reverts; `git diff` must be empty after each revert):
MU1 restore `ensureFullProject` (M1, M5 fail). MU2 set `batches` to 1 (M1, M2 fail). MU3 drop the per-batch persist and keep the full snapshot in one transaction (M3 on the monorepo receipt R2 fails; the fixture may stay under the loose ceiling, so R2 is the proof). MU4 omit `batches` from the bounded path (M4 fails). MU5 raise the fixture ceiling to 100 MiB (M3 fails). MU6 open the persist transaction before the ceiling check (M6 fails).

## 11. Phase 3 — Memory guard

Risk: `high` (new public environment variable, exit codes, and atomicity).
Security: applies (environment parsing, refusal, no partial write). UX/API: applies (message, exit codes, JSON). Adversarial: applies (invalid values, boundary limit, symlinked DB). Browser: not applicable.

| ID | File | Asserts | Red now | Falsified by |
|----|------|---------|---------|--------------|
| G1 | memory-guard.test.ts | Child `update` on the 39-file hub fixture with `REPO_GRAPH_MAX_RSS_MB=64` and `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS=8`: exit 4; stderr holds the exact message with stage, RSS, limit `64`, and `REPO_GRAPH_MAX_RSS_MB`; stdout is empty or holds the JSON error object. | fails (env ignored, exit 0) | The guard is absent (MU6) or prints a different message (MU10). |
| G2 | memory-guard.test.ts | DB unchanged after G1: SHA-256 and mtime equal before and after; no `-journal`, `-wal`, or `-shm`; `files` count unchanged. | fails (the pre-fix update writes) | The check runs after the transaction opens (MU7). |
| G3 | memory-guard.test.ts | Default limit (or `4096`): exit 0; sampled peak below 800 MiB; `benchmark.memoryLimitMiB === 4096`. | passes (guard absent) | A guard that fires below the default (MU8). |
| G4 | memory-guard.test.ts | `REPO_GRAPH_MAX_RSS_MB=0` and `off`: exit 0; `benchmark.memoryLimitMiB === null`; same result as G3. | passes (env ignored) | `0` treated as a zero MiB limit (MU8). |
| G5 | memory-guard.test.ts | Invalid values `abc`, `-1`, `64.5`, `  ` (whitespace): exit 2; stderr starts with `Usage:`; DB hash unchanged. Empty string uses the default. | fails (no validation) | `parseInt` accepts `64abc` (MU9); a thrown error gives exit 3. |
| G6 | memory-guard.test.ts | Unit: `parseMemoryLimit("4096")`, `"0"`, `"off"`, `"abc"`, `"-1"`, `"64.5"`, `""`; and `checkMemoryBudget(stage, { limitBytes, readRss })` throws the exact message when `readRss >= limit`. | fails (helper absent) | A wrong parser or message (MU10). |
| G7 | memory-guard.test.ts | Static, after comment stripping: `checkMemoryBudget` is called in `scanner-core.ts` (`extractProjectGraph`), `update.ts` (`runBoundedUpdate`, `runFullScanUpdate`), `repo-graph.ts` (`handleScan`), `persistence.ts` or `reach.ts` (before the reach rebuild), and `affected.ts`/`impact.ts`. | fails | A missing site (MU6). |

Mutation receipts: MU6 remove the guard call (G1, G7 fail). MU7 move the check after the persist transaction opens (G2 fails). MU8 treat `0` as a limit and `off` as invalid (G4 fails). MU9 parse with `parseInt` (G5 fails on `64abc`). MU10 drop the variable name from the message (G1, G6 fail).

## 12. Phase 4 — receipts, docs, and install

Risk: `medium` (real monorepo runs and an install).
Security: applies in part (the install path and no secrets). UX/API: applies (the docs). Adversarial: not applicable. Browser: not applicable.

Phase 4 starts with one artifact test, then the doc edits (the only Red/Green inside Phase 4).

| ID | Asserts | Falsified by |
|----|---------|--------------|
| DOC-1 | `README.md`, `graphing-tools/README.md`, and the `## Commands` section of `.agents/skills/build-graph/SKILL.md` each hold an anchored line that names `REPO_GRAPH_MAX_RSS_MB`, the default `4096`, exit `4`, `0`, and `off`. `graphing-tools/README.md` holds the exact stop message. The docs name `REPO_GRAPH_UPDATE_MAX_FILES`. The docs do not claim a memory value that the receipts do not show (A6). | A doc that names fewer values than the code (A11); a bare-word search (A7). |

Receipts (commands, not tests). Run from the repo root through `H`. Record the exit code and output in the role log.

| ID | Pass condition |
|----|----------------|
| R1 | Copy `/home/daniebo/.cache/repo-graph-scratch/oom-update/graph-4g-installed.db` to a fresh scratch path. Run `update` on the 7 incident files from `/home/daniebo/Desktop/rama-worktrees/reading-standard-base` with `bun graphing-tools/repo-graph.ts` (or `./bin/repo-graph` after R4), under a 4G cap and `--json`. Exit 0; `/usr/bin/time -v` maximum RSS below 1 GB; the JSON shows `benchmark.batches >= 2`, `maxActiveProjects === 1`, and the guard stage logs on stderr. The 7 files: `apps/reading-advantage/components/user-signin-form.tsx`, `apps/reading-advantage/lib/env.ts`, `packages/api/src/routes/auth/index.ts`, `packages/auth/src/index.ts`, `packages/db/src/legacy-reading-transform/context.ts`, `packages/db/src/legacy-reading-transform/runner.ts`, `packages/db/src/legacy-reading-transform/tables.ts`. |
| R2 | Full `scan` of the monorepo into a fresh scratch DB, under a 4G cap. Exit 0; `/usr/bin/time -v` maximum RSS below 3 GB; the per-batch log shows RSS at batch 200 at most RSS at batch 20 + 150 MiB. Record the batch curve. |
| R3 | Guard with a tiny limit: copy the monorepo DB, record SHA-256 and mtime, run `update` with `REPO_GRAPH_MAX_RSS_MB=200` on a large input. Exit 4; stderr holds the exact message; SHA-256 and mtime equal after; no sidecar file. Repeat with `REPO_GRAPH_MAX_RSS_MB=64` on the 302-file fixture. |
| R4 | Rebuild and install. `bun run build` through `H`; `cp ./bin/repo-graph ~/.local/bin/repo-graph`; `~/.local/bin/repo-graph --version` prints `0.1.0`; a smoke `update` on the 1-file fixture exits 0; `REPO_GRAPH_MAX_RSS_MB=64 ~/.local/bin/repo-graph update <fixture> <hub.ts>` exits 4 with the message. Record the binary path and mtime. |

## 13. Acceptance-criteria matrix

| # | Criterion (`spec.md:73-78`) | Proof |
|---|-----------------------------|-------|
| 1 | 7-file update under 1 GB | R1; M1, M4 |
| 2 | Full scan under 3 GB | R2; M1 |
| 3 | Regression test fails pre-fix and passes post-fix | M1, M2 (structural); G1 (guard); pre-fix numbers in 5.3 |
| 4 | `REPO_GRAPH_MAX_RSS_MB=200` stops with exit 4 and leaves the DB unchanged | G1, G2, G5; R3 |
| 5 | All existing tests pass | `FULL`, `EXISTING_SET` |
| 6 | Installed binary carries the fix | R4 |

Behavior rules: D1 is M1, M2, M4, M6. D2 is M3, R2. D3 is G1 to G7. D4 is G1, G3, G5 and 5.3. D5 is M5 and RA-3.
The read-only and atomicity rule is G2. The exact message is G1, G6, DOC-1. "Existing tests pass without modification" is `FULL`, `EXISTING_SET`.

## 14. Architecture guardrails and changed-contract risks

- Additive contract only: `ExitCode` stays `{ Success: 0, NotFound: 1, Ambiguous: 2, Misuse: 3, RuntimeError: 4 }` (`contract.ts:286-292`). The guard stop uses 4; the invalid variable uses 2.
- `UpdateBenchmarkReceipt` gains `batches`, `maxActiveProjects`, and `memoryLimitMiB`. `update.test.ts` uses `toMatchObject`, so the addition is safe. Confirm `contract.test.ts` and `benchmark-cli.test.ts` still pass.
- `updateFiles` stays. Three test files import it (RA-3). D5 is not applied.
- `runFullScanUpdate` keeps the `RunUpdateResult` shape. It stops calling `ensureFullProject`. The `ensureFullProject` function may stay for other callers or become unused; count its callers before removal.
- The guard helper reads `process.memoryUsage().rss` once per check. It must fire before `persistSnapshotFromFilesAtomically` opens the temporary DB (`persistence.ts:854`) and before `persistPartialGraph` opens its transaction (`persistence.ts:254`).
- `REPO_GRAPH_MAX_RSS_MB` and `REPO_GRAPH_UPDATE_MAX_FILES` are new public names. The docs must match the code constants (A11).
- The compiled binary `bun build --compile` follows the new module. R4 proves it.
- `tsc` includes `graphing-tools/**/*.ts`, so test type errors fail `bun run typecheck`. Red uses dynamic imports for missing modules.
- `bun run generate` runs before each commit under `measure/`. `generated_at` changes every run, so judge by moved paths (A10).
- ESLint selects no `.ts` file today (`tech-debt.md`); G7 is the boundary guard for the call sites.

## 15. Adversarial and boundary cases (input for the adversarial role)

| ID | Case | Expected result | Covered by |
|----|------|-----------------|------------|
| A-1 | `REPO_GRAPH_MAX_RSS_MB` at the exact current RSS | The guard fires at `>= limit`; the message names the limit | G6 |
| A-2 | Limit above the default but below the peak | Exit 4 mid-scan; DB unchanged | G1, G2, G5 |
| A-3 | `0`, `off`, `OFF`, ` off ` | Disabled; exit 0 | G4 |
| A-4 | `1e3`, `0x10`, `64.0` | Reject as non-integer; exit 2 | G5, G6 |
| A-5 | Closure exactly at `REPO_GRAPH_UPDATE_MAX_FILES` | Passes; one above stops | M6 |
| A-6 | A hub with more importers than the owner cap and a deleted importer | The bounded closure still stops at the ceiling, not at the owner cap | M1, M6 |
| A-7 | A SQLite sidecar from an earlier run | The guard stop leaves no new sidecar; the pre-existing file is reported, not hidden | G2 |
| A-8 | A symlinked DB path | The hash check follows the real file; no write | G2 |
| A-9 | An unreadable source file in the closure | The batch reports the error; the guard still bounds memory | M5, G7 |

Each row that the spec does not name is a spec gap. Green chooses a behavior and records it in the Green log. No test pins an unnamed row except where the table names one.

## 16. Risk and review summary

| Phase | Risk | Security | UX/API | Adversarial | Browser |
|-------|------|----------|--------|-------------|---------|
| 1 | low | n/a | applies (advisory) | n/a | n/a |
| 2 | high | applies | applies | applies | n/a |
| 3 | high | applies | applies | applies | n/a |
| 4 | medium | applies in part | applies (docs) | n/a | n/a |

## 17. Anti-pattern coverage per phase

| Anti-pattern | Phase 1 | Phase 2 | Phase 3 | Phase 4 |
|--------------|---------|---------|---------|---------|
| A1 substring supervisor | n/a | n/a | n/a | n/a |
| A2 consent-blind publish | n/a | n/a | n/a | n/a |
| A3 digit-only count | The strategy uses labeled measurements (`RSS MiB`, `heap MiB`). | M2 parses `benchmark.batches` and `scannedFileCount` as named JSON integers. | G1 parses the labeled `RSS <n> MiB` and `limit <m> MiB`. | DOC-1 uses anchored lines with the value. |
| A4 vacuous pass | The strategy states what the tests do not prove. | FX-M1 control; M3 is explicitly loose; M1 and M2 carry the weight. | G3 and G4 pass at Red by design; MU6 and MU8 prove them. | R1 to R4 record observed values. |
| A5 false claim | No claim of a fix before the receipts. | The Red log lists failing and passing IDs from a real run. | Same. | A task is `[x]` only after `FULL` exits 0 with `skip` 7. |
| A6 registry overstatement | `tracks.md` is not edited by this role. | No text claims a memory value that R1 and R2 do not show. | Same. | DOC-1 checks the docs against the code. |
| A7 over-broad filter | Measurements use named fields. | M2 uses labeled JSON fields, not a bare digit match. | G1 finds the message by the exact prefix, not a bare word. | DOC-1 uses anchored line patterns. |
| A8 legacy marker | n/a | n/a | n/a | n/a |
| A9 archived path | No test reads `measure/tracks/`. | Fixtures live in `tmpdir()`. | Same. | The closeout moves the track. |
| A10 generated drift | `bun run generate` before the strategy commit. | Same before each phase commit. | Same. | `bun run check` and the moved-path check. |
| A11 doc-to-code drift | The strategy names the exact message and defaults. | M5 pins the code shape. | G6 pins the parser and the message. | DOC-1 pins the docs against the code. |

## 18. Plan amendments (spec and plan edits owed)

The strategy role does not edit `spec.md` or `plan.md`. The orchestrator applies these edits. If an edit stays undone, this file records the decision.

| ID | Edit | Due before |
|----|------|------------|
| P1 | Mark the Phase 1 strategy task `[x]` with `Evidence: measure/tracks/update_memory_bug_20261204/test-strategy.md; measure/runs/update_memory_bug_20261204/strategy-3369281.log`. | Phase 1 closeout |
| P2 | Phase 1: add the plan note that the hard ceiling is `REPO_GRAPH_UPDATE_MAX_FILES` (default 10,000) and that `benchmark.batches` and `maxActiveProjects` are required receipt fields (RA-1, RA-12). | Phase 2 Red |
| P3 | Phase 2 Red: name `graphing-tools/update-memory.test.ts`; add tests FX-M1, M1 to M6 and mutations MU1 to MU6. | Phase 2 Red |
| P4 | Phase 2 Green: name the additive `benchmark.batches`, `maxActiveProjects`, and `memoryLimitMiB` fields; state that `updateFiles` stays (RA-3). | Phase 2 Green |
| P5 | Phase 3 Red: name `graphing-tools/memory-guard.test.ts`; add G1 to G7 and MU6 to MU10; name `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS` (RA-6). | Phase 3 Red |
| P6 | Phase 3: state the validation table (RA-8, RA-9), the stage strings (RA-10), and the JSON error shape (RA-11). | Phase 3 Green |
| P7 | Phase 4: add `graphing-tools/update-memory-docs.test.ts` (DOC-1) before the doc task, and receipts R1 to R4. | Phase 4 |
| P8 | `spec.md`: D1 states the hard ceiling and its default; D2 states that the transient curve is flat and the retained snapshot is capped; D4 states the owner-cap hook. | Phase 2 Red (advisory) |

## 19. Artifact tests, live-behavior tests, and receipts

| Kind | Tests | What a pass proves |
|------|-------|--------------------|
| Live behavior | M1 to M4, M6, G1 to G6 | The real process scans, guards, stops, and leaves the DB unchanged. |
| Static or artifact | FX-M1 (control), M5, G7, DOC-1 | A file holds a call, an export, or an anchored line. A pass does not prove behavior. Mutations MU1, MU6, MU9, and MU10 give the proof. |
| Fixture control | FX-M1 | The fixture holds its preconditions. |
| Receipt | R1 to R4, MU1 to MU10 | A recorded command result. A receipt does not run in `bun test`. |

## 20. Falsification summary

Every test in sections 9 to 12 names its falsifying condition. The tests that pass at Red (FX-M1, M3, G3, G4) get their proof from controls and from mutation receipts MU6 and MU8. A test without a falsifying condition is a defect of this strategy and goes back to the Strategy role.

The 12.3 GB incident is proven by the receipts R1 and R2, not by the fixture. The fixture proves the mechanism: the fallback no longer loads one monolithic `Project`.
