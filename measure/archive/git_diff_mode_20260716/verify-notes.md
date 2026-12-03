# Verify Notes — Git Diff Mode

## Phase 1 — Contract and Git-Ref Discovery (D1)

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `8f4de47`. The tree held only the `[~]` marker. Scratch root is `/home/daniebo/.cache/repo-graph-scratch/diff-verify-p1`. No file went to `/tmp`.

Setup built a scratch git repo with 3 commits. Commit 1 added `a.ts`, `b.ts`, `old.ts`, `gone.ts`, and `README.md`. Commit 2 edited `a.ts`. Commit 3 renamed `old.ts` to `renamed.ts`, deleted `gone.ts`, added `new.ts`, and edited `README.md`. Scan wrote the DB to the scratch root.

Git truth for `HEAD~2` is `M README.md`, `M a.ts`, `D gone.ts`, `A new.ts`, `R100 old.ts renamed.ts`.

| Command | Exit | Excerpt |
|---|---|---|
| `bun graphing-tools/repo-graph.ts scan <repo> <verify.db>` | 0 | `Scanned 9 nodes, 5 edges in 177ms` |
| `bun .../repo-graph.ts diff <db> HEAD~2` | 0 | `a.ts: modified`, `gone.ts: removed`, `new.ts: added`, `old.ts: removed`, `renamed.ts: added (renamed from old.ts)`, `Ignored: 1`, `Unknown: 0` |
| `bun .../repo-graph.ts diff <db> HEAD~2 --json` | 0 | `{"ref":"HEAD~2","committed":false,"files":[{"path":"a.ts","gitStatus":"M"},{"path":"gone.ts","gitStatus":"D"},{"path":"new.ts","gitStatus":"A"},{"path":"old.ts","gitStatus":"D"},{"path":"renamed.ts","gitStatus":"A","renamedFrom":"old.ts"}],"unknown":0,"ignored":1}` |
| `python3 -I` JSON parse of the report | 0 | `files: [('a.ts', 'M', None), ('gone.ts', 'D', None), ('new.ts', 'A', None), ('old.ts', 'D', None), ('renamed.ts', 'A', 'old.ts')]`, `ignored: 1 unknown: 0` |
| `bun .../repo-graph.ts diff <db> HEAD~2 --committed` | 0 | Same 5 file lines, `Ignored: 1`, `Unknown: 0` |
| `bun .../repo-graph.ts diff <db> NOPE-NOT-A-REF` | 2 | `The git ref does not name a commit: NOPE-NOT-A-REF.` |
| `bun .../repo-graph.ts diff <db> NOPE-NOT-A-REF --json` | 2 | Same actionable message |
| `bun .../repo-graph.ts diff <missing.db> HEAD~2` | 2 | `Database not found: .../missing.db` |
| `bun .../repo-graph.ts diff <plain.db> HEAD~2` (non-git root) | 2 | `not inside a git work tree: .../plain` |
| `bun .../repo-graph.ts help diff` | 0 | `Usage: repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]` plus `This command does not rebuild the graph at <git-ref>.` |
| `bun .../repo-graph.ts help` | 0 | `diff     <db> <git-ref>                Discover changed TypeScript files from git` |
| Read-only check (`sha256sum` and `stat %Y` before and after 3 diff runs) | 0 | SHA and mtime identical; no `*.db` sidecar in the scratch repo |
| `bun run generate` | 0 | `Wrote measure/generated/architecture.json`; only `generated_at` changed |
| `bun run doctor` (before generated commit) | 1 | `Generated docs are stale`; only `generated_at` differed |

Results match spec D1. The file list matches git. The rename shows `removed` plus `added` with `renamedFrom`. `README.md` counts as ignored. Exits match the table: 0 ok, 2 usage error. The DB did not change.

## Phase 2 — Change Classification (D2)

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `9af6768`. The tree held only the `[~]` marker. Scratch root is `/home/daniebo/.cache/repo-graph-scratch/diff-verify-p2`. No file went to `/tmp`.

