# Implementation Plan: Gortex ideas into repo-graph

Build in dependency order: the reach index feeds the verify verb; verify and contracts feed the review rulepack. Measure success at each step with the metric named in the source report (`/home/daniebo/Desktop/handoff/gortex-trial-2026-11-29/ideas-to-steal.md`). No spec or review gate for this card; the usual light gates apply when the track runs.

---

## Phase 1 — Precomputed depth-3 reach table

- [x] Task: Baseline — measure impact/affected query time on the reading-advantage-monorepo graph before any change (scan inside /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh). Record median ms over 5 runs in measure/tracks/gortex_ideas_20261129/baseline.md. — Evidence: measure/tracks/gortex_ideas_20261129/baseline.md, 9a354e42d9f40adf6e582292612afc27d11a9756
- [x] Task: Red — failing tests: (a) scan creates a reach(source, target, depth) table with depth 1..3 rows following IMPACT_TRAVERSAL_EDGE_TYPES; (b) updateFiles keeps it current for changed files inside the existing safety budget; (c) runAffected and impact answer from the reach table (prove it by deleting edges after scan and still getting the table answer, or by a counter) and fall back to the BFS when the table is missing (old graph.db); (d) results equal the old BFS on the existing fixtures. — Evidence: 3a7a46029e1f1aa74e5cac2efcfa4c55976f569a
- [x] Task: Green — implement the reach table in graphing-tools/schema.ts, write it at scan and in update.ts, read it in affected.ts only; impact keeps real-edge traversal, and the impact speed gain comes from the edge query rewrite; keep the BFS fallback. — Evidence: c0617af10f84ddb1a8715932b5349d5aa1d97b1d — Fix evidence: d977754d48dbe46bc8db9dbfca0c622c6f764fec — Fix evidence r4: c7582f739f06d58438eca12584a22bab2b865d8e
- [x] Task: Measure — repeat the baseline after the change, record before/after in baseline.md, and compare reach-table answers with BFS answers on the monorepo graph. — Evidence: measure/tracks/gortex_ideas_20261129/baseline.md, 671f662ec59567410eb4f87ab5bc159f505de32c
- [x] Task: Light gates — bun test, bun run typecheck, bun run typecheck:compat, bun run lint, bun run generate, bun run doctor; one review pass; findings go to measure/tech-debt.md unless the output would be wrong. — Evidence: 64547dc4ff80de552b71a858e677ee05f645da2d; Review A r1 and r2 in measure/runs/gortex_ideas_20261129/; residual findings in tech-debt.md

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
