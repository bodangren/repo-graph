# Test Strategy: Graph Visualization Export (DOT & HTML)

Track: `graph_visualization_export_20260528`. Scope: Phases 1 to 4 (Phase 4 as one artifact test plus receipts).
Spec and plan revision: `db149fc` (spec review round 2 passed with nonblocking Majors F3, F4, F11, F14 to F17 and Nits F18, F19). Facts below were checked at `db149fc`.
Anti-patterns defended: A3, A4, A5, A6, A7, A9, A10, A11. A1, A2, and A8 target the supervisor and do not apply.
`measure/anti-patterns.md` lists A1 to A10. A11 (doc-to-code drift) comes from the canonical catalog. Section 17 maps each one.
PM gate rule (`metadata.json` `deviation_notes`, lane `light`): one Red cycle and one Green cycle for each phase.

## 1. What the tests prove and what they do not

- The tests prove the selection rules, the DOT and HTML text, the escaping, the determinism, the CLI exit codes, the `--output` rules, and the read-only rule.
- The tests prove the pure client functions and that the page script sets `document.body.dataset.rendered`. They prove no real browser behavior.
- Real browser behavior (draw, pan, zoom, click) has two proofs only: receipt R2 (headless Chrome DOM dump) and the Phase 3 manual check. No text may claim that a test clicked a node (A6).
- No test compares a real duration with a constant. Test timeouts are limits. Time figures are receipts R1 and R4. The layout cost bound uses a work counter (EH-7), not a clock.
- Tests run the real `main()`, real SQLite, real `createSchema`, and one real scan. No stub replaces production code. Two exceptions: the fake DOM of EH-9 and the `db.prepare` and `db.query` call counter of EF-12.
- Probes that ran at `db149fc`: the full suite (section 2); a `*.test.ts` file that holds exports and no test runs as `Ran 0 tests`, exits `0`, and another test file imports it (the helper rule, section 7.4); `dot` is absent; `/usr/bin/google-chrome` exists.

## 2. Gate commands

`H` is the heavy wrapper: `TMPDIR=/home/daniebo/.cache/repo-graph-scratch CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "<cmd>"`. Tests use `tmpdir()`, never a literal `/tmp`.

`EXISTING_SET` is `bun test graphing-tools/contract.test.ts graphing-tools/cli.test.ts graphing-tools/repo-graph.test.ts graphing-tools/benchmark-cli.test.ts graphing-tools/resolve.test.ts graphing-tools/commands.test.ts graphing-tools/diff.test.ts graphing-tools/diff-cli.test.ts graphing-tools/diff-classify.test.ts graphing-tools/diff-blast.test.ts graphing-tools/diff-guard.test.ts graphing-tools/diff-docs.test.ts`.
It covers the contract union (contract, cli), help and dispatch (repo-graph, benchmark-cli, diff-cli), `printDisambiguation` (commands), and the reused resolver (resolve).

`FULL` is `bun test` (no path filter). Baseline at `db149fc`, run through `H`: `1198 pass`, `7 skip`, `0 fail`, 63 files, 138 s. The `skip` count must stay `7` (A4: no new `it.skip`).

| Phase | RED_TEST_COMMAND (run through `H`) | Green gate | Closeout gate |
|-------|------------------------------------|------------|---------------|
| 1 (contract task first) | `bun test graphing-tools/export-filter.test.ts` | Contract task: `bun run typecheck`, `bun run typecheck:compat`, then `bun test graphing-tools/contract.test.ts graphing-tools/cli.test.ts`. Green: the Red command, then `EXISTING_SET`. | `FULL`; `bun run typecheck`; `bun run typecheck:compat`; `bun run lint`; `bun run generate`; commit; `bun run doctor`; receipt RC-1; mutations M1 to M8. |
| 2 | `bun test graphing-tools/export-dot.test.ts graphing-tools/export-cli.test.ts` | The Phase 1 and Phase 2 files, then `EXISTING_SET`. | Same as Phase 1, plus RC-2, RC-3; mutations M9 to M17. |
| 3 | `bun test graphing-tools/export-html.test.ts graphing-tools/export-html-cli.test.ts` | The Phase 1 to 3 files, then `EXISTING_SET`. | Same as Phase 2, plus mutations M18 to M26. |
| 4 | `bun test graphing-tools/export-docs.test.ts` (Red first, then the docs) | `FULL`. | `bun run check` (after the generate-commit order of P10); receipts R1 to R7. |

A targeted run alone never closes a task. A task becomes `[x]` only after `FULL` exits `0` with `skip` equal to `7` (A5).
Every test that uses a scan, a 3 000-node or 10 000-node database, or a real process sets its own time limit (Bun default is 5000 ms): 60 000 ms for processes, 120 000 ms for scale. Fixture builds sit in `beforeAll` with 120 000 ms.

## 3. Intentionally-red aggregate suite

- From a Red commit to the Green commit of that phase, `FULL` fails. The only failing files are the new files of that phase.
- Aggregate check at the end of each Red role: run `FULL`. Every failing test must sit in a new file of the phase. Any other failure blocks the phase.
- Tests that pass at Red by design: EF-0 (fixture control) and ED-0 (validator controls). Every static test reads a module that does not exist at Red, so it fails at Red (A4). The mutation receipts M1 to M27 prove the value of each test that Green turns green.
- No test of this track stays red after its own Green. A test that cannot turn green moves to `measure/tech-debt.md` with a reason. The orchestrator records the move in `metadata.json` `deviation_notes`.
- No other track runs. No cross-track gate risk exists.

## 4. phase_base_sha capture points

The orchestrator captures `phase_base_sha` with `git rev-parse HEAD`, once for each phase. The value never predates the commit `measure(plan): add graph_visualization_export test strategy`. Do not embed a SHA in this file. Do not reuse a value.

- Phase 1: capture after the strategy commit, after the plan commit that applies P1, P2, P3, and P7, and after the contract task commit. The contract task changes production code (`contract.ts`). Capture before the Red role starts.
- Phase 2: capture after the Phase 1 checkpoint commit and the commit that applies P4, P6, and P8.
- Phase 3: capture after the Phase 2 checkpoint commit and the commit that applies P5 and P9.
- Phase 4: capture after the Phase 3 checkpoint commit and the commit that applies P10.

## 5. Resolved ambiguities

These readings are the smallest that fit `spec.md`. Where the spec speaks, the reading follows it. Each F-row takes the default that review round 2 proposed. "PM" marks a choice the PM can reverse.

