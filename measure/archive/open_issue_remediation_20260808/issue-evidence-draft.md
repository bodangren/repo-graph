# Issue evidence draft — open_issue_remediation_20260808

Status: draft. This task did not read, post, or close a GitHub issue.
Outward-facing GitHub writes need approval from Daniel.

Commit shas below come from `closure-matrix.md` in this track. Test receipts come
from `verify-notes.md` in this track. Smoke receipts come from the compiled
binary run recorded in `verify-notes.md` on 2026-11-30.

## Issue #1 — continuous-improvement checkpoint

### What was fixed

The tracked `build-graph` skill now requires one typed continuous-improvement
outcome at the end of each workflow. The contract requires a search of open and
closed issues, a scope guard, and one explicit outcome. A `submitted` outcome
requires a created URL. A `submission-failed` outcome requires the actual error.
A `no-report-warranted` outcome requires a concrete reason.

### Commits

- `ce758fe` — contract and closure matrix.
- `8e61839`, `ca7e89e` — Red skill-workflow tests and Red evidence review.
- `1379209` — tracked skill implementation.
- `07dfa11` — documentation and project memory.

### Test and smoke receipts

- Tracked-skill contract suite: 4 pass, 0 fail, 17 assertions at the Phase 1 base.
- Full suite: 688 pass, 0 fail, 7466 assertions, exit 0 (`303b34b`).
- Compiled binary `--help`: exit 0; the output lists the `verify` verb.
- Compiled binary `verify <db> add --diff HEAD --json`: exit 0; result
  `change: none`, `verdict: pass`, six callers listed.

### Open gate

The tracked SHA-256 value is
`1058af44b217c8fa4892691a8c7c0fe65c00e75d019288286ca01bfa3941e376`.
The installed SHA-256 value is
`7b48554275a8fda31a19bce75da65cd57b96c444c61aa32f1df8b71a56d59280`.
The values differ. No GitHub submission was attempted. Issue #1 is not closable
at this time.

## Issue #2 — bounded changed-file update

### What was fixed

An explicit-file update now discovers a bounded closure. The closure includes
reverse importers and relationship owners. The update scans and persists only
that closure. The result reports mode, fallback status, files scanned, affected
files, and mutation counts. Diagnostics go to stderr. JSON stdout stays valid.

### Commits

- `ce758fe` — incremental reconciliation contract.
- `8e61839` — Red incremental-equivalence tests.
- `bb5fc09` — bounded discovery, scanning, persistence, and fallback.
- `668bbe0`, `9aec06c`, `d4a3845` — integration and focused Green suites.
- `303b34b` — complete automated quality gates.
- `37c304a` — architecture and consumer acceptance.

### Test and smoke receipts

- Authoritative issue suite: 124 pass, 0 fail, 398 assertions.
- Full suite: 688 pass, 0 fail, 7466 assertions, exit 0.
- Changed-logic coverage: `incremental.ts` 96.73%, `persistence.ts` 89.86%,
  `update.ts` 86.49%, `repo-graph.ts` 80.13%.
- Synthetic graph: 1,000 files, 4 affected files, 4 scanned files, no fallback.
- Isolated consumer copy: 422 graph files, 55 scanned files, no fallback.
  Nodes, edges, files, FTS, and metadata matched a clean full scan.
- Compiled binary `update <db> src/use.ts --json`: exit 0; `mode: incremental`,
  `fallbackToFullScan: false`, 1 changed file, 2 affected files, 4 scanned files,
  236 ms elapsed, 147,906,560 bytes peak RSS.
- Compiled binary clean rescan and incremental result: 12 nodes, 15 edges,
  14 reach rows, 4 files, 12 FTS rows in each database.

### Open gate

The synthetic large-graph run lost one import edge beyond the reverse-depth
budget. This finding is recorded under `37c304a`. No GitHub evidence was
attached. Issue #2 is not closable at this time.

## Issue #3 — audit reconstruction and import resolution

### What was fixed

Standalone audit now reconstructs field and route identities with one shared
extractor. Supported forms leave `unauditedSymbols` empty. Removed or renamed
identities become `staleSymbols`. Import edges carry resolution metadata.
Excluded targets are non-actionable. A missing internal TypeScript target stays
actionable.

### Commits

- `ce758fe` — derived-node audit and import-resolution contracts.
- `8e61839` — Red audit and import-classification tests.
- `1f8d0cc` — shared derived-node reconstruction.
- `ec2fe7a` — import-resolution classification.
- `ca7e89e` — Red evidence review.
- `668bbe0`, `9aec06c`, `d4a3845` — integration and focused Green suites.
- `07dfa11`, `303b34b` — documentation and quality gates.

### Test and smoke receipts

- Authoritative issue suite: 124 pass, 0 fail, 398 assertions.
- Full suite: 688 pass, 0 fail, 7466 assertions, exit 0.
- Compiled binary `audit <db>`: exit 0; `Audit complete. No issues found.`
- Compiled binary `audit <db> --json`: exit 0; empty `missingFiles`,
  `staleSymbols`, `orphanEdges`, `duplicateNodes`, and `unauditedSymbols`.
  The `contractOrphans` key is present with `initialized: true`.

### Open gate

The `--docs` audit has one pre-existing JSDoc finding on `reachTableExists`.
That finding comes from commit `c0617af` under a different track. No GitHub
evidence was attached. Issue #3 is not closable at this time.

## Closure-matrix state after this task

| Issue | State |
|---|---|
| #1 | Implementation and compiled-binary receipts recorded. Skill checksums differ. GitHub evidence and closure pending. |
| #2 | Implementation and compiled-binary receipts recorded. Synthetic edge gap open. GitHub evidence and closure pending. |
| #3a | Implementation and compiled audit receipts recorded. GitHub evidence and closure pending. |
| #3b | Implementation and compiled JSON audit receipts recorded. GitHub evidence and closure pending. |

No issue was attached with evidence and no issue was closed in this task.
