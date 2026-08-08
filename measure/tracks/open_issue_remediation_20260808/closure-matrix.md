# Closure and Evidence Matrix: Open Issue Remediation

This matrix is the durable release gate for issues #1, #2, and #3. Phase 1
defines the evidence shape and records the pre-fix receipt; runtime behavior,
Red tests, and final issue closure remain pending in later phases.

## Issue closure matrix

| Issue | Closure claim | Required evidence | Phase 1 baseline/evidence | Status |
|---|---|---|---|---|
| [#1](https://github.com/bodangren/repo-graph/issues/1) | Every build-graph workflow ends with an explicit continuous-improvement checkpoint. | Tracked-skill contract check; duplicate search receipt covering open and closed issues; scope-guard proof; `submitted` outcome with created URL, `submission-failed` outcome with actual error, or `no-report-warranted` outcome with reason; tracked/installed skill SHA-256 equality. | `baseline.md` records the passive current skill, both mismatched checksums, and the preserved reproduction. | Pending Phase 3/4 |
| [#2](https://github.com/bodangren/repo-graph/issues/2) | An explicit small changed-file update scans and persists only the bounded affected closure. | Architecture instrumentation showing the exact scanner/persistence file set; changed/affected closure receipt; add/edit/docs/rename/delete/import/call/schema/route equivalence against a clean full scan; rollback receipt; benchmark with files, nodes, edges, elapsed time, RSS, and fallback status; five-file consumer evidence when available. | `baseline.md` records 1 requested file versus 60 files presented to `scanProject`, `incremental` labeling, 8.69 s, 632,600 KiB RSS, and no update diagnostics. | Pending Phase 2/3/4 |
| [#3a](https://github.com/bodangren/repo-graph/issues/3) | Supported fields/routes are reconstructed in standalone audit and only genuinely unsupported forms remain unaudited. | Fresh-scan audit exits 0 with current fields/routes; edit/removal/rename produces exact `staleSymbols`; supported forms leave `unauditedSymbols`; unsupported forms remain visible in human and JSON output. | `baseline.md` records two fields plus one route as unaudited and exit 1 in the local minimal fixture; reported consumer counts are 282 fields and 154 routes. | Pending Phase 2/3 |
| [#3b](https://github.com/bodangren/repo-graph/issues/3) | Import edges carry explicit resolution metadata and excluded targets are non-actionable without hiding missing internal targets. | Generated `.d.ts`, CSS, external package, unresolved external, and missing internal fixtures; persisted metadata assertions; actionable orphan assertion for a missing internal TypeScript target; JSON and human audit receipts. | `baseline.md` records one CSS orphan in the local fixture and the reported consumer's 160 missing-target edges. | Pending Phase 2/3 |

Issue #3 is split into two independently verifiable claims, but it is not
closable until both rows are complete.

## Contract receipt required by Phase 1

The exported type contracts in `graphing-tools/contract.ts` define the shape
of the future receipts without changing runtime behavior:

| Contract | Required invariant |
|---|---|
| `DerivedNodeExtraction` / `DerivedNodeAuditSummary` | `field` and `route` identities use one shared extractor; `current`, `stale`, and `unsupported` remain distinct. |
| `ImportResolutionMetadata` | Every import edge can carry `resolved-internal`, `intentionally-excluded`, `external`, or `unresolved` plus explicit actionability and reason. |
| `NormalizedChangeSet` / `ReconciliationClosure` | Added, edited, deleted, and renamed paths normalize deterministically; reverse importers, relationship owners, and package owners enter the bounded closure. |
| `ReconciliationClosureBudget` / `UpdateFallbackReason` | The normal path is bounded; empty input, missing metadata, incompatible schema, oversized closure, and unsafe resolution have stable fallback reasons. |
| `UpdateResultContract` / `ReconciliationMutationCounts` | Results expose files scanned, affected-file count, fallback receipt, and node/edge/file/FTS/documentation/placeholder/ownership mutations. |
| `UpdateDiagnosticEvent` | Stage progress is stderr-only and cannot contaminate JSON stdout. |
| `ContinuousImprovementOutcome` | `submitted` requires a URL; `submission-failed` requires the actual error; `no-report-warranted` is explicit; all outcomes carry open/closed duplicate-search evidence and an in-scope target. |
| `SkillChecksumReceipt` | Release verification records both paths, both SHA-256 values, and equality. |

## Normalized comparison receipt

The following artifacts must be attached to the final release/issue records:

- Scan and update JSON results, including `mode`, fallback reason, files
  scanned, affected-file count, and mutation counts.
- Canonicalized `nodes`, `edges`, `nodes_fts`, `files`, `documentation`, and
  graph metadata rows, with only SQLite rowids, insertion order, controlled
  timestamps, and uncontrolled commit values normalized as described in
  `baseline.md`.
- Closure discovery diagnostics listing every changed, reverse-importer,
  relationship-owner, and package-owner path with its cause.
- Failure-injection receipt proving the prior graph, FTS, file freshness, and
  metadata state remains byte-for-byte/semantically unchanged after rollback.

## Release quality-gate matrix

| Gate | Receipt | Required before issue closure |
|---|---|---|
| Focused contract tests | `bun test graphing-tools/contract.test.ts` plus focused Phase 2 suites | Pass |
| TypeScript | `bun run typecheck` and `bun run typecheck:compat` | Pass |
| Complete tests/coverage | `bun test`, coverage report, changed-logic coverage over 80% | Pass |
| Static/build | `bun run lint`, `bun run build` | Pass, with existing lint-selection debt noted |
| Generated/architecture | `bun run generate`, `bun run doctor`, clean `measure/generated/` diff | Pass |
| CLI smoke | Compiled `scan`, `update`, `audit`, and JSON modes | Pass; JSON stdout remains parseable |
| Graph maintenance | Fresh `graph.db`, post-edit update/audit, graph stats | Pass |
| Consumer acceptance | Five-file update when the reported monorepo is available; otherwise explicit unavailable receipt | Recorded |
| Continuous improvement | One typed outcome plus duplicate search and scope evidence | Pass |
| Skill synchronization | Tracked/installed skill checksums match | Pass |
| Issue closure | Evidence linked to each individual row above | Only then |

## Checkpoint protocol

At the end of every build-graph workflow, record exactly one outcome:

1. Search both open and closed issues for duplicates.
2. Reject consumer-repository defects and unrelated reports as out of scope.
3. For an in-scope defect, submit one non-duplicate issue and record its URL;
   if submission fails, record the actual error.
4. If no in-scope defect was discovered, record `no-report-warranted` and a
   concrete reason.
5. During release verification, attach the tracked/installed skill checksum
   receipt.

This Phase 1 matrix is a contract and baseline, not a claim that any issue is
already closed.