| ID | Review | Question | Resolution | Spec basis | Test | PM |
|----|--------|----------|------------|------------|------|----|
| RA-1 | F3 | What does `--from` resolve? `resolveNode` has no file-path step (`resolve.ts:25-79`). | `--from` calls `resolveNode`: node id, exact name (case-insensitive), then unique partial name. A file node is addressed by its `file:<abs path>` id or its basename. An absolute path is no match. Green adds no path lookup. | `spec.md:35`, `:36` | EF-7 | Yes. Reverse: add a path step, and EF-7 row `path` changes. |
| RA-2 | F3 | How does the CLI report an ambiguous name, also when a placeholder shares it? | The engine returns `kind: "ambiguous"` with the candidates, placeholders included (94 resolved names share a name with a placeholder locally). The CLI exits `2` and prints the table through `printDisambiguation`. Phase 2 Green adds `export` to `printDisambiguation` in `commands.ts` and changes nothing else. `--from ""` is a usage error (RA-13), because `resolveNode` treats an empty string as a partial match for every node. | `spec.md:37` | EF-7, CC-9 | No |
| RA-3 | F4 | Order of the `--from` closure against node filters. | The closure runs first. It walks all edge types in both directions over node rows that are not placeholders. It walks through nodes that a filter later drops. Then `--package` and `--node-type` filter the closure. Then `--edge-type` selects edges. | `spec.md:90`, `:93` | EF-8, EF-9 | No |
| RA-4 | F4 | A root that a filter drops, or a placeholder root. | The root stays in the result, whatever `--package`, `--node-type`, or `--edge-type` say. A placeholder root is no match, unless `--node-type unresolved` is given (then placeholders may be walked and the root stays). The second part is a strategy extension that follows RA-6. | `spec.md:97`, `:92` | EF-7, EF-9 | Yes (the extension). Reverse: a placeholder root is always no match. |
| RA-5 | F4 | Stderr counts for dropped edges. | One line: `Dropped edges: dangling=<n>, filtered=<m>`, printed only when `n + m` is above `0`. `dangling` counts edges whose other endpoint has no node row. `filtered` counts edges whose other endpoint has a row and is not selected. Section 6.2 defines the edge universe. | `spec.md:94-95` ("one stderr line") | EF-1 to EF-6, EF-13 | No |
| RA-6 | F14 | What is a placeholder? What does `--node-type unresolved` do? | A placeholder is a node whose `tags` JSON array holds `unresolved` (`commands.ts:593-599`). `unresolved` is a tag, not a `node_type` (0 of 6 426 nodes). Placeholders are excluded by default. `--node-type unresolved` alone selects exactly the placeholders. With real types it selects the resolved nodes of those types plus all placeholders. Without it, a placeholder of a listed real type stays excluded. Invalid or NULL `tags` is not a placeholder. | `spec.md:91-92` (the spec says `node_type`; the code says tag) | EF-4, EF-13 | No |
| RA-7 | F14 | An unknown `--node-type` or `--edge-type` value. | An empty result with exit `0` and the empty note, not a usage error. Custom edge types exist (`contract.ts:632`), so no closed list is valid. | `spec.md:99` | EF-3, EF-5 | Yes |
| RA-8 | F15 | Phase 1 Red scope. API shape. Where `--depth` is checked. | Phase 1 Red tests only `selectExportGraph`. It never prints and never exits. It returns the shape of section 6.2 (`ok`, `none`, `ambiguous`, plus `notes`). The depth clamp and its one warning live in the engine. The check "`--depth` without `--from`" and the whole-number check live in `parseExportDotArgs` and `parseExportHtmlArgs`. A Usage error thrown outside `parseArgs` exits `3`, so a handler never throws one. | `spec.md:39-41`, `:126-130` | EF-10, CC-2, CC-7 | No |
| RA-9 | F16 | How stdout is written. | Both handlers use `console.log` (as `handleDiff` does), never `process.stdout.write` and never `process.exit` inside a handler. The document has no trailing newline. Stdout holds the document plus the one newline of `console.log`. The `-o` file holds the document exactly. | `spec.md:139-144` | CC-5, CC-7 | Yes (trailing newline). |
| RA-10 | F17 | Layout cost at 10 000 nodes. Where the 10k test sits. | `graphing-tools/export-layout.ts` exports `computeLayout(nodeCount, edges)` and returns `{ x, y, interactions }`. Repulsion uses a uniform cell grid (or Barnes-Hut, or a cap on simulated nodes). The iteration count falls as the node count grows. Coordinates round to one decimal. `interactions` counts every repulsion and spring evaluation. At 10 000 nodes and 13 000 edges it stays at or below `50 000 000`. The 10k size test is a Phase 3 Red test (EH-10). | `spec.md:16`, `:78`, `:154` | EH-7, EH-10 | No |
| RA-11 | F11 | Where the client logic lives. The `rendered` hook. Renderer bound. Data shape. | `graphing-tools/export-html-client.ts` exports two string constants: `CLIENT_LOGIC` (pure function declarations, no DOM) and `CLIENT_BOOT` (DOM glue). `exportHtml` inlines `CLIENT_LOGIC + CLIENT_BOOT` in one `<script>`. Tests build the functions with `new Function` over `CLIENT_LOGIC` and check that the page holds that exact text. The page sets `document.body.dataset.rendered` to `String(nodes.length)` after the first draw. The renderer text stays under 100 KB. Section 6.4 gives the JSON shape and the DOM ids. | `spec.md:79-80` ("TypeScript string constant"), `:159` | EH-4, EH-8, EH-9, EH-10 | No |
| RA-12 | F18 | Six DOT and selection details. | (1) Node types other than function, class, interface, and type_alias carry no `shape` attribute. (2) Clusters come first in `k` order, each with its nodes sorted by id; nodes without a file follow. (3) The ellipsis counts inside the 200: a label above 200 code points becomes its first 199 code points plus `…` (U+2026). The cut works on code points, so it never splits a surrogate pair. NUL characters drop before the count. (4) Step 8 drops unconnected nodes only with `--edge-type`. (5) `--depth` follows `parseDiffArgs` (`cli.ts:153-157`): a whole number of 1 or more; 0, negative, decimal, and `1e1` are usage errors. (6) A missing `<db>` is a usage error. Also: `\n`, `\r\n`, and `\r` each become one `\n` escape in DOT, so one statement stays on one line. | `spec.md:45-58`, `:98-101`, `:39-41` | ED-1 to ED-4, CC-2 | Yes (ellipsis inside the 200). |
| RA-13 | F18 | Value rules the spec leaves open. | An empty string as the value of any value option is a usage error. A value that starts with `-` counts as a missing value (the `parseDiffArgs` and `parseBenchmarkArgs` precedent, `cli.ts:105`, `:151`). So `--title "-x"` cannot be passed. | `spec.md:120` | CC-2 | Yes |
| RA-14 | F19 | `export-html` usage line. | The constants `EXPORT_DOT_USAGE` and `EXPORT_HTML_USAGE` are literal strings, written in full (section 6.5). The docs test compares each doc line with the flag set of its constant. | `spec.md:115-116` | CC-3, DOC-1 | No |
| RA-15 | F19 | `--output` details. | `Wrote <path>` shows the path resolved against the working directory (absolute). The database check uses `realpathSync` when both paths exist, else `path.resolve`; a symlink to the database is refused. A failed write removes its temp file. Refusal texts: `Refused --output <path>: it is the database file.` and `Refused --output <path>: it is a directory.` | `spec.md:143-147` | CC-5, CC-6, CC-7 | Yes (absolute path). |
| RA-16 | F19 | Other nits. | `export-docs.test.ts` joins the test list. The contract task gets a commit step. The Phase 4 order is: run `bun run generate`, commit `architecture.json`, then run the check. Section 18 lists the edits. | `spec.md:108`, `plan.md:11-14`, `:110` | none | No |
| RA-17 | strategy | Who relativizes `file_path`. | `selectExportGraph` converts each node `file_path` with `toRelativePath` (`./src/a.ts`) when the database holds a project root and the path lies inside it. An empty path stays empty. Otherwise the stored value stays. Exporters do no path work. Ids keep the stored absolute path. | `plan.md:30` (Green reuses `toRelativePath`), `spec.md:47` | EF-1, EF-11 | No |
| RA-18 | strategy | Phase 3 CLI test file. | Phase 3 Red adds the new file `export-html-cli.test.ts` and appends nothing to `export-cli.test.ts`. A shared helper (section 7.3) holds the CLI suite that both verbs run. This keeps receipt RC-1 clean. Amendment (Phase 3 acceptance F1): Phase 3 added the three named rows (refusal-exact, prototype-key, M13 gate) additively to `export-cli.test.ts` and `export-cli-common.test.ts` — 48 added and 2 replaced import lines in the helper, 57 added and 2 replaced import lines in the test file; no assertion was removed or weakened. | `plan.md:70` | RC-1 | No |

## 6. Observable pins

### 6.1 Modules and names

| Item | Pin |
|------|-----|
| `contract.ts` (contract task) | Adds `ExportGraphNode` (`id`, `type`, `name`, `file_path`, `package_id: string \| null`), `ExportGraphEdge` (`source`, `target`, `type`), `ExportGraph` (`nodes`, `edges`), `ExportSelectOptions` (`packages?`, `nodeTypes?`, `edgeTypes?`, `from?`, `depth?`), `ExportSelection` (section 6.2), `ExportDotCommandArgs` (`dbPath`, `output?`, `packages`, `nodeTypes`, `edgeTypes`, `from?`, `depth?`), `ExportHtmlCommandArgs` (the same plus `title?`). `Subcommand`, `ParsedArgsHints`, and `ParsedArgs` gain both verbs. `ExitCode` stays unchanged. |
| `export-filter.ts` | `selectExportGraph(db, options): ExportSelection`. Synchronous. |
| `export-dot.ts` | `exportDot(graph: ExportGraph): string`. Pure. |
| `export-html.ts` | `exportHtml(graph: ExportGraph, options: { title?: string }): string`. Pure. Default title `repo-graph Visualization`. |
| `export-html-client.ts` | `CLIENT_LOGIC: string`, `CLIENT_BOOT: string`. |
| `export-layout.ts` | `computeLayout(nodeCount: number, edges: Array<[number, number]>): { x: number[]; y: number[]; interactions: number }`. Pure and seeded. |
| `cli.ts` | `EXPORT_DOT_USAGE`, `EXPORT_HTML_USAGE`, `parseExportDotArgs`, `parseExportHtmlArgs`, two `parseArgs` cases. |
| `commands.ts` | `printDisambiguation` gains `export`. No other change. |
| `repo-graph.ts` | `handleExportDot`, `handleExportHtml`, two usage-error branches in the `main` catch (each returns `ExitCode.Ambiguous`), two `printHelp` branches, two `Commands:` rows (`  export-dot ...`, `  export-html ...`), two `switch` cases. |
| Output writer | Green may add `graphing-tools/export-output.ts` for the atomic write. Tests reach it only through `main`. |

Red reaches `export-filter`, `export-dot`, `export-html`, `export-html-client`, and `export-layout` through `import("./" + name)` with a non-literal specifier. `bun run typecheck` stays green at Red. Red may `import type` the seven contract types (they exist after the contract task) and `ExitCode`. Red records any other name it picks in the file header. Green follows the header.

### 6.2 Engine API and selection rules

`selectExportGraph(db, options)` never prints, never exits, and never throws for no match, ambiguity, or an empty result. All tests open the database with `{ readonly: true }`.

```
type ExportSelection =
  | { kind: "ok"; graph: ExportGraph; notes: string[] }
  | { kind: "none"; query: string }
  | { kind: "ambiguous"; query: string; candidates: SearchResult[] }   // id, type, name, filePath (relative)
```

Rules, in order:

