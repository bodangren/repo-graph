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

## Phase 3 — Memory guard

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `1a5aac7`. Green HEAD is `a6d2fc4`.
Nothing was written into the worktree (reads only; every DB copy lives in scratch).
Large runs went through `TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "<cmd>"`.
Small runs used HEAD source directly: `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts ...`.
The small project holds a hub plus 39 leaves (40 files) under `/home/daniebo/.cache/repo-graph-scratch/verify3-guard/repo`, scanned into `guard.db`.
Each receipt used a fresh copy. Monorepo DB copies come from `graph-4g-installed.db`.

| Check | Result | Receipt |
|---|---|---|
| (a) default limit: small scan and 1-file monorepo update pass | Pass | Scan exit 0; peak 282,608 kB (276 MiB); wall 0:00.60; 41 nodes, 40 edges. Update exit 0; peak 256,712 kB (251 MiB); wall 0:03.77; `mode: incremental`; 8 scanned, 2 affected; `benchmark.memoryLimitMiB: 4096` |
| (b) `REPO_GRAPH_MAX_RSS_MB=64` scan of the small project | Pass | Exit 4; stdout empty; stderr `memory budget exceeded at scan-batch: RSS 160 MiB > limit 64 MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope`; peak 163,732 kB (160 MiB); wall 0:00.26; no database file left behind |
| (c) the same stop with `--json` on the small DB | Pass | Exit 4; stdout `{"error":{"code":"memory-budget","stage":"update-load","rssMiB":138,"limitMiB":64}}`; stderr `memory budget exceeded at update-load: RSS 138 MiB > limit 64 MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope`; peak 141,124 kB (138 MiB); wall 0:00.22; DB sha256 unchanged; no `-journal`/`-wal`/`-shm` |
| (d) `REPO_GRAPH_MAX_RSS_MB=200` on the 7-file incident update | Pass | Exit 4; stage `scan-batch`; stderr `memory budget exceeded at scan-batch: RSS 365 MiB > limit 200 MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope`; stdout `{"error":{"code":"memory-budget","stage":"scan-batch","rssMiB":365,"limitMiB":200}}`; peak 374,668 kB (366 MiB); wall 0:03.13; DB sha256 `5392d0d1fa2525eeba0e4deb2d96c9b37ff20770e3e476dc55e9ea2ba3817057` unchanged; no journal |
| (e) `0`, `off`, `OFF` disable; empty means unset | Pass | `0`, `off`, `OFF`: exit 0, `memoryLimitMiB: null`. Empty value: exit 0, `memoryLimitMiB: 4096` |
| (f) invalid values are usage errors | Pass | `abc`, `-1`, `64.5`, `64abc`, `1e3`: exit 2 each; stderr starts `Usage: REPO_GRAPH_MAX_RSS_MB must be a positive integer, 0,`; stdout empty each |
| (g) `affected` and `impact` stop at their depth stages | Pass | `affected` exit 4; stderr `memory budget exceeded at affected-depth: RSS 136 MiB > limit 64 MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope`; peak 139,104 kB; wall 0:00.21; stdout empty; DB unchanged. `impact` exit 4; stderr `memory budget exceeded at impact-depth: RSS 137 MiB > limit 64 MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope`; peak 139,608 kB; wall 0:00.21; stdout empty; DB unchanged |
| (h) guard cost on the 1-file update | Pass | Guard on: CPU 3.71 s, wall 0:03.77, peak 256,712 kB. Guard `off`: CPU 3.75 s, wall 0:28.63, peak 250,112 kB, `memoryLimitMiB: null`, exit 0. CPU time differs by 0.04 s, so the guard cost is within noise; the wall gap is machine wait (13% CPU on the `off` run) |

Notes on the rows. (a) update command: `/usr/bin/time -v timeout -k 10 280 bun .../repo-graph.ts update <fresh verify3-a.db> <tables.ts> --json` inside heavy-run. (d) command: `REPO_GRAPH_MAX_RSS_MB=200 /usr/bin/time -v timeout -k 10 600 bun .../repo-graph.ts update <fresh verify3-d.db> <7 absolute incident paths> --json` inside heavy-run; stdout and stderr were split to `verify3-d.out` and `verify3-d.err`. (b) ran scan to a new path so absence of the file proves atomicity; (c), (d), and (g) ran against existing DBs so unchanged sha256 plus missing sidecars prove it. (c) used the update verb because scan has no `--json` flag; the guard contract is verb-independent and the message plus JSON shapes match RA-11.

