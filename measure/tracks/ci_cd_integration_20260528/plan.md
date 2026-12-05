# Implementation Plan: CI/CD Integration — GitHub Action

The Action reuses the shipped `repo-graph diff <db> <git-ref>` verb against the base ref; no new diff command is added and `graphing-tools/diff.ts` stays untouched. Testable logic lives in `graphing-tools/action-*.ts` with a fake GitHub client and injected env, so tests run offline. The thin entrypoint lives in `.github/actions/repo-graph-action/`.

Memory rule: every build or scan on a large input goes through TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "<cmd>".

---

## Phase 1 — Action core: inputs and report

- [x] Task: Test strategy — `measure/tracks/ci_cd_integration_20260528/test-strategy.md` and `measure/runs/ci_cd_integration_20260528/strategy-e92cc92.log` (strategy commit 120bdbc8d0f6109ab6b2dc3c2690b461a0493850) — 120bdbc
- [x] Task: Red Phase 1 — `graphing-tools/action-inputs.test.ts` and `graphing-tools/action-report.test.ts` (a0a94008f1e00d0014aac0f8d268bccefea06704; plan evidence ac2a87bde0409ea460f964af02a72fea5d96147e) — a0a9400
    - Evidence: Red tests at `a0a94008f1e00d0014aac0f8d268bccefea06704`; all 18 fail with the named missing-module error (IN-1 to IN-7, RP-1 to RP-11; falsifiers MU1 to MU12 per test-strategy.md section 8).
    - Inputs [x]: all six inputs; each default; empty string; `true` and `false`; hyphenated `INPUT_` keys (`INPUT_BASE-REF`); unknown keys ignored. Match and no-match cases for `critical-paths` globs [x].
    - Report [x]: zero totals; per-file counts; a file with null counts and `deltaReason` (renders `n/a`, never sums); a missing `blastRadius`; a warnings list; the marker at the start; a 60,000-character truncation; a Windows path. One fixture object matches the diff JSON shape [x].
    - Inputs: all six inputs; each default; empty string; `true` and `false`; hyphenated `INPUT_` keys (`INPUT_BASE-REF`); unknown keys ignored. Match and no-match cases for `critical-paths` globs.
    - Report: zero totals; per-file counts; a file with null counts and `deltaReason` (renders `n/a`, never sums); a missing `blastRadius`; a warnings list; the marker at the start; a 60,000-character truncation; a Windows path. One fixture object matches the diff JSON shape.
- [x] Task: Green Phase 1 — `graphing-tools/action-inputs.ts` (read and validate `INPUT_*` from an injected env, `globToRegexSource` matcher) and `graphing-tools/action-report.ts` (`buildImpactReport(report, options)` over a local `DiffReportJson` type; `diff.ts` stays unchanged) — implementation c89846817b6c20095af6055722e67d9d59ecbdf3 — c898468
- [x] Task: Red Phase 1 fix round — report neutralisation tests (RP-9 rewrite, RP-12 to RP-17) — fda7a5dd925d65235e2f4927ac2ffbbb3a54c1f6 — 6b734129f613e2be5dd375b24f33e29f8f47fa94 — fda7a5d
    - Evidence: Red fix-round tests at `fda7a5dd925d65235e2f4927ac2ffbbb3a54c1f6`; RP-9 rewritten (the one permitted assertion change: Review A B1 and Review B F2 — the flawed backslash-before-backtick form no longer passes) plus RP-12 to RP-17; Red command 17 pass, 7 fail with every failure in `graphing-tools/action-report.test.ts`; `bun run typecheck` green; EXISTING_SET 372 pass; FULL 1509 pass, 7 skip, 7 fail.
    - [x] RP-9 rewrite: hostile paths render inert (longer delimiter run, backslash neutralisation, control escapes)
    - [x] RP-12 to RP-14: warnings neutralised, CR and control characters escaped, details block renders
    - [x] RP-15 to RP-17: unknown outputs, no duplicate entries, exact cap boundary and arithmetic
- [x] Task: Green Phase 1 fix round — report neutralisation — implementation 4b967240d90d14827e56116aff073415f66288a9 — 4b96724
    - [x] Neutralise paths and warnings (longer delimiter runs, visible control escapes, backslash rule)
    - [x] Unknown outputs, affected-list dedup, details render, cap boundary
    - Evidence: `graphing-tools/action-report.ts` and `graphing-tools/action-inputs.ts`; implementation commit `4b967240d90d14827e56116aff073415f66288a9`; targeted Red command 24 pass, 0 fail.
