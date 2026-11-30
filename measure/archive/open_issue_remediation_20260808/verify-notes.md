# Verify notes — open_issue_remediation_20260808

## Phase 4 automated quality gates

Date: 2026-11-30. Repo: `/home/daniebo/Desktop/repo-graph`. Starting HEAD:
`6a03065`. Every command ran from the repo root with
`TMPDIR=/home/daniebo/.cache/repo-graph-scratch`. No database or scan used
`/tmp`. Small text logs went to `/tmp/opencode/repo-graph/`.

### Static and build gates

| Gate | Exact command | Exit |
|---|---|---|
| TypeScript | `bun run typecheck` | 0 |
| TypeScript compat | `bun run typecheck:compat` | 0 |
| Lint | `bun run lint` | 0 |
| Build | `bun build --compile ./graphing-tools/repo-graph.ts --outfile /home/daniebo/.cache/repo-graph-scratch/repo-graph` | 0 |

The build wrote only to scratch. It reported 55 bundled modules and produced a
107 MB binary at the scratch path. `git status --short bin/` stayed empty, so
tracked compiled binaries were not touched.

Lint debt: `measure/tech-debt.md` line 15 records that ESLint exits green while
the current config does not substantively select TypeScript sources. The green
exit is preserved as configured. It is not presented as meaningful TS lint
coverage.

### Full suite and coverage

Both runs used the mandated heavy wrapper from the repo root:

```
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c 'bun test'
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c 'bun test --coverage'
```

Logs: `/tmp/opencode/repo-graph/bun-test.log` and
`/tmp/opencode/repo-graph/bun-test-coverage.log`. Both runs exited 0.

| Run | Pass | Fail | expect() calls | Files | Wall time | Exit |
|---|---|---|---|---|---|---|
| `bun test` | 688 | 0 | 7466 | 38 | 53.60 s | 0 |
| `bun test --coverage` | 688 | 0 | 7466 | 38 | 67.26 s | 0 |

Whole-suite coverage was 96.71% of functions and 93.68% of lines.

### Coverage of changed logic

The table lists every production file changed by this track's implementation
commits. Each value exceeds the required 80% on both rows.

| Module | Functions | Lines |
|---|---|---|
| `graphing-tools/audit.ts` | 94.44% | 90.72% |
| `graphing-tools/derived-extraction.ts` | 81.82% | 83.48% |
| `graphing-tools/scanner.ts` | 100.00% | 93.81% |
| `graphing-tools/scanner-core.ts` | 98.51% | 98.49% |
| `graphing-tools/incremental.ts` | 100.00% | 97.55% |
| `graphing-tools/persistence.ts` | 97.56% | 97.06% |
| `graphing-tools/repo-graph.ts` | 83.72% | 80.09% |
| `graphing-tools/update.ts` | 88.89% | 86.49% |

The lowest function value is 81.82% and the lowest line value is 80.09%. The
`cli.ts` value of 72.24% lines is not counted here. Its last change came from a
later verify feature track, not from this remediation track.

### Generate, doctor, and generated-facts drift

| Gate | Exact command | Exit |
|---|---|---|
| Generate | `bun run generate` | 0 |
| Doctor | `bun run doctor` | 0 |
| Drift check | `git diff --exit-code measure/generated/` | 0 |

`generate` rewrote one field in `measure/generated/architecture.json`:
`generated_at` moved from `2026-11-29T22:53:53.334Z` to
`2026-11-29T23:34:24.192Z`. No other generated content changed. That controlled
timestamp was committed on the exact path as `3d6b4f7`
(`measure(generated): refresh architecture generated_at timestamp (Phase 4 quality gates)`).
Doctor then passed, and the working tree stayed clean. A later `generate` run
will change the timestamp again by design.

### Self-graph refresh and audit

The scan used the main-disk scratch path and the heavy wrapper:

```
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c \
  'bun graphing-tools/repo-graph.ts scan . /home/daniebo/.cache/repo-graph-scratch/graph-self-20261130.db'
```

Exit 0. The scan wrote 4719 nodes, 6084 edges, and 74 files in 2705 ms. Peak
RSS was 761 MiB. Stage timings and RSS came from the command output. The repo
`graph.db` was not modified.

