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
