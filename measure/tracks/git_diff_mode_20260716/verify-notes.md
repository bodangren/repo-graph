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
