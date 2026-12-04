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

To be filled from `measure/runs/oom_update_20261204/investigation.md` by the next edit.
