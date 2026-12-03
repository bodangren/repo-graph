# Implementation Plan: Git Diff Mode — Changed Nodes/Edges and Blast Radius

Features are implemented in dependency order: git-ref discovery first, then classification, then blast radius, then the staleness guard. Each task follows TDD. Commit after each top-level task.

---

## Phase 1 — Contract & Git-Ref Discovery (D1) [checkpoint: 7ca59ec]

- [x] Task: Define diff command contract — 24527eb
    - [x] Write the full `--json` schema in spec.md D2 as the frozen contract (emitted in stages: Phase 1 `ref`, `committed`, `files` with `path` and `gitStatus` only, `unknown`, `ignored`; Phase 2 adds `status`, `nodes`, `edges`, `totals`; Phase 3 adds `blastRadius`, `depth`, `scope`, `warnings`) — 24527eb
    - Evidence: spec.md D2 at 24527eb; test-strategy.md sections 5 and 6
- [x] Task: Tests D1 — git-ref discovery (`graphing-tools/diff.test.ts`, `graphing-tools/diff-cli.test.ts`, helper `graphing-tools/diff-fixtures.ts`, Red) — c9b55c7
    - Evidence: 1c85809 test(diff) Red — 46 tests; counts in measure/runs/git_diff_mode_20260716/mid-red-26e914d.log; `bun run typecheck` pass; EXISTING_SET 309 pass, 0 fail
    - Evidence: 1c85809 added the Red tests; c9b55c7142187a930f07ac5e7c7788e2118ec619 fixed CLI-4 to compare Phase 1 fields and pin `renamedFrom`.
    - [x] Add: valid ref returns changed file list from `git diff -z --name-status -M --relative` — 1c85809
    - [x] Add: D1-1 — `--json` fields: `ref`, `committed`, ordered `files` with `path` and `gitStatus` only, `renamedFrom` on the rename target, `unknown`, `ignored` — 1c85809
    - [x] Add: `--committed` switches to `<ref> HEAD` comparison — 1c85809
    - [x] Add: deleted files appear with status `removed` — 1c85809
    - [x] Add: rename entries map the old path to `removed` and the new path to `added` with `renamedFrom` — 1c85809
    - [x] Add: non-TS changes counted as ignored — 1c85809
    - [x] Add: invalid ref exits 2 with actionable message — 1c85809
    - [x] Add: non-git directory exits 2 with a distinct message (`rev-parse --is-inside-work-tree` check) — 1c85809
    - [x] Add: D1-11 — missing DB and unknown project root exit 2 with distinct messages — 1c85809
    - [x] Add: D1-12 — shell-safety ref causes no side effect — 1c85809
    - [x] Add: D1-13 — read-only in both modes (DB hash and mtime unchanged, no sidecars) — 1c85809
    - [x] Add: `graphing-tools/diff-cli.test.ts` main()-level exit-code tests, modeled on `graphing-tools/benchmark-cli.test.ts` (usage error returns 2) — 1c85809
    - [x] Add: ARC-1 — git helper move with no shell calls; ARC-2 — `readonly: true` in `handleDiff` — 1c85809
- [x] Task: Implement D1 git-ref discovery (Green) — b8357a77ea8f016f9d42852db859b0cfc0de5d2e
    - [x] Move `runGit` and `resolveGitRef` verbatim to `graphing-tools/git.ts`; `verify.ts` imports them (no behaviour change; unchanged verify tests prove the move) — 8846802
    - [x] Add `graphing-tools/diff.ts` with quoted-argv git invocation (no shell interpolation), project-root cwd, and `resolve(projectRoot, rel)` mapping — b8357a7
    - [x] Register the verb in `contract.ts` (`Subcommand`, args interface, `ParsedArgsHints`, `ParsedArgs`), add the strict parser and usage constant in `cli.ts`, and add the handler, `case`, help branch, and Commands list in `repo-graph.ts`, including the usage-error catch for `diff` (maps to exit 2); open the DB with `{ readonly: true }` — b8357a7
    - Evidence: helper move 8846802785c740c90b534f5361ac25ce4b0e232c; diff implementation b8357a77ea8f016f9d42852db859b0cfc0de5d2e; generated facts ef0355c0096f190fcfbe29dba374726ad905271e.
- [x] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md) — 4049488
    - Evidence: verify-notes.md, 4049488 (mechanical; no human sign-off)

---

## Phase 2 — Change Classification (D2) [checkpoint: a24548c]