Setup built a scratch git repo with 3 commits. Commit 1 added `a.ts`, `b.ts`, `del.ts`, `del2.ts`, and `tsconfig.json`. Commit 2 appended a comment to `b.ts`. Commit 3 deleted `del2.ts`, added `bad<newline>name.ts` with printf, and added `link.ts` as a symlink to `/etc/hostname`. Scan wrote the DB to the scratch root. After scan the working tree held an unstaged one-line edit in `foo` in `a.ts`, an unstaged deletion of `del.ts`, and a staged new file `new.ts`.

Git truth for `HEAD~1` is `M a.ts`, `A bad<newline>name.ts`, `D del.ts`, `D del2.ts`, `A link.ts`, `A new.ts`.

| Command | Exit | Excerpt |
|---|---|---|
| `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts scan <repo> <verify.db>` | 0 | `Scanned 9 nodes, 6 edges in 578ms` |
| `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts diff <db> HEAD~1` before update | 0 | `a.ts: modified`, `del.ts: removed`, `new.ts: added`, `Ignored: 0`, `Unknown: 1`, `Totals: nodes added 2, removed 2, changed 2; edges added 1, removed 1` |
| `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts diff <db> HEAD~1 --json` before update | 0 | `a.ts` `modified` `nodes {added 0, removed 0, changed 2}` `edges {added 0, removed 0}`; `del.ts` `removed` `nodes {added 0, removed 2, changed 0}` `edges {added 0, removed 1}`; `new.ts` `added` |
| `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts update <db> a.ts` | 0 | `Updated 1 files (5 to 5 nodes, 5 to 5 edges)` |
| `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts diff <db> HEAD~1` after update | 0 | `a.ts: modified (scan-current)`, `bad\u000aname.ts: modified (scan-current)`, `del.ts: removed`, `link.ts: modified (over-budget)`, `new.ts: added` |
| `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts diff <db> HEAD~1 --json` after update | 0 | `a.ts` null counts `deltaReason scan-current`; `del.ts` `removed` with former counts; `unknown 1` `ignored 0` `totals nodes {added 2, removed 2, changed 0}` |
| `python3 -I` JSON parse of the report | 0 | `ref HEAD~1`, all files hold `status`, `nodes`, `edges`; null counts hold `deltaReason`; `unknown 1` `ignored 0` `totals` present |
| Read-only check (`sha256sum` and `stat %Y` before and after 3 diff runs) | 0 | SHA `bd505a83` unchanged and mtime unchanged; no `*.db` sidecar in the scratch repo |
| Newline name in human output | 0 | One line `bad\u000aname.ts: modified (scan-current)`; `grep -c bad` is 1; no forged line |
| Newline name in `--json` | 0 | Path list holds `bad\nname.ts` exact; parse asserts the real newline name |
| Symlink `link.ts -> /etc/hostname` in the changed set | 0 | `link.ts: modified (over-budget)` with null counts; no crash; human and JSON hold no target content |

Results match spec D2. `a.ts` showed real counts before update and null `scan-current` after update. `del.ts` showed `removed` with its former 2 nodes and 1 edge. `del2.ts` counted in `unknown` with no entry. The newline name stayed on one human line and stayed exact in JSON. The symlink reported `over-budget` and leaked no content. The DB did not change across diff runs.

### Phase 2 addendum (post fix round)

This addendum records mechanical verification. It claims no human sign-off.

Base HEAD is `0fdd6ed`. The tree held only the `[~]` marker. Scratch root is `/home/daniebo/.cache/repo-graph-scratch/diff-verify-p2-addendum`. No file went to `/tmp`.

Setup built a scratch git repo with 2 commits. Commit 1 added `a.ts` and `tsconfig.json`. Scan wrote the DB to the scratch root. Commit 2 added `link.ts` as a symlink to `/etc/hostname`. The DB predates the symlink, so the DB is stale for it.

