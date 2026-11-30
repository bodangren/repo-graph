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