1. `includePlaceholders` is true when `nodeTypes` holds `unresolved`. `realTypes` is `nodeTypes` without it.
2. Without `from`, the pool is every node row. With `from`, the pool is the closure.
3. Closure: `resolveNode(db, from)`. `none` gives `{ kind: "none" }`. `ambiguous` gives `{ kind: "ambiguous" }`. A single placeholder root gives `none` unless `includePlaceholders`. Then breadth-first search from the root, `depth` hops (default `1`; above `10` becomes `10` with one note), both directions, all edge types, node rows only, placeholders only when `includePlaceholders`. `depth` without `from` is ignored.
4. Filters combine with AND: `packages` (a NULL `package_id` never matches); then the node-type rule. No `nodeTypes`: every non-placeholder. `realTypes` only: non-placeholders of those types. `unresolved` only: exactly the placeholders. Both: resolved nodes of `realTypes` plus all placeholders.
5. The root stays selected whatever the filters say.
6. Edge candidates are distinct `(source, target, type)` triples from the `edges` table. The `direction` column is ignored. A candidate is kept when both endpoints are selected and its type passes `edgeTypes` (all types when absent).
7. With `edgeTypes`, drop selected nodes that hold no kept edge, except the root.
8. The graph holds nodes sorted by id and edges sorted by source, target, type, in UTF-8 byte order. `file_path` follows RA-17.
9. `notes`, in this order, each only when it applies: the depth note (one line that matches `/depth/i` and holds `clamped to 10`); `Dropped edges: dangling=<n>, filtered=<m>`; `Note: the selection is empty; the document holds no nodes and no edges`.

Edge universe for the counts: triples that pass `edgeTypes`, touch exactly one selected node (selection before rule 7), and are not kept. The other endpoint decides: no node row is `dangling`; a node row that is not selected is `filtered`. Each triple counts once. Edges that fail `edgeTypes` count nowhere.

### 6.3 DOT text

- First line `digraph repo_graph {`. Last line `}`. No trailing newline. An empty graph gives exactly `digraph repo_graph {\n}`.
- One statement per line. Every statement ends with `;`. Indentation is free.
- Cluster: `subgraph cluster_<k> {`, then `label="<relative path>";`, then node statements, then `}`. `k` is `0`-based in byte order of `file_path`. The cluster id never holds path text.
- Node: `"<id>" [label="<name>", shape=<shape>];`. `shape` is `box` (function), `ellipse` (class), `diamond` (interface), `hexagon` (type_alias). Other types have no `shape` part. Nodes with an empty `file_path` follow the clusters.
- Edge: `"<source>" -> "<target>" [label="<type>"];`.
- Every id and label is a double-quoted string. Inside it: `\` becomes `\\`, `"` becomes `\"`, a line break becomes `\n`, NUL is dropped. Order: drop NUL, truncate (RA-12), escape. Ids are never truncated.
- No timestamp, no date, no random value.

### 6.4 HTML page

- Skeleton, in order: `<!DOCTYPE html>`, `<html lang="en">`, `<head>` with `<meta charset="utf-8">`, `<title>`, and one `<style>`; `<body>` with `<h1>`, `<canvas id="rg-canvas">`, `<input id="rg-search">`, `<div id="rg-details">`, `<div id="rg-legend">`; then exactly two `<script>` elements: the data block `<script type="application/json" id="rg-data">` and the renderer `<script>`.
- Title escape (in `<title>` and `<h1>`): `&` to `&amp;`, `<` to `&lt;`, `>` to `&gt;`, `"` to `&quot;`, `'` to `&#39;`.
- Data block: `JSON.stringify` of `{ nodes, edges, edgeTypes }`, then `<`, `>`, `&`, U+2028, U+2029 replaced by `<`, `>`, `&`, ` `, ` `. The title is not in the block.
  - `nodes[i]` has exactly the keys `id`, `label` (name capped by RA-12), `type`, `file` (project-relative or empty), `package` (string or `null`), `x`, `y`. The order is byte order of `id`.
  - `edges[j]` is `[sourceIndex, targetIndex, edgeTypeIndex]`, three non-negative integers, in the edge order of rule 8.
  - `edgeTypes` is the sorted list of distinct edge types.
  - `x` and `y` are finite and hold at most one decimal.
- Pure client functions in `CLIENT_LOGIC` (all plain declarations, no `document`, no `window`):
  `matchNodesByLabel(labels, query)` (ascending indexes; case-insensitive substring; blank query gives `[]`; no regular expression);
  `hitTestNode(xs, ys, wx, wy, radius)` (nearest within `radius`, inclusive; tie gives the lowest index; none gives `-1`);
  `hitTestEdge(xs, ys, edges, wx, wy, tolerance)` (nearest edge by distance to the segment; self loops and zero-length segments allowed; none gives `-1`);
  `screenToWorld(view, sx, sy)` and `worldToScreen(view, wx, wy)` (`screen = world * k + (x, y)`);
  `zoomAt(view, sx, sy, factor, kMin, kMax)` (keeps the world point under the cursor fixed; clamps `k`; a clamp that leaves `k` unchanged leaves the view unchanged);
  `fitView(xs, ys, width, height, padding)` (every point lands inside the box; no division by zero for one node or no node);
  `nodeDetails(nodes, edges, index)` (returns `id`, `label`, `type`, `file`, `package`, `incoming`, `outgoing`);
  `legendTypes(nodes)` (distinct types with counts, type ascending).
- `CLIENT_BOOT` reads `document.getElementById("rg-data").textContent`, parses it, draws, and sets `document.body.dataset.rendered = String(nodes.length)` after the first draw. The first view fits all nodes. It sets text only with `textContent`.

### 6.5 CLI

Usage constants (literal, `cli.ts`):

- `EXPORT_DOT_USAGE` = `Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]`
- `EXPORT_HTML_USAGE` = `Usage: repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]`

| Item | Pin |
|------|-----|
| Parsed args | `parseArgs(["bun","repo-graph","export-dot",...])` gives `{ subcommand: "export-dot", args: { dbPath, output, packages, nodeTypes, edgeTypes, from, depth } }`. Defaults: the three lists are `[]`; the rest are `undefined`. `export-html` adds `title`. Lists keep command-line order. `depth` is a number and is not clamped by the parser. Options may come before or after `<db>`. |
| Usage error | An `Error` whose message starts with `Usage`. `main` prints it to stderr and returns `2`. It never throws and never returns `3`. Stdout stays empty. |
| Exit `0` | Success, an empty result, a depth clamp. |
| Exit `1` | `--from` has no match (also a placeholder root). Stdout empty. Stderr holds `(no matches)` and the value. |
| Exit `2` | Usage error; missing database (`Database not found: <dbPath>`); ambiguous `--from` (stderr holds `Ambiguous name` and the candidate table); `--output` refusal (RA-15). Stdout empty. |
| Exit `4` | Uncaught runtime failure, such as a failed write. Only the real process returns it. |
| Channels | Stdout holds only the document (one `console.log`). Stderr holds the notes in order, then, with `-o`, the last line `Wrote <abs path>: <n> nodes, <m> edges`. |
| `-o` | Resolve against the working directory. Create parent folders. Write a temp file beside the target. Rename it over the target. Stdout stays empty. The file holds the document exactly. |
| Help | `help export-dot` and `export-dot --help` print the usage constant and each option. `Commands:` holds lines that match `^  export-dot\s+\S` and `^  export-html\s+\S`. |
| Read-only | Both handlers open the database with `{ readonly: true }`. |

## 7. Fixtures

All fixtures use `mkdtempSync(join(tmpdir(), "rg-export-test-"))`. `afterAll` removes them. No test writes to a tracked path, calls `process.chdir`, or changes `process.env` without a `finally` restore. Databases come from `createSchema` plus SQL inserts. Real-process tests pass `cwd` to `Bun.spawn`.

### 7.1 G1: the main synthetic graph

`ROOT` is the fixed string `/rg-fixture` (no file on disk). The database holds `project_root` = `ROOT`. Ids are `<type>:<file_path>:<name>`; paths below are relative to `ROOT`.

| Node | Type | Name | File | Package | Tags |
|------|------|------|------|---------|------|
| N1 | file | a.ts | src/a.ts | root | |
| N2 | function | alpha | src/a.ts | root | |
| N3 | function | beta | src/a.ts | root | |
| N4 | class | Box | src/b.ts | root | |
| N5 | function | gamma | src/b.ts | root | |
| N6 | interface | Shape | src/b.ts | root | |
| N7 | type_alias | Id | src/b.ts | root | |
| N8 | function | delta | web/c.ts | web | |
| N9 | function | dup | src/d.ts | root | |
| N10 | function | lonely | src/lone.ts | root | `not-json` |
| N11 | function | nopkg | misc.ts | NULL | `["route"]` |
| N12 | param | x | src/a.ts | root | |
| P1 | function | dup | (empty) | NULL | `["unresolved"]` |
| P2 | function | missing | (empty) | NULL | `["unresolved","dynamic"]` |
| P3 | class | Ghost | (empty) | NULL | `["unresolved"]` |

Edge rows (13 rows, 12 distinct triples):

| Edge | Source | Target | Type | Note |
|------|--------|--------|------|------|
| e1 | N2 | N3 | calls | inserted twice |
| e2 | N2 | N4 | calls | |
| e3 | N4 | N5 | calls | |
| e4 | N5 | N8 | calls | |
| e5 | N1 | N2 | contains | |
| e6 | N1 | N3 | contains | |
| e7 | N4 | N6 | implements | |
| e8 | N6 | N7 | references | stored `direction` is `backward` |
| e9 | N2 | P2 | calls | |
| e10 | N2 | P1 | calls | |
| e11 | N1 | `external-module:fs` | imports | target has no node row |
| e12 | N1 | `external-module:path` | imports | target has no node row |