| Command | Exit | Excerpt |
|---|---|---|
| `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts diff <db> HEAD~1` | 0 | `link.ts: added (unsafe-path)`; stderr `Diff skipped unsafe path: link.ts`; no budget line |
| `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts diff <db> HEAD~1 --json` | 0 | `link.ts` `added` null counts `deltaReason unsafe-path`; stderr holds only the unsafe-path line |
| `grep` of the `/etc/hostname` content in the JSON report | 1, no match | No target content leaks into human output, JSON, or stderr |

The main-table receipt above (`link.ts: modified (over-budget)`) is superseded by fix `baedb9b`. The symlink now reports `unsafe-path` with one stderr line, no budget line, and no content leak. The result matches spec D2.

## Phase 3 — Blast Radius & Staleness Guard (D3, D4)

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `0e3c3f8`. The tree was clean. Scratch root is `/home/daniebo/.cache/repo-graph-scratch/diff-verify-p3`. No file went to `/tmp`.

Setup built a scratch git repo with 6 commits. Commit 1 added the base files and a 505-file import chain. `a.ts` imports `b.ts` and `c.ts`; `c.ts`, `x.test.ts`, `__tests__/t.test.ts`, and `decl.d.ts` import `b.ts`; `app.ts` imports `a.ts`. Each `gNNN.ts` file imports the previous one, down to standalone `g000.ts`. Scan wrote the DB to the scratch root. Commit 2 appended a function to `b.ts`. Commit 3 deleted `c.ts` and added `new.ts`. Commit 4 added `link.ts` as a symlink to `/etc/hostname`. Commit 5 fixed the `t.test.ts` import (see note). Commit 6 appended a function to every `g` file.

Note on setup: the first attempt at commit 3 wrote a `new.ts` so similar to `c.ts` that git reported a rename. The run rebuilt commit 3 with a dissimilar `new.ts`, so `c.ts` reports `removed` and `new.ts` reports `added`. Note on setup: commit 1 first wrote `t.test.ts` with `./b` (a dangling import from `__tests__/`). Commit 5 fixed it to `../b`. Receipts before the update row show the DB baseline (no `t.test.ts` edge yet). Receipts after it show the refreshed edge.

Rows R1 ran at commit three, and rows R2 ran at commit five. Rows R3 ran after the update row, and the depth-3 assert row and row R4 ran at commit six. Every `diff` row uses `bun /home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts diff <db>`.

