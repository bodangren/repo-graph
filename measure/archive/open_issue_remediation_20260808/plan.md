# Implementation Plan: Open Issue Remediation

## Orchestration

- The main task owns decomposition, thread coordination, diff review, integration,
  graph maintenance, verification, and issue closure.
- Use Luna at `max` for the incremental-update architecture and persistence work.
- Use Luna at `xhigh` for audit, import classification, CLI, skill, and
  documentation implementation.
- Use Terra at `xhigh` for meaningful unit, integration, rollback, equivalence,
  and benchmark tests.
- Give each thread a bounded file/domain assignment. The orchestrator resolves
  overlaps and runs the authoritative integrated verification.
- Follow the Measure Red → Green → Refactor → commit → git-note lifecycle for
  every implementation task.

## Phase 1: Contract & Schema Definition [checkpoint: c7292ed]

_Blast radius: `runAudit` (0 recorded call edges; imported by `audit.test.ts` and
`repo-graph.ts`), `runUpdate` (0 recorded call edges; imported by
`update.test.ts` and `repo-graph.ts`), and `contract.ts` (27 importing files).
The zero caller counts are a known graph limitation and do not mean zero usage._

- [x] Task: Capture issue baselines and closure matrix (ce758fe)
    - [x] Preserve minimal reproductions for GitHub issues #1, #2, and #3.
    - [x] Record current audit output, exit codes, update execution stages,
      scanned-file counts, mutation counts, elapsed time, and peak RSS.
    - [x] Define the evidence required before each issue can be closed.
    - [x] Define normalized graph comparison rules that exclude nondeterministic
      metadata while preserving nodes, edges, FTS, files, and documentation.

- [x] Task: Define derived-node audit contracts (ce758fe)
    - [x] Specify a shared field/route identity extraction contract usable by
      both full scans and standalone audits.
    - [x] Define current, stale, and genuinely unsupported derived-node states.
    - [x] Preserve `unauditedSymbols` only for unsupported forms.
    - [x] Document all exported helpers and result-contract changes with JSDoc.

- [x] Task: Define import-resolution contracts (ce758fe)
    - [x] Add a typed resolution vocabulary covering resolved internal,
      intentionally excluded, external, and unresolved imports.
    - [x] Define which classifications are actionable orphan edges.
    - [x] Require classification to be persisted in edge metadata.
    - [x] Preserve actionable findings for missing internal source targets.

- [x] Task: Define incremental reconciliation contracts (ce758fe)
    - [x] Define changed-file normalization and affected-closure construction.
    - [x] Include reverse importers and cross-boundary relationship owners when
      their graph output can change.
    - [x] Define a bounded closure budget and explicit full-scan fallback
      conditions.
    - [x] Extend update results additively with fallback reason, files scanned,
      affected-file count, and mutation counts.
    - [x] Define atomic partial-reconciliation semantics for nodes, edges,
      files, FTS, metadata, placeholders, and package ownership.
    - [x] Define stage-diagnostic events that use stderr and preserve JSON stdout.

- [x] Task: Define continuous-improvement outcome contract (ce758fe)
    - [x] Specify `submitted`, `submission-failed`, and `no-report-warranted`
      outcomes.
    - [x] Require open-and-closed duplicate search before issue creation.
    - [x] Define the repo-graph/build-graph scope guard.
    - [x] Require a created URL or actual submission error.
    - [x] Define tracked-to-installed skill checksum verification.

- [x] Task: Measure - User Manual Verification 'Contract & Schema Definition' (c7292ed)
      (Protocol in workflow.md)

## Phase 2: Test [checkpoint: 892d6d7]

_Blast radius: tests cover `runAudit`, `runUpdate`, `createProject`,
`scanProject`, scanner-derived identities, persistence, FTS/files metadata,
CLI dispatch, and the tracked skill. All core function caller queries currently
return zero, so importing-file and compiled-CLI coverage is mandatory._