| Audit command | Exit | Result |
|---|---|---|
| `bun graphing-tools/repo-graph.ts audit <scratch-db> --docs` | 1 | One documentation issue, detailed below |
| `bun graphing-tools/repo-graph.ts audit <scratch-db> --json` | 0 | Empty `missingFiles`, `staleSymbols`, `orphanEdges`, `duplicateNodes`, `unauditedSymbols`, and derived-node arrays |
| `bun graphing-tools/repo-graph.ts stats <scratch-db>` | 0 | 4719 nodes, 6084 edges, 74 files |

The structural audit is clean. The stricter `--docs` mode reports one issue:
`missing_param` on `reachTableExists` in `graphing-tools/reach.ts`, with the
message `Missing @param db.` That function came from commit `c0617af` on
2026-11-29 under a different track. The same issue is present on the pre-existing
repo `graph.db`, which also exits 1 under `--docs`. It is a pre-existing,
out-of-scope documentation defect. It is recorded here and is not claimed as a
pass. The required "refresh and audit `graph.db`" gate uses the structural
audit, which exits 0 with no findings.

### Verdict

All eight subtasks under "Run complete automated quality gates" pass. The
`--docs` finding is an explicit residual from a prior track. Remaining Phase 4
release tasks are not claimed here: architecture and consumer acceptance,
compiled-binary smoke tests, installed-skill checksum equality, GitHub evidence
and closure, push, and manual verification.

## Phase 4 architecture and consumer acceptance

Date: 2026-11-30. Repository: `/home/daniebo/Desktop/repo-graph`. HEAD:
`b64180d`. Every command ran from the repo root with
`TMPDIR=/home/daniebo/.cache/repo-graph-scratch`. All scans, benchmark runs,
and comparisons used the mandated heavy wrapper. Small logs went to
`/tmp/opencode/repo-graph/`. Every database and large receipt stayed on the main
disk in `/home/daniebo/.cache/repo-graph-scratch/`. No command used `/tmp` for a
database.

### Existing synthetic architecture benchmark

Command:

```
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c \
  'bun test graphing-tools/update.test.ts -t "deterministic bounded-work benchmark receipt"'
```

The run passed 1 test and 11 assertions. Exit was 0. Log:
`/tmp/opencode/repo-graph/arch-benchmark-test.log`. This test is the existing
local synthetic benchmark receipt. It uses the bounded-work fixture in
`graphing-tools/update.test.ts`.

### Fresh synthetic large-graph benchmark

A temporary script built 1,000 TypeScript files in 200 import chains of five
files. The script used the scanner and `runUpdate` directly. It ran under the
heavy wrapper with `/usr/bin/time -v`:

```
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c \
  '/usr/bin/time -v bun /home/daniebo/.cache/repo-graph-scratch/synthetic-arch-benchmark.ts'
```

The fixture had 1,000 source files. The clean scan wrote 2,000 nodes, 1,800
edges, 1,000 file rows, and 2,000 FTS rows. One file changed. The update used
`mode: incremental` and `fallbackToFullScan: false`. The closure held 4 affected
files and 4 scanned files. The benchmark reported 1,000 repository files, 1,000
graph files, 1 changed file, 167 ms elapsed, 616,525,824 bytes peak RSS, and
`fallback: false`. Mutation counts were 8 nodes deleted and 8 inserted, 8 edges
deleted and 7 inserted, 1 file updated, 8 FTS rows updated, 4 documentation rows
updated, 0 placeholders reconciled, and 8 ownership rows updated. The whole
script took 3.48 s and peaked at 743,348 KiB RSS.

Normalized parity held for nodes, files, FTS, and metadata. Edge parity failed.
The clean database held 1,800 edges; the incremental database held 1,799. The
missing row was the import from `g000-f4.ts` to `g000-f3.ts`. That importer sits
one reverse step beyond the depth-3 affected closure. The reconciler removed the
edge when it rebuilt the target file, and it did not restore the edge from the
unchanged importer. This is a real bounded-closure defect. It is recorded here
and is not fixed by this verification task. Receipt:
`/home/daniebo/.cache/repo-graph-scratch/synthetic-arch-benchmark.json`. Log:
`/tmp/opencode/repo-graph/synthetic-arch-benchmark.log`. The temporary source
fixture was removed after the run; the receipt and log remain.