Results match the Phase 3 plan. No row failed, none skipped.

## Phase 3 fix round

Reviews at `0ed2987` found B1. The fix landed at `79e8d9a` (resolve imports outside the closure like a full scan; check the budget per depth). Reviews at `13a65ab` pass with empty blocking lists. Acceptance P2 and P3 pass at `13a65ab`; the PM light lane waives the adversarial round and the UX browser review.

## Phase 4 — Receipts and install

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `03fb2b1`. Code is unchanged since `13a65ab`. Green docs HEAD is `2c847cd`.
The old installed binary was backed up to `/home/daniebo/.cache/repo-graph-scratch/repo-graph.pre-fix` before the install.
`~/.local/bin/build-graph` was not touched.
Nothing was written into the worktree (reads only; every DB copy lives in scratch).
Large runs went through `TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "<cmd>"`.
Each receipt used a fresh copy of `graph-4g-installed.db`. The 7 incident files are the investigation list (`user-signin-form.tsx`, `lib/env.ts`, `routes/auth/index.ts`, `auth/src/index.ts`, `context.ts`, `runner.ts`, `tables.ts`).

| Check | Result | Receipt |
|---|---|---|
| Build `bun run build` through heavy-run | Pass | Exit 0; `./bin/repo-graph` 106,981,504 bytes, mtime Dec 5 03:53 |
| Install to `~/.local/bin/repo-graph` | Pass | `~/.local/bin/repo-graph` 106,981,504 bytes; sha256 `14e314245bfd1fb86dbdd9f93e93f00974fcbb7ab73dea006cb41d410aad80cf` equals `./bin/repo-graph`; mode executable; `build-graph` still the June binary |
| R1 7-file update with the installed binary | Pass | Exit 0; peak 590,680 kB (577 MiB) under 1 GB; wall 5:27.80; `mode: full-rescan`; `fallbackReason: affected-closure-too-large`; `batches: 23`; `maxActiveProjects: 1`; `memoryLimitMiB: 4096`; rows 170,864 nodes, 229,568 edges, 6,050 files; `PRAGMA integrity_check: ok`; `external-module:` targets 12,458 before and 11,621 after (recorded, no pass rule) |
| R2 full scan with the installed binary | Pass | Exit 0; peak 1,976,832 kB (1,930 MiB) under 3 GB; wall 1:22.56; 220 batches; batch 20 RSS 320 MiB, batch 200 RSS 418 MiB (increase 98 MiB); rows 169,359 nodes, 229,699 edges, 6,052 files; `PRAGMA integrity_check: ok` |
| R3 `REPO_GRAPH_MAX_RSS_MB=200` on the 7-file update | Pass | Exit 4; stderr `memory budget exceeded at scan-batch: RSS 357 MiB > limit 200 MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope`; stdout `{"error":{"code":"memory-budget","stage":"scan-batch","rssMiB":357,"limitMiB":200}}`; peak 367,356 kB (359 MiB); wall 0:02.21; DB sha256 `5392d0d1fa2525eeba0e4deb2d96c9b37ff20770e3e476dc55e9ea2ba3817057` unchanged; mtime unchanged; no `-journal`/`-wal`/`-shm` |
| R4 smoke test of the installed binary | Pass | `command -v repo-graph` gives `/home/daniebo/.local/bin/repo-graph`; sha256 equals `./bin/repo-graph`; `--version` gives `0.1.0`; `--help` works; small-project scan exit 0 (11 nodes, 10 edges); 1-file update exit 0 (`mode: incremental`, `memoryLimitMiB: 4096`); `stats` and `search` exit 0 |

Notes on the rows. R1 command: `/usr/bin/time -v timeout -k 10 900 ~/.local/bin/repo-graph update <fresh verify4-r1.db> <7 absolute incident paths> --json` inside heavy-run with output to `verify4-r1.json`. R2 command: `/usr/bin/time -v timeout -k 10 1500 ~/.local/bin/repo-graph scan <worktree> <new verify4-r2.db>` inside heavy-run with output to `verify4-r2.log`. R3 command adds `REPO_GRAPH_MAX_RSS_MB=200` with stdout and stderr split to `verify4-r3.out` and `verify4-r3.err`. R4 ran the installed binary directly (small inputs, no heavy-run). The `heavy-run.sh` null-byte warnings on R1, R2, and R3 are wrapper noise; the exit codes come from `time`.

Results match the Phase 4 plan. No row failed, none skipped.
