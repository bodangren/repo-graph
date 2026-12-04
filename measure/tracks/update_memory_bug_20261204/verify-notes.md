# Verification notes: update memory bug

## Phase 1 — Investigation

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `d365ea6`. The strategy commit is `65705b0` with log `7da25cc`.
The investigation report is `measure/runs/oom_update_20261204/investigation.md` (commit `b76f5e2`).
Scratch copies exist under `/home/daniebo/.cache/repo-graph-scratch/oom-update/`.
Nothing was written into the worktree (reads only; the DB copies live in scratch).

| Check | Result | Receipt |
|---|---|---|
| Investigation report exists | Pass | `measure/runs/oom_update_20261204/investigation.md` at `b76f5e2` |
| 1-file probe re-run (installed binary, 4G cap, scratch DB copy) | Pass | Exit 0; `mode: incremental`; 8 files scanned, 2 affected; peak 234,960 kB (229 MiB); report says 232,836 kB (227 MiB) |
| 3-file probe re-run (installed binary, 4G cap, scratch DB copy) | Pass | Exit 0; `mode: incremental`; 23 files scanned, 15 affected; peak 462,992 kB (452 MiB); report says 452,212 kB (442 MiB) |
| Strategy file exists with sections 1 to 20 | Pass | All 20 `##` headings present, 1 to 20 in order |
| Spec and plan hold amendments P1 to P8 | Pass | P1 strategy task `[x]` with `65705b0` and the log path; P2 ceiling note in Phase 1; P3 `update-memory.test.ts` with FX-M1, M1-M6, MU1-MU6; P4 additive fields plus `updateFiles` stays; P5 `memory-guard.test.ts` with G1-G7, MU6-MU10, `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS`; P6 validation table, stage strings, JSON shape; P7 DOC-1 plus R1-R4; P8 ceiling default, flat transient plus capped snapshot, owner-cap hook; RA-1, RA-3, RA-4, RA-6, RA-8, RA-12 one line each in spec |
| `test-strategy.md` untouched by the amendment commit | Pass | `git diff --stat` of `d365ea6` shows only `spec.md` and `plan.md` |

Notes on the rows. Both probes ran through heavy-run with `HEAVY_MEMORY_MAX=4G` from the worktree, on fresh copies of `graph-4g-installed.db`. The peaks sit within 10 MiB of the report values. The `heavy-run.sh` null-byte warnings are wrapper noise; both runs exit 0. The 7-file fallback and the full scan were not re-run here; they are Phase 4 receipts (R1, R2).

Results match the Phase 1 plan. No row failed, none skipped.

## Phase 2 — Fix the unbounded growth

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `36caa43` (spec fix on top of `190ecde`). Green HEAD is `a4345e9`.
Nothing was written into the worktree (reads only; every DB copy lives in scratch).
Large runs went through `TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "<cmd>"`.
Each receipt used a fresh copy. The 7 incident files are the investigation list (`user-signin-form.tsx`, `lib/env.ts`, `routes/auth/index.ts`, `auth/src/index.ts`, `context.ts`, `runner.ts`, `tables.ts`).

| Check | Result | Receipt |
|---|---|---|
| R1 7-file update on a fresh DB copy with HEAD source | Pass | Exit 0; peak 581,980 kB (568 MiB) under 1 GB; wall 5:52.65; `mode: full-rescan`; `fallbackReason: affected-closure-too-large`; `benchmark.batches: 23`; `benchmark.maxActiveProjects: 1`; `benchmark.rowCounts: nodes 170,864, edges 229,568, files 6,050`; `PRAGMA integrity_check: ok`; counts match the base DB (170,864 nodes, 229,568 edges); Green measured 583,908 kB |
| R2 full scan of the monorepo into a new scratch DB | Pass | Exit 0; peak 2,005,948 kB (1,959 MiB) under 3 GB; wall 1:35.54; `PRAGMA integrity_check: ok`; nodes 169,359, edges 229,699, files 6,052; batch 20 RSS 318 MiB, batch 200 RSS 341 MiB (increase 23 MiB); Green measured 1,947,680 kB with the same row counts |
| R3 ceiling with `REPO_GRAPH_UPDATE_MAX_FILES=32` | Pass | Exit 4; stderr `update closure exceeds REPO_GRAPH_UPDATE_MAX_FILES=32; run repo-graph scan`; DB sha256 `407d17ff08744ca11c605ffbdd2b9aebf4711e9fa3509f8a41fa2cc741a97329` unchanged; mtime unchanged; the small project holds a hub with 40 importers (41 files); with the default owner cap the hub stays in budget (exit 0), so the run adds `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS=8` to force the fallback, the same hook as M6 |
| R4 1-file update on a fresh DB copy | Pass | Exit 0; peak 253,156 kB (247 MiB) near 230 MiB; wall 0:03.78; `mode: incremental`; 8 files scanned, 2 affected; `benchmark.batches: 1`; `benchmark.maxActiveProjects: 1`; no regression against the 227 MiB report value |
| R5 scan of this repository with pre-change code (95cb7e0) and HEAD code | Pass | Both exit 0 on the same target tree; pre: 7,626 nodes, 9,895 edges, 121 files, 64,147 reach rows; HEAD: 7,626 nodes, 9,895 edges, 121 files, 64,147 reach rows; no difference |

Notes on the rows. R1 command: `/usr/bin/time -v timeout -k 10 900 bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts update <fresh verify2-r1.db> <7 absolute incident paths> --json` with output to `verify2-r1.json`. R2 command: `/usr/bin/time -v timeout -k 10 1500 bun .../repo-graph.ts scan /home/daniebo/Desktop/rama-worktrees/reading-standard-base <new verify2-r2.db>`. R2 differs from the 170,864 and 229,568 pre-fix counts because the worktree changed since: the file count moved from 6,050 to 6,052, and Green R2 holds the same 169,359 and 229,699 values. R3 first ran with only the ceiling and exited 0; the ceiling guards only the fallback path, so the receipt records the honest form with the owner-cap hook. R5 used `git archive 95cb7e0` into `verify2-r5/pre` with `node_modules` symlinked from HEAD; both scans targeted the HEAD tree. The `heavy-run.sh` null-byte warnings on R1 and R4 are wrapper noise; both runs exit 0.

Results match the Phase 2 plan. No row failed, none skipped.