- [x] Task: Add Red audit reconstruction tests — Terra `xhigh` (8e61839)
    - [x] Prove unchanged schema fields and routes audit successfully.
    - [x] Prove removed and renamed fields and routes become stale.
    - [x] Cover `defineTable`, `z.object`, supported object schemas, and route
      declaration forms already recognized by the scanner.
    - [x] Prove supported fields/routes leave `unauditedSymbols`.
    - [x] Preserve human and JSON reporting for genuinely unsupported forms.
    - [x] Confirm the focused tests fail against the current implementation.

- [x] Task: Add Red import-classification tests — Terra `xhigh` (8e61839, ca7e89e)
    - [x] Cover generated Convex `.d.ts` targets and CSS imports.
    - [x] Cover external and unresolved module imports.
    - [x] Prove a missing internal TypeScript target remains actionable.
    - [x] Assert resolution metadata survives persistence and JSON output.
    - [x] Confirm the focused tests fail against the current implementation.

- [x] Task: Add Red incremental-equivalence tests — Terra `xhigh` (8e61839)
    - [x] Cover add, edit, documentation-only edit, rename, delete, import
      change, call change, schema change, and route change.
    - [x] Compare each incremental result with a separate clean full scan.
    - [x] Verify cross-boundary calls/imports and unresolved placeholders.
    - [x] Verify FTS, file freshness, metadata, package ownership, and custom
      edges.
    - [x] Confirm the focused tests fail against the current implementation.

- [x] Task: Add Red atomicity and fallback tests — Terra `xhigh` (8e61839)
    - [x] Inject failures before, during, and after partial reconciliation.
    - [x] Prove the previous database remains readable and unchanged.
    - [x] Cover empty input, missing metadata, incompatible schema, oversized
      affected closure, and unsafe resolution.
    - [x] Assert every fallback reports a stable reason.
    - [x] Prove normal explicit-file updates do not enter the full-scan path.

- [x] Task: Add architecture and performance tests — Terra `xhigh` (8e61839)
    - [x] Instrument project creation, scanning, and persistence to capture
      exact file and row denominators.
    - [x] Prove a small update does not receive the complete source-file set.
    - [x] Prove unchanged graph rows are not rewritten.
    - [x] Add a scalable synthetic fixture and deterministic benchmark receipt.
    - [x] Record elapsed time and peak RSS without using them as fixed pass/fail
      thresholds.
    - [x] Treat regression to whole-project work as a test failure.

- [x] Task: Add Red skill-workflow tests — Terra `xhigh` (8e61839)
    - [x] Assert the tracked skill requires the end-of-workflow checkpoint.
    - [x] Assert duplicate search covers open and closed issues.
    - [x] Assert the scope guard and explicit no-report outcome.
    - [x] Assert successful and failed submission reporting requirements.
    - [x] Confirm the tests fail against the current tracked skill.

- [x] Task: Review and preserve Red evidence — Orchestrator (ca7e89e)
    - [x] Run focused test commands and record the expected failures.
    - [x] Reject tests that pass without exercising the reported defect.
    - [x] Confirm fixtures follow existing Bun test conventions.
    - [x] Confirm the suite tests behavior rather than implementation trivia.

- [x] Task: Measure - User Manual Verification 'Test' (892d6d7)
      (Protocol in workflow.md)

## Phase 3: Implement [checkpoint: c865121]

_Blast radius: `scanProject` and `createProject` have 0 recorded call edges but
are consumed by `repo-graph.ts`, `batched-scan.ts`, update code, and scanner
tests. `persistence.ts` is imported by five files. Changes also affect every
CLI consumer relying on scan/update equivalence, audit exit codes, FTS, and
freshness._

- [x] Task: Implement shared derived-node reconstruction — Luna `xhigh` (1f8d0cc)
    - [x] Extract or expose canonical per-file schema-field and route identity
      derivation from the scanner.
    - [x] Reuse it from standalone audit rather than maintaining a second parser.
    - [x] Compare persisted and live identities deterministically.
    - [x] Preserve explicit unsupported-form disclosures.
    - [x] Make the audit Red suite Green.