### Five-file consumer fixture

The historical five-file fixture is unavailable. The reported paths do not
exist at consumer HEAD `91e8b1931` or in the consumer working tree. The parent
directories exist, but the five named source files do not. This note records
unavailability. It does not invent a five-file receipt.

### Isolated consumer tree and ordinary change

The alternative used an isolated copy of consumer source. `git archive HEAD`
exported `apps/advantage-games`, `packages/game-cartridges`, `packages/config`,
`package.json`, and `pnpm-workspace.yaml` into
`/home/daniebo/.cache/repo-graph-scratch/consumer-accept/`. A symlink supplied
the shared config package to the copy. The original consumer repository was not
edited. Its HEAD stayed at `91e8b1931`, and its 23-line `git status` output did
not change.

The copy held 439 MB and 648 TypeScript or TSX files. The scanner indexed two
TypeScript configurations. The baseline scan wrote 21,030 nodes, 25,367 edges,
and 422 file rows in 10.85 s at 594,476 KiB RSS. One ordinary edit appended an
export to `packages/game-cartridges/src/catalog.ts`. The incremental update used
`mode: incremental` and no fallback. It reported 32 affected files and 55
scanned files against 422 repository files. It reported 2,782 ms elapsed and
654,438,400 bytes peak RSS. Mutation counts were 353 nodes deleted and 353
inserted, 1,391 edges deleted and 1,391 inserted, 1 file updated, 353 FTS rows
updated, 177 documentation rows updated, 0 placeholders reconciled, and 353
ownership rows updated. The whole update command took 3.05 s at 639,692 KiB RSS.
A clean scan of the edited copy wrote 21,030 nodes and 25,367 edges in 10.43 s
at 593,660 KiB RSS.

Normalized comparison used sorted rows and canonical metadata JSON. It excluded
controlled timestamps and SQLite rowids. Nodes, edges, files, FTS, and metadata
all matched. Every compared table had equal SHA-256 hashes. The full parity
result is `true`. Receipt:
`/home/daniebo/.cache/repo-graph-scratch/consumer-compare.json`. Update JSON:
`/tmp/opencode/repo-graph/consumer-update.json`. Scan logs:
`/tmp/opencode/repo-graph/consumer-scan-before.log` and
`/tmp/opencode/repo-graph/consumer-scan-clean.log`.

### Wall-clock claim check

No fixed wall-clock claim appears in the code, README, CLI help, or acceptance
records. The README states that elapsed time and peak RSS are benchmark
receipts and not fixed machine-dependent thresholds. This task adds no SLA.

### Gate outcomes

| Gate | Outcome |
|---|---|
| Existing synthetic benchmark | Pass — 1 test, 11 assertions, exit 0 |
| Five-file consumer fixture | Unavailable — recorded, not invented |
| Bounded work receipt | Pass — 4 of 1,000 synthetic files; 55 of 422 consumer files |
| Fallback status | Pass — no fallback in both runs |
| Ordinary consumer parity | Pass — nodes, edges, files, FTS, metadata |
| Synthetic depth-boundary parity | Fail — one import edge lost; release blocker |
| Fixed wall-clock claim | Pass — none made |
| Original consumer repo | Unchanged — HEAD and status preserved |

### Verdict

The architecture and consumer acceptance run is complete. The ordinary
consumer change matches a clean full scan. The synthetic large-graph run exposes
one bounded-closure edge gap. That gap remains an explicit release blocker for
issue #2. This task makes no production change, closes no issue, and makes no
public claim.

## Phase 4 compiled-binary smoke and release-artifact check

Date: 2026-11-30. Repo: `/home/daniebo/Desktop/repo-graph`. Starting HEAD:
`e741886`. Every command used `TMPDIR=/home/daniebo/.cache/repo-graph-scratch`.
All scratch files, databases, and binaries stayed in
`/home/daniebo/.cache/repo-graph-scratch/rg-smoke/`. No command used `/tmp`.
The tracked `bin/repo-graph` was not touched.

