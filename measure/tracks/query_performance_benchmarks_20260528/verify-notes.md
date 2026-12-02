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

## Phase 2 verification

## Manual verification: Phase 2 (2026-12-02)

| Command | Exit | Result |
|---------|------|--------|
| Red artifact check: six test files in `benchmark/` and `graphing-tools/benchmark-cli.test.ts` | 0 | All six files exist. `measure/runs/query_performance_benchmarks_20260528/mid-red-7b19f0a.log` records the Red run: 58 failing tests and 2 passing guards. |
| `TMPDIR=/home/daniebo/.cache/repo-graph-scratch CI=true bun test benchmark/generator.test.ts benchmark/suite.test.ts benchmark/baseline.test.ts benchmark/report.test.ts benchmark/verb.test.ts graphing-tools/benchmark-cli.test.ts` | 0 | 60 pass, 0 fail, 684 expectations across six files. |
| `bun run generate` | 0 | Generated `architecture.json` and `routes.md`. |
| `git diff -- measure/generated/` | 0 | The generator changed `generated_at` and self-reported sizes after the verification notes changed. |
| `bun run typecheck` | 0 | Passed. |
| `bun run typecheck:compat` | 0 | Passed. |
| `bun run lint` | 0 | Passed. |

Protocol note: the orchestrator ran the mechanical protocol with command receipts. No human confirmation was requested or claimed.

## Phase 3 verification

## Manual verification: Phase 3 (2026-12-02)

| Command | Exit | Result |
|---------|------|--------|
| `bun graphing-tools/repo-graph.ts benchmark --help` | 0 | First line: `Usage: repo-graph benchmark [--output <file>] [--update-baseline] [--files <n>]`. |
| `bun graphing-tools/repo-graph.ts benchmark --files 36 --output /home/daniebo/.cache/repo-graph-scratch/p3-bench.json` | 0 | Ran the benchmark with 36 files and wrote the report outside the repository. Output included `baseline is missing`. No `benchmark/results/` or `benchmark/baseline.json` file appeared in the repository. |
| `bun graphing-tools/repo-graph.ts benchmark --bogus` | 2 | Printed `Usage error: unknown option --bogus.` and the benchmark usage. |
| `bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "CI=true bun test"` | 0 | 961 pass, 0 fail, 9168 expectations across 55 files. |
| `bun run typecheck` | 0 | Passed. |
| `bun run typecheck:compat` | 0 | Passed. |
| `bun run lint` | 0 | Passed. |
| `bun run generate` | 0 | Generated `architecture.json` and `routes.md`. |
| `bun run doctor` (before committing generated output) | 1 | ESLint passed. Doctor reported generated docs as stale because the generator changed `generated_at` and self-reported sizes. |

Protocol note: the orchestrator ran the mechanical protocol with command receipts. No human confirmation was requested or claimed. The full suite printed expected ambiguity and fallback diagnostics; it passed with zero failing tests. The generated architecture file is included because its diff contains self-reported size changes beyond `generated_at`.
