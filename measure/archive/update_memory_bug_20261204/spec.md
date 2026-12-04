# Update Memory Bug — spec

## Overview

On 2026-12-04 at 06:40:56 the kernel OOM killer stopped a repo-graph process with 12.3 GB RSS (about 9 GB more in swap, 100 GB virtual).
It ran `repo-graph update ./graph.db` with 7 files in the Reading Advantage monorepo worktree `/home/daniebo/Desktop/rama-worktrees/reading-standard-base`, outside heavy-run.sh, for 16 minutes.
The memory pressure also stopped the user desktop session and restarted the OpenChamber service.
Daniel (Task 2026-12-04) said: find why it grew to 12 GB and fix it.
A graph utility should not exhaust memory unless it keeps the whole repo DB in memory or has a leak.

## Requirements

- R1: The root cause is found and written in plain words with measurements.
- The investigation report is `measure/runs/oom_update_20261204/investigation.md`.
- A Build session writes the report now.
- The report is linked here.
- The root-cause section of this spec is filled from the report by the next edit.
- R2: The fix keeps peak RSS under 1 GB for an incremental update of the 7 files above on the monorepo graph.
- The fix keeps peak RSS under 3 GB for a full scan of the monorepo.
- Both values are measured inside heavy-run.sh.
- R3: A regression test measures peak RSS of the verb in a child process and fails above its limit.
- The test runs on a generated project that reproduces the growth.
- The test design is in the investigation report.
- R4: The binary holds a hard memory guard.
- The guard is a soft limit on process RSS.
- The default and the environment variable come from the investigation report.
- The proposal is `REPO_GRAPH_MAX_RSS_MB` with default 4096.
- The guard is checked during scan, update, and the other long verbs.
- When RSS passes the limit, the process stops with a clear error message that names the limit and the variable.
- The stop uses exit code 4 unless the report finds a better one.
- The stop leaves no half-written database (atomic persistence stays).
- R5: Docs state the guard and the variable.
- The docs are `README.md`, `graphing-tools/README.md`, and the build-graph skill.
- R6: The installed binary at `~/.local/bin/repo-graph` is rebuilt and reinstalled after the fix.
- The build runs as `bun run build` through heavy-run.
- The install copies `./bin/repo-graph` to `~/.local/bin/repo-graph`.
- A smoke test follows the install.
- D1: The update fallback never builds a monolithic project.
- When the closure exceeds the owner cap, the update still runs in bounded batches over the closure files.
- The batches use the scanner batch shape: in-memory file system, no type resolution.
- The update persists per batch or through a compact snapshot.
- The 7-file update then peaks under 1 GB.
- Only when the closure exceeds a hard ceiling does the update stop with a clear error.
- The error tells the user to run `repo-graph scan`.
- The stop uses exit 4.
- RA-1: the hard ceiling is `REPO_GRAPH_UPDATE_MAX_FILES` with default 10,000.
- The repo file count is the natural ceiling (6,052 planned files, 7,210 globbed files).
- D2: The full scan stays under 3 GB and clearly below the current 3.03 GiB.
- The transient per-batch Project curve is flat at 280-390 MiB.
- The retained snapshot is capped: the fix persists per batch and releases the snapshot.
- RA-4: the measured peak is the persist stage (3,090 MiB after persist).
- The retained snapshot grows heap 48.9 to 374.9 MiB.
- The snapshot grows external 20.9 to 175.6 MiB.
- RSS moves 351 MiB at batch 20 to 977 MiB at batch 200.
- The post-fix receipt holds the curve: RSS at batch 200 is at most RSS at batch 20 plus 150 MiB.
- D3: The memory guard follows the report.
- The helper is `checkMemoryBudget(stage)`.
- The variable is `REPO_GRAPH_MAX_RSS_MB` with default 4096.
- `0` or `off` disables the guard.
- RA-8: an invalid `REPO_GRAPH_MAX_RSS_MB` is a usage error with exit 2 and `Usage:` text.
- The check lives in `main()` because the wrapper maps a thrown Usage error to 3.
- The stop uses exit 4.
- The message is `memory budget exceeded at <stage>: RSS <n> MiB > limit <m> MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope`.
- The guard runs before the next batch and before the persist transaction opens.
- No half-written database remains.
- The guard runs in `extractProjectGraph` per batch, in `runBoundedUpdate` and the fallback after project load, after `scanProject` and before the reach rebuild, in `handleScan` per batch, and in `affected` and `impact` per depth level.
- D4: The regression test samples `/proc/<pid>/status` `VmHWM` of a child process every 50 ms.
- No cgroup is needed.
- The test asserts exit 4 plus the message with `REPO_GRAPH_MAX_RSS_MB=64`.
- With the default limit the test asserts exit 0 and a peak below the ceiling.
- The test project holds a hub file whose fan-in exceeds a tiny test budget.
- The test lowers the owner cap through an environment variable or an options parameter.
- RA-6: the owner-cap hook is `REPO_GRAPH_MAX_RELATIONSHIP_OWNERS` (child test) and `closureBudget.maxRelationshipOwners` (in-process).
- RA-12: the additive result fields are `benchmark.batches`, `maxActiveProjects`, and `memoryLimitMiB`.
- D5: The dead legacy path `updateFiles` (`update.ts:125`, no callers) is deleted only if nothing imports it.
- RA-3: `updateFiles` is NOT deleted (three test files import it), so the D5 condition fails and it stays.
- No other refactor is included.