Other edge rows use `direction` `forward`. G1 variants: G1 without the `project_root` meta row (EF-11).

### 7.2 Other fixtures

- G2: root `ROOT`; node `inside` (`ROOT/src/i.ts`) and node `outside` (`/elsewhere/o.ts`), no edge. Bare database: `createSchema` only.
- Chain: `makeChainDb(n = 13)`: nodes `c0` to `c12`, edges `c<i>` calls `c<i+1>`.
- Synthetic scale: `makeSyntheticDb(dir, { nodes, edges, nameLength? })` writes `<dir>/synthetic-<nodes>.db` and returns the path. Node `i` has id `function:ROOT/src/f<i % 200>.ts:n<i>`, package `root`, name `n<i>` padded with `x` to `nameLength`. Edge `j` has source `n<j % nodes>`, target `n<(j * 31 + 17) % nodes>` (a self loop moves to the next node), type `calls`. No randomness. Sizes: 10 000 nodes with 13 000 edge rows (exactly 10 000 distinct triples); 3 000 nodes with 4 000 edges and `nameLength` 200 (the pipe test); 5 000 nodes with 6 500 edges (R2).
- Hostile graph (in memory, no database, because SQLite may cut NUL): names `say "hi"`, `back\slash`, `trail\`, `\N`, `line1\nline2`, `cr\r\nlf`, `lone\rcr`, `nul<NUL>byte`, `日本語 😀 é`, `</script><script>alert(1)</script>`, `<!-- x -->`, `a<U+2028>b<U+2029>c`, `amp & gt > lt < 'q'`, `<img src=x onerror="document.body.dataset.pwned=1">`, and one name of 15 000 characters. Each name sits in a node whose id holds the name. One edge type is `ca"lls\`. One `file_path` holds a quote.
- Hostile database: `makeHostileDb(dir)` writes `<dir>/hostile.db` with the same names minus the NUL name, for the end-to-end tests CD-3 and HC-4 and for receipt R2. The helper `export-cli-common.test.ts` holds it.
- Label-cap table `LABEL_CAP_CASES`: lengths 199, 200, 201, and 5000 (ASCII); an astral character that straddles code point 199; a 201-character name that holds two NUL characters (so 199 remain and nothing truncates).
- Tiny scan project: `src/a.ts` (imports `readFileSync` from `fs`; `alpha` calls `beta` and uses `readFileSync`; class `Box`) and `src/b.ts` (imports `alpha`; calls `console.log`). `main(["bun","repo-graph","scan",root,db])`. Package id `root` is `derived` (section 7.5).
- Oracles, independent of the exporters and the engine: plain SQL on the fixture database; a byte-order comparator built with `TextEncoder`; the DOT validator of ED-0; `JSON.parse` of the data block.

### 7.3 Test files

| Phase | New files |
|-------|-----------|
| 1 | `graphing-tools/export-fixtures.test.ts` (helper, exports only, no test), `graphing-tools/export-filter.test.ts` |
| 2 | `graphing-tools/export-cli-common.test.ts` (helper: `defineCommonCliTests(verb, render, validate)` where `render(graph)` returns the document, `HOSTILE_GRAPH`, `makeHostileDb`, `LABEL_CAP_CASES`), `graphing-tools/export-dot.test.ts`, `graphing-tools/export-cli.test.ts` |
| 3 | `graphing-tools/export-html.test.ts`, `graphing-tools/export-html-cli.test.ts` |
| 4 | `graphing-tools/export-docs.test.ts` |

A later phase adds files and calls helpers. It never edits an earlier test file (receipt RC-1).

### 7.4 Helper rule (mid-red gate)

The mid-red gate treats a helper without the `.test.ts` suffix as production code. Both helpers carry the suffix, hold only exports, and register no test on import. The probe at `db149fc` showed that Bun runs such a file as `Ran 0 tests` with exit `0`. If the gate still flags a helper, the orchestrator records one waiver in `deviation_notes`, as for `diff-fixtures.ts`.

### 7.5 Rule for `derived` values

A value marked `derived` follows from the scanner code. Red confirms each one with a real scan and plain SQL and records the observed value in the Red log. A mismatch goes to the orchestrator and not into the test. Derived values here: package id `root` of the tiny scan project; at least one placeholder and one dangling target from that scan.

## 8. Phase 1 — Red: contract and filter engine

Risk: `medium` (one engine feeds both exporters; a wrong selection corrupts both). Review applicability: security applies in part (`--from` text reaches SQL; bound parameters, EF-7 rows); UX/API applies (return shape, notes, counts); adversarial testing applies; browser does not apply.
Contract task: no Red test. Its proof is `bun run typecheck`, `bun run typecheck:compat`, and `contract.test.ts` plus `cli.test.ts` unchanged and green. Red's `import type` of the seven types also proves it.
Red tests the engine only (RA-8). It asserts no exit code and no stderr. It reads `notes`.

| ID | Asserts | Red now | Falsified by |
|----|---------|---------|--------------|
| EF-0 | Fixture control. G1 holds 15 nodes and 13 edge rows; three nodes carry the tag `unresolved`; `e1` has two rows; `e11` and `e12` targets have no node row; `e8` stores `backward`. The helper builds G2, the chain, and the bare database. | passes (control) | A fixture with no placeholder, no duplicate row, or no dangling target (A4). |
| EF-1 | Default selection `{}` on G1: `kind` `ok`; nodes N1 to N12 in byte order of id; `file_path` is `./src/a.ts` style; edges e1 (once) to e8 in byte order, `e8` as stored (source Shape, target Id); `notes` equals exactly `["Dropped edges: dangling=2, filtered=2"]` (counts parsed by label, A3). No node has the tag `unresolved`. | fails | A placeholder in the result, a doubled `e1`, an emitted dangling edge, a wrong count, a flipped `e8`. |
| EF-2 | `packages: ["root"]`: nodes N1 to N7, N9, N10, N12; edges e1, e2, e3, e5, e6, e7, e8; `dangling=2, filtered=3`. `["web","root"]` adds N8 and e4 (`filtered=2`). `["nosuch"]` gives the empty result. N11 (NULL package) never matches. | fails | A NULL package that matches; only the first package read. |
| EF-3 | `nodeTypes: ["function"]`: nodes N2, N3, N5, N8, N9, N10, N11; edges e1, e4; `dangling=0, filtered=6`; every node has `type` `function` (Criterion 4). `["function","class"]` adds N4 and e2, e3. `["widget"]` gives nodes `[]`, edges `[]`, notes equal to the empty note only (RA-7). | fails | A non-function node kept; a throw on an unknown type. |
| EF-4 | Placeholders by tag. `["unresolved"]`: nodes P1, P2, P3; no edge; `dangling=0, filtered=2`. `["function","unresolved"]`: N2, N3, N5, N8, N9, N10, N11, P1, P2, P3; edges e1, e4, e9, e10; `dangling=0, filtered=4`. Plain `["function"]` (EF-3) leaves out P1 and P2 (type `function`) and keeps N10 (bad tags JSON) and N11 (other tag). | fails | A filter on `type`; a crash on the bad JSON; any tag treated as a placeholder (M1). |
| EF-5 | `edgeTypes: ["calls"]`: edges e1 to e4; nodes N2, N3, N4, N5, N8 only; `dangling=0, filtered=2` (the imports edges do not count). `["imports"]`: no kept edge, so an empty result; notes equal `["Dropped edges: dangling=2, filtered=0", <empty note>]`. `["calls","implements"]` adds e7 with N6. `["nosuchtype"]` is empty. | fails | Nodes left without an edge; counts that include edges of other types. |
| EF-6 | Combined pipeline (V3): `nodeTypes: ["function"], edgeTypes: ["calls"]`: nodes N2, N3, N5, N8; edges e1, e4; `dangling=0, filtered=4`. `nodeTypes: ["function"], edgeTypes: ["implements"]`: empty result; no `Dropped edges` note. | fails | Edge filter before node filter (the class endpoints come back). |
| EF-7 | `from` resolution. Id of N2: `ok`. `alpha`, `ALPHA`, `alph`: `ok`, root N2. `a.ts` and `file:/rg-fixture/src/a.ts`: `ok`, root N1. `/rg-fixture/src/a.ts`: `none`. `dup`: `ambiguous` with candidates N9 and P1, `filePath` `./src/d.ts` and `""`. `a`: `ambiguous`. `nosuch`: `none`. `missing` and `Ghost`: `none` (placeholder root); with `nodeTypes: ["unresolved"]` they resolve. `%`, `_`, and `'; DROP TABLE nodes; --`: `none`, no throw. | fails | A file-path step (RA-1); a placeholder root that resolves; a wildcard that matches all. |
| EF-8 | Closure on G1 from `alpha`, no filter. Depth default and `1`: nodes N1 to N4; edges e1, e2, e5, e6 (induced; e6 joins two selected nodes); `dangling=2, filtered=4`. Depth `2`: N1 to N6; e1, e2, e3, e5, e6, e7. Depth `3`: N1 to N8; e1 to e8. Depth `4` equals `3`. From `gamma`, depth `1`: N4, N5, N8 (both directions). From `delta`, depth `2`: N4, N5, N8 (incoming only). No placeholder and no dangling target is walked. | fails | Outgoing-only walk (M6); a walked placeholder; a depth off by one. |
| EF-9 | Closure with filters (RA-3, RA-4). (a) `from: alpha, depth: 2, nodeTypes: ["function"]`: nodes N2, N3, N5; edge e1 (N5 is reached through the class N4). (b) `from: Box, nodeTypes: ["function"]`: nodes N2, N4, N5; edges e2, e3 (root kept). (c) `from: alpha, packages: ["web"]`: nodes N2 only. (d) `from: alpha, depth: 2, edgeTypes: ["implements"]`: nodes N2, N4, N6; edge e7. (e) `from: lonely, edgeTypes: ["calls"]`: nodes N10 only; no empty note. (f) `from: alpha, nodeTypes: ["unresolved"]`: nodes N2, P1, P2; edges e9, e10. | fails | Filters before the closure (M2); a dropped root (M5); a closure limited to the edge type. |
| EF-10 | Depth clamp on the chain, `from: c0`. Depth `10`: nodes c0 to c10, no depth note. Depth `11` and `100`: the same nodes (not c11); exactly one note that matches `/depth/i` and holds `clamped to 10`. Depth `5`: no depth note. Depth `1` from `c5`: c4, c5, c6. | fails | A clamp at 11; two warnings (M7). |
| EF-11 | Bare database: `ok`, nodes `[]`, edges `[]`, notes equal to the empty note only. G2 with a root: `inside` has `./src/i.ts`; `outside` keeps `/elsewhere/o.ts`. G1 without `project_root`: `file_path` is the stored absolute path. | fails | A crash on no root or no row. |
| EF-12 | Scale: the 10 000-node database. `{}` gives 10 000 nodes; the edge count equals the SQL `COUNT(*)` of distinct triples (oracle, exactly 10 000). `{ from: "n0", depth: 4 }` runs too. A counter wrapped around both `db.prepare` and `db.query` stays at or below `16` for each call. Output is in byte order. Limit 120 000 ms. | fails | A query for each node or edge (M8). |
| EF-13 | Real scan of the tiny project. Preconditions from SQL: at least one node with the tag `unresolved`; at least one edge target with no node row. The default selection holds no tagged node. The `dangling=<n>` value equals the SQL count of distinct triples whose source node exists, is not tagged, and whose target has no row. | fails | A fixture that drifts from the real scanner (A4, A11). |
| EF-14 | Static, after comment stripping. `export-filter.ts` exports `selectExportGraph`; holds no `console.`, no `process.`, and none of `INSERT`, `UPDATE`, `DELETE`, `DROP`, `CREATE`, `ALTER`; imports `./resolve`, `./paths`, and `./meta`. | fails | A printing or writing engine. |