- [x] Task: Implement import-resolution classification — Luna `xhigh` (ec2fe7a)
    - [x] Classify resolved targets against the indexed source-file set.
    - [x] Persist excluded, external, unresolved, and resolved metadata.
    - [x] Update orphan-edge evaluation to use metadata rather than path
      heuristics.
    - [x] Preserve real missing-internal-edge failures.
    - [x] Make the import-classification Red suite Green.

- [x] Task: Implement bounded update discovery — Luna `max` (bb5fc09)
    - [x] Replace whole-project `createProject` use for explicit-file updates.
    - [x] Reuse deepest-tsconfig ownership and bounded syntax-only project
      patterns from the scanner scalability work.
    - [x] Build the required changed/affected closure from the existing graph.
    - [x] Include deleted and renamed paths without requiring live source files.
    - [x] Stop at the documented safety budget and request an explicit fallback.
    - [x] Emit discovery diagnostics without changing stdout contracts.

- [x] Task: Implement bounded scanning and relationship repair — Luna `max` (bb5fc09)
    - [x] Scan only the changed/affected closure.
    - [x] Re-resolve cross-boundary calls, imports, custom edges, schemas,
      routes, hooks, and framework relationships.
    - [x] Preserve deterministic IDs and package ownership.
    - [x] Reconcile unresolved/external placeholders without leaking obsolete
      nodes.
    - [x] Avoid retaining ts-morph compiler worlds beyond their bounded batch.

- [x] Task: Implement atomic partial persistence — Luna `max` (bb5fc09)
    - [x] Delete and insert only rows owned by the reconciliation closure.
    - [x] Update dependent edges whose endpoints or resolution changed.
    - [x] Synchronize FTS, files, freshness, documentation, and graph metadata.
    - [x] Preserve untouched rows byte-for-byte where SQLite permits.
    - [x] Use transaction and atomic-promotion patterns that survive injected
      failure.
    - [x] Make equivalence and rollback suites Green.

- [x] Task: Implement fallback and progress contracts — Luna `xhigh` (bb5fc09)
    - [x] Add stable fallback reasons to update results and CLI output.
    - [x] Keep normal explicit-file updates on the incremental path.
    - [x] Emit progress only for long-running stages and only on stderr.
    - [x] Preserve valid JSON output under every success and fallback mode.

- [x] Task: Implement continuous-improvement checkpoint — Luna `xhigh` (1379209)
    - [x] Strengthen the tracked build-graph skill with the required checkpoint.
    - [x] Require duplicate search, scope validation, and explicit outcomes.
    - [x] Preserve the canonical `repo-graph` executable name.
    - [x] Make the skill-contract tests Green.
    - [x] Prepare atomic installed-skill synchronization, gated on filesystem
      approval during release verification.

- [x] Task: Integrate, refactor, and run focused Green suites — Orchestrator (668bbe0, 9aec06c, d4a3845)
    - [x] Review every delegated diff and reject overlapping or unrelated edits.
    - [x] Reconcile public contracts and add JSDoc where required.
    - [x] Run audit, update, persistence, scanner, CLI, skill, and integration
      suites.
    - [x] Record any necessary Green-phase test adjustments with explicit
      `deferral:` notes.
    - [x] Update `graph.db` after structural changes.

- [x] Task: Measure - User Manual Verification 'Implement' (c865121)
      (Protocol in workflow.md)

## Phase 4: Generate Docs & Doctor

_Blast radius: README, CLI help, AGENTS guidance, Measure memory, tracked skill,
installed skill consumers, and all three GitHub reports. Release verification
must exercise the compiled binary because source-only tests do not cover the
installed CLI path._