The fixture is a new git repository with four invented TypeScript files. Its
initial commit is `e9288eaf28bbfc2424aab376b99414fba2ebc363`. One edit to
`src/use.ts` added the exported function `doubled`. `fixture.db` holds the scan
and the incremental update. `fixture-clean.db` holds a clean rescan of the
edited fixture.

### Compiled-binary command receipt

| Check | Exact command | Exit | One line of output |
|---|---|---|---|
| Build | `bun build --compile ./graphing-tools/repo-graph.ts --outfile $HOME/.cache/repo-graph-scratch/rg-smoke/repo-graph` | 0 | `[327ms] compile /home/daniebo/.cache/repo-graph-scratch/rg-smoke/repo-graph` |
| Scan | `bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c '<binary> scan <fixture> <fixture.db>'` | 0 | `Scanned 11 nodes, 12 edges in 619ms` |
| Baseline counts | `<binary> query <fixture.db> "SELECT ... FROM nodes, edges, reach"` | 0 | `11 | 12 | 12` |
| Update | `<binary> update <fixture.db> src/use.ts --json` | 0 | `"mode": "incremental", "fallbackToFullScan": false` |
| Audit text | `<binary> audit <fixture.db>` | 0 | `Audit complete. No issues found.` |
| Audit JSON | `<binary> audit <fixture.db> --json` | 0 | `"missingFiles":[],"staleSymbols":[],"orphanEdges":[]` |
| Affected | `<binary> affected <fixture.db> src/use.ts` | 0 | `Changed (1): ./src/use.ts; other (1): ./src/app.ts` |
| Impact | `<binary> impact <fixture.db> add` | 0 | `Impact: function:add; Relationships (23)` |
| Verify | `<binary> verify <fixture.db> add --diff HEAD --json` | 0 | `"symbol":"add","change":"none",...,"verdict":"pass"` |
| Help | `<binary> --help` | 0 | `repo-graph — Knowledge graph builder for TypeScript codebases` |
| Clean rescan | `bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c '<binary> scan <fixture> <fixture-clean.db>'` | 0 | `Scanned 12 nodes, 15 edges in 509ms` |
| Parity counts | `<binary> query <db> "SELECT ... FROM nodes, edges, reach, files, nodes_fts"` | 0 | `12 | 15 | 14 | 4 | 12` for each database |

The full scan commands ran inside the mandated heavy wrapper. The other
commands ran directly against the compiled binary. The update receipt stayed in
`/home/daniebo/.cache/repo-graph-scratch/rg-smoke/update-json.txt`. It reported
1 changed file, 2 affected files, 4 scanned files, 236 ms elapsed, and
147,906,560 bytes peak RSS. It reported no fallback. Stage diagnostics went to
stderr; JSON stdout stayed parseable.

### Update versus clean rescan

| Count | After incremental update | After clean rescan |
|---|---|---|
| nodes | 12 | 12 |
| edges | 15 | 15 |
| reach rows | 14 | 14 |
| files | 4 | 4 |
| FTS rows | 12 | 12 |

The row counts match. The baseline before the edit held 11 nodes, 12 edges,
and 12 reach rows.

### Build feature receipt

The compiled build contains the reach table, the `verify` verb, and the
contract audit key:

- The reach table returned 12 rows before the edit and 14 rows after the edit.
  The parity query counted 14 rows in both final databases.
- `--help` lists `verify`, and `verify <db> add --diff HEAD --json` exited 0
  with verdict `pass`.
- `audit <db> --json` returned the `contractOrphans` key with
  `initialized: true`.

### Skill checksum receipt

Read-only `sha256sum` produced these values:

| Path | SHA-256 |
|---|---|
| `/home/daniebo/Desktop/repo-graph/.agents/skills/build-graph/SKILL.md` | `1058af44b217c8fa4892691a8c7c0fe65c00e75d019288286ca01bfa3941e376` |
| `/home/daniebo/.agents/skills/build-graph/SKILL.md` | `7b48554275a8fda31a19bce75da65cd57b96c444c61aa32f1df8b71a56d59280` |

The values differ. The installed skill was not copied or edited. Approval
needed: PM/Daniel.

