# Project Tracks

This file tracks all major tracks for the project.

## Archived Tracks

- [x] **Track: Build graph.db builder with Bun and native SQLite** *(based on incorrect product spec — built JSON-to-SQLite converter instead of TS scanner)*
  *Link: [./archive/graphdb_20260524/](./archive/graphdb_20260524/)*

- [x] **Track: Build the `build-graph` CLI tool — ts-morph scanner → SQLite knowledge graph**
  *Link: [./archive/buildgraph_20260524/](./archive/buildgraph_20260524/)*

- [x] **Track: Convenience query commands — deps, callers, path, stats, files + relative paths**
  *Link: [./archive/convenience_20260524/](./archive/convenience_20260524/)*

---

- [x] **Track: Remediate code-review findings — convenience query commands (9 bugs)**
  *Link: [./archive/bugfix_20260525/](./archive/bugfix_20260525/)*

---

- [x] **Track: LLM UX improvements — --json, exit code taxonomy, inspect, --limit, --depth**
  *Link: [./archive/llmux_20260525/](./archive/llmux_20260525/)*

---

- [x] **Track: Scanner enrichment — runtime schema extraction & framework-aware edges** *(superseded by scannerfix_20260525 and migration_audit_20260525)*
  *Link: [./archive/scanner_20260525/](./archive/scanner_20260525/)*

---

- [x] **Track: Scanner data-quality fixes — resolve dangling edges, defineTable extraction, queries/mutates, cross-package imports, inspect unresolved**
  *Link: [./archive/scannerfix_20260525/](./archive/scannerfix_20260525/)*

---

- [x] **Track: Migration-audit features — string-literal tracking, param-flow taint edges, route discovery**
  *Link: [./archive/migration_audit_20260525/](./archive/migration_audit_20260525/)*

---

---

- [x] **Track: Graph Integrity Audit Command — detect stale nodes, missing files, orphan edges, and duplicate nodes via `build-graph audit`**
  *Link: [./archive/audit_20260529/](./archive/audit_20260529/)*

---

- [x] **Track: Scanner Extensibility — Config-Driven Edge Types, Route Mode Tags, and Custom File Patterns**
  *Link: [./archive/extensibility_20260603/](./archive/extensibility_20260603/)* — Add custom edge types via `build-graph.config.json`, extract `export const mode = '...'` from route files as node tags, and support `--include` globs for non-TS files.

- [x] **Track: Agent Explore, Freshness, and Changed-File Impact**
  *Link: [./archive/agent_explore_freshness_impact_20260622/](./archive/agent_explore_freshness_impact_20260622/)* — Add FTS-backed search, file freshness metadata, a Measure-friendly `explore` command, and changed-file `affected`/`impact` analysis inspired by CodeGraph's low-hanging product patterns.

---

- [x] **Track: Git Hook Integration for Incremental Graph Updates**
  *Link: [./archive/git_hook_incremental_updates_20260528/](./archive/git_hook_incremental_updates_20260528/)* — Wire `repo-graph update` into git pre-commit and post-checkout hooks so the graph.db stays automatically synchronized with code changes.

- [x] **Track: Scanner Memory Scalability and Real-Monorepo Acceptance**
  *Link: [./archive/scanner_memory_scalability_20260722/](./archive/scanner_memory_scalability_20260722/)* — Completed 2026-07-22. Added bounded 32-file scanning, AST-free global resolution, stage diagnostics, atomic persistence, and bounded audits; the Reading Advantage release candidate exited 0 at 1,613,340 KiB peak RSS, 50.7% below the failure baseline.

- [x] **Track: Gortex ideas into repo-graph (gortex_ideas_20261129)**
  *Link: [./archive/gortex_ideas_20261129/](./archive/gortex_ideas_20261129/)* — closed 2026-11-30, shelved, not fully accepted: Phase 1 reach table and Phase 2 verify accepted (Phase 2 under the PM cap); Phase 3 contract layer closed without acceptance (env contract orphans advisory; F8, F10 to F12 in tech-debt.md); backlog items 4 to 7 not started

