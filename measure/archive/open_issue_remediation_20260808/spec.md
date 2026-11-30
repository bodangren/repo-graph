# Open Issue Remediation

## Overview

Deliver one umbrella correctness, performance, and workflow release that closes
GitHub issues #1, #2, and #3.

The release must make incremental updates genuinely proportional to their
changed/affected file set, make standalone audits accurately reconstruct
supported field and route nodes, distinguish excluded imports from broken
internal edges, and make continuous-improvement reporting an explicit,
auditable workflow checkpoint.

## Functional Requirements

### FR-1: Reproducible baselines

1. Preserve minimal automated reproductions for all three issues.
2. Capture the current update execution path, audit exit behavior, and tracked
   skill behavior before implementation.
3. Record normalized correctness and performance baselines.

### FR-2: Field and route stale-symbol reconstruction

1. Standalone audit must reconstruct field and route identities from current
   source without requiring a full graph rescan.
2. Reconstruction must reuse or share scanner extraction rules so audit and
   scan cannot silently diverge.
3. Removed or renamed fields and routes must appear in `staleSymbols`.
4. Current fields and routes must not appear in `unauditedSymbols`.
5. Human and JSON output must retain `unauditedSymbols` for genuinely
   unsupported future node forms without making supported forms unaudited.

### FR-3: Excluded import classification

1. Import edges targeting intentionally excluded, generated, declaration-only,
   or non-TypeScript files must receive an explicit non-actionable resolution
   classification.
2. Generated Convex declaration imports and CSS imports must not appear as
   structural orphan edges.
3. Missing internal source targets and genuinely broken edge endpoints must
   remain actionable audit failures.
4. Classification must be represented in persisted edge metadata rather than
   inferred from consumer-specific path-name heuristics.

### FR-4: True incremental update execution

1. A normal update with an explicit changed-file list must not construct, scan,
   or persist the complete project.
2. Work must be proportional to the changed files and the bounded dependency
   closure required to preserve graph correctness.
3. Added, edited, deleted, and renamed files must update nodes, edges, file
   freshness metadata, FTS rows, documentation, and package ownership.
4. Call, import, custom, schema, route, and framework relationships crossing
   the changed/unchanged boundary must remain correct.
5. Empty input, incompatible schema, missing required metadata, or an
   unresolvable safety condition may trigger a full scan. The fallback and its
   reason must be reported explicitly.
6. Long-running updates must emit stage diagnostics to stderr without
   contaminating JSON stdout.

### FR-5: Atomicity and semantic equivalence

1. Update mutations must be transactional and must not publish a partial graph.
2. Injected failures must leave the previous graph, FTS state, and freshness
   metadata intact.
3. Normalized incremental output must match a clean full scan for representative
   add, edit, documentation, rename, delete, import, call, schema, and route
   changes.
4. Unchanged graph rows must not be rewritten during the normal incremental
   path.

### FR-6: Architecture-based performance verification

1. Tests must prove that the scanner and persistence layers receive only the
   changed/affected closure when that closure is smaller than the repository.
2. Benchmarks must record repository size, graph size, changed-file count,
   affected closure, elapsed time, peak RSS, row counts, and fallback status.
3. Verification must include the reported five-file monorepo case when the
   consumer repository is available.
4. No fixed machine-dependent wall-clock SLA is required.
5. Any regression to whole-project work during normal incremental updates is a
   release blocker.

### FR-7: Continuous-improvement workflow

1. Every build-graph workflow must end with an explicit defect/friction
   checkpoint.
2. Before submission, the agent must search open and closed issues for
   duplicates.
3. Reports must be limited to concrete repo-graph utility or build-graph skill
   defects discovered during the workflow.
4. Agents must not report unrelated defects in the consumer repository or
   invent issues to satisfy the checkpoint.
5. A successful submission must surface the created issue URL.
6. A failed submission must surface the actual error.
7. “No report warranted” must be an allowed and explicit outcome.
8. The tracked and installed skill copies must be checksum-identical after
   release verification.

### FR-8: Documentation and release evidence

1. Update README, CLI guidance, audit semantics, incremental-update semantics,
   limitations, and skill instructions.
2. Preserve JSDoc on every exported function or contract changed by the release.
3. Record focused tests, complete test results, coverage, both TypeScript
   compiler checks, lint, build, generated facts, doctor, CLI smoke tests, and
   real-consumer evidence.
4. Close each GitHub issue only after its acceptance evidence is recorded.

## Non-Functional Requirements

1. Preserve deterministic node and edge identities and ordering.
2. Maintain SQLite transaction safety and bounded memory behavior.
3. Keep machine-readable output stable and diagnostic progress on stderr.
4. Add no new runtime or service dependency.
5. Maintain greater than 80% coverage for new and modified logic.
6. Keep scanner, audit, update, and skill contracts testable independently.

## Acceptance Criteria

- A freshly scanned graph containing supported fields and routes audits cleanly.
- Editing or removing a field or route without updating the graph produces a
  specific stale-symbol finding.
- Generated Convex declaration imports and CSS imports are not orphan edges,
  while a genuinely missing internal target remains an audit failure.
- A small changed-file update does not invoke whole-project scanning or
  whole-graph replacement.
- Incremental and clean full-scan normalized results match across the required
  mutation matrix.
- Update failure injection proves rollback.
- Benchmark receipts demonstrate work proportional to the changed/affected set.
- The build-graph workflow performs duplicate checking and reports a URL,
  submission failure, or explicit no-report outcome.
- Full verification and all three GitHub issue closure records are complete.

## Out of Scope

- A fixed wall-clock performance SLA.
- Query caching, visualization, or unrelated performance tracks.
- Resolving runtime behavior of third-party packages.
- Reporting defects unrelated to repo-graph or the build-graph skill.
- Modifying `measure/automation-supervisor.py`.
- Changing consumer repositories except for temporary verification fixtures.