## Acceptance criteria

1. Update of the 7 files on a copy of the monorepo graph.db under a 4G cap shows peak RSS under 1 GB (receipt).
2. Full scan of the monorepo under a 4G cap shows peak RSS under 3 GB (receipt).
3. The regression test fails on the pre-fix code and passes after the fix.
4. A run with `REPO_GRAPH_MAX_RSS_MB=200` on a large input stops with the clear error and exit 4 and leaves the database unchanged.
5. All existing tests pass.
6. The installed binary carries the fix.

## Out of scope

- Schema changes stay out of scope.
- A streaming rewrite of the whole scanner beyond the root cause stays out of scope.
- Sessions of other projects stay out of scope (the PM tells them to use heavy-run).

## Root cause

In plain words: the whole repo is loaded into one ts-morph Project.

The 7-file change set touches hub files, so the reverse-importer closure exceeds the owner cap.
The cap is `maxRelationshipOwners` 256 (`contract.ts:399-403`).
The capped 7-file probe stops at affected 262 and scanned 468, with `withinBudget: false`.
The capped discovery stops at 468 scanned and 262 affected files; the full reverse-importer closure of the 7 files is 621 files.
The full reverse-importer closure contains 621 files; the owner cap triggers bounded batching but does not truncate the rescan.

`runUpdate` then takes the `runFullScanUpdate` fallback (`update.ts:344-360`, `update.ts:487`).
The fallback calls `ensureFullProject` (`update.ts:581-589`).
The monorepo has no root `tsconfig.json`, so the fallback builds one type-checking Project over all 7,210 TypeScript files.
It then scans, persists, and rebuilds the whole reach table in one process.
Nothing is released between phases.

The single in-memory program is the unbounded growth.
Peak RSS is 3.86 GiB under a 4G cap and 5.83 GiB under a 6G cap.
The run never finishes.
With no cap it reached 12.3 GB RSS plus about 9 GB swap.
The instrumented run died inside `ensureFullProject`, before scan and before persist.

The bounded path is healthy.
A 1-file update peaks at 227 MiB and a 3-file update at 442 MiB.
A full scan completes in 1:43 at 3.03 GiB peak, with 220 batches of 280-390 MiB each.
About 2.7 GB therefore accumulates across batches.
The strategy role must find what accumulates.

Source: `measure/runs/oom_update_20261204/investigation.md` (commit b76f5e2).