- [x] **Track: Fix incremental update edge loss (persistPartialGraph) (incremental_edge_loss_20261129)**
  *Link: [./archive/incremental_edge_loss_20261129/](./archive/incremental_edge_loss_20261129/)* — closed 2026-11-30, not independently accepted: core edge loss fixed (Review A r1 to r3); F7 and F8 (custom edge configuration cases) in tech-debt.md

- [x] **Track: Open Issue Remediation — audit correctness, true incremental updates, and workflow reporting**
  *Link: [./archive/open_issue_remediation_20260808/](./archive/open_issue_remediation_20260808/)* — closed 2026-11-30 without a final-acceptance audit (no measure/runs entries); closure rests on verify-notes.md gate receipts, the compiled-binary smoke test, issue closure, and open tech-debt rows F7 and F8

- [x] **Track: Fix next.config env scanner (contract_env_scanner_20261202)**
  *Link: [./archive/contract_env_scanner_20261202/](./archive/contract_env_scanner_20261202/)* — closed 2026-12-02, not independently accepted: gortex F8, F10, F11, F12 fixed (Review A r1 to r3); F17 to F21 in tech-debt.md

- [x] **Track: Query Performance Optimization & Benchmarks**
  *Link: [./archive/query_performance_benchmarks_20260528/](./archive/query_performance_benchmarks_20260528/)*
  *Query Performance Optimization & Benchmarks — one missing path index, a benchmark suite, and a benchmark verb for large codebases*
  *Closed 2026-12-03 with commit `72dd3ab`. Status: done. Scope: the missing path index on `edges(source, target)`, a benchmark suite with a seeded generator, and a `repo-graph benchmark` verb with a baseline tolerance gate. The query cache stayed out of scope. Acceptance: phase acceptance passed at 3199404 for Phase 1 and at 6f1904a for Phase 3. Adversarial testing at 6f1904a found no blocking defect. The PM waived the review round and the final-acceptance round on 2026-12-03, so no final-acceptance artifact exists. Phase 2 Red and Phase 4 closed with receipts in plan.md and verify-notes.md. Open nonblocking findings stay in the tech-debt.md rows of 2026-12-02.*

- [x] **Track: Git Diff Mode — Changed Nodes/Edges and Blast Radius**
  *Link: [./archive/git_diff_mode_20260716/](./archive/git_diff_mode_20260716/)*
  *Git Diff Mode — `repo-graph diff` compares the graph against a git ref, reports changed nodes/edges, and computes blast radius via impact traversal*
  *Closed 2026-12-03 with commit `254639c`. Status: done. Scope: `repo-graph diff <db> <git-ref>` classifies added, removed, and modified files against git history, reports the per-node and per-edge deltas, and computes the blast radius by impact traversal with a staleness guard. Acceptance: phase acceptance passed at 7ca59ec (Phase 1), a24548c (Phase 2), 1defba0 (Phase 3), and f53ec6c (Phase 4). Final acceptance passed at 67630c8 under a written coverage-rule waiver for the six record-only commits f53ec6c..67630c8. The track ran in the light lane (PM 2026-12-03), so no adversarial round ran. The manual verification ran mechanically with receipts in verify-notes.md and no human sign-off. The open nonblocking findings stay in the tech-debt.md rows of 2026-12-03.*

- [x] **Track: Fix repo-graph update OOM growth and add a memory guard (update_memory_bug_20261204)**
  *Link: [./archive/update_memory_bug_20261204/](./archive/update_memory_bug_20261204/)*
  *Fix the repo-graph update OOM growth (12.3 GB RSS) and add a hard memory guard*
  *Closed 2026-12-05. Final acceptance passed at `8f3e652` (audited head equals the pre-closeout head). Phase acceptance passed at `13a65ab` for Phase 2 and Phase 3. The track ran in the PM light lane (2026-12-04), so no adversarial round and no UX browser review ran (no UI). Reviews ran on DeepSeek flash; one fix round (B1, fixed at `79e8d9a`). Green ran on OpenAI (hand-picked). The installed binary sha256 is `14e314245bfd1fb86dbdd9f93e93f00974fcbb7ab73dea006cb41d410aad80cf`. Open nonblocking findings stay in the tech-debt.md rows of 2026-12-04.*

