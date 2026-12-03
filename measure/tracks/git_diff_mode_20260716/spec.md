# Spec: Git Diff Mode — Changed Nodes/Edges and Blast Radius

## Overview

Feature request #6 in `build-graph-feature-requests.md`: `repo-graph diff graph.db HEAD~5` should answer *"which nodes/edges changed in the last 5 commits and what's the blast radius?"*. For large migrations where 200+ files move, this is the missing safety net. The graph already supports `affected` (changed-file impact analysis); this track composes it into a first-class `diff` command driven by git history instead of a hand-supplied file list.

**Design decision (baseline):** the graph DB as last scanned is the baseline. The verb never reconstructs a historical graph. Per-node and per-edge counts mean "change since the last scan of that file". The `--help` text and the README text state this plainly. In short: diff compares the stored graph with the working tree for the files git lists. It does not rebuild the graph at `<git-ref>`.

---

## Functional Requirements

### D1 — Git-Ref File Discovery

Add `repo-graph diff <db> <git-ref>` that resolves the set of changed files between `<git-ref>` and the working tree (or `HEAD` with `--committed`).

**Behavior:**
- Run `git rev-parse --is-inside-work-tree` first, so a non-git directory and an invalid ref give two different messages. Both exit 2.
- Run one call: `git diff -z --name-status -M --relative <sha> --`, with `HEAD` after `<sha>` for `--committed`.
- Use the project root of the database (from `getProjectRoot(db)`) as cwd. Map each path with `resolve(projectRoot, rel)`.
- Untracked files are never listed (`git diff <ref>` omits them).
- Deleted files are included and reported separately (their nodes are stale in the DB).
- Renames come from `-M` entries: the old path reports `removed`, the new path reports `added` and carries `renamedFrom`.
- Non-`.ts`/`.tsx` changes are reported as ignored (count only).
- Changed-file discovery comes from git alone. The file list, the removed/added/renamed status, and the blast radius never depend on DB freshness. Blast-radius seeds are all nodes the DB holds for each changed file (plus, for a removed file, its DB nodes and former importers).
- Exit codes: `0` success; `1` only when `--strict` finds a stale changed file; `2` usage error (bad ref, not a git work tree, missing flag value, missing DB, unknown project root, over-budget closure); `4` uncaught runtime failure (I/O or corrupt DB) via the `main()` catch that maps non-`Usage` errors to `RuntimeError` (repo-graph.ts:837-840). A missing DB exits 2 for `diff` (the exit table governs `diff`, even though `verify` returns 1 there).

### D2 — Change Classification Report

For each changed file, classify the graph delta from disk state and DB state. Read the DB side with a per-file node and edge query and the disk side with `lstatSync`.

**Classification table:**

| On disk | DB nodes | Status |
| --- | --- | --- |
| yes | yes | `modified` |
| yes | none | `added` |
| no | yes | `removed` |
| no | none | `unknown` (counted in `unknown`, no status entry) |

**Counting rules:**
- Compute the current side with `scanProject` on a throwaway ts-morph `Project`. Never use `runUpdate`. The command never writes to the database (read-only; fresh parses happen in memory).
- `changed` means the same node id with a different line span (`line_end - line_start`), `summary`, `documentation`, or `tags`. Absolute line numbers are ignored. A body edit that keeps the line count and the JSDoc is not detected.
- An edit above an unresolved call can show one false removed edge and one false added edge; this track adds no offset-free key (RA-11).
- Count only edges whose source node belongs to the changed file. Key edges with `edgeKey`, which Green exports from persistence.ts.
- The D2 result keeps the node ids of each changed file for D3. A changed file with no DB nodes yields `dependentCount` 0 and `dependents: []` (RA-3).
- For a changed regular file the DB already reflects (`isFileStale` says current), report the nodes/edges delta as null with reason `scan-current` instead of `0/0/0`. Still compute its blast radius.
- A symlink counts as current when its stored size and mtime match (`symlinkIsCurrent`). The verb never reads through a symlink to hash it, so a target rewritten with equal size and mtime can show `scan-current`.
- When the file is current by its check, `deltaReason` is `scan-current` even for a symlink. No parse is needed in that case.
- A stale or unscanned changed path that is unsafe gets null counts with `deltaReason` `unsafe-path` and never gets `over-budget`. Unsafe means a symlink, a path that resolves outside the project root, or an entry that is not a regular file.
- `over-budget` means only that the 500-file parse budget skipped the file.
- The budget stderr line lists only files the budget skipped. A separate stderr line `Diff skipped unsafe path: <path>` names each unsafe path, with control characters escaped.
- Files that get no parse (`over-budget` or `unsafe-path`) do not count toward the closure budget. The closure budget counts only files that were parsed plus their importers.
- The Phase 3 `warnings` array mirrors both stderr lines in order.
- New-parse budget: at most 500 stale changed files get fresh in-memory parses, so a 500-file diff completes within the 30s budget. Above it, skip the remaining files, report their counts null with reason `over-budget`, and print a stderr message that names the budget and lists only the files the budget skipped. The exit code stays 0 (unless `--strict` finds a stale file).
- Parse closure: uses `discoverIncrementalClosure` with a diff budget of 2000 files, depth 3, and 1000 relationship owners. Above it, diff exits 2 and names the budget. Diff never persists, so the 512-file update budget does not apply.
- Two budgets apply: parse (above 500 stale files, null `over-budget`, exit 0) and closure (above 2000 files, depth 3, 1000 owners, exit 2) (RA-5).
- `totals` sums only files with non-null counts, and `warnings` mirrors both stderr lines in order (RA-6).

