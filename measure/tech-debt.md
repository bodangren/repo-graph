# Tech Debt Registry

> This file is curated working memory, not an append-only log. Keep it at or below **50 lines**.
> Remove or summarize resolved items when they no longer need to influence near-term planning.
>
> **Severity:** `Critical` | `High` | `Medium` | `Low`
> **Status:** `Open` | `Resolved`

| Date | Track | Item | Severity | Status | Notes |
|------|-------|------|----------|--------|-------|
| 2026-05-24 | graphdb_20260524 | JSON-ingest entrypoint and batch-only persistence path were product-spec drift. | High | Resolved | Retired; canonical `repo-graph` uses the AST scanner and shared atomic persistence layer. |
| 2026-05-24 | — | `measure/product.md` and `measure/tech-stack.md` inherited from external project. Rewritten but verify no stale refs remain. | Medium | Resolved | Docs rewritten. Code still references JSON pipeline. |
| 2026-06-24 | agent_explore_freshness_impact_20260622 | Scan-time FTS and freshness metadata were deferred. | Medium | Resolved | Full and update persistence now refresh FTS, file hashes, size, mtime, and indexed timestamps atomically. |
| 2026-06-25 | git_hook_incremental_updates_20260528 | Binary naming and help banner diverged from package name. | Low | Resolved | `bun run build` now produces the canonical `./bin/repo-graph`; hooks and docs use the same name. |
| 2026-07-22 | scanner_memory_scalability_20260722 | ESLint exits green but the current configuration does not substantively select TypeScript sources. | Medium | Open | Preserve the gate result as configured, but do not treat it as meaningful TS lint coverage until a dedicated lint-config track repairs selection. |
| 2026-07-22 | scanner_memory_scalability_20260722 | Standalone audit cannot reconstruct stale field/route nodes. | Low | Resolved | Shared scanner/audit extraction now classifies supported identities as current or stale; only unsupported forms remain in `unauditedSymbols`. Implemented by `1f8d0cc` and `668bbe0`. |
| 2026-11-29 | gortex_ideas_20261129 | `persistPartialGraph` deletes edges that point into reconciled nodes and reinserts only edges the bounded scan sees. In a seven-file chain updated at n0, `n4 imports n3` is lost (17 edges, a clean scan has 19). | High | Open | Pre-existing at c0617af. Wrong BFS output too. Repro: `ORIENT=up EDIT=drop bun /tmp/opencode/repo-graph/scratch/chain.ts`. Needs its own track. |
| 2026-11-29 | gortex_ideas_20261129 | Affected is not faster with the reach table: about +40 to +90 ms median on the monorepo graph (count and depth-sum check about 35 ms). | Medium | Open | Receipts in `baseline.md` (r4). Phase 1 speed goal for affected is not met. |
| 2026-11-29 | gortex_ideas_20261129 | Reach costs disk and scan time: database 340,537,344 to 1,039,654,912 bytes; scan 84.8 s to 89.8 s (115.7 s on a loaded host). | Medium | Open | Decide whether to keep the table or drop it, or to store only file-source rows. |
| 2026-11-29 | gortex_ideas_20261129 | Impact does not read the reach table (F6). Its gain comes from the edge query rewrite. A file with a traversal self-loop turns reach reads off for the whole graph. | Medium | Open | Plan the Phase 1 task text. A same-total row swap is invisible to the marker check; the route rebuild falls back to the BFS. |
| 2026-11-29 | gortex_ideas_20261129 | Eight r4 tests pass on 9d97582 as guards (F2-F4, G4, I2, I3, J1, J2). They cannot show a failing proof. | Low | Open | The other 16 r4 tests fail on 9d97582 and pass now. |
| 2026-11-29 | gortex_ideas_20261129 | `reach_state` stays valid after a direct SQL tamper outside the tool, such as an equal-count reach row swap. Affected then reports a path the edges do not contain. | Medium | Open | Fix idea: a mutation generation or triggers to invalidate the marker on any graph or reach write. The query CLI is now read-only. |
| 2026-11-29 | gortex_ideas_20261129 | Random tests omit multi-type parallel edges between a pair and random node deletion. | Low | Open | Add deterministic multi-type parallel edges, randomized node deletion, and marker rollback assertions with the graph rows. |
| 2026-11-29 | gortex_ideas_20261129 | bounded update that refreshes more than 4096 reach sources rebuilds the full table; the cost on the monorepo is not measured. | Medium | Open | |
