# Implementation Plan: Git Diff Mode — Changed Nodes/Edges and Blast Radius

Features are implemented in dependency order: git-ref discovery first, then classification, then blast radius, then the staleness guard. Each task follows TDD. Commit after each top-level task.

---

## Phase 1 — Contract & Git-Ref Discovery (D1)

- [ ] Task: Define diff command contract
    - [ ] Write the full `--json` schema in spec.md D2 as the frozen contract (emitted in stages: Phase 1 `ref`, `committed`, `files` with `path` and `gitStatus` only, `unknown`, `ignored`; Phase 2 adds `status`, `nodes`, `edges`, `totals`; Phase 3 adds `blastRadius`, `depth`, `scope`, `warnings`)
- [ ] Task: Tests D1 — git-ref discovery (`diff.test.ts`, Red)
    - [ ] Add: valid ref returns changed file list from `git diff -z --name-status -M --relative`
    - [ ] Add: `--committed` switches to `<ref> HEAD` comparison
    - [ ] Add: deleted files appear with status `removed`
    - [ ] Add: rename entries map the old path to `removed` and the new path to `added` with `renamedFrom`
    - [ ] Add: non-TS changes counted as ignored
    - [ ] Add: invalid ref exits 2 with actionable message
    - [ ] Add: non-git directory exits 2 with a distinct message (`rev-parse --is-inside-work-tree` check)
    - [ ] Add: missing DB exits 2
    - [ ] Add: `graphing-tools/diff-cli.test.ts` main()-level exit-code tests, modeled on `graphing-tools/benchmark-cli.test.ts` (usage error returns 2)
- [ ] Task: Implement D1 git-ref discovery (Green)
    - [ ] Move `runGit` and `resolveGitRef` verbatim to `graphing-tools/git.ts`; `verify.ts` imports them (no behaviour change; unchanged verify tests prove the move)
    - [ ] Add `graphing-tools/diff.ts` with quoted-argv git invocation (no shell interpolation), project-root cwd, and `resolve(projectRoot, rel)` mapping
    - [ ] Register the verb in `contract.ts` (`Subcommand`, args interface, `ParsedArgsHints`, `ParsedArgs`), add the strict parser and usage constant in `cli.ts`, and add the handler, `case`, help branch, and Commands list in `repo-graph.ts`, including the usage-error catch for `diff` (maps to exit 2); open the DB with `{ readonly: true }`
- [ ] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md)

---

## Phase 2 — Change Classification (D2)

- [ ] Task: Tests D2 — classification (Red)
    - [ ] Add: a file that git lists as added and that has no DB nodes classifies `added`
    - [ ] Add: gone from disk with no DB nodes counts into `unknown`
    - [ ] Add: a rename reports the old path as `removed` and the new path as `added` with `renamedFrom`
    - [ ] Add: deleted file classifies `removed` with former node count
    - [ ] Add: edited function that adds one line yields `modified` with correct per-node added/removed/changed counts
    - [ ] Add: a body edit that keeps the line count and the JSDoc is not detected as `changed`
    - [ ] Add: scan-current file reports null counts with reason `scan-current` and still computes its blast radius
    - [ ] Add: over-budget files report null counts with reason `over-budget`, and the message lists the skipped files
    - [ ] Add: classification performs no DB writes (assert DB mtime unchanged)
    - [ ] Add: `--json` output matches the Phase 2 schema fields
- [ ] Task: Implement D2 classification (Green)
    - [ ] Compare DB nodes (`readStoredNodesForPaths`) against a fresh in-memory `scanProject` parse; never persist
    - [ ] Apply the `changed` definition (line span, `summary`, `documentation`, `tags`); count only edges whose source node belongs to the changed file, keyed with `edgeKey` (export it from persistence.ts); keep node ids per file for D3
    - [ ] Apply the null-count rules (`scan-current`, `over-budget` with the 500-file new-parse budget) and the staged `--json` fields
    - [ ] Emit human summary table and `--json` report
- [ ] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md)

---

## Phase 3 — Blast Radius & Staleness Guard (D3, D4)

- [ ] Task: Tests D3 — blast radius (Red)
    - [ ] Add: default one-hop dependents grouped by file, sorted by dependent count desc then path asc
    - [ ] Add: `--depth 3` transitive output equals `repo-graph affected` output for the same files and depth
    - [ ] Add: `--scope` filters reported dependent files by path prefix and never filters changed files
    - [ ] Add: test-file dependents listed separately from source dependents via `isTestFile`
    - [ ] Add: `--depth` above 10 clamps to 10 with one stderr warning
- [ ] Task: Tests D4 — staleness guard (Red)
    - [ ] Add: stale file triggers the stderr warning with real counts
    - [ ] Add: `--strict` exits 1 when any changed file is stale
    - [ ] Add: scan-current file warns with null counts (`scan-current`) and `--strict` does not exit 1 for it
    - [ ] Add: warning text includes the `repo-graph update` remediation command
- [ ] Task: Implement D3 + D4 (Green)
    - [ ] Reuse `computeAffected` per changed file with grouping, sorting, depth clamp, scope filter, and `isTestFile` split; check each file with `isFileStale` and emit both warnings plus `--strict` handling
- [ ] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md)

---

## Phase 4 — Acceptance & Hardening

- [ ] Task: Run full acceptance criteria from spec.md against this repo
- [ ] Task: Performance check — 50-commit ref, ≤500 changed files, < 30s
- [ ] Task: Full test suite + lint green (`bun run check`); commit the regenerated `measure/generated/architecture.json`; update `README.md`, `graphing-tools/README.md` (verb text, schema section, Exit Codes), and `.agents/skills/build-graph/SKILL.md` (including the baseline statement for `--help`/README text)
- [ ] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md)