- [x] Task: Update documentation and project memory — Luna `xhigh` (07dfa11)
    - [x] Update README and CLI guidance for audit and incremental semantics.
    - [x] Document resolution metadata, fallback reasons, diagnostics, and
      benchmark interpretation.
    - [x] Mark the field/route audit tech-debt item resolved.
    - [x] Curate lessons learned while preserving the 50-line bound.
    - [x] Update track metadata and verification records.

- [x] Task: Run complete automated quality gates — Orchestrator (303b34b)
    - [x] Run `bun test` — 688 pass, 0 fail, 7466 assertions, exit 0 via heavy-run.
    - [x] Run `bun test --coverage` and require greater than 80% coverage for
      changed logic — exit 0; all eight changed modules exceed 80% on functions
      and lines; lowest values 81.82% functions and 80.09% lines.
    - [x] Run `bun run typecheck` and `bun run typecheck:compat` — both exit 0.
    - [x] Run `bun run lint` while noting the existing lint-selection debt —
      exit 0; debt recorded in `verify-notes.md`.
    - [x] Run `bun run build` — exit 0 into scratch; tracked `bin/` unchanged.
    - [x] Run `bun run generate` and `bun run doctor` — both exit 0.
    - [x] Verify generated facts have no uncommitted drift — `generated_at`
      committed as `3d6b4f7`; `git diff --exit-code measure/generated/` exit 0.
    - [x] Refresh and audit `graph.db` — scratch scan exit 0 with 4719 nodes and
      6084 edges; structural audit exit 0; `--docs` residual recorded.

- [x] Task: Run architecture and consumer acceptance — Orchestrator (37c304a)
    - [x] Run the synthetic large-graph architecture benchmark. Existing test:
      1 pass, 11 assertions. Fresh 1,000-file run: 4 affected files, 4 scanned
      files, no fallback.
    - [x] Check the five-file fixture. It is absent at consumer HEAD `91e8b1931`.
      An isolated consumer copy replaced it. See `verify-notes.md`.
    - [x] Record sizes, closure, elapsed time, RSS, mutations, and fallback.
      Consumer: 422 graph files, 55 scanned files. Synthetic: 1,000 graph files,
      4 scanned files. Neither run used a fallback.
    - [x] Compare incremental state with a clean full scan. Consumer parity
      passes on nodes, edges, files, FTS, and metadata. Synthetic edge parity
      fails: one import edge is lost beyond the reverse-depth budget. This is a
      recorded release blocker, not fixed here.
    - [x] Verify no fixed wall-clock claim. None was made. The README already
      describes elapsed time and RSS as receipts, not thresholds.

- [x] Task: Verify release artifacts — compiled smoke test and checksum comparison — Orchestrator — Evidence: 0b29e129d7838efb4e2514ff0aeae82bfb916112
    - [x] Smoke-test compiled `scan`, `update`, `audit`, and JSON modes.
        - Evidence: compiled binary at `/home/daniebo/.cache/repo-graph-scratch/rg-smoke/repo-graph`; build exit 0.
        - Evidence: fixture git repo with four invented TypeScript files; four-file scan exit 0; update exit 0 with `mode: incremental`, no fallback, 2 affected files, 4 scanned files.
        - Evidence: text audit exit 0 with no issues; JSON audit exit 0 with empty finding arrays and `contractOrphans` key; affected, impact, `verify --diff HEAD --json`, and `--help` each exit 0.
        - Evidence: clean rescan and incremental result each hold 12 nodes, 15 edges, 14 reach rows, 4 files, and 12 FTS rows. Full command table in `verify-notes.md`.
    - [x] Record the checksum comparison as a fact: tracked and installed skill checksums differ. Values are already on the checksum-match evidence line; no copy or edit was made.