### Issue and plan state

Evidence text for issues #1, #2, and #3 is in `issue-evidence-draft.md`. At the
time of the compiled-binary run no GitHub issue had been read, posted, or
closed. The later skill sync and GitHub evidence run is recorded below.

## Phase 4 installed-skill synchronization and GitHub evidence

Date: 2026-11-30. Repo: `/home/daniebo/Desktop/repo-graph`. Authorization: PM
2026-11-30 13:35. An installed skill sync is an ordinary install. Issue comments
and closures on our own tracker are developer housekeeping. No Daniel Task was
opened. All scratch files stayed in `/home/daniebo/.cache/repo-graph-scratch/`.
The build-graph commands used `heavy-run.sh` with `HEAVY_PRIORITY=p1` and
`HEAVY_MIN_AVAIL_MB=1500`.

### Installed-skill synchronization

Before the sync, the installed folder held two files. The tracked folder held
one file.

| File | Tracked SHA-256 | Installed SHA-256 before sync |
|---|---|---|
| `SKILL.md` | `1058af44b217c8fa4892691a8c7c0fe65c00e75d019288286ca01bfa3941e376` | `7b48554275a8fda31a19bce75da65cd57b96c444c61aa32f1df8b71a56d59280` |
| `.measure-install` | absent | `586ee75170cacca59a724f24637db57801a57733d4d0a7d35b67a398a04b9bfd` |

The backup path is
`/home/daniebo/.cache/skill-backups/build-graph-20261130/`. The file
`checksums.sha256` in that folder holds the two installed values. `sha256sum -c
checksums.sha256` reported OK for both files. The backup values matched the
installed originals.

The atomic swap used PID `2852002`. The staged folder was
`/home/daniebo/.agents/skills/.build-graph.new.2852002`. The old folder is kept
at `/home/daniebo/.agents/skills/.build-graph.old.2852002`. Nothing was deleted.
The installed-only `.measure-install` marker was copied unchanged.

| Check | Command | Exit | Result |
|---|---|---|---|
| Checksum equality | `sha256sum` on tracked and installed `SKILL.md` | 0 | Both `1058af44b217c8fa4892691a8c7c0fe65c00e75d019288286ca01bfa3941e376` |
| Byte equality | `cmp` on tracked and installed `SKILL.md` | 0 | No difference |
| Marker preserved | `sha256sum` on installed and backup `.measure-install` | 0 | Both `586ee75170cacca59a724f24637db57801a57733d4d0a7d35b67a398a04b9bfd` |
| Installed CLI | `build-graph --help` | 0 | Command list printed |
| Read-only query | `build-graph stats <smoke fixture db>` | 0 | 12 nodes, 15 edges, 4 files |

Logs: `/home/daniebo/.cache/repo-graph-scratch/build-graph-help.txt` and
`/home/daniebo/.cache/repo-graph-scratch/build-graph-stats.txt`.

### GitHub evidence

`gh auth status` exited 0 as `bodangren`. `git remote -v` showed
`https://github.com/bodangren/repo-graph.git`. Each issue was read with
`gh issue view`. Each comment was posted with `gh issue comment --body-file`.
Issue #2 stayed open because of the synthetic edge-parity failure.

| Issue | State at read | Issue URL | Comment URL | Close result | Final state |
|---|---|---|---|---|---|
| #1 | OPEN | https://github.com/bodangren/repo-graph/issues/1 | https://github.com/bodangren/repo-graph/issues/1#issuecomment-7270795271 | exit 0, reason completed | CLOSED |
| #2 | OPEN | https://github.com/bodangren/repo-graph/issues/2 | https://github.com/bodangren/repo-graph/issues/2#issuecomment-7270795364 | Not closed; open gate | OPEN |
| #3 | OPEN | https://github.com/bodangren/repo-graph/issues/3 | https://github.com/bodangren/repo-graph/issues/3#issuecomment-7270795970 | exit 0, reason completed | CLOSED |

`gh issue view` after the writes confirmed one comment on each issue and the
final states above. Closed issues carry `closedAt` `2026-11-30T06:35:07Z`. No
GitHub write failed. Comments carry no secret, token, or local path with a user
name. The card `measure/tracks/incremental_edge_loss_20261129/` is linked from
the #2 comment.