- [x] Task: Red Phase 1 fix round 2 — leading-star matcher, warning pipe, notice separation tests (IN-8, RP-18, RP-19) — d12dec65e0fd3b5c0a7b88dc58ef06c754aa516d — d12dec6
    - Evidence: Red fix-round-2 tests at `d12dec65e0fd3b5c0a7b88dc58ef06c754aa516d` (d12dec6); IN-8 (leading-star exact pairs plus a naive recursive differential over thousands of pattern/path combinations), RP-18 (pipe-escaped warnings keep the details table at five columns), RP-19 (truncation notice on its own paragraph after a blank line); Red command 24 pass, 3 fail with every failure in the two new-test files; `bun run typecheck` green; EXISTING_SET 372 pass; FULL failures only in the two test files.
- [x] Task: Green Phase 1 fix round 2 — leading-star matcher, warning pipe, notice separation — implementation 1582f317e680e814512fcb1972de5dc4949c9e05 — 1582f31
    - Evidence: `graphing-tools/action-inputs.ts` seeds the `star` token at position zero; `graphing-tools/action-report.ts` escapes warning pipes and separates truncation notices. Implementation commit `1582f317e680e814512fcb1972de5dc4949c9e05`; targeted 27 pass; EXISTING_SET 372 pass; FULL 1519 pass, 7 skip, 0 fail; typecheck, compatibility typecheck, lint, generate, and doctor pass. Scratch mutations fail IN-8, IN-5/IN-8, RP-18, and RP-19. F4 adversarial glob: 18.6 ms.
- [x] Task: Measure - User Manual Verification Phase 1 fix round 2 (Protocol in workflow.md) — 0e8242823dbbf478e9fc9f583db7435ff9b404ff — 0e82428
    - Evidence: verify-notes.md; mechanical, no human sign-off.
- [x] Task: Measure - User Manual Verification Phase 1 fix round (Protocol in workflow.md) — 164e60008d0d6f4a0fa7b68c67c374feb30be4c2 — 164e600
    - Evidence: verify-notes.md; mechanical, no human sign-off.
- [x] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md) — 7ecec28ddddd084df94fe71ba124f090e7240bdf — 7ecec28
    - Evidence: verify-notes.md; mechanical, no human sign-off.

---

## Phase 2 — Comment upsert and run logic

- [x] Task: Red Phase 2 — `graphing-tools/action-github.test.ts` (fake client: `listComments`, `createComment`, `updateComment`; create, update, no match, pagination) and `graphing-tools/action-run.test.ts` (same-repo head comment path; fork head skip plus job summary; cache hit with no base scan; cache miss with base scan; critical-path match calls the injected `setFailed`; no match succeeds) — c44af52fd5490cc56510e87c7ffd547d8cc91eb1 — c44af52
    - Evidence: Red tests at `c44af52fd5490cc56510e87c7ffd547d8cc91eb1` — c44af52; GH-1 to GH-6, RUN-1 to RUN-12, OUT-1 to OUT-3; falsifiers MU13 to MU25 per test-strategy.md section 9. Red command 0 pass, 37 fail with every failure the named missing-module error; `bun run typecheck` green; EXISTING_SET 372 pass; FULL failures only in the two new files.
- [x] Task: Green Phase 2 — `graphing-tools/action-github.ts` (`GitHubClient` with `listComments`, `createComment`, `updateComment`; `upsertComment(client, marker, body)`) and `graphing-tools/action-run.ts` (`runAction(deps)` with injected env, client, CLI runner, file reader, and `setFailed` callback) — implementation 26a2a4b4626bda6fa813e1b824e82e281625493a — 26a2a4b
    - Evidence: `graphing-tools/action-github.ts` and `graphing-tools/action-run.ts`; implementation commit `26a2a4b4626bda6fa813e1b824e82e281625493a`; targeted Red command 37 pass, 0 fail.
    - Gates: EXISTING_SET 372 pass; FULL 1556 pass, 7 skip, 0 fail; typecheck, typecheck:compat, and lint pass. Scratch mutations MU13 to MU25 all fail a named test; no survivors. The real-data probe passes: the posted body equals `buildImpactReport` of the real `diff --json`.
- [x] Task: Red Phase 2 fix round — working directory, base checkout order, author identity, fork summary, stderr, summary write tests — 6c6cc8ef92cb2ecae18e835db821cedf5b675543 — 6c6cc8e
    - Evidence: Red fix-round tests at `6c6cc8ef92cb2ecae18e835db821cedf5b675543` — 6c6cc8e; GH-7, GH-8, rewritten RUN-12, RUN-13 to RUN-17; falsifiers MU26 to MU35 per test-strategy.md section 9.1. Red command 36 pass, 20 fail with every failure a named new-behavior assertion (old tests pass except the one permitted RUN-12 rewrite); `bun run typecheck` green; EXISTING_SET 372 pass; FULL failures only in the two Phase 2 files.
