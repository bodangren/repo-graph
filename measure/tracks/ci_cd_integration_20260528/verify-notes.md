# Verification notes — CI/CD Integration

## Phase 1 — Action core: inputs and report

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `485ba74`. Green built `action-inputs.ts` and `action-report.ts` in `c898468`. The tree held the Red role's uncommitted `measure/tracks.md` `[~]` marker, kept and committed here. Scratch root is `/home/daniebo/.cache/repo-graph-scratch/ci-p1`. No file went to `/tmp`, nothing was written into the repo root, and repo-graph never ran on the Reading Advantage monorepo.

| Check | Result | Receipt |
|---|---|---|
| Red command `bun test graphing-tools/action-inputs.test.ts graphing-tools/action-report.test.ts` through heavy-run | Pass | 18 pass, 0 fail, 106 expect calls, 2 files |
| `EXISTING_SET` (15 strategy files) through heavy-run | Pass | 372 pass, 0 fail, 15 files |
| `FULL bun test` through heavy-run | Pass | 1,510 pass, 7 skip, 0 fail, 47,116 expect calls, 76 files |
| `bun run typecheck`, `typecheck:compat`, `lint` through heavy-run | Pass | All exit 0 |
| Real-data probe: scratch git project, scan, shipped `diff --json`, Green modules | Pass | Scan exit 0 (31 nodes, 36 edges). Diff exit 0. Probe exit 0; no throw; counts equal the JSON totals; null counts render `n/a`; hyphenated keys parse; Windows path matches |
| `git diff e92cc92..HEAD --stat -- graphing-tools/diff.ts graphing-tools/verify.ts` | Pass | Empty output: both files unchanged (Green kept its glob matcher local to `action-inputs.ts`) |

Probe detail. The scratch project holds 10 `.ts` files with imports plus a `tsconfig.json`, committed once as `df6e834`, then `cli.ts` edited and `newfile.ts` added (uncommitted, untracked). The scan of the working tree found 31 nodes and 36 edges. `repo-graph diff <db> HEAD --json` (run from the repo directory) exited 0 and reported 1 file, `cli.ts`, `gitStatus: M`, `status: modified`, with null node and edge counts and `deltaReason: scan-current`, plus the `warnings` line naming the refresh command; `totals` are all zero; `blastRadius` holds one entry with zero dependents. The JSON is saved at `/home/daniebo/.cache/repo-graph-scratch/ci-p1/diff.json`; the probe script is `/home/daniebo/.cache/repo-graph-scratch/ci-p1/probe.ts` (outside the repo; it imports the two Green modules by absolute path).

Probe output (verbatim):

```markdown
<!-- repo-graph-impact -->
## 📊 repo-graph Impact Report

| Metric | Count |
|--------|-------|
| Nodes added | 0 |
| Nodes removed | 0 |
| Nodes changed | 0 |
| Edges added | 0 |
| Edges removed | 0 |

<details>
<summary>Full diff</summary>
| `cli.ts` | modified | n/a | n/a |
- Diff scan-current files cli.ts; counts are null. Refresh with repo-graph update '/home/daniebo/.cache/repo-graph-scratch/ci-p1/graph.db' '/home/daniebo/.cache/repo-graph-scratch/ci-p1/repo/cli.ts'.
</details>
```

`summarizeChanges` gives `{"nodesChanged":"0","edgesChanged":"0"}`, equal to the JSON totals. `parseActionInputs` with hyphenated keys gives `baseRef: main`, `workingDirectory: proj`, `githubToken: t`, `commentOnPr: false`, `failOnImpact: true`, `criticalPaths: ["src/api/**", "src/cli.ts"]`; with an empty env it gives the defaults (`baseRef: ""`, `workingDirectory: "."`, `githubToken: ""`, `commentOnPr: true`, `failOnImpact: false`, `criticalPaths: []`). `matchesCriticalPath("src\\api\\router.ts", ["src/api/**"])` is `true`. The real JSON shape fits the report: no throw, the `n/a` row and the warning appear, and the marker stays first.

Notes on the rows. The null counts come from the `scan-current` freshness rule, which is exactly the F19 case the report code handles: the file row renders `n/a` and the outputs use the diff `totals`. `newfile.ts` is untracked, so `git diff HEAD` does not list it and it appears in neither `files` nor `unknown`. The `heavy-run.sh` null-byte warnings on the bun runs are wrapper noise; the exit codes come from the commands.

Results match the Phase 1 plan. No row failed, none skipped.

## Phase 1 fix round — report neutralisation

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `f0dcdea` (`4b96724` Green plus the `fda7a5d`, `d657d86`, `6b73412` Red tests and the `5d0b856`, `a0c3a96` plan records). Scratch roots are `/home/daniebo/.cache/repo-graph-scratch/ci-fix1` (hostile names), `/home/daniebo/.cache/repo-graph-scratch/ci-null` (all-null), and `/home/daniebo/.cache/repo-graph-scratch/ci-cap2` (300 files). No file went to `/tmp`, nothing was written into the repo root, and repo-graph never ran on the Reading Advantage monorepo. Scans ran through heavy-run; the probe scripts are small local runs.

| Check | Result | Receipt |
|---|---|---|
| Red command `bun test graphing-tools/action-inputs.test.ts graphing-tools/action-report.test.ts` through heavy-run | Pass | 24 pass, 0 fail, 245 expect calls, 2 files (RP-12 to RP-17 fail at Red) |
| `EXISTING_SET` (15 strategy files) through heavy-run | Pass | 372 pass, 0 fail, 15 files |
| `bun test` through heavy-run | Pass | 1,516 pass, 7 skip, 0 fail, 47,255 expect calls, 76 files |
| `bun run typecheck`, `typecheck:compat`, `lint` through heavy-run | Pass | All exit 0 |
| Hostile-name probe: backtick, `@evil-org`, trailing-backtick names render inert | Pass | Probe exit 0; hostile names sit inside longer-delimiter code spans; no live `@mention` and no live `<!--` outside a code span; details block has a blank line, a header row, and a delimiter row; pandoc renders no mention link and no comment node |
| All-null probe: double scan, `scan-current` nulls, unknown outputs | Pass | Report metric rows show `n/a` with a `Counts are unknown` line; `summarizeChanges` gives `{"nodesChanged":"unknown","edgesChanged":"unknown"}` |
| 300-file probe: body cap and notice | Pass | Body 48,705 characters (at most 60,000); 300 detail rows kept; truncation notice with the run URL present; marker first |
| `git diff 27a74b2..HEAD --stat -- graphing-tools/` | Pass with a note | 3 files changed (`action-report.ts`, `action-inputs.ts`, `action-report.test.ts`); `graphing-tools/diff.ts` unchanged; `action-inputs.test.ts` unchanged (Green kept the matcher local and rewrote it against Review B F4 without touching its tests) |