**Output (human):** per-file summary table plus totals (nodes added/removed/changed, edges added/removed). Null deltas print with their reason.

**Output (`--json`):** frozen contract schema (emitted in stages; Phase 1 emits `ref`, `committed`, `files` with `path` and `gitStatus` only, `unknown`, and `ignored`; Phase 2 adds `status`, `nodes`, `edges`, and `totals`; Phase 3 adds `blastRadius`, `depth`, `scope`, and `warnings`):

```json
{
  "ref": "HEAD~5", "committed": false,
  "files": [{ "path": "src/a.ts", "gitStatus": "M", "status": "modified",
    "renamedFrom": "src/old.ts",
    "nodes": { "added": 1, "removed": 0, "changed": 2 },
    "edges": { "added": 1, "removed": 0 },
    "deltaReason": "scan-current" }],
  "unknown": 0, "ignored": 3, "totals": { "nodes": {}, "edges": {} },
  "blastRadius": [{ "file": "src/a.ts", "dependentCount": 4,
    "dependents": [{ "path": "src/b.ts", "group": "source" }] }],
  "depth": 1, "warnings": []
}
```

Counts are `number | null`. `deltaReason` is absent for real counts. It is `scan-current` when the DB already holds the change. It is `over-budget` when the parse budget skipped the file. It is `unsafe-path` when the path is unsafe to read. `renamedFrom` appears only on rename targets. `scope` appears only when `--scope` is passed.

### D3 — Blast-Radius Traversal

Combine the changed-file set with the existing `affected` path to report the blast radius.

**Behavior:**
- Reuse `computeAffected` (export it) with the changed files from D2 as seeds, one call for each changed file. Group the result by changed file.
- Default: one-hop dependents of every changed file, grouped by file.
- Dependent count is the number of dependent files that `computeAffected` returns for that changed file. Sort by count descending, then by path ascending.
- `--depth N`: transitive dependents up to N hops. Values above 10 clamp to 10 and print one stderr warning.
- `--scope <dir>`: keep the dependent files whose project-relative path starts with `<dir>`. It never filters the changed files.
- `--scope` is a literal string prefix, so `src` also matches `src2/`; the README text says so (RA-10).
- Report distinguishes direct dependents from test-file dependents. Reuse the exported `isTestFile` for the test split (not the `TEST_FILE_PATTERNS` regexes).
- The report drops each seed file from its own `dependents`; `dependentCount` is counted after `--scope` and equals `dependents.length` (RA-3, RA-6).

### D4 — Staleness Guard

Check each changed file on disk with `isFileStale`. Do not call `getStaleFiles` or `buildFreshnessBlock`.

**Behavior:**
- Stale changed file: warn on stderr (the counts are real, but the graph may miss other changes). With `--strict`, exit 1.
- Scan-current changed file: warn on stderr that the counts are null (say `scan-current`). It never triggers `--strict`.
- Every warning names the stale or scan-current files and the `repo-graph update` command that refreshes them.
- Only `stale` is stale: added and removed files get no warning, never trigger `--strict`, and take no budget slot; added files always parse (RA-1).
- A changed file whose D2 result holds real counts is stale.
- A modified file with DB nodes but no files row also counts as stale; it warns and trips `--strict`.
- An over-budget stale file prints null counts in its stale line.

---

## Non-Functional Requirements

- The command never writes to the database. It opens the DB with `{ readonly: true }`, as `handleVerify` does.
- Performance: diff against a 50-commit ref touching ≤500 files must complete in < 30s on this repo.
- All existing tests pass without modification.
- Git invocation must be POSIX-safe: ref and paths passed as quoted argv (no shell interpolation), per the hook-generation lesson.

---

## Acceptance Criteria

- [ ] `repo-graph diff graph.db HEAD~1` after a one-function edit that adds one line inside one function reports the edited file as `modified` with the correct per-node counts.
- [ ] A deleted file is reported as `removed` and its blast radius lists its former importers.
- [ ] `--json` output parses and matches the documented schema (contract test).
- [ ] `--depth 3` blast radius equals `repo-graph affected` output for the same files and depth.
- [ ] Test-file dependents are listed separately from source dependents.
- [ ] Invalid ref exits 2 with an actionable error message.
- [ ] A stale changed file triggers the stderr warning with real counts; `--strict` exits 1. A scan-current changed file warns with null counts (`scan-current`) and never triggers `--strict`.

---

## Out of Scope

- Historical graph reconstruction (the DB stores current state only; rebuilding the graph at `<git-ref>` is a separate track).
- Diffing two arbitrary DB files (`diff db1 db2`).
- Line-level (hunk) attribution of changes — node granularity is sufficient.
- Watching/polling mode.