- [x] Task: Green Phase 2 fix round — same behaviours in action-github.ts and action-run.ts — implementation 8710f4d8686edba037d9635c0590b5f289dcba51 — 8710f4d
    - Evidence: `graphing-tools/action-github.ts` and `graphing-tools/action-run.ts`; implementation commit `8710f4d8686edba037d9635c0590b5f289dcba51`; targeted Red command 56 pass, 0 fail.
    - Gates: EXISTING_SET 372 pass; FULL 1575 pass, 7 skip, 0 fail; typecheck, typecheck:compat, and lint pass. Scratch mutations MU26 to MU35 all fail a named test; no survivors. The real-data probe passes in the `apps/x` subdirectory. The base scan reads the base commit, HEAD returns to the head commit, and the posted body equals `buildImpactReport` of the real `diff --json`.
- [x] Task: Measure - User Manual Verification Phase 2 fix round (Protocol in workflow.md) — 799badbe7b99eb04de442e1107e7135028af2a0e — 799badb
    - Evidence: verify-notes.md; mechanical, no human sign-off.
- [x] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md) — bcdd9b36dc648b6f069ed19181e8af026c1bec61 — bcdd9b3
    - Evidence: verify-notes.md; mechanical, no human sign-off.

---

## Phase 3 — Packaging: action, workflow, and wiring

- [x] Task: Red Phase 3 — `graphing-tools/action-contract.test.ts` (action.yml inputs, outputs, and steps; permissions and the fork guard; workflow trigger and timeout; `bun-version: 1.3.14`; build steps run at `${{ github.action_path }}/../../..` before the entrypoint call with one binary path; no YAML scan, no YAML base checkout, no YAML diff step — runAction owns C3 steps 2, 4 to 8 and the YAML owns step 1, the cache restore and save, the build, and the entrypoint call; cache path, scan output, and diff positional are the same `${{ runner.temp }}/repo-graph/base.db`; the entrypoint receives the base sha as `INPUT_BASE-REF` from `github.event.pull_request.base.sha` (PA2); the workflow checks out the PR head at `github.event.pull_request.head.sha`) — 04fa8a8e8fcc80da0feeafce1ba918fccf1ae2e4 — 04fa8a8
    - Evidence: Red tests at `04fa8a8e8fcc80da0feeafce1ba918fccf1ae2e4` — 04fa8a8; AC-1 to AC-12 and EN-1 to EN-9; falsifiers MU60 to MU75 per test-strategy.md section 10. Red command `bun test graphing-tools/action-contract.test.ts` gives 0 pass, 24 fail. Every failure names its cause: missing file, missing module, or missing wiring. `bun run typecheck` green; EXISTING_SET 372 pass; FULL 1575 pass, 7 skip, 24 fail, and every failure sits in the new file.
    - Proof: a scratch reference implementation passes all 24 tests. Scratch mutations MU60 to MU75 each fail a named test, with no survivor.
- [x] Task: Green Phase 3 — `.github/actions/repo-graph-action/action.yml`, the entrypoint (runAction owns C3 steps 2, 4 to 8 and takes the base sha as `INPUT_BASE-REF`), `.github/workflows/repo-graph.yml` (base DB `${{ runner.temp }}/repo-graph/base.db`, build before the entrypoint call with one binary path, no YAML scan, no YAML base checkout, no YAML diff step, PR head checkout pinned to `github.event.pull_request.head.sha`, `bun-version: 1.3.14`), and the tsconfig and lint wiring for the entrypoint directory — 81acaf8c8a309378f2e64b8415f2aa73b158a79b — 81acaf8
    - Evidence: implementation commit `81acaf8c8a309378f2e64b8415f2aa73b158a79b` plus the lint-script follow-up `f3fb4a12be778da50f16d058f220fde22768d554`. Targeted Red command 24 pass, 0 fail; EXISTING_SET 372 pass; FULL 1599 pass, 7 skip, 0 fail; typecheck, compatibility typecheck, lint, generate, and doctor pass. Scratch mutations MU60 to MU75: 16 killed, 0 survived. The real-data probe passes with a stub GitHub server.