Mutation receipts (Green runs each once, then reverts; `git diff` must be empty after each revert; the log records the failing IDs):
M1 find placeholders by `type === "unresolved"` (EF-1, EF-4, EF-13 fail). M2 apply node filters before the closure (EF-9a fails). M3 skip the triple dedupe (EF-9c, EF-9f and EF-12 fail). M4 let a NULL package match, or read one package only (EF-2 fails). M5 drop the root exception (EF-9b, c, e fail). M6 walk outgoing edges only (EF-8 fails). M7 clamp at 11 or warn twice (EF-10 fails). M8 query once for each node (EF-12 fails).

## 9. Phase 2 — Red: DOT export and CLI wiring

Risk: `medium` (a verb that writes user files, with the database-overwrite hazard; escaping of source text). Review applicability: security applies (write target, database refusal, DOT escaping); UX/API applies (flags, exit codes, messages); adversarial testing applies; browser does not apply.
`ED-*` use in-memory graphs and `selectExportGraph` output. `CC-*` run once for `export-dot` through `defineCommonCliTests`.

**DOT validator (in `export-dot.test.ts`).** An escape-aware tokenizer. It accepts the grammar of section 6.3 only: quoted strings with the escapes `\\`, `\"`, `\n` and no other backslash use; no raw line break or NUL inside a string; balanced braces; one statement per line. It returns clusters, nodes (id, label, shape, cluster), and edges, with strings unescaped.

| ID | Asserts | Red now | Falsified by |
|----|---------|---------|--------------|
| ED-0 | Validator controls. It accepts a hand-written valid document. It rejects five bad ones: an unterminated string, a raw quote inside a label, a brace imbalance, an unquoted id with a colon, a raw line break inside a string. | passes (control) | A validator that accepts everything (A4). |
| ED-1 | G1 default selection through `exportDot`: the validator accepts; the first line is `digraph repo_graph {`; the last is `}`; no trailing newline; node ids, labels, and shapes equal the selection (function `box`, class `ellipse`, interface `diamond`, type_alias `hexagon`; file and param have no `shape`); edge statements equal the selected edges in order with `label` equal to the type; each node appears once. | fails | `graph` and `--` instead of `digraph` and `->`; a shape on the wrong type. |
| ED-2 | Hostile graph (section 7.2): the validator accepts; each label equals the escape round trip of its name (NUL dropped; line breaks as one `\n`; capped by ED-3); `trail\` ends with `\\` before the closing quote; `\N` appears as `\\N`; ids round-trip exactly, also the 15 000-character one; no raw NUL; no raw line break inside a string; the edge type `ca"lls\` round-trips; the cluster label with a quote parses. | fails | An unescaped backslash or quote (M10); a kept NUL (M11). |
| ED-3 | `LABEL_CAP_CASES`: 199 and 200 characters stay whole; 201 and 5000 become 199 code points plus `…` (200 in all); the astral case leaves no lone surrogate (regex check); the NUL case does not truncate. | fails | A cut at 200 plus an ellipsis; a split pair (M12). |
| ED-4 | Clusters on the selection `["function","unresolved"]` of G1: one `subgraph cluster_<k>` for each non-empty path, `k` from `0` in byte order (`./misc.ts` is 0, `./src/a.ts` is 1, `./src/b.ts` is 2, `./src/d.ts` is 3, `./src/lone.ts` is 4, `./web/c.ts` is 5); labels are the relative paths; nodes inside a cluster are in id order; the three placeholders follow all clusters; no node repeats. | fails | A cluster id that holds path text; loose nodes inside a cluster. |
| ED-5 | Determinism. A reversed and rotated copy of nodes and edges gives bytes equal to the sorted input. A run with `Date.now` shifted by one day gives equal bytes (restored in `finally`). Two ids in one file, one that ends in U+FF5E and one that ends in U+1F600 (😀), sort in UTF-8 byte order (U+FF5E first; UTF-16 order puts U+1F600 first). | fails | A default string sort (M9); a timestamp (M17). |
| ED-6 | The empty graph gives exactly `digraph repo_graph {\n}` and the validator accepts it with zero statements. | fails | A crash or a different empty text. |
| ED-7 | The 10 000-node database through the engine and `exportDot`: the validator finds 10 000 node statements, each once, and an edge count of 10 000, equal to the selection. Limit 120 000 ms. No time assertion. | fails | A dropped node at scale. |
| CC-1 | Parser (section 6.5), no flag, all flags, `-o` equal to `--output`, repeats keep order, options before and after `<db>`, `depth` is a number and `11` is accepted. For `export-html` also `title`. | fails | A wrong shape; a clamp in the parser. |
| CC-2 | Usage table (below). Each row: `main` returns exactly `2`, stderr holds a line that starts with `Usage`, stdout is empty, no output file appears. | fails | An exit `3`, a throw, or a started run. |
| CC-3 | `help <verb>` and `<verb> --help` print the usage constant (`toBe` the literal of section 6.5) and every option; the `Commands:` block has the anchored row. | fails | A missing row or flag (A11). |
| CC-4 | G1 `packages: ["root"], edgeTypes: ["calls"]` through `main` (Criterion 1 for DOT): exit `0`; `stdout.join("\n")` equals `render(selection.graph)`; stderr lines equal `selection.notes`; stdout holds nothing else. | fails | A progress line on stdout; a changed note. |
| CC-5 | `-o <tmp>/a/b/out` with missing folders: exit `0`; stdout empty; the file equals the document exactly; the last stderr line is `Wrote <abs path>: <n> nodes, <m> edges` with `n` and `m` equal to `validate(document)` (labeled integers); a second run over an existing file replaces it and the output folder lists only the target (no temp file); two runs give equal bytes. | fails | An append; a leftover temp file; a wrong count. |
| CC-6 | Refusals, each with exit `2`, no stdout, the database SHA-256 and mtime unchanged, and the folder listing unchanged. Rows: `-o <db>`; `-o <dbdir>/./<dbname>`; `-o <dbdir>/../<dbdirname>/<dbname>`; a symlink to the database (stderr holds `Refused --output` and `database file`); an existing directory (stderr holds `Refused --output` and `directory`). A missing database (stderr `Database not found: <path>`) creates no output folder. | fails | A string-equal path check only (M14). |
| CC-7 | Real process (`Bun.spawn`, `cwd` set to a temp folder). (a) Run to stdout: exit `0`, stdout equals the document plus `\n`. (b) Relative `-o rel/out`: the file sits under the `cwd`; `Wrote` shows the absolute path. (c) Exit codes: no match `1`; ambiguous `2`; `--depth 2` without `--from` `2`; missing database `2`; `--bogus` `2`; `-o <db>` `2`. (d) Write failure `4`: parent is a regular file; and a read-only parent (precondition: a probe write throws; the test fails loudly if it does not); stderr is non-empty and does not start with `Usage`; no temp file stays. (e) Pipe: on the 3 000-node database with `nameLength` 200, the `-o` file is at least 1 048 576 bytes (precondition) and the piped stdout holds exactly `fileBytes + 1` bytes. | fails | A truncated pipe (M13); an exit `3` (M16); a stray temp file. |
| CC-8 | Read-only through each path (stdout, `-o`, no match, ambiguous, empty): the database SHA-256 and mtime stay equal; no `-wal`, `-shm`, or `-journal` file appears. | fails | A write path. |
| CC-9 | `--from` in process. No match: exit `1`, stdout empty, stderr holds `(no matches)` and the value. Ambiguous `dup`: exit `2`, stderr holds `Ambiguous name` and both candidates, stdout empty. Placeholder root `missing`: exit `1`. `--node-type widget`: exit `0`, a valid empty document, stderr holds `selection is empty`. `--depth 11`: exit `0`, one clamp line. | fails | A wrong exit code. |
| CD-1 | Criterion 1 on the real scan database: `export-dot <db> --package root --edge-type calls` exits `0`; the validator accepts; at least one edge (precondition from SQL); every edge label is `calls`. | fails | A fixture-only proof (A11). |
| CD-2 | `export-dot` rejects `--title x` as an unknown option (exit `2`). `--node-type function` through the CLI: every node statement has `shape=box` (Criterion 4). | fails | A shared parser that accepts `--title`. |
| CD-3 | Hostile database through the CLI: exit `0`; the validator accepts; each name round-trips by ED-2 rules; the long label has 200 code points. | fails | A path that skips escaping. |
| ARC-1 | Static. `export-dot.ts` exports `exportDot`; holds no `bun:sqlite`, `fs`, `child_process`, `console.`, `process.`, `Date`, or `Math.random`. `repo-graph.ts` holds no `process.stdout.write`; the body of `handleExportDot` holds no `process.exit(`. `commands.ts` exports `printDisambiguation`. No non-test file imports `export-fixtures` or `export-cli-common`. | fails | A write through `process.stdout` (RA-9). |
| ARC-2 | Static. The body of `handleExportDot` holds `readonly: true`. | fails | A read-write open (M15). |