Probe detail (hostile names). The scratch git project holds 15 `.ts` files with imports plus a `tsconfig.json`, committed as `045a7e7`, then `cli.ts`, ``a`b.ts``, `@evil-org/ping.ts`, and ``end`.ts`` edited and `newfile.ts` added and staged. The scan found 37 nodes and 40 edges. `repo-graph diff <db> HEAD --json` exited 0 with 5 files (`@evil-org/ping.ts`, ``a`b.ts``, `cli.ts`, ``end`.ts`` modified; `newfile.ts` added), totals nodes 3/0/4 and edges 4/0, `blastRadius` with dependents for the three hub files, and 4 stale-file warnings. The JSON is saved at `ci-fix1/diff.json`; the probe script is `ci-fix1/probe.ts` (outside the repo).

Probe output (verbatim, affected section and one warning shown in full):

```markdown
### 🔥 Affected Entry Points
- `index.ts`
- `api.ts`
- `cli.ts`

<details>
<summary>Full diff</summary>

| File | Status | Nodes | Edges |
|------|--------|-------|-------|
| `@evil-org/ping.ts` | modified | 0 added, 0 removed, 1 changed | 0 added, 0 removed |
| ``a`b.ts`` | modified | 0 added, 0 removed, 1 changed | 0 added, 0 removed |
| `cli.ts` | modified | 0 added, 0 removed, 1 changed | 0 added, 0 removed |
| ``end`.ts`` | modified | 0 added, 0 removed, 1 changed | 0 added, 0 removed |
| `newfile.ts` | added | 3 added, 0 removed, 0 changed | 4 added, 0 removed |
- ``Diff stale file a`b.ts; counts: nodes added 0, removed 0, changed 1; edges added 0, removed 0. The graph may miss other changes. Refresh with repo-graph update '...' '.../a`b.ts'.``
</details>
```

`summarizeChanges` gives `{"nodesChanged":"7","edgesChanged":"4"}`, equal to the JSON totals (3+0+4, 4+0). A mechanical check of the body finds no `@` and no `<!--` outside code spans (the only comment is the intentional marker on line 1); the details block has a blank line after `</summary>`, a `| File | Status | Nodes | Edges |` header, and a delimiter row. `pandoc -f gfm` renders the hostile paths inside `<code>` elements only, with no mention link and exactly one HTML comment (the marker).

Probe detail (all-null). A 5-file scratch project was committed, scanned, edited in 2 files, and scanned again without committing. The diff reports both files modified with all-null counts, `deltaReason: scan-current`, totals 0/0/0, and the refresh warning. The report renders `n/a` metric rows plus a `Counts are unknown for all changed files.` line, and `summarizeChanges` gives `{"nodesChanged":"unknown","edgesChanged":"unknown"}`.

Probe detail (300 files). A 300-file project (nested `src/components/feature_NNN/` paths, chained imports) was committed, scanned, edited, and scanned again. The diff reports 300 modified files with null counts. The report body is 48,705 characters with all 300 detail rows kept, the truncation notice `_Report truncated; see the run log: https://example.invalid/run/1._` appended, and the marker first.

Notes on the rows. The `@evil-org` and trailing-backtick files render in single-backtick spans (no longer delimiter needed: they hold no backtick); the backtick files render in double-backtick spans with padding where the path starts with a backtick. The `heavy-run.sh` null-byte warnings on the scan runs are wrapper noise. The cap probe body stays well under 60,000 because the null-count file rows and the single combined warning line are short; the notice still fires because the complete body exceeds the budget before the row cut.

Results match the Phase 1 fix-round plan. No row failed, none skipped.

## Phase 1 fix round 2 — matcher, warning pipe, notice separation

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `013e09e` (Green `1582f31` plus the `d12dec6`, `44d9715` Red plan records). Scratch roots are `/home/daniebo/.cache/repo-graph-scratch/ci-fix2` (glob cases), `/home/daniebo/.cache/repo-graph-scratch/ci-fix2b` (pipe path plus warning), and `/home/daniebo/.cache/repo-graph-scratch/ci-cap2` (300 files, from the fix-round probe). No file went to `/tmp`, nothing was written into the repo root, and repo-graph never ran on the Reading Advantage monorepo. Scans ran through heavy-run; the probe scripts are small local runs.

| Check | Result | Receipt |
|---|---|---|
| Red command `bun test graphing-tools/action-inputs.test.ts graphing-tools/action-report.test.ts` through heavy-run | Pass | 27 pass, 0 fail, 275 expect calls, 2 files |
| `EXISTING_SET` (15 strategy files) through heavy-run | Pass | 372 pass, 0 fail, 15 files |
| `bun test` through heavy-run | Pass | 1,519 pass, 7 skip, 0 fail, 47,285 expect calls, 76 files |
| `bun run typecheck`, `typecheck:compat`, `lint` through heavy-run | Pass | All exit 0 |
| Critical-path probe through the real `parseActionInputs` and `matchesCriticalPath` | Pass | `*.ts` vs `a.ts` true; `*.tsx` vs `App.tsx` true; `*/router.ts` vs `src/router.ts` true; `**/*.ts` vs `a.ts` true; `*.ts` vs `src/a.ts` false. A pattern with 4,000 characters of `**` completes in 119 ms, well under one second |
| Warning with a pipe and a path stays one row | Pass | File row `` `a\|b.ts` `` is one `<tr>` with 4 `<td>`, the same column count as the header; the pipe renders as `<code>a|b.ts</code>`; the warning is one `<li>`; no mention link |
| 300-file report notice is its own paragraph | Pass | `pandoc -f gfm` gives `<p><em>Report truncated; ...</em></p>` exactly once; the only anchor is the intended run-log URL in the notice; no PR-author text becomes a link |
| `git diff 5371133..HEAD --stat -- graphing-tools/` | Pass | 4 files: `action-inputs.ts`, `action-inputs.test.ts`, `action-report.ts`, `action-report.test.ts`; `diff.ts` unchanged |

Probe detail (glob). The scratch script `ci-fix2/probe.ts` (outside the repo, imports the Green modules by absolute path) prints the five IN-8 pairs above, all matching, and times a 4,000-character `**/` pattern at 119 ms. The fix-round-2 matcher is a linear tokenizer, so the Review B F4 catastrophic case no longer applies.

