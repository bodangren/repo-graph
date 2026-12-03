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

## Phase 2 — DOT Export with CLI Wiring

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `c66db8a`. Green built the DOT exporter and the `export-dot` wiring in `6951703`. The tree held one untracked file (`measure/runs/graph_visualization_export_20260528/mid-red-f6032a8.log`). Scratch root is `/home/daniebo/.cache/repo-graph-scratch/export-verify-p2`. No file went to `/tmp`. Direct import of the project DOT validator is not possible: `graphing-tools/export-dot.test.ts` runs `beforeAll` at import time, so bun refuses it outside the test runner (exit 1). A standalone script mirrors its rules instead (header line, closing brace, no trailing newline inside the document, every middle line a `;` statement or a cluster brace, edge statements carry a `label`). It passes on a probe document.

Setup scanned this repository into the scratch DB through the heavy wrapper (the wrapper waited on a foreign lock, then ran; exit 0). The scan found 7201 nodes and 9384 edges. Package ids are `repo-graph` (2533 nodes) and NULL (4668 nodes). Node types are mostly `function` (5421). Edge types are mostly `calls` (6207).

| Command | Exit | Excerpt |
|---|---|---|
| heavy `scan /home/daniebo/Desktop/repo-graph <scratch>/graph.db` | 0 | `Scanned 7201 nodes, 9384 edges in 4358ms` |
| `export-dot <db> --package repo-graph --edge-type calls > crit1.dot` | 0 | `Dropped edges: dangling=0, filtered=4653`; stdout 263426 bytes; body valid: 78 clusters, 608 nodes, 892 edges, all `box`; all 892 edges carry `label="calls"` |
| `export-dot <db> --node-type function` | 0 | `Dropped edges: dangling=0, filtered=6760`; body valid: 90 clusters, 767 nodes, every shape `box` |
| `export-dot <db> --edge-type calls` | 0 | `Dropped edges: dangling=0, filtered=4653` |
| `export-dot <db> --from <function id> --depth 2` | 0 | `Dropped edges: dangling=4, filtered=6`; body valid: 1 cluster, 9 nodes, 8 edges |
| `export-dot <db> --from main` | 2 | `Ambiguous name — multiple nodes match:` with 2 candidates (both `main` functions); stdout empty |
| `export-dot <db> --from no-such-function-xyz` | 1 | `(no matches): no-such-function-xyz`; stdout 0 bytes |
| `-o <scratch>/nested/a/b/out.dot` (missing folders) | 0 | stdout empty; `Wrote /home/daniebo/.cache/repo-graph-scratch/export-verify-p2/nested/a/b/out.dot: 608 nodes, 892 edges`; file holds 263425 bytes, exactly the stdout document minus the one `console.log` newline, and validates direct |
| rerun `-o` over junk content | 0 | file replaced, byte-equal to the first `-o` file; same `Wrote` line |
| `-o` the database path | 2 | `Refused --output .../graph.db: it is the database file.`; stdout empty |
| `-o` a symlink to the database | 2 | `Refused --output .../link2.db: it is the database file.`; stdout empty |
| `-o` an existing directory | 2 | `Refused --output .../adir2: it is a directory.`; stdout empty |
| `export-dot <scratch>/absent/missing.db` | 2 | `Database not found: ...`; stdout empty; no `absent` folder created |
| `export-dot <db> --bogus` | 2 | `Usage error: unknown option --bogus. Usage: repo-graph expor...`; stdout empty |
| `--from a --depth 0`, `--depth abc`, `--depth 1.5` | 2 | `Usage error: --depth needs a whole number of 1 or more...`; stdout empty |
| `--from a --depth -1` | 2 | `Usage error: --depth needs a value...`; stdout empty |
| `--from ""` | 2 | `Usage error: --from needs a value...`; stdout empty |
| `--title x` | 2 | `Usage error: unknown option --title...`; stdout empty |
| `-o a.dot --output b.dot` | 2 | `Usage error: --output was given more than once...`; stdout empty |
| `help export-dot` | 0 | prints the usage constant and every option (`--output`, `-o`, `--package`, `--node-type`, `--edge-type`, `--from`, `--depth`) |
| `help` Commands block | 0 | holds the row `export-dot <db> [options]            Export a graph as Graphviz DOT` |
| two Criterion 1 runs byte-compared | 0 | `DETERMINISTIC_IDENTICAL`; sha `6dd6e228…` |
| `sha256sum` and `stat %Y` before and after every run | 0 | Hash `163a5fbf…` and mtime `1796322255` both fixed; no `-wal`, `-shm`, or `-journal` file |
| hostile DB through the CLI | 0 | stderr empty; body valid: 2 clusters, 3 nodes, 1 edge; the hostile line reads `"function:HOSTILE:say \"hi\" back\\slash\nnewline </script>" [label="say \"hi\" back\\slash\nnewline </script>", shape=box]` |
| full repository `export-dot <db>` timing | 0 | 280 ms wall; 1040869 bytes; `Dropped edges: dangling=376, filtered=4663`; body valid: 114 clusters, 2538 nodes, 3674 edges |
| `which dot` | 1 | binary absent; rendering is not verified (recorded as skipped) |