Usage table (CC-2). Each row is a separate argument list after the verb:

| Class | Rows |
|-------|------|
| Missing `<db>` | none; only `--output x` |
| Extra positional | `<db> extra` |
| Unknown option | `--bogus`; `-x`; `--json`; for `export-dot` also `--title x` |
| Missing value | each value option as the last argument; `--output --package a`; `--from --depth 2` |
| Empty value | `--output ""`; `--package ""`; `--node-type ""`; `--edge-type ""`; `--from ""` |
| Bad depth | `--from a --depth abc`, `0`, `-1`, `2.5`, `1e1`, `""` |
| Depth without from | `--depth 2` |
| Repeated option | `--output a --output b`; `-o a --output b`; `--from a --from b`; `--depth 1 --depth 1` |
| Equals form | `--output=x`, `--from=a`, `--depth=2`, `--package=a` |
| `export-html` only | `--title` last; `--title ""`; `--title a --title b`; `--title=a` |

Mutation receipts: M9 sort ids with the default comparator (ED-5). M10 skip the backslash escape (ED-2). M11 keep NUL (ED-2). M12 cut at 200 plus an ellipsis, or split a pair (ED-3). M13 write stdout with `process.stdout.write` and `process.exit` (CC-7e, ARC-1). M14 compare the output and database paths as strings only (CC-6). M15 open the database without `{ readonly: true }` (ARC-2). M16 throw a Usage error from the handler for depth without from (CC-7c gives exit `3`). M17 add `Date.now()` text to the document (ED-5).

Receipts after Green: RC-2 `git diff -U0 <phase_base_sha>..HEAD -- graphing-tools/commands.ts | grep -E '^[-+][^-+]'` prints exactly the `function printDisambiguation(` line removed and the six JSDoc lines plus the `export function printDisambiguation(` line added. RC-3 `git diff <phase_base_sha>..HEAD -- graphing-tools/resolve.ts graphing-tools/paths.ts graphing-tools/meta.ts` prints nothing.

## 10. Phase 3 — Red: HTML export and CLI wiring

Risk: `high` (stored injection from scanned source into a file that users open and share; a CPU cost at scale; a size limit). Review applicability: security applies (script and title injection, no external URL); UX/API applies; adversarial testing applies; browser applies (receipt R2 and the manual check of Criterion 3).
`HC-*` and the `CC-*` suite run through `defineCommonCliTests("export-html", ...)` in the new file. `validate(document)` for HTML parses the data block and returns `{ nodes, edges }`.

| ID | Asserts | Red now | Falsified by |
|----|---------|---------|--------------|
| EH-1 | G1 default through `exportHtml`: one data block, one renderer script, one `<style>`; `<script` and `</script` appear twice each; no `<link`, `<img`, `<iframe`; outside the data block no `http://` or `https://`, no `src=` or `href=`, no `@import`, no `url(`. | fails | A CDN script or a linked sheet (M25). |
| EH-2 | Hostile graph: the raw text `</script><script>alert(1)</script>` is absent; the block holds `</script><script>alert(1)</script>`; `JSON.parse` returns the exact name; U+2028, U+2029, `&`, `>`, and `<!--` are escaped (no raw U+2028 or U+2029 in the file); the script count stays two. | fails | A missing escape (M18). |
| EH-3 | Title `<b>&"` gives `<title>&lt;b&gt;&amp;&quot;</title>` and the same text inside `<h1>`; `'` gives `&#39;`; `</title><script>x</script>` adds no script; no title gives `repo-graph Visualization`. | fails | An unescaped title in either place (M19). |
| EH-4 | Data block round trip. Keys are exactly `edgeTypes`, `edges`, `nodes`; node keys are exactly `file`, `id`, `label`, `package`, `type`, `x`, `y`; mapped back, the nodes and edges equal the selection; nodes are in byte order of `id`; edge entries are three integers in range; `edgeTypes` is sorted and distinct; `x` and `y` hold at most one decimal. | fails | A shape drift; an index off by one. |
| EH-5 | `LABEL_CAP_CASES` through the page: the same labels as ED-3. | fails | A cap that differs from DOT. |
| EH-6 | Determinism: equal bytes on two runs (also with `Date.now` shifted); equal bytes for a reversed and rotated input; the coordinates of a connected pair differ; no `NaN`. Static (after comment stripping): `export-layout.ts` holds no `Math.random(`, `Date.now(`, `new Date(`, `performance.now(`. | fails | Unseeded randomness (M26). |
| EH-7 | Layout cost: `computeLayout(10000, <13 000 pairs>)` returns `interactions` at most `50 000 000` and at least `10 000`; `x` and `y` have 10 000 entries; a second call gives equal arrays. Limit 120 000 ms. | fails | A pairwise loop over all nodes (M22). |
| EH-8 | Pure functions, evaluated from `CLIENT_LOGIC` with `new Function`. Each function gets boundary rows: empty and blank query, `a.b` that does not match `axb`; a hit at exactly `radius` and a miss just outside; a tie; a zero-length segment; `zoomAt` keeps the point under the cursor within `1e-9`, clamps `k`, and leaves the view alone when the clamp changes nothing; `fitView` for 0, 1, and many points; `nodeDetails` of N2 in the G1 default selection (`outgoing` is `2` from e1 and e2; `incoming` is `1` from e5; read by field name); `legendTypes` counts. The page text holds `CLIENT_LOGIC` verbatim. `CLIENT_LOGIC` holds no `document`, `window`, `innerHTML`, `eval`, or `fetch`. | fails | A private copy of the logic in the page (M21); a cursor-blind zoom (M23). |
| EH-9 | Fake DOM harness (stubs: `document.getElementById` for the five ids, `document.body.dataset`, a recording 2D context, `requestAnimationFrame` that runs the callback at most three times). Running `CLIENT_LOGIC + CLIENT_BOOT` with the G1 data does not throw, draws at least once, and gives `dataset.rendered` equal to `"12"`. An empty graph gives `"0"`. No stub records an `innerHTML` assignment. Static: `CLIENT_BOOT` holds `textContent` and none of `.innerHTML`, `insertAdjacentHTML`, `outerHTML`, `document.write`, `eval(`, `new Function`, `fetch(`, `XMLHttpRequest`, `WebSocket`, `import(`, `http://`, `https://`. | fails | A missing hook (M24); an `innerHTML` use (M20). |
| EH-10 | Sizes. `CLIENT_LOGIC` plus `CLIENT_BOOT` is under 102 400 bytes (UTF-8). The 10 000-node database through the engine and `exportHtml` gives a file under 20 971 520 bytes. Preconditions: the data block holds 10 000 nodes and 10 000 edges, and the file is above 100 000 bytes. Limit 120 000 ms. | fails | A file that is small because it is empty (A4). |
| HC-1 | Criterion 2 on G1: `export-html <db> --from alpha --depth 2 -o <tmp>/graph.html`: exit `0`; the data block holds exactly N1 to N6 and e1, e2, e3, e5, e6, e7 (mapped); the page holds `rg-canvas`. | fails | A closure of the wrong depth. |
| HC-2 | `--title '<b>&"'` through the CLI: the heading and `<title>` hold the escaped text. | fails | A title that skips the escape. |
| HC-3 | `--node-type function` through the CLI (Criterion 4 for HTML): every data node has `type` `function`. | fails | A non-function node. |
| HC-4 | Hostile database through the CLI (database, engine, exporter, file): the script count is two; the raw `</script><script>alert(1)</script>` is absent; the parsed block holds the exact name; each long name label has 200 code points. | fails | A stored injection (A-2). |
| ARC-3 | Static. `export-html.ts` exports `exportHtml`; imports the client and layout modules; holds no `bun:sqlite`, `fs`, `console.`, `process.`, `Date.now`, `Math.random`. `export-html-client.ts` exports `CLIENT_LOGIC` and `CLIENT_BOOT` as strings. The body of `handleExportHtml` holds `readonly: true` and no `process.exit(`. | fails | An I/O call in a pure module; a read-write open. |

