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
