# Implementation Plan: Gortex ideas into repo-graph

Build in dependency order: the reach index feeds the verify verb; verify and contracts feed the review rulepack. Measure success at each step with the metric named in the source report (`/home/daniebo/Desktop/handoff/gortex-trial-2026-11-29/ideas-to-steal.md`). No spec or review gate for this card; the usual light gates apply when the track runs.

---

## Phase 1 — Precomputed depth-3 reach table

- [ ] Task: Build a `reach(source, target, depth)` closure table written at `scan` and kept current inside the bounded `update` safety budget; turn `impact` and `affected` into lookups instead of BFS.
    - Success: median tokens per blast-radius check before/after, plus wall-clock on the monorepo graph.db (source report #6 counter).

---

## Phase 2 — One-verb `verify` + Measure wiring

- [ ] Task: Add `repo-graph verify <symbol> --new-sig … | --diff <ref>` composing symbol resolve, callers/implementors from the reach index, additive-vs-breaking detection, uncovered-caller report, and declarative guard rules; wire it into Measure implement as the mandatory pre-commit step and into review as the machine verdict.
    - Success: High-severity caller-miss findings per review before/after, and review-round count on tracks that touch exported symbols.

---

## Phase 3 — Contract layer with orphan detection

- [ ] Task: Index canonical contracts as `contract` nodes with provider/consumer edges — HTTP route ↔ `fetch`/client-wrapper call sites, `process.env.*` reads ↔ `.env`/wiring writes, topic publish ↔ subscribe — and add an orphan rule to `audit`.
    - Success: non-zero orphan count on the monorepo's first run (dead routes and unserved fetches exist) and contract-bug escapes per track before/after.

---

## Backlog

- [ ] Task: Compact wire format — opt-in `--compact` output (ids + key columns, tab-delimited) for search/callers/deps, with no new infra (report item 4).
- [ ] Task: Per-symbol test taxonomy — stamp `is_test`, `test_role`, `test_runner` (vitest/bun-test/playwright) and add query filters for `affected --tests-only` (report item 5).
- [ ] Task: Token-savings ledger — per-call saved vs naive-read baseline counter logged to `meta` with a `stats` rollup (report item 6).
- [ ] Task: Deterministic review rulepack — BLOCK/REVIEW/APPROVE with line-anchored comments over impact/audit/contract primitives (report item 7).
