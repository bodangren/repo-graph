# Implementation Plan: update memory bug fix

The track fixes the OOM growth in `repo-graph update` and adds a hard memory guard.

---

## Phase 1 — Investigation

Root cause and fix design come first.

- [x] Task: Investigation report (measure/runs/oom_update_20261204/investigation.md by Build session ses_dbee68b67ffeglXjmYA5qyHOP2) with root cause and fix design — b76f5e2
    - Evidence: root cause: fallback builds one ts-morph Project over 7,210 files; see spec Root cause.
- [x] Task: Strategy for the bug track (test-strategy.md by the strategy role) — 65705b0
    - Evidence: measure/tracks/update_memory_bug_20261204/test-strategy.md; measure/runs/update_memory_bug_20261204/strategy-3369281.log.
- Note: the hard ceiling is `REPO_GRAPH_UPDATE_MAX_FILES` (default 10,000); `benchmark.batches` and `maxActiveProjects` are required receipt fields (RA-1, RA-12).
- [x] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md) — 37416d6
    - Evidence: verify-notes.md; mechanical, no human sign-off.

---

## Phase 2 — Fix the unbounded growth

The fix removes the growth found in Phase 1.

- [x] Task: Red Phase 2 — regression test in `graphing-tools/update-memory.test.ts` (FX-M1, M1 to M6; mutations MU1 to MU6) — 9f8e523
    - Evidence: Red tests committed in 9f8e52388bca1a1c35bcf68580b4c4b0ea80c0db; Red run: 2 pass (FX-M1, M3), 5 fail (M1, M2, M4, M5, M6); typecheck clean; EXISTING_SET 682 pass, 0 fail.
    - [ ] FX-M1: fixture control (hub with 301 importers, closure over budget).
    - [ ] M1: child update takes the bounded fallback (exit 0, `batches >= 2`, `maxActiveProjects === 1`).
    - [ ] M2: batch count matches the chunking.
    - [ ] M3: child VmHWM peak below 800 MiB.
    - [ ] M4: 1-file bounded update (`mode: incremental`, `batches === 1`).
    - [ ] M5: static check (`updateFiles` stays, no `ensureFullProject` in the fallback).
    - [ ] M6: ceiling (`REPO_GRAPH_UPDATE_MAX_FILES=32` on a 64-file closure, exit 4, DB unchanged).
- [x] Task: Green Phase 2 — the fix for the unbounded growth — a4345e9
    - Evidence: implementation commit a4345e9c196a6bc40457b5b2dc58a92c42c67448; targeted Red command: 7 pass, 0 fail; EXISTING_SET: 682 pass, 0 fail; FULL: 1446 pass, 7 skip, 0 fail; R1: 583,908 kB peak, 621 files, 23 batches; R2: 1,947,680 kB peak, batch 20 at 326 MiB and batch 200 at 422 MiB.
    - [x] Additive `benchmark` fields: `batches`, `maxActiveProjects`, `memoryLimitMiB` (RA-12).
        - Evidence: a4345e9c196a6bc40457b5b2dc58a92c42c67448.
    - [x] `updateFiles` stays (RA-3).
        - Evidence: a4345e9c196a6bc40457b5b2dc58a92c42c67448.
- [x] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md) — 6892993
    - Evidence: verify-notes.md; mechanical, no human sign-off.

---

## Phase 3 — Memory guard

The binary stops before it exhausts memory.

- [x] Task: Red Phase 3 — guard tests in `graphing-tools/memory-guard.test.ts` (G1 to G7; mutations MU6 to MU10; `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS`) — e2db7c9
    - Evidence: Red tests committed in e2db7c9a86af0047a5977f224c6c44b32e120974; Red run: 1 pass (G4), 12 fail (G1, G2, G3, G5, G5b, G6, G7, S1, S2, S3, S4, S5); typecheck clean; EXISTING_SET 682 pass, 0 fail; Phase 2 file 7 pass, 0 fail.
    - Evidence: Red fix-round tests committed in b5da178f6f65f84ee885ba8bc31c3fa99c1167f1; E1 assertion corrected in 63bf92b94310fefe20ede1a19f0512297153ce9d. The committed Red suite was not edited during Green.
    - [ ] G1: tiny limit stops with exit 4 and the exact message, DB unchanged.
    - [ ] G2: hash, mtime, and file count unchanged after the stop, no sidecar file.
    - [ ] G3: default limit passes with `memoryLimitMiB === 4096`.
    - [ ] G4: `0` and `off` disable the guard with `memoryLimitMiB === null`.
    - [ ] G5: invalid values are usage errors with exit 2 and `Usage:` text; empty string means unset.
    - [ ] G6: unit tests of the parser and of `checkMemoryBudget`.
    - [ ] G7: static check of the guard call sites.
    - [ ] S1: the scan verb stops at the `scan-batch` stage.
    - [ ] S2: the update verb stops at the `update-load` stage.
    - [ ] S3: the affected verb stops at the `affected-depth` stage.
    - [ ] S4: the impact verb stops at the `impact-depth` stage.
    - [ ] S5: every limit band stops with the same message contract.
    - Note: G6 finds the guard module by its exports, so no module name is pinned. The assumed contract: `parseMemoryLimit(raw)` returns MiB or `null` for a disabled guard. `checkMemoryBudget(stage, { limitBytes, readRss })` throws the exact message.
    - Note: `update-scan` and `reach-rebuild` have no cheap live test. The extraction peak RSS (about 166 MiB) sits at or above the RSS at both later sites. Any limit that reaches them stops earlier at `scan-batch`. G7 pins those two call sites.