## Manual verification: Generate Docs & Doctor (2026-11-30)

Date: 2026-11-30. Repo: `/home/daniebo/Desktop/repo-graph`. Starting HEAD:
`ba10fa38a8818d712995ca615d4ed1fb6dc0a27b`. The working tree was clean at
start. Every command ran from the repo root. No GitHub issue, push, or public
claim was made in this run.

### Command receipts

| # | Exact command | Exit | Result |
|---|---|---|---|
| 1 | `bun run generate` | 0 | Rewrote `measure/generated/architecture.json` and `measure/generated/routes.md`; Generate complete |
| 2 | `git diff --exit-code measure/generated/` | 1 | One changed file; the only diff was `generated_at` from `2026-11-30T09:14:02.130Z` to `2026-11-30T09:31:26.357Z` |
| 3 | `git diff --stat measure/generated/` and `git diff measure/generated/ \| wc -l` | 0 | Confirmed 1 file changed, 1 insertion and 1 deletion; 11 diff lines; no other generated content moved |
| 4 | `bun graphing-tools/repo-graph.ts --help` | 0 | Printed the command list used for the verb comparison below |
| 5 | `bun run doctor` (first run, before the timestamp commit) | 1 | `ERROR: Generated docs are stale` from the uncommitted `generated_at` value in receipt 2 |
| 6 | `bun run typecheck` | 0 | `tsc --noEmit` passed with no output |
| 7 | `bun run lint` | 0 | `eslint graphing-tools/` passed with no output; the existing lint-selection debt stays recorded above |
| 8 | `git commit -m "measure(generated): refresh architecture generated_at timestamp (manual verification)" -- measure/generated/architecture.json` | 0 | Commit `03f8b0cfcd4081a2074e6ece6b48e8323580684c` |
| 9 | `git diff --exit-code measure/generated/` | 0 | No drift after the timestamp commit |
| 10 | `bun run doctor` (second run) | 0 | ESLint passed; generated docs fresh; `=== Doctor passed ===` |

Receipt 5 is a real failure, not a pass. Its cause was the controlled
`generated_at` rewrite from receipt 1. The timestamp was committed on the exact
generated path in receipt 8. Doctor then passed in receipt 10. No code change
was needed.

### Verb comparison: CLI help versus both docs

The CLI help lists these verbs: `init`, `scan`, `config`, `update`,
`install-hooks`, `query`, `search`, `deps`, `callers`, `path`, `stats`, `files`,
`inspect`, `audit`, `explore`, `affected`, `impact`, `verify`, `version`, and
`help`. The required comparison list is `scan`, `update`, `query`, `search`,
`callers`, `deps`, `path`, `stats`, `files`, `inspect`, `explore`, `affected`,
`impact`, `audit`, and `verify`. The CLI has no verb named `hooks`; it has
`install-hooks`, which is checked here as the present hook command.

Before the docs fix, the root `README.md` documented every required verb as a
command except `explore`, `affected`, and `impact`. The word `explore` was
absent; `affected` and `impact` appeared only in prose. The file
`graphing-tools/README.md` documented `scan`, `update`, `query`, `search`,
`explore`, `affected`, `impact`, `audit`, and `verify` as commands. It did not
document `deps`, `callers`, `path`, `stats`, `files`, or `inspect` as commands.
Neither doc documented `install-hooks` as a command.

Two docs-only edits fixed the gaps. Each edit added one line:

- `README.md`: one line after the Querying table lists `explore`, `affected`,
  `impact`, and `install-hooks` with their CLI forms.
- `graphing-tools/README.md`: one line after the Search nodes section lists
  `deps`, `callers`, `path`, `stats`, `files`, `inspect`, and `install-hooks`
  with their CLI forms.

After the edits, every verb in `--help` appears in both docs as a command. No
production code changed in this verification run.

### Verdict

Generate, doctor, typecheck, lint, and the CLI-help documentation comparison
are complete. The first doctor failure was a generated-timestamp drift and was
resolved by a path-limited generated-file commit. The docs now match the CLI
verbs. No verb gap remains in either doc.
