# OOM investigation: `repo-graph update` on the Reading Advantage monorepo (2026-12-04)

## Timeline and evidence

- 2026-12-04 06:24:27 ICT: a Green session of the Reading Advantage project ran,
  directly (not inside `heavy-run.sh`, 600 s tool timeout):
  `repo-graph update ./graph.db <7 files>` in
  `/home/daniebo/Desktop/rama-worktrees/reading-standard-base`
  (session `ses_dc11aacffezs6nULEf8Nforr`, model `openai/gpt-6-luna`). The 7 files:
  `apps/reading-advantage/components/user-signin-form.tsx`,
  `apps/reading-advantage/lib/env.ts`, `packages/api/src/routes/auth/index.ts`,
  `packages/auth/src/index.ts`,
  `packages/db/src/legacy-reading-transform/context.ts`,
  `packages/db/src/legacy-reading-transform/runner.ts`,
  `packages/db/src/legacy-reading-transform/tables.ts`.
- About 06:40:56 ICT (16 min later): the kernel OOM killer killed PID 3126090
  (`repo-graph`): anon-rss 12.3 GB, about 9 GB more in swap, total-vm 100 GB.
  The process ran inside `openchamber.service` with no memory cap; the pressure
  restarted OpenChamber and Daniel's desktop.
- The installed binary is `~/.local/bin/repo-graph` (mtime 2026-12-03 03:16,
  `--version` reports `0.1.0`; built by `bun build --compile
  ./graphing-tools/repo-graph.ts --outfile ./bin/repo-graph` per the `build`
  script in `package.json`). Closest repo commit at build time: `62c6623`
  (2026-12-03 03:17). The update path (`graphing-tools/update.ts` 2026-11-30,
  `graphing-tools/incremental.ts` 2026-08-08, `graphing-tools/scanner-core.ts`
  2026-11-30) is identical between the binary build and HEAD, so the binary and
  HEAD share the defect.
- Side observation during this investigation: at 19:55 another session ran
  `build-graph update ./graph.db <6 files>` (the older June binary,
  `~/.local/bin/build-graph`, mtime Jun 25) in the same worktree. It reached
  5.5 GB RSS in 7 min and rebuilt the worktree `graph.db` (1.2 GB became 91 MB
  after 35 min). Same defect family, older binary. This session did not touch
  that run; all repros below ran on scratch copies.

## Reproduction recipe (exact)

Every monorepo run goes through `heavy-run.sh` (systemd scope, no swap):

```bash
cp /home/daniebo/Desktop/rama-worktrees/reading-standard-base/graph.db \
   /home/daniebo/.cache/repo-graph-scratch/oom-update/<name>.db
cd /home/daniebo/Desktop/rama-worktrees/reading-standard-base
TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true \
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c \
"/usr/bin/time -v timeout -k 10 280 ~/.local/bin/repo-graph update \
/home/daniebo/.cache/repo-graph-scratch/oom-update/<name>.db \
<files...> --json"
```