Probe detail (pipe warning). The scratch git project holds `index.ts`, `a|b.ts`, and `c.ts` plus a `tsconfig.json`, committed, scanned, edited in `a|b.ts`, and scanned again. The diff reports the pipe file modified with null counts and the refresh warning that embeds the pipe path. The report renders the file row `` `a\|b.ts` `` and the warning `` `Diff scan-current files a\|b.ts; ... /repo/a\|b.ts'.` ``. Pandoc GFM gives 8 `<tr>` rows (5 metric rows, 1 metric header, 1 file header, 1 file row); the file row has 4 `<td>`, the same column count as its header; and 2 `<li>` items (1 affected entry, 1 warning); the only `<code>` holding the pipe path reads `a|b.ts`.

Probe detail (notice paragraph). The 300-file report from the fix-round probe (48,703 characters) renders the truncation notice as its own `<p>` element. The single `href` in the output is the intended run-log URL inside that notice; zero `<a >`/`<a>` elements come from PR-author text.

Notes on the rows. The pipe renders with a backslash in Markdown (required inside a GFM table cell) and without it inside HTML `<code>`, which is exactly the GFM rule. The `heavy-run.sh` null-byte warnings on the scan runs are wrapper noise. The (d) file list holds all four implementation and test files including `action-inputs.test.ts`, whose Red cases pin the new glob engine.

Results match the Phase 1 fix-round-2 plan. No row failed, none skipped.

## Phase 2 — Comment upsert and run logic

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `fe8e205` (Green `26a2a4b` with the `c44af52`, `44e9235` Red records). Scratch root is `/home/daniebo/.cache/repo-graph-scratch/ci-p2`. No file went to `/tmp`, nothing was written into the repo root, and repo-graph never ran on the Reading Advantage monorepo. Scans and the full suite ran through heavy-run; the probe scripts are small local runs. The probe project holds 10 `.ts` files with imports plus a `tsconfig.json`, committed once as `37d1159`, scanned to a cached base DB, then edited in `cli.ts` and `util.ts` (uncommitted). The probe script `ci-p2/probe.ts` (outside the repo) imports `runAction` from `action-run.ts`, runs the real CLI (`bun graphing-tools/repo-graph.ts`) for scan and diff, and uses a fake GitHub client that records calls.