- [x] Task: Synchronize the tracked build-graph skill to the installed skill (atomic replacement)
    - Authorization: PM 2026-11-30 13:35. An installed skill sync is an
      ordinary install, not a deletion gate. No Daniel Task is required.
    - [x] Back up the installed skill folder to
      `~/.cache/skill-backups/build-graph-20261130/` with `checksums.sha256`.
      Verify backup checksums match the installed originals.
    - [x] Replace the installed folder atomically. Carry over files that the
      tracked folder lacks, unchanged, and list them.
    - [x] Verify tracked and installed SHA-256 values match for every file.
      Run `build-graph --help` and one read-only query. Record exit codes.
    - Evidence: backup at `~/.cache/skill-backups/build-graph-20261130/`;
      `checksums.sha256` holds `.measure-install` `586ee75170cacca59a724f24637db57801a57733d4d0a7d35b67a398a04b9bfd` and `SKILL.md` `7b48554275a8fda31a19bce75da65cd57b96c444c61aa32f1df8b71a56d59280`; `sha256sum -c` returned OK for both.
    - Evidence: atomic swap used PID `2852002`. The old folder stays at
      `~/.agents/skills/.build-graph.old.2852002`. No file was deleted. The
      installed-only marker `.measure-install` was carried over unchanged.
    - Evidence: tracked and installed `SKILL.md` now both hash to
      `1058af44b217c8fa4892691a8c7c0fe65c00e75d019288286ca01bfa3941e376`;
      `cmp` exit 0. Before the sync the installed value was
      `7b48554275a8fda31a19bce75da65cd57b96c444c61aa32f1df8b71a56d59280`.
    - Evidence: installed `build-graph --help` exit 0; read-only
      `build-graph stats` on the smoke fixture exit 0 with 12 nodes, 15 edges,
      and 4 files. Both ran through `heavy-run.sh`.

- [x] Task: Attach acceptance evidence to GitHub issues #1, #2, #3 and close each issue when its closure matrix row is complete
    - Authorization: PM 2026-11-30 13:35. Commenting evidence on and closing
      issues of our own tracker is developer housekeeping. No Daniel Task is
      required.
    - [x] Read each issue title and state with `gh issue view` and its row in
      `closure-matrix.md`.
    - [x] Post one short factual comment per issue. Correct
      `issue-evidence-draft.md` to current facts. Use no product or company
      claims and no local paths with a user name.
    - [x] Close an issue only when its closure-matrix row is complete with no
      open gate. Keep the issue that depends on the large-graph edge-parity
      failure open. Its comment states the current state and links
      `measure/tracks/incremental_edge_loss_20261129/`.
    - [x] Record each issue URL, comment URL, close result, and any error.
    - Evidence: `gh auth status` exit 0 as `bodangren`; remote
      `https://github.com/bodangren/repo-graph.git` matches the target repo.
    - Evidence: #1 "Make continuous-improvement reporting an explicit workflow
      checkpoint", OPEN at read. Issue
      https://github.com/bodangren/repo-graph/issues/1. Comment
      https://github.com/bodangren/repo-graph/issues/1#issuecomment-7270795271
      (exit 0). Close exit 0, reason completed; state CLOSED, closedAt
      2026-11-30T06:35:07Z.
    - Evidence: #2 "repo-graph update does not complete for a small changed-file
      set", OPEN at read. Issue
      https://github.com/bodangren/repo-graph/issues/2. Comment
      https://github.com/bodangren/repo-graph/issues/2#issuecomment-7270795364
      (exit 0). Not closed: the large-graph edge-parity gate is open. State
      remains OPEN with one comment.
    - Evidence: #3 "audit: fresh scans fail on unaudited route/field nodes and
      excluded local imports", OPEN at read. Issue
      https://github.com/bodangren/repo-graph/issues/3. Comment
      https://github.com/bodangren/repo-graph/issues/3#issuecomment-7270795970
      (exit 0). Close exit 0, reason completed; state CLOSED, closedAt
      2026-11-30T06:35:07Z.

- [x] Task: Measure - User Manual Verification 'Generate Docs & Doctor' — Evidence: measure/archive/open_issue_remediation_20260808/verify-notes.md, 9cf0641
      (Protocol in workflow.md)
