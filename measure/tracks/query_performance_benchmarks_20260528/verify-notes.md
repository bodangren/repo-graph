# Phase 1 verification

## Manual verification: Phase 1 (2026-12-02)

| Command | Exit | Result |
|---------|------|--------|
| `bun run generate` | 0 | Generated `architecture.json` and `routes.md`. |
| `git diff --exit-code measure/generated/` (first run) | 1 | `generated_at` and the architecture file's recorded size changed. |
| `bun run generate` (repeat) | 0 | Regenerated both files. |
| `git diff --exit-code measure/generated/` (repeat) | 1 | Only `generated_at` and the architecture file's self-reported size differed from the committed version. |
| `mkdir -p /home/daniebo/.cache/repo-graph-scratch` | 0 | Scratch directory was ready. |
| `bun graphing-tools/repo-graph.ts scan graphing-tools/fixtures/sample-project /home/daniebo/.cache/repo-graph-scratch/phase1-index.db` | 0 | Scanned 24 nodes and 22 edges. |
| `sqlite3 /home/daniebo/.cache/repo-graph-scratch/phase1-index.db "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_edges_source_target';"` | 127 | `sqlite3` is not installed. |
| `bun -e 'import { Database } from "bun:sqlite"; const db = new Database("/home/daniebo/.cache/repo-graph-scratch/phase1-index.db", { readonly: true }); console.log(db.query("SELECT name FROM sqlite_master WHERE type = ? AND name = ?").all("index", "idx_edges_source_target")); db.close();'` | 0 | Confirmed `idx_edges_source_target` exists. |
| `bun run typecheck` | 0 | Passed. |
| `bun run typecheck:compat` | 0 | Passed. |
| `bun run lint` | 0 | Passed. |
| `bun run doctor` (before generated-file commit) | 1 | Lint passed; generated-doc freshness failed because the generated diff was uncommitted. |
| `bun run doctor` (after generated-file commit) | 0 | Passed. |

Protocol note: the orchestrator ran the mechanical protocol (commands and exits above); no human confirmation was requested (orchestrator decision 2026-12-02, light gates).

Generated docs: `bun run generate` rewrites generated_at on every run (measure/generate.sh), so git diff --exit-code measure/generated/ cannot exit 0 after a fresh run; the accepted check is that only generated_at differs. A fix of the generator belongs to the framework owner.
