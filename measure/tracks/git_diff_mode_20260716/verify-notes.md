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