- [x] Task: Tests D2 — classification (`graphing-tools/diff-classify.test.ts`, Red) — b5e2dd6
    - Evidence: 0a5d6b5 test(diff) Red — failing-first results in measure/runs/git_diff_mode_20260716/mid-red-7c400e8.log; `bun run typecheck` pass; Phase 1 files 46 pass; EXISTING_SET 309 pass, 0 fail
    - Evidence: r2 tests: b5e2dd6 — failing-first results in measure/runs/git_diff_mode_20260716/mid-red-89ab254.log; `bun run typecheck` pass; Phase 1 files 46 pass; EXISTING_SET 309 pass, 0 fail
    - [x] Add: a file that git lists as added and that has no DB nodes classifies `added`
    - [x] Add: D2-2 — gone from disk with no DB nodes counts into `unknown` with no entry
    - [x] Add: a rename reports the old path as `removed` and the new path as `added` with `renamedFrom`
    - [x] Add: D2-8 — rename target with DB nodes classifies `modified` with `renamedFrom` and null `scan-current` counts
    - [x] Add: D2-3 — deleted file classifies `removed` with former node and edge counts from the DB oracle
    - [x] Add: edited function that adds one line yields `modified` with correct per-node added/removed/changed counts
    - [x] Add: a body edit that keeps the line count and the JSDoc is not detected as `changed`
    - [x] Add: scan-current file reports null counts with reason `scan-current`
    - [x] Add: over-budget files report null counts with reason `over-budget`, and the message lists the skipped files
    - [x] Add: D2-10 — over-budget closure exits 2, names the budget, and leaves stdout empty
    - [x] Add: classification performs no DB writes (assert DB mtime unchanged)
    - [x] Add: `--json` output matches the Phase 2 schema fields
- [x] Task: Implement D2 classification (Green) — r2: baedb9ba6a4d291ac00ef8aeb783c982d5dc5cc9
    - [x] Compare DB nodes against a fresh in-memory `scanProject` parse; never persist
    - [x] Apply the `changed` definition (line span, `summary`, `documentation`, `tags`); count only edges whose source node belongs to the changed file, keyed with `edgeKey` (export it from persistence.ts); D3 seeds are file paths and D3 reads the DB node ids (no node ids kept in D2)
    - [x] Apply the null-count rules (`scan-current`, `over-budget`, `unsafe-path`); count only parsed files in the closure budget
    - [x] Emit human summary table and `--json` report
    - Evidence: initial implementation `be1fc38a03f988b91423f8744e9273477a44cdf8`; r2 `baedb9ba6a4d291ac00ef8aeb783c982d5dc5cc9`; targeted D2 (21 pass); Phase 1 and 2 (67 pass); EXISTING_SET (309 pass); FULL (1163 pass, 7 skip, 0 fail).
- [x] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md) — 900adb8
    - Evidence: verify-notes.md, 900adb8; mechanical, no human sign-off

---

## Phase 3 — Blast Radius & Staleness Guard (D3, D4) [checkpoint: 1defba0]

- [x] Task: Tests D3 — blast radius (`graphing-tools/diff-blast.test.ts`, Red) — 349c4e0b34dfbf5f3fc4bcba54b13d4e9f243c66
    - Evidence: 349c4e0 test(diff) Red — failing-first results in measure/runs/git_diff_mode_20260716/mid-red-d51896d.log; `bun run typecheck` pass; Phase 1 and 2 files 67 pass, 0 fail; EXISTING_SET 309 pass, 0 fail
    - [x] Add: default one-hop dependents grouped by file, sorted by dependent count desc then path asc — 349c4e0
    - [x] Add: `--depth 3` transitive output equals `repo-graph affected` output for the same files and depth — 349c4e0
    - [x] Add: D3-3 — removed files list their former importers — 349c4e0
    - [x] Add: D3-4 — added files report `dependentCount` 0 with no self-entry — 349c4e0
    - [x] Add: `--scope` filters reported dependent files by path prefix and never filters changed files — 349c4e0
    - [x] Add: test-file dependents listed separately from source dependents via `isTestFile` — 349c4e0
    - [x] Add: `--depth` above 10 clamps to 10 with one stderr warning — 349c4e0
    - [x] Add: D3-8 — scan-current file still computes its blast radius — 349c4e0
    - [x] Add: D3-9 — closed `--json` contract (exact key sets) — 349c4e0