- [x] **Track: Graph Visualization Export (DOT & HTML)**
  *Link: [./archive/graph_visualization_export_20260528/](./archive/graph_visualization_export_20260528/)*
  *Graph Visualization Export (DOT & HTML) — export knowledge graph to Graphviz DOT and a self-contained interactive HTML page*
  *Closed 2026-12-05. Final acceptance passed at `3afdbd0` (audited head equals the pre-closeout head). Phase acceptance passed at `f8eb048` for Phase 1, `1d63224` for Phase 2, and `e4738e1` for Phase 3. The track ran in the PM light lane (2026-12-03), so no adversarial round and no UX browser review ran. Phase 3 needed a second fix round beyond the light-lane cap (reported to the PM). Open nonblocking findings stay in the tech-debt.md rows of 2026-12-03 and 2026-12-04.*

- [x] **Track: CI/CD Integration — GitHub Action (ci_cd_integration_20260528)**
  *Link: [./archive/ci_cd_integration_20260528/](./archive/ci_cd_integration_20260528/)*
  *CI/CD Integration — GitHub Action that reuses the shipped repo-graph diff against the base ref and comments a dependency impact report on PRs*
  *Closed 2026-12-07. Final acceptance passed at 94dd53d. Phase acceptance passed at 89c14e9, ceb4a69, 70d15b7, and 17d257d. The two commits after Phase 4 acceptance, 4b1b6e8 and 94dd53d, are record-only. They hold a plan wording fix, two tech-debt rows, and the generated artifact.*
  *The track ran in the light lane, so no adversarial round ran. R4 stays open as deferred:public in the archived plan. The RUN-12 safe child working directory stays open in measure/tech-debt.md. Evidence sits in measure/runs/ci_cd_integration_20260528/final-acceptance-94dd53d.log.*

## Superseded Tracks

- [x] **Track: Binary & Scanner Unification** — *superseded before implementation on 2026-07-15*
  *Link: [./archive/binary_scanner_unification_20260627/](./archive/binary_scanner_unification_20260627/)*
  *Superseded by: [graph_correctness_jsdoc_ts7_20260715](./archive/graph_correctness_jsdoc_ts7_20260715/). All 8 planned tasks were unstarted and are absorbed into the comprehensive correctness release.*

## In Progress

_No track is in progress._

- [x] **Track: Rust port of the CLI** — *completed 2026-12-28*
  *Link: [./tracks/rust_port_20261228/](./tracks/rust_port_20261228/)*
  *Scope: same commands, output, exit codes, and database as the Bun version; 33.8x faster and 15.3x less memory on average (geometric mean of 38 measurements).*

## Upcoming Tracks

- [ ] **Track: Graph quality and simpler commands (Rust version)**
  *Link: [./tracks/graph_quality_20261228/](./tracks/graph_quality_20261228/)*
  *Scope: tests and CI without Bun, calls that reach their real target, no placeholder nodes, uses of types, automatic freshness, and `explore` and `impact` as the main commands.*

---

_Status (verified 2026-07-22): the critical correctness and scanner-memory release tracks are complete. The product tracks below are unblocked for separate planning and implementation._

- [x] **Track: Foundational Graph Correctness, JSDoc Audit, TypeScript 7, and Release Hardening** — *completed 2026-07-15*
  *Link: [./archive/graph_correctness_jsdoc_ts7_20260715/](./archive/graph_correctness_jsdoc_ts7_20260715/)*
  *Status: complete → 12 FRs, 37/37 top-level tasks | Priority: CRITICAL | Implementation: `9a1a602` | Supersedes: `binary_scanner_unification_20260627`*
  *Scope: deterministic full/incremental scans, ordinary call edges, sound impact/affected traversal, live freshness/FTS, accurate integrity audit, structured JSDoc + `audit --docs`, comprehensive compiled-path tests, TS7/TS6 type gates, canonical help/skill, and verified executable/skill installation.*