- [x] Task: Red Phase 3 fix round — cache order, token isolation, runProcess, Windows binary, top-level catch, double escape, comment id, text tests — 10837e43b8af3c97b1cd600ab3e402b709610f23 — 10837e4
    - Evidence: Red fix-round tests at `10837e43b8af3c97b1cd600ab3e402b709610f23` — 10837e4; AC-4 rewritten to pin the save after the entrypoint and EN-7 rewritten to stop pinning the double escape (the two permitted assertion changes); AC-13 to AC-19 and EN-10 to EN-14 added. Red command 22 pass, 14 fail with every failure a named new-behaviour assertion; `bun run typecheck` green; EXISTING_SET 372 pass; FULL 1597 pass, 7 skip, 14 fail, every failure in `graphing-tools/action-contract.test.ts`. Reference in scratch passes 36 of 36; mutations MU81 to MU91 each die on a named test with no survivor.
- [x] Task: Green Phase 3 fix round — same behaviours in action.yml, entry.ts, the workflow and package.json — 0a3f3b688e7ea5cae3a28d0252d8db4f32595bc6 — 0a3f3b6
    - Evidence: implementation commit 0a3f3b6. Targeted Red command: 36 pass, 0 fail, 197 expect() calls; the process exits 1 because EN-14 restores `process.exitCode` to `undefined` and Bun keeps exit 1 (test defect, reported; the Red reference exits 1 the same way). Phase 1 to 3 action files: 119 pass, 0 fail. EXISTING_SET: 372 pass, 0 fail. FULL: 1611 pass, 7 skip, 0 fail, process exit 1 (same cause). Typecheck, typecheck:compat, lint, and build exit 0; lint warns that eslint ignores `entry.ts`. Mutants MU81 to MU91: 11 killed, 0 survived. Bunfig probe: the rebuilt binary runs no PR preload (marker 0 lines); the no-flag control runs it (1 line). Log: measure/runs/ci_cd_integration_20260528/jr-green-437edf2.log.
- [x] Task: Red Phase 3 fix round r2 — repair the EN-14 exit-code restore — 2ee7d0b2f86e7d503086fdceaf53f2f9cfe6844d — 2ee7d0b
- [x] Task: Measure - User Manual Verification Phase 3 fix round (Protocol in workflow.md) — e0e5b76e4868d61295aa1518d05de2072a75d779 — e0e5b76
    - Evidence: verify-notes.md; mechanical, no human sign-off.
- [x] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md) — 62c3d25cf6e40a6dc9591f5eb1216871ddf79c19 — 62c3d25
    - Evidence: verify-notes.md; mechanical, no human sign-off.

---

## Phase 4 — Docs, receipts, and gates

- [~] Task: Red Phase 4 — `graphing-tools/action-docs.test.ts` (docs contract test for `docs/ci-cd.md` and the README pointer, modeled on `diff-docs.test.ts`) — c198b4ab4217ddf81a28f3051b7a4ab89c2143e8 — c198b4a
    - Evidence: Red tests at `c198b4ab4217ddf81a28f3051b7a4ab89c2143e8` (c198b4a); DOC-1 to DOC-6 with the falsifiers MU42 to MU44, MU92, and MU93 and the new MU94 to MU96 per test-strategy.md section 11. Red command `TMPDIR=/home/daniebo/.cache/repo-graph-scratch CI=true bun test graphing-tools/action-docs.test.ts` gives 0 pass, 24 fail, exit 1. Every failure names its cause: the missing file `docs/ci-cd.md` or the README pointer count. `bun run typecheck` exits 0; `bun run lint` has no error; EXISTING_SET 372 pass, 0 fail; FULL 1611 pass, 7 skip, 24 fail, and every failure sits in `graphing-tools/action-docs.test.ts`. The process exits 0 when every test passes, so the file leaves no changed exit code.
    - Proof: the reference copy at `/home/daniebo/.cache/repo-graph-scratch/p4-ref` holds a reference `docs/ci-cd.md` and the README pointer, and all 24 tests pass there with exit 0. The committed copy at `/home/daniebo/.cache/repo-graph-scratch/p4-code` gives 24 named failures and the existing tests pass. Scratch mutations MU42 to MU44, MU92, MU93, MU94, MU95, and MU96 each die on a named test, with no survivor.
- [ ] Task: Green Phase 4 — `docs/ci-cd.md` and the one-line README pointer; then `bun run generate`, commit the regenerated `measure/generated/architecture.json`, `git diff --exit-code measure/generated/`, `bun run check`, `bun test --coverage` (record the per-file line coverage of the four action modules against the 80% advisory receipt), the build, and the receipts
- [ ] Task: Receipts (advisory two-minute run with the command and the number; the 'live runner receipt' later gate: referenced action, real comment, update on synchronize, Windows and macOS — needs a GitHub remote and is not claimed done)
- [ ] Task: Install the built binary and smoke-test the action steps
- [ ] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md)