| Check | Result | Receipt |
|---|---|---|
| Red command `bun test graphing-tools/action-github.test.ts graphing-tools/action-run.test.ts` through heavy-run | Pass | 37 pass, 0 fail, 167 expect calls, 2 files |
| `EXISTING_SET` (15 strategy files) through heavy-run | Pass | 372 pass, 0 fail, 15 files |
| `bun test` through heavy-run | Pass | 1,556 pass, 7 skip, 0 fail, 47,460 expect calls, 78 files |
| `bun run typecheck`, `typecheck:compat`, `lint` through heavy-run | Pass | All exit 0 |
| Same-repo head posts exactly one comment equal to the real report | Pass | Exit 0; 1 `createComment`, 0 `updateComment`, 0 base scans (cache hit); body equals `buildImpactReport` of the real `diff --json` |
| Existing marker comment updates in place | Pass | Exit 0; 0 creates, 1 `updateComment` on id 7; body equals the real report |
| Fork head posts nothing and writes the summary | Pass | Exit 0; 0 client calls; summary `Fork PR: fork/r is not o/r; skipping the PR comment and writing the impact report to the job summary.` |
| Cache miss scans the base then diffs | Pass | Exit 0; 1 scan call, 1 diff call |
| Critical-path hit with `fail-on-impact: true` fails once | Pass | Exit 1, `failed: true`, one `setFailed` call: `repo-graph: critical impact in 1 path(s): cli.ts` |
| Critical-path hit with `fail-on-impact: false` passes | Pass | Exit 0, `failed: false`, zero `setFailed` calls |
| Hostile upsert: leading marker wins, mid-body marker ignored | Pass | Updated comment id 11 (another user's leading-marker text); 0 creates; the mid-body marker comment untouched |
| `git diff 5371133..HEAD --stat -- graphing-tools/` | Pass with a note | 8 files: `action-github.ts`, `action-run.ts` and their tests (new), plus `action-inputs.ts`, `action-inputs.test.ts`, `action-report.ts`, `action-report.test.ts` (fix round 2: leading-star matcher, warning pipe, notice separation); `diff.ts` unchanged |

Notes on the rows. The real diff reports 2 modified files (`cli.ts`, `util.ts`) with all-null counts (`scan-current`), totals 0/0/0, and a 2-entry `blastRadius` (`util.ts` 1 dependent, `cli.ts` 0). The injected `runCli` spawns the real CLI with the scratch repo as cwd; the fake client stores comments in memory. The cache-miss scan ran against the scratch PR tree into the scratch base-DB copy, which is the documented shape of a miss (the workflow checks out the base commit first). The `setFailed` message starts with `repo-graph: critical impact in 1 path(s): ` exactly. The `heavy-run.sh` null-byte warnings are wrapper noise. The (d) file count is 8, not 4: the range `5371133..HEAD` also holds the sanctioned fix-round-2 changes to the Phase 1 modules; no other production file changed.

Results match the Phase 2 plan. No row failed, none skipped.

## Phase 2 fix round — working directory, checkout order, identity, fork summary

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `b332776` (Green `8710f4d` with the `6c6cc8e`, `3fc063a` Red records). Scratch root is `/home/daniebo/.cache/repo-graph-scratch/ci-p2x`. No file went to `/tmp`, nothing was written into the repo root, and repo-graph never ran on the Reading Advantage monorepo. Scans and the full suite ran through heavy-run; the probe script (outside the repo) imports `runAction` from `action-run.ts`, spawns the real CLI (`bun graphing-tools/repo-graph.ts`) and real `git`, and uses a fake GitHub client that records calls. The scratch git project lives in `apps/x` (10 `.ts` files plus `tsconfig.json`), committed as base `e18667d`, then 2 files edited and committed as head `255e7d6`.

| Check | Result | Receipt |
|---|---|---|
| Red command `bun test graphing-tools/action-github.test.ts graphing-tools/action-run.test.ts` through heavy-run | Pass | 56 pass, 0 fail, 286 expect calls, 2 files (37 Phase 2 tests plus 19 fix-round tests: the task brief cites the pre-fix-round 37) |
| `EXISTING_SET` (15 strategy files) through heavy-run | Pass | 372 pass, 0 fail, 15 files |
| `bun test` through heavy-run | Pass | 1,575 pass, 7 skip, 0 fail, 47,579 expect calls, 1,582 tests, 78 files (1,519 pre-existing plus the 56 action tests: the brief cites the pre-fix-round 1,556) |
| `bun run typecheck`, `typecheck:compat`, `lint` through heavy-run | Pass | All exit 0 |
| Cache miss: checkout base, scan, restore head, diff, comment | Pass | Call order `git checkout --detach <base>`, `cli scan`, `git checkout --detach <head>`, `cli diff`; base DB holds 26 nodes (non-zero, scanned from the base commit); `git rev-parse HEAD` equals the head commit afterwards; exit 0; 1 `createComment`; body equals `buildImpactReport` of the real `diff --json` |
| Cache hit: no checkout and no scan | Pass | Only one `cli diff` call; 0 scans; 0 git calls; exit 0 |
| Scan failure restores HEAD and carries stderr | Pass | Exit 4, `failed: true`; HEAD back on the head commit; `setFailed` text starts `Scan failed with exit 4: Stage project_discovery: 0ms; RSS 132 MiB` (the real scan stderr, control characters escaped) |
| Identity: only a Bot leading-marker comment updates | Pass | Human leading-marker plus Bot mid-body marker: 0 updates, 1 create. Bot mid-body marker alone: 0 updates, 1 create. Bot leading-marker comment: 1 update of its id, 0 creates |
| Fork head posts nothing and writes the summary | Pass | Exit 0; 0 client calls; summary starts `Fork PR: fork/r is not o/r; skipping the PR comment` and appends the full report |
| Critical path with `fail-on-impact: true` fails once | Pass | Exit 1, `failed: true`, one `setFailed`: `repo-graph: critical impact in 1 path(s): cli.ts`; with `false`: exit 0 and no `setFailed` call |
| `git diff 89c14e9..HEAD --stat -- graphing-tools/` | Pass | 8 files: `action-github.ts`, `action-run.ts` and the two test files (new), plus `action-inputs.ts`, `action-inputs.test.ts`, `action-report.ts`, `action-report.test.ts` (fix round 2: leading-star matcher, warning pipe, notice separation); `diff.ts` unchanged |

Notes on the rows. The real diff reports 2 modified files (`apps/x/cli.ts` and `apps/x/util.ts`) with all-null counts (`scan-current`), totals 0/0/0. The run under test performs its own base checkout and head restore through the injected runner; the probe's own `git rev-parse` calls only read state. The scan-failure run points the base DB at a missing directory so the real scan exits non-zero; the run restores the head commit through the injected runner and the failure text carries the trimmed, escaped scan stderr. The identity result follows the shipped rule: a comment matches only when its trimmed body starts with the marker, its author type is `Bot`, and its id is finite — the human leading-marker comment matches no rule, so a create follows. The fork summary carries the notice plus the full report body. The (d) file count is 8, not 4: the range `89c14e9..HEAD` also holds the sanctioned fix-round-2 changes to the Phase 1 modules; no other production file changed.

Results match the Phase 2 fix-round plan. No row failed, none skipped.

## Phase 3 — Packaging: action, workflow, and wiring

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `2dfb19506d966e6274f845483905b8fb578f49d1` (Green `81acaf8`, lint fix `f3fb4a1`, plan and generated records). The scratch root is `/home/daniebo/.cache/repo-graph-scratch/ci-p3` for the probe script and `ci-p3-work` for its data. No file went to `/tmp`, nothing was written into the repo root, and repo-graph never ran on the Reading Advantage monorepo. Probe scripts and gates are outside the repo. The probe spawns the real built binary `bin/repo-graph` through a logging wrapper; the wrapper only records argv and then execs the real binary.

| Check | Result | Receipt |
|---|---|---|
| `bun test graphing-tools/action-contract.test.ts` through heavy-run | Pass | 24 pass, 0 fail, 138 expect calls, 1 file |
| Phase 1 to 3 action files `bun test graphing-tools/action-*.test.ts` through heavy-run | Pass | 107 pass, 0 fail, 699 expect calls, 5 files |
| `EXISTING_SET` (15 strategy files) through heavy-run | Pass | 372 pass, 0 fail, 10,663 expect calls, 15 files |
| `FULL bun test` through heavy-run | Pass | 1,599 pass, 7 skip, 0 fail, 47,717 expect calls, 1,606 tests, 79 files |
| `bun run typecheck` and `bun run typecheck:compat` through heavy-run | Pass | Both exit 0 |
| `bun run lint` through heavy-run | Pass with one warning | Exit 0. ESLint reports 1 warning: `.github/actions/repo-graph-action/entry.ts` is ignored because no matching configuration exists. `tsconfig.json` includes `.github/actions/repo-graph-action/**/*.ts`, so `tsc` through `typecheck` covers the file. |
| `bun run build` through heavy-run | Pass | Exit 0; `bin/repo-graph` is 106,981,504 bytes |
| Probe: cache miss creates one comment | Pass | Exit 0; call order `git checkout --detach <base>`, `repo-graph scan . <base.db>`, `git checkout --detach <head>`, `repo-graph diff <base.db> <base> --json`; 1 create, 0 updates |
| Probe: comment body equals `buildImpactReport` of the real diff `--json` | Pass | Byte-equal strings; the real diff JSON and the body are in `ci-p3-work/logs/real-diff.json` and `created-comment.md` |
| Probe: the three outputs in `GITHUB_OUTPUT` | Pass | `nodes-changed=1`, `edges-changed=1`, `impact-report` holds the full report; heredoc form |
| Probe: second run updates the Bot comment | Pass | Exit 0; 1 create total, 1 update, no second create; body unchanged |
| Probe: cache hit has no base scan | Pass | Only `repo-graph diff` runs; no `scan` call and no `git checkout` call |
| Probe: fork event writes no API data | Pass | Exit 0; 0 writes; summary holds the notice and the full report marker |
| Probe: forced failure | Pass | Exit 1; 0 writes; `::error::` line holds `%250D`, `%250A`, `%253A%253A` (entrypoint escapes, then `@actions/core` escapes `%` to `%25`); summary holds `%0D%0A` and `%3A%3A` |
| Static read of `action.yml` and `repo-graph.yml` | Pass | Step order in `action.yml`: Set up Bun, Install the dependencies, Build the binary, Restore the base database, Save the base database, Run the action. Workflow order: Check out the pull-request head, Run the repo-graph action. No `pull_request_target` and no `secrets.` reference. Workflow `permissions: contents: read, pull-requests: write`; `timeout-minutes: 10`. `actionlint` is not installed and was not run. |
| `git diff --stat ceb4a69..HEAD` for `action-github.ts`, `action-run.ts`, `action-inputs.ts`, `action-report.ts`, `diff.ts` | Pass | Empty output: all five product files are unchanged in the range |

Probe detail. The main repo holds the project in `proj/` with `tsconfig.json`, `util.ts`, `cli.ts`, and `index.ts`. The base commit is `2375b43c38d8fef7aa029e79521e64e130b1fb25`. The head commit `6651572347fdd18d028b3ca09729526571209ce7` edits `cli.ts` and adds `api.ts`. HEAD stays at the head commit. The stub server holds Bot comments and counts each request. The same-run diff reports 2 files: `api.ts` added with 1 node and 1 edge, and `cli.ts` modified with null counts (`scan-current`), so totals are 1 node and 1 edge. The failure repo has the same layout; its head commit adds a file named `crit\r\n::x.ts` and edits `cli.ts`. The run sets `fail-on-impact: true`, `critical-paths: *`, and `comment-on-pr: false`, so no API write happens. The probe log is `/home/daniebo/.cache/repo-graph-scratch/ci-p3-probe.log`; the script is `/home/daniebo/.cache/repo-graph-scratch/ci-p3-probe.ts`.

Notes on the rows. The lint warning is not an error and does not fail the gate. The entrypoint is excluded from ESLint by configuration, so ESLint proves no rule on it; `tsc --noEmit` includes it and proves its types. The forced-failure double escape is correct: the entrypoint turns CR and LF into `%0D` and `%0A`, and `@actions/core` turns the percent sign into `%25` for the workflow command. The summary receives the entrypoint text only, so it shows the single escape.

What a live GitHub runner must still prove (later gate R4). A live run must prove three items. First, GitHub accepts `action.yml` and the workflow on a real remote. Second, the action posts a real comment and updates it on `synchronize`. Third, the action works on Windows and macOS and the cache restore and save work. This section does not claim those items.

Results match the Phase 3 plan. No row failed, none skipped.

## Phase 3 fix round

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `2ee7d0b2f86e7d503086fdceaf53f2f9cfe6844d` (Red `10837e4`, Green `0a3f3b6`, EN-14 repair `2ee7d0b`, plan and generated records). Scratch roots are `/home/daniebo/.cache/repo-graph-scratch/ci-p3r2` (bunfig probe and control build), `ci-p3r2-work` (bunfig data), and `ci-p3r2-run` (runner data). No file went to `/tmp`, nothing was written into the repo root, and repo-graph never ran on the Reading Advantage monorepo. The runner probe spawns the real binary `bin/repo-graph` through a logging wrapper; the wrapper records argv and execs the real binary.

| Check | Result | Receipt |
|---|---|---|
| Red command `bun test graphing-tools/action-contract.test.ts` through heavy-run | Pass | 36 pass, 0 fail, 197 expect calls, 1 file, exit code 0 |
| Phase 1 to 3 action files `bun test graphing-tools/action-*.test.ts` through heavy-run | Pass | 119 pass, 0 fail, 758 expect calls, 5 files |
| `EXISTING_SET` (15 strategy files) through heavy-run | Pass | 372 pass, 0 fail, 10,663 expect calls, 15 files |
| `FULL bun test` through heavy-run | Pass | 1,611 pass, 7 skip, 0 fail, 47,782 expect calls, 1,618 tests, 79 files, exit code 0 |
| `bun run typecheck` and `bun run typecheck:compat` through heavy-run | Pass | Both exit 0 |
| `bun run lint` through heavy-run | Pass with one warning | Exit 0. ESLint reports 1 warning: `.github/actions/repo-graph-action/entry.ts` is ignored because no matching configuration exists. `tsconfig.json` includes the file, so `tsc` through `typecheck` covers it. |
| `bun run build` through heavy-run | Pass | Exit 0; `bin/repo-graph` rebuilt with `--no-compile-autoload-bunfig` |
| Bunfig probe: rebuilt binary runs no preload | Pass | `repo-graph scan` exits 0; marker file has 0 lines |
| Bunfig probe: control build without the flag runs the preload | Pass | Control build exits 0; marker file has 1 line |
| Bunfig probe: entrypoint from the action path runs no pull-request-tree preload | Pass | `bun entry.ts` from the action path exits 2 for the missing event; marker has 0 lines |
| Runner probe: cache miss creates one comment | Pass | Exit 0; call order `git checkout --detach <base>`, `repo-graph scan . <base.db>`, `git checkout --detach <head>`, `repo-graph diff <base.db> <base> --json`; 1 create, 0 updates |
| Runner probe: body equals `buildImpactReport` of the real diff `--json` | Pass | Byte-equal |
| Runner probe: second run updates, no second create | Pass | 1 create total, 1 update; no `scan` and no `git checkout` call |
| Runner probe: cache hit has no base scan | Pass | Only `repo-graph diff` runs |
| Runner probe: fork event writes no API data | Pass | 0 writes; summary holds the notice and the report marker |
| Runner probe: runtime error | Pass | Exit 4; `::error::` names the invalid JSON; summary holds `Action failed: the event file is not valid JSON: ...` |
| Runner probe: usage error for `INPUT_WORKING-DIRECTORY=../outside` | Pass | Exit 2; `::error::` names the working directory |
| Runner probe: missing event file with a newline | Pass | Exit 2; raw `::error::` line holds one `%0A` and no `%250A`; summary holds `Usage: the event file is missing: ...missing%0Afile.json` |
| Runner probe: child process environment | Pass | `runProcess` child holds no `INPUT_GITHUB-TOKEN`, no `GITHUB_TOKEN`, and no `*TOKEN` variable; it keeps `PATH` and a safe variable |
| Static read of `action.yml` and `repo-graph.yml` | Pass | `action.yml` step order: Set up Bun, Install the dependencies, Build the binary, Restore the base database (`id: cache`), Run the action (`id: entry`, `working-directory: ${{ github.action_path }}`), Save the base database (`if: steps.cache.outputs.cache-hit != 'true'`). The workflow holds `persist-credentials: false`, no `pull_request_target`, no `secrets.`, `permissions: contents: read, pull-requests: write`, and `timeout-minutes: 10`. `actionlint` is not installed and was not run. |
| `git diff --stat 801726a..HEAD` for `action-github.ts`, `action-run.ts`, `action-inputs.ts`, `action-report.ts`, `diff.ts` | Pass | Empty output: all five product files are unchanged |

Probe detail. The main repo holds the project in `proj/` with `tsconfig.json`, `util.ts`, `cli.ts`, and `index.ts`. The base commit is `fbed8b15f88d83f66b4a66f0321d3fe8de7fa69a`. The head commit `ebd8737d54b68dd69ebc2941440b581b19714bd7` edits `cli.ts` and adds `api.ts`. HEAD stays at the head commit. The same-run diff reports `api.ts` added with 1 node and 1 edge and `cli.ts` modified with null counts (`scan-current`), so totals are 1 node and 1 edge. The stub server holds Bot comments and counts each request.

Bunfig probe detail. The project holds `bunfig.toml` with `preload = ["./preload.ts"]`. The preload appends one line to the file named by `BUNFIG_MARKER`. The rebuilt `bin/repo-graph scan` writes 0 lines. A control build without `--no-compile-autoload-bunfig`, built in the scratch root and never over `bin/`, writes 1 line. `bun entry.ts` runs from `${{ github.action_path }}` while a second directory holds the same bunfig; it writes 0 lines and exits 2 for the missing event. The probe log is `/home/daniebo/.cache/repo-graph-scratch/ci-p3r2-bunfig.log` and the script is `/home/daniebo/.cache/repo-graph-scratch/ci-p3r2-bunfig-probe.ts`.

Runner probe detail. The runtime error uses a bad event JSON file and writes `Action failed: the event file is not valid JSON: ...` to the summary. The missing-event case uses a path that holds a newline, so the raw `::error::` line holds `%0A` once; the summary holds the same text. The `runProcess` case spawns a child that writes its environment, and the child holds no token variable. The probe log is `/home/daniebo/.cache/repo-graph-scratch/ci-p3r2-runner.log` and the script is `/home/daniebo/.cache/repo-graph-scratch/ci-p3r2-runner-probe.ts`.

What a live GitHub runner must still prove (later gate R4). A live run must prove three items. First, the cache restore and save really hit on a second run. Second, the action posts and updates a real comment on `synchronize`. Third, the action works on Windows and macOS. This section does not claim those items.

Notes on the rows. The lint warning is not an error and does not fail the gate. ESLint excludes the entrypoint by configuration, so `tsc --noEmit` is the proof for it. The earlier double-escape defect is gone: the entrypoint sends the raw message to `core.setFailed`, and `@actions/core` escapes it once, so the annotation holds `%0A` and never `%250A`.

Results match the Phase 3 fix-round plan. No row failed, none skipped.

## Phase 4

This section records the Phase 4 receipts and the mechanical verification. It claims no human sign-off. Every command ran through heavy-run with `TMPDIR=/home/daniebo/.cache/repo-graph-scratch`. Scratch data sits under `/home/daniebo/.cache/repo-graph-scratch/`; no file went to `/tmp`; repo-graph never ran on the Reading Advantage monorepo.

### R1 — coverage

Command: `TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "cd /home/daniebo/Desktop/repo-graph && bun test --coverage"`. Exit code 0.

The run gives 1,635 pass, 7 skip, 0 fail, 48,158 expect calls, 80 files, 213.75 s. Per-file line coverage matches the Green record.

| File | % Lines | Result against the 80% advisory |
|---|---|---|
| `graphing-tools/action-inputs.ts` | 100.00 | Pass |
| `graphing-tools/action-report.ts` | 100.00 | Pass |
| `graphing-tools/action-github.ts` | 100.00 | Pass |
| `graphing-tools/action-run.ts` | 95.19 | Pass; uncovered lines 157, 181, 188, 191, 197, 200, 209, 223 |
| `.github/actions/repo-graph-action/entry.ts` | 68.65 | Outside the receipt list by design |

### R2 — 5,000-file advisory run

Generator: `/home/daniebo/.cache/repo-graph-scratch/p4-r2-generate.ts`, run with `bun p4-r2-generate.ts` through heavy-run. Exit 0. It writes 5,000 `.ts` files under `/home/daniebo/.cache/repo-graph-scratch/p4-r2-fixture` (50 groups, import chains).

Scan command: `REPO_GRAPH_MAX_RSS_MB=4096 /usr/bin/time -v -o p4-r2.time /home/daniebo/Desktop/repo-graph/bin/repo-graph scan p4-r2-fixture p4-r2.db`, working directory `/home/daniebo/.cache/repo-graph-scratch`, through heavy-run. Exit code 0.

| Number | Value |
|---|---|
| Files | 5,000 |
| Nodes | 15,000 |
| Edges | 19,948 |
| Internal scan time | 4,718 ms |
| Wall time (`/usr/bin/time -v`) | 5.14 s |
| Peak RSS (`/usr/bin/time -v`) | 913,940 KB (892.5 MiB) |

Exit 0 and under 2 minutes both hold. The spec calls this an advisory receipt. `docs/ci-cd.md` holds no 2-minute claim; its only minutes statement is `The job stops after 10 minutes`, which is the workflow timeout.

### R3 — build, version, small scan, small diff

`bun run build` through heavy-run: exit 0.

| Item | Value |
|---|---|
| Binary path | `/home/daniebo/Desktop/repo-graph/bin/repo-graph` |
| mtime | 2026-12-06 04:53 local |
| sha256 | `3fa60f8ddd35ab67e4350bcab6e0d2365b4739ae1a71efdd929123a6eccbd2c2` |
| `bin/repo-graph --version` | `0.1.0` |
| Small scan (`scan p4-r3/project p4-r3/small.db`) | Exit 0; 1 node, 0 edges |
| Small diff (`diff p4-r3/base.db <base-sha> --json`) | Exit 0; prints a JSON diff object |

### R4 — live runner receipt (open later gate)

R4 is not claimed. It needs a GitHub remote and these items:

- a real pull-request comment and an update on `synchronize`;
- a real cache restore and save that hit on the second run;
- a run on `windows-latest` and `macos-latest`.

The offline probes of Phase 3 cover the same paths with a stub API. They do not replace R4.

### Install the built binary

The installed binary is `/home/daniebo/.local/bin/repo-graph`. The built binary is `/home/daniebo/Desktop/repo-graph/bin/repo-graph`.

| Item | sha256 |
|---|---|
| Installed before the update | `14e314245bfd1fb86dbdd9f93e93f00974fcbb7ab73dea006cb41d410aad80cf` |
| Backup of the old binary | `/home/daniebo/.cache/repo-graph-scratch/p4-install/repo-graph.prev`, same sha256 `14e31424...` |
| Built binary, copied over the installed one | `3fa60f8ddd35ab67e4350bcab6e0d2365b4739ae1a71efdd929123a6eccbd2c2` |
| Installed after the update | `3fa60f8ddd35ab67e4350bcab6e0d2365b4739ae1a71efdd929123a6eccbd2c2` |

The two hashes differed, so the copy ran. `/home/daniebo/.local/bin/repo-graph --version` prints `0.1.0`.

### Action smoke test

Command: `bun p4-smoke.ts` through heavy-run, exit 0. The probe script is `/home/daniebo/.cache/repo-graph-scratch/p4-smoke.ts`; the log is `/home/daniebo/.cache/repo-graph-scratch/p4-smoke.log`.

The probe runs `bun .github/actions/repo-graph-action/entry.ts` with working directory `${{ github.action_path }}`, the `INPUT_*` env values from `action.yml`, `GITHUB_EVENT_PATH` with a same-repo `pull_request` event, `GITHUB_OUTPUT`, `GITHUB_STEP_SUMMARY`, a stub GitHub API on a loopback port, and `REPO_GRAPH_BINARY` at the installed binary. The scratch repo holds the project in `proj/` and two commits.

| Check | Result |
|---|---|
| Entrypoint exit code | 0 |
| Comment creates | 1 |
| Comment updates | 0 |
| Comment holds the marker | Yes |
| `GITHUB_OUTPUT` holds `nodes-changed` | Yes, value 1 |
| `GITHUB_OUTPUT` holds `edges-changed` | Yes, value 1 |
| `GITHUB_OUTPUT` holds `impact-report` | Yes, the full report |
| `GITHUB_STEP_SUMMARY` exists | Yes; 0 bytes on the comment path |

A first probe run failed because the probe did not pre-create `GITHUB_OUTPUT`; a real runner creates that file before the step. After the probe created the empty file, the run passed. The failure path wrote `Missing file at path: ...` to the summary, so that path is also observed.

### Phase 4 docs read-through

`docs/ci-cd.md` holds these anchored headings: Add the action (line 6); Install and build (23); Cache, first pull request, and forks (36); The impact report and the marker (49); fail-on-impact and critical-paths (63); Troubleshooting (70); Security posture (84); Verification status (96).

`README.md` holds one pointer line at line 5: `docs/ci-cd.md - CI/CD setup for the repo-graph GitHub Action: add the action, read the impact report, and repair a failed run.`

Claim check with `grep -i 'verified\|windows\|minutes\|posted' docs/ci-cd.md` gives two hits, and neither is a live claim.

| Hit | Context | Verdict |
|---|---|---|
| line 21 `The job stops after 10 minutes.` | The workflow timeout | True, not a live run claim |
| line 31 `... and bin/repo-graph.exe on Windows.` | The Windows binary name | True, not a "verified on Windows" claim |

`grep -i 'never executes\|cannot execute\|does not execute\|no code' docs/ci-cd.md` gives no hit. The guide never says that pull-request code cannot execute. The later-gate paragraph sits at line 97 and holds `later gate`.

Doc values equal the code:

| Value | Guide | Code |
|---|---|---|
| Bun version | `1.3.14` | `action.yml:44` |
| Marker | `<!-- repo-graph-impact -->` | `graphing-tools/action-github.ts:16` |
| Comment cap | `60000` | `graphing-tools/action-report.ts:29` |
| Memory limit | `4096` | `.github/workflows/repo-graph.yml:21` |
| Cache key | `repo-graph-<os>-<base-sha>` | `action.yml:66` and `:86` |

### Phase 4 diff and gates

`git diff --stat 70d15b7..HEAD`:

```
 README.md                                          |   2 +
 docs/ci-cd.md                                      |  98 +++++
 graphing-tools/action-docs.test.ts                 | 448 +++++++++++++++++++++
 measure/generated/architecture.json                | 160 +++++++-
 measure/tech-debt.md                               |   2 +-
 measure/tracks/ci_cd_integration_20260528/plan.md  |  15 +-
 .../ci_cd_integration_20260528/test-strategy.md    |  29 +-
 .../ci_cd_integration_20260528/verify-notes.md     |  90 +++++
 8 files changed, 827 insertions(+), 17 deletions(-)
```

| Gate | Result |
|---|---|
| Red command `bun test graphing-tools/action-docs.test.ts` | 24 pass, 0 fail, 382 expect calls, 1 file, exit 0 |
| EXISTING_SET (15 files) | 372 pass, 0 fail, 10,663 expect calls, 15 files, exit 0 |
| FULL `bun test` | 1,635 pass, 7 skip, 0 fail, 48,158 expect calls, 80 files, exit 0 |
| `bun run typecheck` and `bun run typecheck:compat` | Exit 0 |
| `bun run lint` | Exit 0; the one known warning that ESLint ignores `entry.ts`, covered by `tsc` |
| `bun run build` | Exit 0; the binary sha256 stays `3fa60f8d...` |
| `bun run doctor` | Exit 0 |

### `bun run check`

`bun run check` exits 1 only at its own doctor step. Typecheck, typecheck:compat, lint, build, and generate pass in that run. `generate` writes a fresh `generated_at` (`2026-12-05T21:29:47.025Z` becomes `2026-12-05T22:00:50.590Z`), so `git diff --exit-code measure/generated/` fails and doctor reports `Generated docs are stale`. The run edited no file to hide this. The committed copy was restored after the run with `git checkout -- measure/generated/architecture.json`.

Results match the Phase 4 plan. R4 stays an open later gate; this section claims no live run.

## Phase 4 fix round

This section records mechanical verification. It claims no human sign-off. Base HEAD is `8bb352f98ac09434e440ec5a2c8c4ec20d65db78` (Red `fecbb88`, plan and strategy `f8cabab`, Green docs `66a5924`, plan `8bb352f`). Every command ran through heavy-run with `TMPDIR=/home/daniebo/.cache/repo-graph-scratch`.

### Gates

| Gate | Result |
|---|---|
| Red command `bun test graphing-tools/action-docs.test.ts` | 27 pass, 0 fail, 440 expect calls, 1 file, exit code 0 |
| EXISTING_SET (15 files) | 372 pass, 0 fail, 10,663 expect calls, 15 files, exit 0 |
| FULL `bun test` | 1,638 pass, 7 skip, 0 fail, 48,216 expect calls, 80 files, exit 0 |
| `bun run typecheck` and `bun run typecheck:compat` | Exit 0 |
| `bun run lint` | Exit 0; the one known warning that ESLint ignores `entry.ts`, covered by `tsc` |
| `bun run build` | Exit 0; the binary sha256 stays `3fa60f8ddd35ab67e4350bcab6e0d2365b4739ae1a71efdd929123a6eccbd2c2` |
| `bun run doctor` | Exit 0 |

### Render check

Tool: `pandoc 3.7.0.2`, `pandoc -f gfm docs/ci-cd.md -t html`. No tool was installed.

| Line | Visible text in the HTML | Angle-bracket value kept |
|---|---|---|
| Action reference | `bodangren/repo-graph/.github/actions/repo-graph-action@<sha>` | Yes |
| Cache key | `repo-graph-<os>-<base-sha>` | Yes |
| Marker | `<!-- repo-graph-impact -->` | Yes |

Each value sits in a `<code>` element with escaped brackets (`&lt;sha&gt;`, `&lt;os&gt;`, `&lt;base-sha&gt;`, `&lt;!-- repo-graph-impact --&gt;`), so GFM shows the full text. A grep of the HTML for a raw `<sha>` or a raw `<!-- repo-graph-impact -->` outside a code span gives no hit. No visible raw tag remains.

### Claim check

The Security posture residual reads verbatim:

> Pull-request .env residual: The compiled scan and diff children read a .env file in their working directory. A .env file can set GIT_CONFIG_GLOBAL, GIT_DIR, GIT_WORK_TREE, or REPO_GRAPH_MAX_RSS_MB. A committed config can set `core.fsmonitor`, and git then runs that value as a hook. The child environment holds no token variable because `runProcess` drops every variable whose name matches `/TOKEN/i`. Injected child code can read the parent process environment through `/proc` on Linux. The token is therefore not isolated from a same-repo pull request.

The later fix line reads: "Run the scan and diff children in a safe child working directory. Keep the directory outside the pull-request tree."

`grep -i "no token is reachable\|credential-less\|token is safe\|token is isolated from" docs/ci-cd.md` gives no hit. The guide never says the token is isolated.

`grep -i "verified\|windows\|minutes\|posted" docs/ci-cd.md` gives two hits, and neither is a live claim.

| Hit | Context | Verdict |
|---|---|---|
| line 27 `The job stops after 10 minutes.` | The workflow timeout | True, not a live run claim |
| line 37 `... writes bin/repo-graph.exe on Windows.` | The Windows binary name | True, not a "verified on Windows" claim |

### Inputs and outputs

`action.yml` declares six inputs and three outputs. Every id appears in `docs/ci-cd.md` inside a code span.

| Kind | Id | In a code span |
|---|---|---|
| Input | `base-ref` | Yes |
| Input | `working-directory` | Yes |
| Input | `github-token` | Yes |
| Input | `comment-on-pr` | Yes |
| Input | `fail-on-impact` | Yes |
| Input | `critical-paths` | Yes |
| Output | `nodes-changed` | Yes |
| Output | `edges-changed` | Yes |
| Output | `impact-report` | Yes |

### Diff and unchanged product

`git diff --stat 671a959..HEAD`:

```
 docs/ci-cd.md                                      |  70 +++++----
 graphing-tools/action-docs.test.ts                 | 166 +++++++++++++++++++--
 measure/tracks/ci_cd_integration_20260528/plan.md  |   6 +
 .../ci_cd_integration_20260528/test-strategy.md    |  16 +-
 4 files changed, 211 insertions(+), 47 deletions(-)
```

`git diff --stat 70d15b7..HEAD -- graphing-tools/action-*.ts .github package.json` shows one path, `graphing-tools/action-docs.test.ts` (+584), which is the Phase 4 docs test. The four action modules (`action-inputs.ts`, `action-report.ts`, `action-github.ts`, `action-run.ts`), `action.yml`, `entry.ts`, the workflow, and `package.json` are unchanged.

### `bun run check`

`bun run check` exits 1 only at its own doctor step. Typecheck, typecheck:compat, lint, build, and generate pass in that run. `generate` writes a fresh `generated_at` (`2026-12-05T22:01:37.238Z` becomes `2026-12-05T22:31:36.689Z`), so `git diff --exit-code measure/generated/` fails and doctor reports `Generated docs are stale`. No file was edited to hide this. The committed copy was restored after the run with `git checkout -- measure/generated/architecture.json`.

Results match the Phase 4 fix-round plan. R4 stays an open later gate.

### Phase 4 binary smoke

Binary: `/home/daniebo/.local/bin/repo-graph`, sha256 `3fa60f8ddd35ab67e4350bcab6e0d2365b4739ae1a71efdd929123a6eccbd2c2`. Fixture generator: `/home/daniebo/.cache/repo-graph-scratch/p4smoke-generate.ts`. Fixture root: `/home/daniebo/.cache/repo-graph-scratch/p4smoke`. Every command ran through heavy-run with `TMPDIR=/home/daniebo/.cache/repo-graph-scratch`.

Small project: 10 TypeScript files under `p4smoke/small` in a scratch git repository. The base scan ran with `REPO_GRAPH_MAX_RSS_MB=4096` and wrote `p4smoke/small.db`. It exits 0 and scans 30 nodes and 29 edges.

Update: the probe edits `f2.ts` and `f7.ts`, then runs `/usr/bin/time -v -o p4smoke/update.time repo-graph update p4smoke/small.db p4smoke/small/f2.ts p4smoke/small/f7.ts` with `REPO_GRAPH_MAX_RSS_MB=4096`.

| Number | Value |
|---|---|
| Exit code | 0 |
| Update line | `Updated 2 files (21 → 21 nodes, 22 → 20 edges)` |
| Wall time (`/usr/bin/time -v`) | 0.27 s |
| Peak RSS (`/usr/bin/time -v`) | 148,328 KB (144.9 MiB) |

Memory guard: 2,000 TypeScript files under `p4smoke/large/src`. The scan runs with `REPO_GRAPH_MAX_RSS_MB=1`, a limit far below the need.

| Number | Value |
|---|---|
| Exit code | 4 |
| Message | `memory budget exceeded at scan-batch: RSS 293 MiB > limit 1 MiB (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope` |
| Stage | `scan-batch` |

The memory guard is still in the installed binary. It stops the scan before persistence and exits 4.
