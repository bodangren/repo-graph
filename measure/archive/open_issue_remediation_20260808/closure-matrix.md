# Closure and Evidence Matrix: Open Issue Remediation

Synthetic large-graph edge parity: fixed by incremental_edge_loss_20261129 (commit 9ce40b7; 1000-file parity true, receipts in measure/archive/incremental_edge_loss_20261129 and graphing-tools tests). Known limits: tech-debt rows F7 and F8 (custom edge configuration cases). Issue #2 closed 2026-11-30 under PM 2026-11-30 13:35.

This matrix is the durable release gate for issues #1, #2, and #3. Phase 1
defines the evidence shape and records the pre-fix receipt; Phases 2 and 3
provide implementation and automated-test evidence. Compiled release
artifacts, consumer acceptance, and compiled-binary smoke receipts are recorded.
Skill synchronization and GitHub evidence comments are recorded. Push and final
track completion remain pending.

## Issue closure matrix

| Issue | Closure claim | Required evidence | Phase 1 baseline/evidence | Status |
|---|---|---|---|---|
| [#1](https://github.com/bodangren/repo-graph/issues/1) | Every build-graph workflow ends with an explicit continuous-improvement checkpoint. | Tracked-skill contract check; duplicate search receipt covering open and closed issues; scope-guard proof; `submitted` outcome with created URL, `submission-failed` outcome with actual error, or `no-report-warranted` outcome with reason; tracked/installed skill SHA-256 equality. | Tracked-skill contract passes 4 tests/17 assertions at this documentation base; duplicate-search/outcome receipt and checksum equality remain release evidence. | Checksum equality and evidence comment recorded; closed completed on 2026-11-30 under PM authorization |
| [#2](https://github.com/bodangren/repo-graph/issues/2) | An explicit small changed-file update scans and persists only the bounded affected closure. | Architecture instrumentation showing the exact scanner/persistence file set; changed/affected closure receipt; add/edit/docs/rename/delete/import/call/schema/route equivalence against a clean full scan; rollback receipt; benchmark with files, nodes, edges, elapsed time, RSS, and fallback status; five-file consumer evidence when available. | Phase 3 notes record the authoritative five-file suite (124 pass/398 assertions), incremental mode with 2 affected and 27 scanned files, no fallback, and bounded receipts; compiled binary and consumer evidence are recorded. | Evidence comment recorded; large-graph parity fixed in 9ce40b7; F7 and F8 in tech-debt.md; issue closed completed on 2026-11-30 under PM 2026-11-30 13:35 |
| [#3a](https://github.com/bodangren/repo-graph/issues/3) | Supported fields/routes are reconstructed in standalone audit and only genuinely unsupported forms remain unaudited. | Fresh-scan audit exits 0 with current fields/routes; edit/removal/rename produces exact `staleSymbols`; supported forms leave `unauditedSymbols`; unsupported forms remain visible in human and JSON output. | Phase 3 audit implementation and the authoritative five-file suite pass; the Phase 1 consumer counts remain historical, and compiled/consumer release evidence is recorded. | Evidence comment recorded; no open gate; issue closed completed on 2026-11-30 |
| [#3b](https://github.com/bodangren/repo-graph/issues/3) | Import edges carry explicit resolution metadata and excluded targets are non-actionable without hiding missing internal targets. | Generated `.d.ts`, CSS, external package, unresolved external, and missing internal fixtures; persisted metadata assertions; actionable orphan assertion for a missing internal TypeScript target; JSON and human audit receipts. | Phase 3 import-classification implementation and authoritative suite pass; compiled CLI smoke and consumer release evidence are recorded. | Evidence comment recorded; no open gate; issue closed completed on 2026-11-30 |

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

The 2026-11-30 sync meets the skill-synchronization gate. The tracked and
installed `SKILL.md` now share SHA-256
`1058af44b217c8fa4892691a8c7c0fe65c00e75d019288286ca01bfa3941e376`. The
earlier differing values are recorded in `verify-notes.md`.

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

This matrix remains a contract and evidence ledger, not a claim that any issue
is already closed.

## Phase 3 implementation and automated evidence

The implementation checkpoint recorded the following evidence before this
documentation task:

- Authoritative issue suite: `bun test graphing-tools/audit.test.ts
  graphing-tools/scanner.test.ts graphing-tools/persistence.test.ts
  graphing-tools/update.test.ts graphing-tools/repo-graph.test.ts` — 124 pass,
  0 fail, 398 assertions.
- Focused bounded-update regressions: 3 pass, 0 fail, 22 assertions; the
  touched update/repo-graph suites: 39 pass, 0 fail, 169 assertions.
- Both TypeScript compiler checks and lint passed. Changed-logic coverage was
  recorded as `incremental.ts` 96.73%, `persistence.ts` 89.86%, `update.ts`
  86.49%, and `repo-graph.ts` 80.13%; the narrow loaded-module aggregate was
  64.28% and is not presented as a whole-project coverage claim.
- The Phase 3 checkpoint recorded a live incremental update with no fallback,
  2 affected files, 27 scanned files, 62 graph files, and a clean audit with
  no missing files, stale symbols, orphan edges, duplicate nodes, or
  unaudited symbols.

## Phase 4 documentation receipt

The documentation task updated README/CLI guidance, the tracked skill, project
memory, and metadata. The complete automated quality gates now pass. Evidence is
in `verify-notes.md`: full suite, coverage above 80% for every changed module,
both TypeScript checks, lint, scratch build, generate, doctor, clean generated
diff, and a fresh scratch graph scan plus structural audit. The stricter `--docs`
audit has one pre-existing out-of-scope finding on `reachTableExists`.
The plan remains in-progress. Compiled-binary smoke tests, five-file consumer
acceptance, and the installed-skill checksum comparison are recorded in
`verify-notes.md`. The checksums first differed and now match after the sync.
The installed-skill synchronization, GitHub evidence comments, and closure of
issues #1 and #3 are recorded below. Push and final track completion remain
unclaimed. Issue #2 closure follows the synthetic parity fix in 9ce40b7.

## Phase 4 architecture and consumer receipt

The architecture and consumer acceptance run recorded evidence in
`verify-notes.md`. The existing synthetic benchmark passed. A fresh 1,000-file
synthetic graph produced an incremental update with 4 affected files, 4 scanned
files, no fallback, and measured elapsed time and RSS. Its normalized nodes,
files, FTS, and metadata matched a clean scan. Its edges did not match: one
import edge from an importer beyond the reverse-depth budget was lost. That
finding blocks issue #2 closure until the reconciler is corrected.

The historical five-file fixture is unavailable at consumer HEAD `91e8b1931`.
The alternative used an isolated copy of consumer source. One ordinary edit to
`catalog.ts` produced an incremental update with 32 affected files and 55
scanned files against 422 graph files, no fallback, and measured elapsed time
and RSS. Its normalized nodes, edges, files, FTS, and metadata all matched a
clean full scan. No fixed wall-clock claim was added. The original consumer
repository was not edited. This receipt does not close any issue.

## Phase 4 skill sync and GitHub evidence

Authorization: PM 2026-11-30 13:35. The installed skill sync is an ordinary
install. Comments and closures on our own tracker are developer housekeeping.
No Daniel Task was opened.

The installed skill folder was backed up to
`~/.cache/skill-backups/build-graph-20261130/`. Its `checksums.sha256` holds
`.measure-install` `586ee75170cacca59a724f24637db57801a57733d4d0a7d35b67a398a04b9bfd`
and `SKILL.md` `7b48554275a8fda31a19bce75da65cd57b96c444c61aa32f1df8b71a56d59280`.
`sha256sum -c` returned OK for both values. The atomic swap used PID `2852002`.
The old folder stays at `~/.agents/skills/.build-graph.old.2852002`. No file was
deleted. The installed-only marker `.measure-install` was carried over unchanged.
Tracked and installed `SKILL.md` now both hash to
`1058af44b217c8fa4892691a8c7c0fe65c00e75d019288286ca01bfa3941e376`, and `cmp`
exited 0. The installed `build-graph --help` exited 0. A read-only
`build-graph stats` query on the smoke fixture exited 0 with 12 nodes, 15 edges,
and 4 files.

`gh auth status` exited 0 as `bodangren`. The git remote is
`https://github.com/bodangren/repo-graph.git`.

| Issue | Issue URL | Comment URL | Close result | Final state |
|---|---|---|---|---|
| #1 | https://github.com/bodangren/repo-graph/issues/1 | https://github.com/bodangren/repo-graph/issues/1#issuecomment-7270795271 | `gh issue close 1 --reason completed` exit 0 | CLOSED |
| #2 | https://github.com/bodangren/repo-graph/issues/2 | https://github.com/bodangren/repo-graph/issues/2#issuecomment-7270795364; follow-up https://github.com/bodangren/repo-graph/issues/2#issuecomment-7273907182 | `gh issue close 2 --reason completed` exit 0 | CLOSED |
| #3 | https://github.com/bodangren/repo-graph/issues/3 | https://github.com/bodangren/repo-graph/issues/3#issuecomment-7270795970 | `gh issue close 3 --reason completed` exit 0 | CLOSED |

Each `gh issue comment` exited 0. A follow-up `gh issue view` confirmed the states
in the table. No GitHub write failed. The first #2 comment states the edge count
gap and links `measure/tracks/incremental_edge_loss_20261129/`; the card now sits
in `measure/archive/incremental_edge_loss_20261129/`. The follow-up #2 comment
records the parity fix, the test file names, and the full-suite counts.
`gh issue view 2` reports state CLOSED. Comments carry no secret, token, or local
path with a user name.