Notes: the DB copy keeps `meta.project_root` pointing at the worktree, so the
update reads sources from the worktree read-only; nothing is written into the
worktree (worktree `git status` recorded before and after: the only delta is the
other session's own `graph.db-journal` appearing and disappearing). HEAD-source
variant: replace the binary with
`bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts update ...`.
Stage variant: `bun
/home/daniebo/.cache/repo-graph-scratch/instr/graphing-tools/repo-graph.ts
update ...` (a scratch copy of `graphing-tools` with `[mem]` RSS logs after
project load, after scan, and after persist; the repo tree is untouched — the
instrumented diff adds only 5 log lines). Full-scan variant: `repo-graph scan
<worktree> <out.db>` with `timeout -k 10 1500` (a full monorepo scan does not
fit in a 300 s window).

## Measurements (peak RSS and wall time by file count and verb)

DB under test (scratch copy, integrity-checked): 170,864 nodes, 229,568 edges,
726,922 reach rows, 6,050 file rows, 1.2 GB.

| Run | Verb and input | Binary | Cap | Wall | Peak RSS | Exit | Result |
|---|---|---|---|---|---|---|---|
| 7-file update | `update` + the 7 incident files | installed | 6G scope | 4:40 | 6,109,504 kB (5.83 GiB) | 124 (timeout) | closure over budget, fallback, never returns; pinned at cap, 80 s system time, 2.0 M minor faults |
| 7-file update | `update` + the 7 incident files | installed | 4G scope | 4:40 | 4,049,772 kB (3.86 GiB) | 124 (timeout) | same signature at the lower cap |
| 7-file update | `update` + the 7 incident files | HEAD via `bun`, instrumented | 4G scope | — | scope OOM-kill | 143 | no `[mem]` line printed: death inside `ensureFullProject`, before scan and before persist |
| 1-file update | `update` + `.../tables.ts` | installed | 4G scope | 4.46 s | 232,836 kB (227 MiB) | 0 | `mode: incremental`, 8 files scanned, 2 affected |
| 3-file update | `update` + `context.ts runner.ts tables.ts` | installed | 4G scope | 18.92 s | 452,212 kB (442 MiB) | 0 | `mode: incremental`, 23 files scanned, 15 affected |
| full scan | `scan` monorepo to new DB | installed | 4G scope | 1:43 | 3,174,608 kB (3.03 GiB) | 0 | 220 batches, per-batch RSS 280-390 MiB, fresh 1.2 GB DB |
| closure probe 1/3/7 files | `discoverIncrementalClosure` only | HEAD via `bun` | none needed | 6/9/70 ms | 46/49/66 MiB | 0 | 1-file: affected 2, scanned 8, in budget; 3-file: 15/23, in budget; 7-file: affected 262, scanned 468, `withinBudget: false` |

Growth law: the bounded path scales with the closure (8 files: 227 MiB; 23
files: 442 MiB, including ~150 MiB fixed overhead). The 7-file set never runs
the bounded path: affected 262 of 512 and scanned 468 of 512 both fit, so the
failing term is `relationshipOwnerCount > maxRelationshipOwners (256)`
(`contract.ts:399-403`). The drivers are the high fan-in files in the set
(`apps/reading-advantage/lib/env.ts`, `packages/auth/src/index.ts`,
`packages/api/src/routes/auth/index.ts`,
`apps/reading-advantage/components/user-signin-form.tsx`), each pulling hundreds
of reverse importers (mostly `__tests__` files) at depth 1-3. Any routine change
touching a hub file takes the fallback.

## Root cause

In plain words: the whole repo is loaded into one ts-morph Project.

1. The 7-file change set deterministically exceeds the incremental closure
   budget, so `runUpdate` (`graphing-tools/update.ts:228`) takes the
   `runFullScanUpdate` fallback (`update.ts:344-360`, reason
   `affected-closure-too-large` from `update.ts:315-316`). The fallback calls
   `ensureFullProject` (`update.ts:502` into `update.ts:581-589`). The monorepo
   has no root `tsconfig.json`, so the fallback builds `new Project()` with full
   type checking and adds every `**/*.ts` plus `**/*.tsx` outside `SKIP_DIRS`:
   7,210 files in one program.
2. That single in-memory program (ASTs plus type checker plus lib files) is the
   unbounded growth: 3.86 GiB under the 4G cap, 5.83 GiB under the 6G cap,
   12.3 GB RSS plus 9 GB swap with no cap. The instrumented HEAD run died inside
   `ensureFullProject` before printing its first post-load log line, so the scan
   (`scanProject`), the snapshot arrays, the persist, and the full
   `buildReachTable` (`persistence.ts:568`, `reach.ts:215`) never even start.
   Everything after project load only adds to the same heap: the full snapshot
   (170K nodes / 230K edges as JS objects plus lookups, bindings, deferred
   calls), the full persist, and the recursive reach rebuild over 727K rows —
   all in one process with nothing released between phases.
3. Ruled out with measurements, not by reading alone:
   - S13 (quadratic regex at `incremental.ts:344-374`): runs only on the changed
     files (7 reads); closure discovery totals 70 ms and 66 MiB.
   - S20 (recursive blast query with no visited set): the update closure BFS
     loops all carry visited sets (`seenRelationshipPaths`,
     `seenRelationshipOwners`, `seenDependencyPaths`, `seenLivePaths`); the
     `reach.ts:391` `reachAncestors` used at persist time also carries a result
     set plus a 4,096 cap. The 7-file run never reaches persist anyway.
   - S8 (import-follow reads) and S12 (no file size cap): the live-import read
     touches only changed files; unbounded size would show in the 1-file and
     3-file runs, which complete at 227 MiB and 442 MiB.
   - SQLite-side work (`readStoredNodesForPaths`, ownership maps, `SELECT id
     FROM nodes` into a JS Set of 170K ids): tens of MB at most, measured inside
     the 66 MiB closure probe.

## Smallest sound fix design

- Cap the fallback, do not grow it: in `runFullScanUpdate`, never build one
  monolithic type-checking `Project`. Reuse the batched scanner
  (`scanProjectBatches`: one tsconfig batch at a time, in-memory FS, no type
  resolution — the full scan proves this shape: 220 batches at 280-390 MiB each
  and 3.03 GiB peak) and persist per batch through the existing batch persist
  path. If the repo is over a file-count threshold, refuse with a clear error
  that tells the user to run `repo-graph scan` instead of silently rescanning
  inside `update`.
- Bound the trigger as well: either keep 256 owners and keep a loud but bounded
  fallback, or add a per-file fan-in cap (for example ignore test-only reverse
  importers past N per file and mark the result approximate). Never unbounded.
- Add the in-binary memory guard below so every long verb stops with a clear
  error instead of an OOM kill.

## In-binary memory guard (proposal)

- Read: `process.memoryUsage().rss` (already used in `scanner-core.ts` and
  `update.ts:771`). One cheap read per check; sample once per batch or file
  group, never per file. (`process.resourceUsage().maxRSS` and
  `/proc/self/status` `VmRSS` also work on this machine, but the existing
  `process.memoryUsage().rss` call sites are the cheapest integration point.)
- Where the check belongs: a `checkMemoryBudget(stage)` helper called (a) in
  `extractProjectGraph` per source-file batch, (b) in `runBoundedUpdate` and
  `runFullScanUpdate` after project load, after `scanProject`, and before
  `buildReachTable`, (c) in `handleScan` per completed batch, (d) in
  `affected`/`impact` per BFS depth level (S20 guard).
- Default limit and env: default 4096 MB; `REPO_GRAPH_MAX_RSS_MB` overrides;
  `0` or `off` disables (for the explicit full-scan lane only). Check before
  opening the next batch or the persist transaction, not after.
- Exit code and message: `ExitCode.RuntimeError` (4, `contract.ts:286-295`).
  Stderr plus a `--json` field: `memory budget exceeded at <stage>: RSS <n>
  MiB > limit <m> MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or
  narrow the scope`. No partial DB write: the check fires before the persist
  transaction opens.

## Synthetic test design (under 60 s, under 1 GB)

- Generate a project under `t/tmp`: about 40 files in layers with one hub file
  imported by all others (fan-in above a tiny test budget), plus a `graph.db`
  scanned from it.
- The parent `bun test` spawns the verb as a child (`Bun.spawn(["bun",
  "graphing-tools/repo-graph.ts", "update", db, hub])`), polls
  `/proc/<pid>/status` `VmHWM` every 50 ms (validated on this machine: caught a
  4,036 MiB peak of a growing child), enforces a 60 s timeout, and asserts:
  (a) with `REPO_GRAPH_MAX_RSS_MB=64`, exit code 4 and the budget message;
  (b) with the default limit, exit 0 and sampled peak below the ceiling.
- The peak assertion uses the parent-sampled `VmHWM`, not the child's
  end-of-run `benchmark.peakRssBytes` (`update.ts:771`), which understates the
  peak. No systemd-run and no `ulimit` needed inside `bun test`.

## Real-monorepo receipt (acceptance, post-fix)

```bash
cd /home/daniebo/Desktop/rama-worktrees/reading-standard-base
TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=6G CI=true \
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c \
"/usr/bin/time -v timeout -k 10 280 ~/.local/bin/repo-graph update \
/home/daniebo/.cache/repo-graph-scratch/oom-update/<copy>.db \
<7 files> --json"
```

Must finish (`Updated ...` on stderr, exit 0) with `Maximum resident set size`
below 1 GB for the 7-file update, and the full `scan` of the monorepo under the
4G cap must finish below 3 GB (current pre-fix scan peak is 3.03 GiB — right at
the boundary, so the fix should bring it clearly under). Receipt: the
`run7-*.stderr` (`time -v` block) plus the stdout JSON (`mode`, `fallback`,
`benchmark.rowCounts`).

## Other statements

- The installed binary needs a rebuild and reinstall after the fix (`bun run
  build`, install to `~/.local/bin/repo-graph`): the defect is compiled-in
  `update.ts` fallback logic, not data. The June `~/.local/bin/build-graph`
  binary carries the same defect family through its own (legacy) update path.
- Verbs that read source files through a ts-morph `Project`: `scan`
  (`repo-graph.ts:402` via `createProject`: monolithic when a root tsconfig
  exists, per-tsconfig batches otherwise — the monorepo takes the batched
  path), `update` (bounded path is safe; the `ensureFullProject` fallback at
  `update.ts:581` is the defect), `diff` git-mode (`diff.ts:288`, only closure
  files — bounded by the same 512 budget), `audit` and verify helpers
  (in-memory single-file projects — bounded). Query verbs (`deps`, `callers`,
  `path`, `stats`, `files`, `inspect`, `search`, `explore`, `affected`,
  `impact`) read only the DB, except `affected`/`impact`, which run recursive
  SQL (S20, separate track).
- `updateFiles` (`update.ts:125`) has no callers in HEAD; it is a dead legacy
  path.
- Files changed by this session: only
  `measure/runs/oom_update_20261204/investigation.md` (this report). Scratch
  artifacts (DB copies, logs, instrumented source copy, probes) live under
  `/home/daniebo/.cache/repo-graph-scratch/oom-update/` and `/instr/`, outside
  both repos. The Reading Advantage worktree was only read, never written.