| Command | Exit | Excerpt |
|---|---|---|
| `scan <repo> <verify.db>` | 0 | `Scanned 1025 nodes, 1533 edges in 957ms` |
| R1 `diff <db> HEAD~1 --committed --strict` | 0 | `c.ts: removed`, `new.ts: added`; stderr holds 0 bytes |
| R1 `diff <db> HEAD~1 --committed --json` | 0 | Top keys `blastRadius committed depth files ignored ref totals unknown warnings`; `warnings: []`; `depth: 1` |
| R1 `diff <db> HEAD~1 --committed --depth 11` | 0 | Exactly one stderr line `Diff depth exceeds 10; clamped to 10.`; `--json` gives `depth: 10` |
| R2 `diff <db> HEAD~4` | 0 | `b.ts: modified`, `c.ts: removed`, `link.ts: added (unsafe-path)`, `new.ts: added`; `b.ts: 4 dependents` with `source (3)` and `tests (1)`; entry order `b.ts 4, c.ts 1` then zeros alphabetically |
| R2 `diff <db> HEAD~4 --strict` | 1 | Exit 1 with stale `b.ts` and stale `t.test.ts` |
| R2 `diff <db> HEAD~4 --json` plus `python3 -I` parse | 0 | File keys `edges gitStatus nodes path status`; blast keys `dependentCount dependents file`; `warnings` equals the 3 stderr lines; `link.ts` blast entry holds `dependentCount 0` |
| R2/R4 `diff <db> HEAD~5 --depth 3 --json` (at commit six, after update) and `affected <db> b.ts --depth 3 --json` | 0 | Machine assert: diff `b.ts` dependents equal affected paths minus the seed (True) |
| R2 `affected <db> b.ts --depth 3` | 0 | `Changed ./b.ts`; `tests` holds `x.test.ts` (plus `t.test.ts` after update); `other` holds `a.ts app.ts decl.d.ts` (plus `c.ts` before update) |
| R2 `diff <db> HEAD~4 --scope x.test` (also `--scope __tests__`) | 0 | `x.test` scope: `b.ts: 1 dependents` with only `x.test.ts`; `__tests__` scope: all entries 0; both list all 5 changed files; `--json` echoes the scope value |
| `update <db> b.ts __tests__/t.test.ts` | 0 | `Updated 2 files (14 → 13 nodes, 20 → 18 edges)` |
| R3 `diff <db> HEAD~4` | 0 | Both modified entries read `modified (scan-current)`; `c.ts` moved to `Unknown: 1`; stderr holds the unsafe-path line plus one scan-current line |
| R3 `diff <db> HEAD~4 --strict` | 0 | Exit 0 with scan-current files only |
| R3 `diff <db> HEAD~4 --json` plus `python3 -I` parse | 0 | `warnings` equals the 2 stderr lines |
| R4 `diff <db> HEAD~1 --json` (505 stale files) | 0 | `g500.ts` to `g504.ts` report `over-budget`; their blast entries read `g501.ts`, `g502.ts`, `g503.ts`, `g504.ts`, and empty; `warnings` equals all 506 stderr lines; run took 1.9 s |
| `sha256sum` and `stat %Y` of the DB around every diff run | 0 | Hash `c1e7f2bb` before the update row and `b1ed09f5` after it; both stayed fixed across all diff runs; no `*.db` sidecar in the scratch repo |

Results match spec D3 and D4. Blast entries sort by dependent count desc then path asc. Each entry excludes its own file. Test dependents list apart from source dependents. The pre-update `b.ts` entry lists removed `c.ts` because the DB still holds its edge; that is the baseline design, not a leak. Depth 3 output equals `affected` output minus the seed file. Scope filters dependents only. Removed `c.ts` lists former importer `a.ts`. Added `new.ts` holds count 0 with no self entry. Stale files warn with real counts and the `repo-graph update` command; `--strict` exits 1. Scan-current files warn with null counts; `--strict` exits 0. Added-only and removed-only ranges exit 0 with empty stderr under `--strict`. Totals sum files with non-null counts only. The unsafe-path symlink and the over-budget files keep DB-seeded blast entries. The DB did not change across any diff run.

## Phase 3 addendum (post fix round)

This section records mechanical verification. It claims no human sign-off.

The main receipts above predate the fix round (`a02a6cd` then `1a46fc6` r3). This addendum re-runs the symlink and staleness rows on the current HEAD. Scratch root is `/home/daniebo/.cache/repo-graph-scratch/diff-verify-p3r3` with its own repo and DB. Base HEAD is `1defba0`. The tree was clean.

Setup built a two-file repo. `a.ts` imports `b.ts`. Scan wrote the DB. Commit 2 replaced tracked `a.ts` with a symlink to a FIFO. Commit 3 repointed the symlink to `/dev/zero`. Commit 4 restored `a.ts` as a regular file with an edit. Commit 5 added one export to `a.ts`.

| Command | Exit | Excerpt |
|---|---|---|
| `timeout 15 diff <db> HEAD~1 --committed` at commit 2 (symlink to FIFO) | 0 | 0.2 s; `a.ts: modified (unsafe-path)`; one stderr line `Diff skipped unsafe path: a.ts`; no stale line |
| `timeout 15 diff <db> HEAD~1 --committed` at commit 3 (symlink to `/dev/zero`) | 0 | 0.2 s; `a.ts: modified (unsafe-path)`; one stderr line `Diff skipped unsafe path: a.ts` |
| `diff <db> HEAD~1 --committed` at commit 5 (stale regular file) | 0 | `Diff stale file a.ts; counts: nodes added 1, removed 0, changed 1; edges added 1, removed 0`, plus the `repo-graph update` command |
| `diff <db> HEAD~1 --committed --strict` at commit 5 | 1 | Exit 1 with the stale file present |
| `update <db> a.ts` then `diff <db> HEAD~1 --committed --strict` | 0 | `a.ts: modified (scan-current)`; stderr holds the scan-current line; exit 0 |

