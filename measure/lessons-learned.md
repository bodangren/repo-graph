# Lessons Learned

> This file is curated working memory, not an append-only log. Keep it at or below **50 lines**.
> Remove or condense entries that are no longer relevant to near-term planning.

## Architecture & Design

- (2026-05-24, graphdb_20260524) **Do not inherit product specs from external projects.** `product.md` and `tech-stack.md` were copied from the "Understand Anything" plugin spec, describing a JSON-to-SQLite companion tool. This repo is standalone. The resulting `build-graph-db.ts` read JSON input — completely wrong for a tool that should scan TypeScript directly. Always verify product context is intrinsic to the repo, not inherited from adjacent projects.

## Recurring Gotchas

- (2026-06-24, agent_explore_freshness_impact_20260622) **Defer scan-time wiring, not contracts.** When adding FTS5 or new file-metadata tables, expose a `syncNodeFts` / `recordFileMetadata` helper in the schema/index layer and wire bulk-scan callers in a follow-up track. The contract is testable in isolation; the bulk caller-side wiring stays out of the critical path. Avoid expanding scope into "rewrite every scan entrypoint" inside a single track.

- (2026-06-24, agent_explore_freshness_impact_20260622) **Path-anchored globs beat bare-word filters for test classifiers.** An `affected` classifier that grep'd English words like "test" misclassifies helpers. Path-anchored globs (`*.test.ts`, `__tests__/**`, `e2e/**`) plus a fixture that proves non-misclassification satisfy anti-pattern A7 and lock the contract.

- (2026-12-03, query_performance_benchmarks_20260528) **Commit the generated files before the doctor gate.** `measure/generate.sh` writes `generated_at` on every run, so `git diff --exit-code measure/generated/` cannot exit 0 after a fresh `bun run generate`. The doctor gate passes only on a clean tree. Judge the refresh by the moved paths and the recorded sizes, not by an empty diff.

- (2026-12-03, git_diff_mode_20260716) **Verify Red and Green route families by hand.** `ra-quota pick green` returned the untagged muse-spark route for every Green request once the other routes were marked, because muse-spark has no family tag and cannot be excluded. The orchestrator must check the picked route family before dispatching Red and Green roles.

- (2026-12-03, git_diff_mode_20260716) **Commit the gate commands in `measure/gates.json`.** Without that file the acceptance and closeout gates have no `PROJECT_LINT`, `PROJECT_CHECKS`, `PROJECT_TESTS` or `GENERATED_CHECK_COMMAND` value, so each role must restate them in its brief and the closeout gate reports the missing command. The file holds one command per key, and the keys are the ones in the framework checker.

- (2026-12-05, update_memory_bug_20261204) **Give every plan checkbox a done marker before closeout.** The closeout gate scans all checkbox lines, including indented sub-items, so an indented `[ ]` fails the closeout even when its parent is `[x]` with a SHA. Mark each sub-item `[x]` under the parent evidence or drop the checkbox.

- (2026-12-05, graph_visualization_export_20260528) **Report every light-lane round-cap breach to the PM at once.** Phase 3 needed a second fix round beyond the one-round light-lane cap. The PM waived adversarial testing and a separate UX browser review for this track. The breach was reported and recorded in the archived metadata deviation_notes. Do not add an unapproved fix round in silence.

## Patterns That Worked Well

- (2026-07-22, scanner_memory_scalability_20260722) **Bound compiler worlds before micro-optimizing traversal.** Indexed symbol lookup removed superlinear work but still missed the real-monorepo gate. Deepest-tsconfig ownership, syntax-only 32-file Projects, AST-free global resolution, and atomic path-based persistence cut peak RSS by 50.7%. Stage-level stderr telemetry and two normalized full scans made the performance result auditable without changing stdout.

- (2026-06-24, agent_explore_freshness_impact_20260622) **Document `deferral:` markers explicitly in plan tasks.** When a Red test cannot be made green within a Phase 3 task (e.g. FTS5 `'delete'` command unsupported on `bun:sqlite`'s contentless FTS tables), document the per-test adjustment under "Test adjustments during Green (necessary)" and pin the behavior in a still-green assertion. Reviewers can audit the diff without re-deriving the rationale.

- (2026-06-25, git_hook_incremental_updates_20260528) **POSIX shell scripts from a TS template: quote every parameter, never trust `$1`/`$2` are set.** The generated `post-checkout` script invokes `git diff --name-only "$1" "$2"`. Without the quotes, an empty positional arg would collapse to one token and break the diff invocation. The `pre-commit` script uses `$(git diff --cached --name-only --diff-filter=ACM)` — a subshell expansion — and the explicit `--diff-filter=ACM` skips deleted files. The test suite (`hooks.test.ts` H6/H7) asserts both the `$(...)` form is used and that bashisms like `[[` and `local ` are absent, which is the falsifiable contract for the POSIX-only requirement.

- (2026-06-25, git_hook_incremental_updates_20260528) **Generate-then-rename beats direct write for hook installation.** `installHooks` writes the hook content to `<path>.tmp.<pid>` first, then `fs.renameSync` over the target. This avoids leaving a half-written `pre-commit` on the filesystem if the process is interrupted mid-write. The fallback (direct write) handles cross-device renames; the `.tmp` cleanup is best-effort. Reviewers should look for the same pattern when adding other config-file writers.

- (2026-08-08, open_issue_remediation_20260808) **Share the AST boundary, not a second parser.** Standalone audit should consume the scanner's per-file derived-node extraction and classify current, stale, and unsupported identities from the same rules.

- (2026-08-08, open_issue_remediation_20260808) **Budget unique owner files.** Count relationship owners by file rather than by inbound edge; one file with many relationships must consume one owner slot in the bounded closure budget.

- (2026-08-08, open_issue_remediation_20260808) **Publish partial updates atomically.** Nodes, edges, freshness, FTS, documentation, placeholders, package ownership, and graph metadata must commit together, with injected failures restoring the previous graph and untouched rows preserved.

- (2026-08-08, open_issue_remediation_20260808) **Keep regression evidence independent.** Compare bounded updates with clean full scans and verify CLI JSON stdout/stderr separation independently of the implementation path that produced the receipt.

## Planning Improvements