- [x] Task: Tests D4 — staleness guard (`graphing-tools/diff-guard.test.ts`, Red) — 08147af (initial Red 349c4e0; r2 fixture dd44db9)
    - Evidence: 349c4e0 test(diff) Red — failing-first results in measure/runs/git_diff_mode_20260716/mid-red-d51896d.log; `bun run typecheck` pass; Phase 1 and 2 files 67 pass, 0 fail; EXISTING_SET 309 pass, 0 fail
    - Evidence: r2 test dd44db9 fixes D4-4 fixture; Green rerun: 20 pass, 0 fail.
    - Evidence: r3 tests 08147af pin unsafe paths out of D4 (T7 to T10); failing-first results in measure/runs/git_diff_mode_20260716/mid-red-7e470d1.log
    - Evidence: r3 targeted rerun: 20 pass, 4 fail, 24 tests; the four T7-T10 failures show the reviewed unsafe-read defect.
    - [x] Add: stale file triggers the stderr warning with real counts — 349c4e0
    - [x] Add: `--strict` exits 1 when any changed file is stale — 349c4e0
    - [x] Add: D4-3 — added/removed/`unknown` only with `--strict` exits 0 and empty stderr — 349c4e0
    - [x] Add: scan-current file warns with null counts (`scan-current`) and `--strict` does not exit 1 for it — dd44db9
    - [x] Add: warning text includes the `repo-graph update` remediation command — 349c4e0
- [x] Task: Implement D3 + D4 (Green) — 1a46fc6e3e88e43ade14c040fedd9613ab2f6aa6
    - [x] Reuse `computeAffected` per changed file with grouping, sorting, depth clamp, scope filter, and `isTestFile` split; derive D4 from D2 classification and cache reach-table readiness once per run — 1a46fc6e
    - Evidence: r1 a02a6cd; r2 baedb9b; r3: 1a46fc6e3e88e43ade14c040fedd9613ab2f6aa6. Phase 3 targeted tests 24 pass, 0 fail; Phase 1 and 2 tests 67 pass, 0 fail; EXISTING_SET 309 pass, 0 fail; FULL 1187 pass, 7 skip, 0 fail.
- [x] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md) — 55163b2
    - Evidence: verify-notes.md, 55163b2; mechanical, no human sign-off

---

## Phase 4 — Acceptance & Hardening [checkpoint: f53ec6c]

- [x] Task: Run full acceptance criteria from spec.md against this repo (receipt R1 — scratch-clone smoke) — beeb58c
    - Evidence: scratch clone changed `graphing-tools/paths.ts`; `diff <db> HEAD --json` reported `modified`, nodes `{added: 0, removed: 0, changed: 2}`, and edges `{added: 3, removed: 3}`.
- [x] Task: Performance check — 50-commit ref, ≤500 changed files, < 30s (receipts R2, R3) — beeb58c
    - Evidence: `HEAD~50` returned 93 files in 2.92 s; database SHA-256 stayed `c765d472b7445d91df99264072d611104727f1514d275c3e716cafd957c3fa34`.
- [x] Task: Tests DOC-1 — docs contract (`graphing-tools/diff-docs.test.ts`, Red) — 7372c93
    - Evidence: committed Red test `7372c9329feef64457cfc52db12a8c402d0701c1`; initial run had 0 pass, 11 fail as expected (measure/runs/git_diff_mode_20260716/mid-red-ee76a93.log).
- [x] Task: Full test suite + lint green (`bun run check`, receipt R5); compiled-binary receipt R4; commit the regenerated `measure/generated/architecture.json`; update `README.md`, `graphing-tools/README.md` (verb text, schema section, Exit Codes, literal-prefix `--scope` note), and `.agents/skills/build-graph/SKILL.md` (including the baseline statement for `--help`/README text) — c6bf593
    - Evidence: c6bf593, receipts in verify-notes.md ee5bc5c
    - Evidence: docs and regenerated architecture committed as `c6bf593` (`docs(diff): document the repo-graph diff verb`); DOC-1 11/11, Phase 1–3 91/91, EXISTING_SET 309/309, full suite 1198 pass/7 skip/0 fail. `bun run check` reached doctor but failed because it regenerates `measure/generated/architecture.json` before doctor checks the uncommitted generation.
    - Evidence: compiled binary returned 0 for valid `HEAD~1`, 2 for `no-such-ref`, and 2 for `--bogus` at `beeb58c`.
    - Evidence: r2 docs fix: 308cb6d9efaad657486e4ba7843dfd1150bb01a5.
- [x] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md) — ee5bc5c
    - Evidence: verify-notes.md, ee5bc5c; mechanical, no human sign-off