Mutation receipts: M18 skip the `<` escape in the data block (EH-2). M19 skip the title escape (EH-3). M20 use `.innerHTML` in the page (EH-9). M21 inline a changed copy of `CLIENT_LOGIC` (EH-8). M22 repel every pair of nodes (EH-7). M23 zoom about the origin (EH-8). M24 omit `dataset.rendered` (EH-9). M25 add `<link href="https://cdn.example/x.css">` (EH-1). M26 use `Math.random` or skip the rounding (EH-6).

## 11. Phase 4 — acceptance and hardening

Risk: `low` (docs and receipts). Review applicability: UX/API applies to the docs; security, adversarial testing, and browser do not apply (R2 belongs to Phase 3 proof and runs here).
Phase 4 starts with one artifact test, then the doc edits (the only Red/Green inside Phase 4).

| ID | Asserts | Falsified by |
|----|---------|--------------|
| DOC-1 | `README.md`, `graphing-tools/README.md`, and the `## Commands` section of `.agents/skills/build-graph/SKILL.md` each hold a line that matches `^repo-graph export-dot\b` and a line that matches `^repo-graph export-html\b`. Each line names exactly the `--flag` set of its usage constant (imported from `cli.ts`). `README.md` holds the `--output` rules: stdout only without `-o`, the `Wrote` line on stderr, the refusal of the database path with exit `2`. `graphing-tools/README.md` holds a verb section for each verb, an Exit Codes section that mentions both verbs with the codes `0`, `1`, `2`, `4`, and the word `basename` for `--from`. The skill holds both verbs. | A doc that lists fewer flags than the constant (A11); the bare word "export" (A7). |

Mutation receipt M27: remove `--depth` from one doc line (DOC-1 fails).

Receipts (commands, not tests). Run from the repo root through `H`. Record the exit code and the output in the role log. Set `S` and build the databases with the test helpers (an exports-only test file imports cleanly):

```bash
export S=/home/daniebo/.cache/repo-graph-scratch/export-accept; mkdir -p $S
bun -e 'import { makeSyntheticDb } from "./graphing-tools/export-fixtures.test.ts"; import { makeHostileDb } from "./graphing-tools/export-cli-common.test.ts"; makeSyntheticDb(process.env.S!, { nodes: 10000, edges: 13000 }); makeSyntheticDb(process.env.S!, { nodes: 5000, edges: 6500 }); makeHostileDb(process.env.S!);'
```

The files are `$S/synthetic-10000.db`, `$S/synthetic-5000.db`, and `$S/hostile.db`.

| ID | Pass condition |
|----|----------------|
| R1 | DOT time. 10 000 nodes, 13 000 edges. `bash -c "time bun graphing-tools/repo-graph.ts export-dot $S/synthetic-10000.db -o $S/g.dot"`. Exit `0`. Record the time (target 5 s, advisory; no bound applies). |
| R2 | Browser. 5 000 nodes, 6 500 edges: `bun graphing-tools/repo-graph.ts export-html $S/synthetic-5000.db -o $S/g5k.html`. Then `google-chrome --headless=new --no-sandbox --disable-gpu --host-resolver-rules='MAP * ~NOTFOUND , EXCLUDE localhost' --virtual-time-budget=15000 --dump-dom file://$S/g5k.html`. The DOM dump holds `data-rendered="5000"` on `<body>`. Repeat for `$S/hostile.db` (it holds the payload `<img src=x onerror="document.body.dataset.pwned=1">`): the dump holds `data-rendered` equal to the node count, no `data-pwned`, and no `<img`. The host rule makes any network fetch fail. |
| R3 | Coverage. `bun test --coverage graphing-tools/export-*.test.ts`. Record the line percent of `export-filter.ts`, `export-dot.ts`, `export-html.ts`, `export-html-client.ts`, `export-layout.ts` (target 80 percent, advisory). |
| R4 | Pipe smoke. `bun graphing-tools/repo-graph.ts export-html $S/synthetic-10000.db \| wc -c` equals the size of `-o` output plus `1`. Record both numbers and the HTML time. |
| R5 | Compiled binary. `bun run build`; then `./bin/repo-graph export-dot $S/synthetic-10000.db -o $S/b.dot` and `export-html` exit `0`; `export-dot <db> --depth 2` exits `2`; `--bogus` exits `2`; `export-html <db> -o <db copy>` exits `2` with the SHA-256 of the copy unchanged. The plan install step (`cp ./bin/repo-graph ~/.local/bin/`) writes outside the repository, so it is a receipt and never a test. |
| R6 | Optional `dot -Tsvg` on `$S/g.dot`. `dot` is absent at `db149fc`: record `absent, skipped`. |
| R7 | `bun run generate`; commit `measure/generated/architecture.json`; then `bun run check` exits `0`; then `git diff --exit-code measure/generated/` is empty. `generated_at` changes on each run, so judge by moved paths (lesson 2026-12-03). |

Receipt RC-1 at every closeout: `git diff --name-status --diff-filter=MD <phase_base_sha>..HEAD -- '*.test.ts'` prints nothing (no existing test file changed or deleted). Amendment (Phase 3 acceptance F1): the three Phase 3 rows in `export-cli.test.ts` and `export-cli-common.test.ts` are additive rows; no earlier assertion weakens.

## 12. Acceptance-criteria matrix

| # | Criterion (`spec.md:165-170`) | Proof |
|---|-------------------------------|-------|
| 1 | `export-dot graph.db --package root --edge-type calls` gives valid DOT. | CD-1, CC-4, ED-1 |
| 2 | `export-html --from <fixture node> --depth 2 -o graph.html` gives a working page. | HC-1, EH-1, EH-4, CC-5 |
| 3 | A browser shows an interactive graph with search, zoom, clickable nodes. | EH-8 (pure logic), EH-9 (render hook), R2 (Chrome dump), Phase 3 manual check. No test clicks (section 1). |
| 4 | `--node-type function` excludes non-function nodes from both exports. | EF-3, CD-2, HC-3 |
| 5 | No http or https URL in `src`, `href`, `@import`, `url()`; headless Chrome renders it with the network off. | EH-1, EH-9 (static), R2 |
| 6 | All existing tests pass. | `FULL`, `EXISTING_SET`, RC-1 |

Non-functional rules: the 10k DOT time is R1 and ED-7. The 20 MB bound is EH-10. The 5k render is R2. Coverage is R3. "Renderer stays small" is EH-10. "No external URL" is EH-1 and EH-9.
Behavior rules: V1 is ED-1 to ED-6, CC-1 to CC-9. V2 is EH-1 to EH-10, HC-1 to HC-4. V3 is EF-1 to EF-14. `--output` is CC-5 to CC-7. Read-only is CC-8 and ARC-2.

## 13. Green rules

- Green does not edit an assertion of a Red test. A needed change goes back to the orchestrator.
- Green writes JSDoc for each exported function (`AGENTS.md`).
- Green keeps the engine, both exporters, the client constants, and the layout free of I/O and of `console`. Only the handlers write.
- Green opens the database with `{ readonly: true }` and never persists.
- Green writes stdout with `console.log` (RA-9).
- Green removes the temp file in a `finally` block when a write fails.
- Green uses no clock and no `Math.random` in any module that shapes output.

## 14. Architecture guardrails and changed-contract risks

- Additive contract only: `Subcommand` gains two verbs; `ExitCode` stays `{ Success: 0, NotFound: 1, Ambiguous: 2, Misuse: 3, RuntimeError: 4 }` (guarded by `benchmark-cli.test.ts`).
- The `ParsedArgsHints` intersection gains `packages`, `nodeTypes`, `edgeTypes`, and `title`. `output`, `from`, and `depth` already exist with the same types. `bun run typecheck` and `bun run typecheck:compat` catch a clash.
- `printDisambiguation` gains `export` and nothing else (RC-2). `resolveNode`, `toRelativePath`, and `getProjectRoot` stay unchanged (RC-3).
- The usage-error catch is the only way to exit `2` for a parser error. A Usage error thrown anywhere else exits `3` (`repo-graph.ts:879`).
- A large `process.stdout.write` followed by `process.exit` truncates at 64 KiB (review F16 probe). CC-7e and ARC-1 guard this.
- `tsc` includes `graphing-tools/**/*.ts`, so test type errors fail `bun run typecheck`. Red avoids literal imports of missing modules.
- `eslint.config.js` element `tools` is `graphing-tools/*`, so the new files pass. ESLint selects no `.ts` file today, so the ARC tests are the boundary guard.
- Compiled binary: `bun build --compile` follows `repo-graph.ts` into the new modules. The renderer is a string constant, so no asset path exists. R5 proves this.
- Generated facts: `architecture.json` lists the `graphing-tools` and `measure` trees, so each new file moves paths. Run `bun run generate` before each commit under `measure/` and each phase commit (A10).
- Pan is glue code. No test covers it. The manual check covers it.