Notes on the rows. The CLI stdout carries the document plus exactly one newline from `console.log`; the `-o` file holds the document exactly with no trailing newline, so the `-o` file is one byte shorter than the redirect and validates without stripping. One early refusal probe misread exit 0 because a `$(...)` inside the same `echo` clobbered `$?`; a clean rerun gives exit 2 for all three refusal targets. The hostile name round-trips: `"` becomes `\"`, `\` becomes `\\`, the raw newline collapses to the two-character escape `\n`, and `</script>` stays inert text inside the quoted DOT string. The ambiguous `main` row shows only 2 candidates, under any cap. The full-export shape counts show `box` 767, `diamond` 248, `hexagon` 61, `ellipse` 4, and 1458 nodes with no shape (file and param nodes).

Results match spec Criterion 1 and the Phase 2 CLI contract. Every receipt passes; no row failed. The one gap is rendering: the `dot` binary is absent here, so no SVG output was produced or checked.

## Phase 3 — HTML Export with CLI Wiring

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `5d17734`. Green built the HTML exporter and the `export-html` verb in `7420e07`. The tree held two untracked files (`measure/runs/graph_visualization_export_20260528/jr-green-f485247.log`, `mid-red-6edf2cb.log`). Scratch root is `/home/daniebo/.cache/repo-graph-scratch/export-verify-p3`. Every command ran with a cwd under that root, so nothing was written into the repo root (no stray file appeared; `/home/daniebo/Desktop/repo-graph/0` stays absent). `google-chrome` is installed at `/usr/bin/google-chrome`, so the headless check ran.

Setup scanned this repository into the scratch DB through the heavy wrapper (exit 0). The scan found 7363 nodes and 9597 edges. Package ids are `repo-graph` (2599 nodes) and NULL (4764 nodes). The Criterion 2 root is the real id `function:/home/daniebo/Desktop/repo-graph/graphing-tools/export-dot.ts:exportDot`.

| Command | Exit | Excerpt |
|---|---|---|
| heavy `scan /home/daniebo/Desktop/repo-graph <scratch>/graph.db` | 0 | `Scanned 7363 nodes, 9597 edges in 3991ms` |
| `export-html <db> --from <exportDot id> --depth 2 -o crit2.html` | 0 | `Dropped edges: dangling=4, filtered=388`; `Wrote .../crit2.html: 22 nodes, 30 edges`; 13380 bytes; exactly 2 `<script` opens and 2 `</script` closes (one JSON data block, one renderer); `http://` 0, `https://` 0, no `src=` or `href=`; `import ` and `fetch(` 0 |
| `export-html <db> --package repo-graph -o pkg.html` | 0 | `Dropped edges: dangling=387, filtered=4770`; `Wrote .../pkg.html: 2599 nodes, 3756 edges`; 629073 bytes; 2 script elements; the data block holds 2599 nodes, all with `package` `repo-graph` |
| `export-html <db> --node-type function -o fn.html` | 0 | `Dropped edges: dangling=0, filtered=6909`; `Wrote .../fn.html: 791 nodes, 913 edges`; 198465 bytes; 2 script elements; the data block holds 791 nodes, all with `type` `function` |
| `--title '<b>x</b> & "y"'` | 0 | `<title>&lt;b&gt;x&lt;/b&gt; &amp; &quot;y&quot;</title>` and the same text inside `<h1>`; the raw string `<b>x</b>` appears 0 times |
| hostile DB through the CLI | 0 | `Wrote .../host.html: 3 nodes, 1 edges`; 9120 bytes; 2 `<script` opens and 2 `</script` closes; the data block holds the escaped `u003c/script` form; the raw string `</script><script>alert(1)` appears 0 times; `u2028` appears twice (id and label); `JSON.parse` returns the exact hostile name |
| two Criterion 2 runs byte-compared | 0 | `DETERMINISTIC_IDENTICAL`; sha `3894a25f…` |
| `sha256sum` and `stat %Y` before and after every run | 0 | Hash `ce02c5b1…` and mtime `1796331619` both fixed; no `-wal`, `-shm`, or `-journal` file |
| `-o` the database path | 2 | `Refused --output .../graph.db: it is the database file.`; stdout empty |
| `-o` a symlink to the database | 2 | `Refused --output .../link.db: it is the database file.`; stdout empty |
| `-o` an existing directory | 2 | `Refused --output .../adir: it is a directory.`; stdout empty |
| `export-html absent/missing.db` | 2 | `Database not found: absent/missing.db`; stdout empty; no `absent` folder created |
| `--from a --depth 0`, `--from a --depth abc` | 2 | `Usage error: --depth needs a whole number of 1 or more...`; stdout empty |
| `--from ""` | 2 | `Usage error: --from needs a value...`; stdout empty |
| `--bogus` | 2 | `Usage error: unknown option --bogus...`; stdout empty |
| `--title a --title b` | 2 | `Usage error: --title was given more than once...`; stdout empty |
| `help export-html` | 0 | prints the usage constant and every option (`--output`, `-o`, `--package`, `--node-type`, `--edge-type`, `--from`, `--depth`, `--title`) |
| full repository `export-html <db> -o full.html` timing | 0 | 340 ms wall; 629963 bytes; `Dropped edges: dangling=387, filtered=4759`; `Wrote .../full.html: 2604 nodes, 3767 edges` |
| synthetic 10 000-node, 10 000-edge DB (bun script, `createSchema`) | 0 | `edgesInserted=10000`; export 422 ms wall; 1430665 bytes, under 20971520; `Wrote .../synth.html: 10000 nodes, 10000 edges`; data block holds 10000 nodes and 10000 edges with `edgeTypes` `["calls"]`; peak RSS 249328 KB (`/usr/bin/time -v`) |
| headless `google-chrome --dump-dom --virtual-time-budget=5000` of crit2.html | 0 | `<body data-rendered="22">` matches the 22 nodes; legend reads `file (3) · function (12) · param (7)`; dbus errors on stderr are headless noise |

Notes on the rows. The data-block checks parse the JSON between the `rg-data` tags: counts and per-node fields confirm the package and node-type filters keep exactly the selected set. The hostile build scanned a one-function project, then inserted one row whose name holds `</script><script>alert(1)</script>` and a U+2028 (47 name bytes); the file `hostile.ts` that writes the row never holds the raw literal (it concatenates `'evil</scr' + 'ipt>...'`), and the exported document keeps the page to two script elements. The synthetic builder inserts exactly 10 000 distinct `(source,target)` calls triples with a dedupe set before writing edges. The Chrome run renders the page: the canvas, search, details, and legend elements all appear in the dumped DOM with the live node counts.

Results match spec Criterion 2 and the Phase 3 CLI contract. Every receipt passes; no row failed. No check was skipped: the browser is installed, so the headless row ran.