- [x] Task: Green Phase 3 — guard in scan, update and long verbs — fix round — 79e8d9a
    - [x] Validation table (RA-8, RA-9): unset means 4096; `0` or `off` disables; a positive integer sets the limit; any other non-empty value is a usage error with exit 2; an empty string means unset. Evidence: a6d2fc4; `memory-guard.test.ts` 13 pass, 0 fail.
    - [x] Stage strings (RA-10): `scan-batch`, `update-load`, `update-scan`, `reach-rebuild`, `affected-depth`, `impact-depth`. Evidence: a6d2fc4; `memory-guard.test.ts` G7 passes.
    - [x] JSON error shape (RA-11): stdout holds `{ error: { code: "memory-budget", stage, rssMiB, limitMiB } }`; stderr holds the exact message. Evidence: a6d2fc4; S1 to S5 pass.
    - Evidence: targeted Red 13 pass, 0 fail; Phase 2 tests 7 pass, 0 fail; EXISTING_SET 682 pass, 0 fail; FULL 1459 pass, 7 skip, 0 fail; typecheck, typecheck:compat, lint, generate, doctor passed. R1′ peak 587,337,728 bytes (about 560 MiB), 345.9 s; R3′ exit 4 with the exact message and unchanged database SHA-256.
    - Evidence: fix commit 79e8d9a; targeted Red command 26 pass, 0 fail; EXISTING_SET 682 pass, 0 fail; FULL 1465 pass, 7 skip, 0 fail; typecheck, typecheck:compat, lint, generate, and doctor passed.
    - Evidence: fallback equivalence on the repository scratch copy: nodes 7,756, edges 10,063, files 123, reach 65,608; update-only and fresh-only rows were 0 in all tables. Scan identity matched the 95cb7e0 scanner: SHA-256 a3ad7b1b24fd02c4b3d862a2b84494f20992f6fd011eb7e0f48aa1e5e620e56a; 7,755 nodes and 10,062 edges.
    - Evidence: R1 fix-round update exited 0; peak RSS 590,972 kB; 621 scanned files in 23 batches; maxActiveProjects 1; external-module targets fell from 12,458 to 11,621.
- [x] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md) — c5f7459
    - Evidence: verify-notes.md; mechanical, no human sign-off.

---

## Phase 4 — Receipts and install

Receipts prove the fix on the monorepo and install the binary.

- [x] Task: Receipts R1 (7-file update on the monorepo copy under a 4G cap, peak below 1 GB), R2 (full scan under a 4G cap, below 3 GB, batch-200 curve check), R3 (tiny-limit guard, exit 4, DB unchanged), R4 (binary rebuilt, installed, smoke tested) — 9909fc2
    - Evidence: verify-notes.md Phase 4; installed binary 14e314245bfd1fb86dbdd9f93e93f00974fcbb7ab73dea006cb41d410aad80cf.
- [x] Task: Red Phase 4 — docs contract test `graphing-tools/update-memory-docs.test.ts` (DOC-1) — 1d0be9b
    - Evidence: Red tests committed in 1d0be9bc33817b7a846ad476122eb9a09af7d486; Red run: 1 pass (harness control, by design), 10 fail (guard, ceiling, stages, receipt fields — docs name none of the variables yet); typecheck clean; EXISTING_SET 682 pass, 0 fail; Phase 2 and Phase 3 files 26 pass, 0 fail. Green must edit: README.md, graphing-tools/README.md, .agents/skills/build-graph/SKILL.md (Commands section).
- [x] Task: Docs (README.md, graphing-tools/README.md, build-graph SKILL.md) and the docs test — 2c847cd
    - Evidence: implementation commit 2c847cd45b624ab022e2da6096eec6fae13bee40; `graphing-tools/update-memory-docs.test.ts`: 11 pass, 0 fail.
- [x] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md) — 9909fc2
    - Evidence: verify-notes.md; mechanical, no human sign-off.