Results match spec D4. The symlink rows never block and never print a stale line. The stale row warns with real counts and trips `--strict`. The scan-current row warns with null counts and leaves `--strict` at 0.

## Phase 4 — Acceptance & Hardening

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `9cac1cc`. The tree held only the two untracked Phase 4 role logs. Scratch root is `/home/daniebo/.cache/repo-graph-scratch/diff-accept-p4` with a full clone, a clone DB, and a repo DB. No file went to `/tmp`.

| Command | Exit | Excerpt |
|---|---|---|
| `git clone` this repo to `$S/clone`; `scan $S/clone $S/clone.db` | 0 | `Scanned 6518 nodes, 8456 edges in 8939ms` |
| R1 add one line inside `toRelativePath` in `graphing-tools/paths.ts`; `diff $S/clone.db HEAD --json` | 0 | `paths.ts` has `status` `modified`; `nodes` `{added: 0, removed: 0, changed: 2}`; `edges` `{added: 1, removed: 1}`; one stale stderr line with the `repo-graph update` command |
| R2 `scan` this repo to `$S/graph.db`; `time diff $S/graph.db HEAD~50 --json` | 0 | Wall time 2.71 s; `files.length` 93 (limit 500); top keys `blastRadius committed depth files ignored ref totals unknown warnings` |
| R3 `sha256sum $S/graph.db` before and after R2 | 0 | Both hashes `8ff3fa32…` (equal); no sidecar in the scratch dir |
| R4 `bun run build` through the heavy wrapper; `./bin/repo-graph diff $S/graph.db HEAD~1 --json` | 0 | Bundle 62 modules; binary 106932352 bytes; valid run exits 0 with 0 files (HEAD~1 to HEAD touches `plan.md` only, which is not TypeScript) |
| R4 `./bin/repo-graph diff $S/graph.db no-such-ref`; `./bin/repo-graph diff --bogus` | 2 | Both exit 2; no install step ran |
| R5 `bun run check` through the heavy wrapper | 1 | Typecheck, compat, lint, build, and generate all ran clean; only doctor failed, on the uncommitted `architecture.json` (the known `generated_at` lesson) |
| R5 `bun run generate`, commit `87c6b88`, `bun run doctor` | 0 | Doctor passes; `architecture.json` holds `diff.ts`, `git.ts`, `diff-blast.test.ts`, `diff-guard.test.ts`, `diff-docs.test.ts`, and `diff-classify.test.ts` |

Acceptance checklist (each `spec.md` criterion with its proof):

1. One added line inside one function gives `modified` with correct counts: D2-5, D2-6, R1 above.
2. A deleted file is `removed` and its blast radius lists former importers: D2-1, D2-3, D3-3 (Phase 3 receipts).
3. `--json` parses and matches the schema: D1-1, D2-12, D3-9 (closed contract), CLI-4.
4. `--depth 3` equals `affected` for the same files and depth: D3-2 (machine assert True in Phase 3 and in the post-fix addendum).
5. Test-file dependents list apart from source dependents: D3-6 (Phase 3 receipts).
6. Invalid ref exits 2 with an actionable message: D1-9, CLI-4, R4 binary run against `no-such-ref`.
7. Stale file warns with real counts and `--strict` exits 1; scan-current file warns with null counts and never trips `--strict`: D4-1, D4-2, D4-4, Phase 3 receipts, and addendum rows (c) and (d) re-run on the current HEAD.

Results match the seven criteria. R2 ran in 2.71 s against the 30 s budget. R3 shows the verb never writes to the DB. R4 shows the compiled binary behaves like the source run. R5 fails only at the known generated-artifact gate, then passes after the commit.