## 15. Adversarial and boundary cases (input for the adversarial role)

| ID | Case | Expected result | Covered by |
|----|------|-----------------|------------|
| A-1 | Quote, backslash, `\N`, newline, NUL, or a 15 000-character name in DOT | Valid DOT; names round-trip | ED-2, CD-3 |
| A-2 | A node named `</script><script>alert(1)</script>` | Inert page | EH-2, HC-4, R2 |
| A-3 | A title with markup | Escaped in `<title>` and `<h1>` | EH-3, HC-2 |
| A-4 | `--output` equal to the database, an alias of it, or a symlink to it | Exit `2`; database unchanged | CC-6 |
| A-5 | `--output` as a hard link to the database | Not specified. A `realpath` check does not see it. | none |
| A-6 | `--from` with `%`, `_`, or SQL text | No match, no error | EF-7 |
| A-7 | A name shared with a placeholder | Ambiguous, exit `2` | EF-7, CC-9 |
| A-8 | A very large graph (above 10 000 nodes) | Not specified. EH-7 bounds 10 000 only. | EH-7 |
| A-9 | Stdout closed early (`\| head -c 100`) | Not specified | none |
| A-10 | A name with a lone surrogate | Not specified. JSON escapes it; DOT may write an invalid byte. | none |
| A-11 | A custom edge type with a quote | Escaped | ED-2 |
| A-12 | An export while `update` writes the database | Not specified. The handle is read-only. | none |

Each row that says "Not specified" is a spec gap. Green chooses a behavior and records the choice in the Green log. No test pins those rows.

## 16. Risk and review summary

| Phase | Risk | Security | UX/API | Adversarial | Browser |
|-------|------|----------|--------|-------------|---------|
| 1 | medium | applies in part | applies | applies | n/a |
| 2 | medium | applies | applies | applies | n/a |
| 3 | high | applies | applies | applies | applies (R2, manual check) |
| 4 | low | n/a | applies (docs) | n/a | n/a (R2 recorded) |

Under the light lane the PM may skip adversarial rounds. This table states where they would apply.

## 17. Anti-pattern coverage per phase

| Anti-pattern | Phase 1 | Phase 2 | Phase 3 | Phase 4 |
|--------------|---------|---------|---------|---------|
| A3 labeled integers | Counts read from `dangling=<n>, filtered=<m>` by label; node and edge counts from arrays. No `\d+` search. | `Wrote ... <n> nodes, <m> edges` parsed by label and compared with the validator. | `outgoing` and `incoming` from `nodeDetails` fields; `data-rendered` compared as text. | R1 and R3 record named figures. |
| A4 vacuous pass | EF-0 control; EF-12 and EF-13 preconditions; empty-result tests also assert the note. | ED-0 rejects bad documents; CC-7d precondition; byte-count precondition in CC-7e; CD-1 edge count above `0`. | EH-10 asserts 10 000 nodes and a size floor; EH-9 asserts a draw happened; EH-7 asserts a work floor. | R2 records the node count from the dump. |
| A5 false claim | Red log lists failing and passing IDs from a real run. | Same. | Same. | A task is `[x]` only after `FULL` exits `0` with `skip` `7`. |
| A6 registry overstatement | No claim. | No claim of a speed gain. | No text may say a test clicked a node or measured browser speed. | The registry note names what ran: tests, the Chrome dump, no real click automation. |
| A7 over-broad filter | `from` rows use exact ids and anchored names. | Anchored `Commands:` rows; comment stripping before static scans. | EH-1 scans outside the data block only (hostile text lives inside it); EH-9 strips comments. | DOC-1 uses anchored lines. |
| A9 archived-path reference | No test reads `measure/tracks/graph_visualization_export_20260528/`. Fixtures live in `tmpdir()`. | Same. | Same. | The closeout moves the track to `measure/archive/`. |
| A10 generated drift | `bun run generate` before the strategy and phase commits. | Same. | Same. | R7. |
| A11 doc drift | EF-7 pins the no-path rule that the docs must state. | CC-3 checks help against the constants. | CC-3 for `export-html`. | DOC-1 checks each doc line against its constant. |

## 18. Plan amendments (spec and plan edits owed)

The strategy role does not edit `spec.md` or `plan.md`. The orchestrator or a build session applies these edits. If an edit stays undone, this file records the decision.

| ID | Edit | Due before |
|----|------|------------|
| P1 | `spec.md` V1 `--from`: write "node id, exact name (case-insensitive), or unique partial name, as `resolveNode` does; a file node is addressed by its `file:<abs path>` id or its basename; a placeholder root is no match" (RA-1, RA-4). Criterion 2 keeps a fixture id or name. | Phase 1 Red |
| P2 | `spec.md` V3: define a placeholder as a node with the tag `unresolved`; define `unresolved` as a pseudo-type of `--node-type`; state that an unknown type gives an empty result; state the closure-first order and the kept root; replace the dropped-edge sentence with the `Dropped edges: dangling=<n>, filtered=<m>` line; reword step 8 ("only with `--edge-type`"); state the shape default (RA-3 to RA-7, RA-12). | Phase 1 Red |
| P3 | `spec.md` V3 and `plan.md` contract task: add `ExportGraph`, `ExportSelectOptions`, `ExportSelection` to the type list with the fields of section 6.1 and 6.2; `file_path` is project-relative (RA-17). Add a commit step to the contract task. | Phase 1 Red |
| P4 | `spec.md` V1 and Parser rules: DOT header and statement shapes, no trailing newline, cluster order, ellipsis inside the 200 code points, line-break rule, `--depth` rule of `parseDiffArgs`, missing `<db>`, empty value, and leading-dash value are usage errors (RA-12, RA-13). | Phase 2 Red |
| P5 | `spec.md` V2: name `export-html-client.ts` (`CLIENT_LOGIC`, `CLIENT_BOOT`), the DOM ids, the data block shape, the `rendered` line, the 100 KB bound, `export-layout.ts` (`computeLayout`, `interactions` bound, one-decimal coordinates), and the 10k test timeout (RA-10, RA-11). | Phase 3 Red |
| P6 | `spec.md` CLI Contract: write the `export-html` usage line in full (section 6.5); state `console.log` stdout, the no-trailing-newline rule, the absolute `Wrote` path, the `realpath` check, the temp-file cleanup, and the refusal texts; add `export-docs.test.ts` and `export-html-cli.test.ts` to the test list (RA-9, RA-14, RA-15, RA-16). | Phase 2 Red |
| P7 | `plan.md` Phase 1 Red: engine only. Move the CLI parts ("usage error", "exit 0 and a stderr note") to Phases 2 and 3. Name `export-fixtures.test.ts`. Add EF-0 to EF-14 (RA-8). | Phase 1 Red |
| P8 | `plan.md` Phase 2 Red: name `export-cli-common.test.ts`; add ED-0 to ED-7, CC-1 to CC-9, CD-1 to CD-3, ARC-1, ARC-2. Phase 2 Green: export `printDisambiguation`; name `handleExportDot`; write stdout with `console.log`. | Phase 2 Red |
| P9 | `plan.md` Phase 3 Red: new file `export-html-cli.test.ts`; add EH-1 to EH-10, HC-1 to HC-4, ARC-3, and the CC suite for `export-html`. Phase 3 Green adds `export-html-client.ts` and `export-layout.ts`. Move the 10k size test and the render-hook test from Phase 4 Green into Phase 3 Red (EH-10, EH-9). | Phase 3 Red |
| P10 | `plan.md` Phase 4: add receipts R1 to R7 with the recipes of section 11; the order "generate, commit `architecture.json`, then check" replaces "judge by moved paths"; add the pipe smoke (R4). | Phase 4 |

## 19. Artifact tests, live-behavior tests, and receipts

| Kind | Tests | What a pass proves |
|------|-------|--------------------|
| Live behavior | EF-1 to EF-13, ED-1 to ED-7, CC-1 to CC-9, CD-1 to CD-3, EH-1 to EH-7, EH-10, HC-1 to HC-4 | The code does what the spec says, against a real database, a real scan, and a real process. |
| Pure-function and harness | EH-8, EH-9 | The page logic works and the page sets the render hook. EH-9 runs against stubs. It does not prove a real browser draw. |
| Static or artifact | EF-14, ARC-1 to ARC-3, DOC-1, the static parts of EH-6, EH-8, EH-9 | A file holds a line, an export, or an absence. A pass does not prove behavior. Mutations and anchored lines give the proof. |
| Fixture control | EF-0, ED-0 | The fixture or the validator holds its preconditions. |
| Receipt | RC-1 to RC-3, R1 to R7, M1 to M27 | A recorded command result. A receipt does not run in `bun test`. |

## 20. Falsification summary

Every test in sections 8 to 11 names its falsifying condition. The tests that pass at Red (EF-0 and ED-0) get their proof from their controls: EF-0 pins the fixture counts, and ED-0 rejects five bad documents. The static tests read modules that do not exist at Red, so they fail first. A test without a falsifying condition is a defect of this strategy and goes back to the Strategy role.
