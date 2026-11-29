# Implementation Plan: Gortex ideas into repo-graph

Build in dependency order: the reach index feeds the verify verb; verify and contracts feed the review rulepack. Measure success at each step with the metric named in the source report (`/home/daniebo/Desktop/handoff/gortex-trial-2026-11-29/ideas-to-steal.md`). No spec or review gate for this card; the usual light gates apply when the track runs.

---

## Phase 1 — Precomputed depth-3 reach table

- [x] Task: Baseline — measure impact/affected query time on the reading-advantage-monorepo graph before any change (scan inside /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh). Record median ms over 5 runs in measure/tracks/gortex_ideas_20261129/baseline.md. — Evidence: measure/tracks/gortex_ideas_20261129/baseline.md, 9a354e42d9f40adf6e582292612afc27d11a9756
- [x] Task: Red — failing tests: (a) scan creates a reach(source, target, depth) table with depth 1..3 rows following IMPACT_TRAVERSAL_EDGE_TYPES; (b) updateFiles keeps it current for changed files inside the existing safety budget; (c) runAffected answers from the reach table (impact keeps real-edge traversal and must not invent relationships) (prove it by deleting edges after scan and still getting the table answer, or by a counter) and fall back to the BFS when the table is missing (old graph.db); (d) results equal the old BFS on the existing fixtures. — Evidence: 3a7a46029e1f1aa74e5cac2efcfa4c55976f569a
- [x] Task: Green — implement the reach table in graphing-tools/schema.ts, write it at scan and in update.ts, read it in affected.ts only; impact keeps real-edge traversal, and the impact speed gain comes from the edge query rewrite; keep the BFS fallback. — Evidence: c0617af10f84ddb1a8715932b5349d5aa1d97b1d — Fix evidence: d977754d48dbe46bc8db9dbfca0c622c6f764fec — Fix evidence r4: c7582f739f06d58438eca12584a22bab2b865d8e
- [x] Task: Measure — repeat the baseline after the change, record before/after in baseline.md, and compare reach-table answers with BFS answers on the monorepo graph. — Evidence: measure/tracks/gortex_ideas_20261129/baseline.md, 671f662ec59567410eb4f87ab5bc159f505de32c — Corrected receipts: 58de30a0046ae0ec90245ac81f8bdcdb35e9138c
- [x] Task: Light gates — bun test, bun run typecheck, bun run typecheck:compat, bun run lint, bun run generate, bun run doctor; one review pass; findings go to measure/tech-debt.md unless the output would be wrong. — Evidence: 64547dc4ff80de552b71a858e677ee05f645da2d; Review A r1 and r2 in measure/runs/gortex_ideas_20261129/; residual findings in tech-debt.md
- [x] Task: Phase 1 acceptance — Evidence: measure/runs/gortex_ideas_20261129/phase-acceptance-9b0cd36.json, 71b17f15cb9605158d5dba695421097bb7957e5c

---

## Phase 2 — One-verb `verify` + Measure wiring

- [x] Task: Baseline — record today's Measure review caller-check findings count for a sample of 3 past tracks that touched exported symbols if the data exists in measure/archive or other repos' measure/runs; otherwise record "no data" in measure/tracks/gortex_ideas_20261129/verify-notes.md. Do not invent numbers. — Evidence: measure/tracks/gortex_ideas_20261129/verify-notes.md, ede80f6a0c9b5a9cefd7d30ec4bcd5101afb0c52
- [x] Task: Red — failing tests for `repo-graph verify <db> <symbol> --new-sig "<signature>"` and `--diff <git-ref>`: (a) resolves the symbol (exported function/class/interface/type) and lists direct callers and callers within depth 3 from the reach table when reach_state is valid, else from the BFS (same answer, tested both ways); (b) classifies a signature change as additive (new optional param, widened return/param type, new export) or breaking (removed/reordered/required new param, narrowed type, renamed or removed export) with a fixed table of cases in the test; (c) reports uncovered callers: callers in files that are not in the supplied changed-file list (--changed <file...> or the --diff file list); (d) evaluates declarative guard rules from a small file beside the graph (default <db dir>/verify-guards.json: {"rules":[{"id","kind":"co-change"|"boundary","when","require"|"deny"}]}) and prints each rule as pass/fail; (e) deterministic exit codes: 0 pass (additive, or breaking with every caller changed, and all guards pass), 1 fail (breaking with uncovered callers or a failed guard), 2 usage/symbol-not-found/stale-graph (use the existing ExitCode taxonomy in contract.ts and the FreshnessBlock), and --json output with a stable shape (symbol, change, callers, uncovered, guards, verdict); (f) read-only: the verb never writes the database. — Evidence: 715fb53f1e5fc032fa63188ea63e865d7c3e6845. Retry evidence: 4488f7c6a075888992108085a0a5068dcf76c8a8. Amended by the Green remediation (Review A, H2): a widened return is breaking, because a caller can assign the result to the old type; test E1 lists the added `uncoveredTransitive` key. Amended by the F1 remediation (2026-11-30): the verdict uses direct obligations (depth 1); deeper callers are possible impact and never change the exit code. A breaking class, interface, or type-alias change with no consumer edges in the graph exits 2 with verdict `unknown`.
- [x] Task: Green — implement graphing-tools/verify.ts and wire the `verify` subcommand in cli.ts/repo-graph.ts and help text; no new dependencies; JSDoc on exports. — Evidence: 51a918023f1116577ad5eff71370e816db8c9248. Remediation of Review A (2e411dc) evidence: 61a54cca952a0cff26e9b90cad5fd74cfac8764e, c5731ace93d3be30bc07315ecb8ef98d7f32dab8
- [x] Task: Real-graph check — run verify on the reading-advantage-monorepo graph (a scanned db under /tmp/opencode/repo-graph/, scan only inside heavy-run) for 3 real exported symbols: one additive change, one breaking change with uncovered callers, one with all callers changed; record command, exit code, and output in measure/tracks/gortex_ideas_20261129/verify-notes.md. — Evidence: measure/tracks/gortex_ideas_20261129/verify-notes.md, ad243b8722ba91aeced66860cb97e1441099330c
- [x] Task: Document — add a "verify" section to the tracked skill graphing-tools docs: the tracked .agents/skills/build-graph/SKILL.md (or the location named in README/DESIGN; find it with grep) and README.md: syntax, exit codes, JSON shape, the guard file format, and how Measure's implement step (§3.3 pre-edit inspect, then post-edit verify before commit; record exit code in the commit body) and review (§2.2 machine verdict the reviewer confirms; High finding when verify exits 1) use it. Write these two paragraphs as ready text in measure/tracks/gortex_ideas_20261129/verify-notes.md under the heading "Text for the Measure skill (the Measure session wires it)". Do not edit the installed skills in ~/.agents. — Evidence: b3351265af707e229b813ed3f9b58ac1f5ac8fcb
- [x] Task: Light gates and one review pass — as Phase 1. — Evidence: c58a6aa839fda0b39c16e19a2818d78777e3178e; Review A (measure/runs/gortex_ideas_20261129/review-a-correctness-2e411dc.json) and the acceptance check
- [x] Task: Phase 2 acceptance. — Evidence: measure/runs/gortex_ideas_20261129/phase-acceptance-092b78f.json (failed at 092b78f on F1 only; F1 fixed in c58a6aa839fda0b39c16e19a2818d78777e3178e; accepted under the PM cap 2026-11-30, not re-run)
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
