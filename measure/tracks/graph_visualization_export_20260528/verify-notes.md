# Verify Notes — Graph Visualization Export

## Phase 1 — Contract & Filter Engine

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `e00680b`. Green built the engine in `ccf1a9f`. The tree held only the `[~]` marker. Scratch root is `/home/daniebo/.cache/repo-graph-scratch/export-verify-p1`. No file went to `/tmp`. The CLI does not exist yet, so a scratch bun script drives `selectExportGraph` direct from `graphing-tools/export-filter.ts` with the database open read-only.

Setup scanned this repository into the scratch DB. The scan found 6736 nodes and 8722 edges. The DB holds 4264 `unresolved` placeholders. The default selection keeps 2472 nodes, and 2472 plus 4264 equals 6736, so placeholders stay excluded by default.

| Command | Exit | Excerpt |
|---|---|---|
| heavy `scan /home/daniebo/Desktop/repo-graph <scratch>/graph.db` | 0 | `Scanned 6736 nodes, 8722 edges in 3482ms` |
| `search <db> selectExportGraph` | 0 | `function selectExportGraph` in `export-filter.ts`; `type_alias SelectExportGraph` in `export-filter.test.ts` |
| `drive.ts` no-filter `{}` | 0 | `nodes=2472 edges=3565 notes=["Dropped edges: dangling=359, filtered=4264"]` |
| `drive.ts` `{nodeTypes: ["function"]}` | 0 | `nodes=742 edges=862 notes=["Dropped edges: dangling=0, filtered=6307"]` |
| `drive.ts` `{packages: ["repo-graph"]}` | 0 | `nodes=2467 edges=3554 notes=["Dropped edges: dangling=359, filtered=4275"]` |
| `drive.ts` `{edgeTypes: ["calls"]}` | 0 | `nodes=583 edges=862 notes=["Dropped edges: dangling=0, filtered=4254"]` |
| `drive2.ts` `{from: <id>, depth: 1}` | 0 | `nodes=11 edges=14`; root present; `resolveNode`, `getProjectRoot`, `toRelativePath` inside |
| `drive2.ts` `{from: <id>, depth: 2}` | 0 | `nodes=54 edges=85` |
| `drive2.ts` `{from: <id>, depth: 3}` | 0 | `nodes=356 edges=700` |
| `drive.ts` `{from: "main"}` | 0 | `kind=ambiguous` with 2 candidates (both `main` functions) |
| `drive2.ts` `{from: "selectExportGraph"}` | 0 | `kind=ambiguous`: the function plus the case-insensitive `SelectExportGraph` alias |
| `drive.ts` `{from: "no-such-function-xyz"}` | 0 | `kind=none query=no-such-function-xyz` |
| `drive2.ts` `{from: <id>, depth: 11}` | 0 | `notes=["Note: depth 11 clamped to 10","Dropped edges: dangling=340, filtered=4211"]` |
| `drive.ts` determinism rerun | 0 | `equal=true bytes=1260783` for two runs of `{}` |
| `drive.ts` full-selection timing | 0 | `nodes=2472 edges=3565 ms=20.4` (first run 30.2 ms) |
| `sha256sum` and `stat %Y` before and after all runs | 0 | Hash `5c68cb6e…` and mtime `1796311299` both fixed; no `-wal`, `-shm`, or `-journal` file |

Notes on the rows. The bare name `selectExportGraph` is ambiguous because `resolveNode` matches case-insensitively against the test alias, so depth rows use the full node id. Depth counts grow 11, 54, 356 across depths 1, 2, 3. Both directions walk: depth 1 from the root reaches the containing file node (reverse `contains`) and the called helpers (forward `calls`), plus sibling helpers through the file node. Depth 11 carries exactly one depth note, then the dropped-edge note. The dropped-edge note appears on every selection that drops edges. Two runs give byte-equal JSON. The DB hash and mtime never moved.

Results match spec V3 for the engine scope. Filters combine with AND. The root stays selected. The closure runs first in both directions. Ambiguity and no-match return typed results, never throw. The one gap is the CLI: exit codes, stderr text, and stdout rules belong to Phase 2 and this run proves none of them.
