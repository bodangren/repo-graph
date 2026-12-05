# Spec: Graph Visualization Export (DOT & HTML)

## Overview

The knowledge graph in `graph.db` is powerful for programmatic queries but opaque to human exploration. This track adds export commands that render the graph into two formats:

1. **Graphviz DOT** — a plain-text format suitable for `dot` rendering to PNG/SVG/PDF.
2. **Interactive HTML** — one self-contained page with search, zoom, click details, edge hover, and a legend.

Both exports support filtering by package, node type, and edge type so users can produce focused diagrams of subsystems.

## Design Decisions

- **No layer concept exists.** The schema holds `layer_id`, but no scanner sets it and it is NULL on every node. The track therefore filters by `--package <id>` (`nodes.package_id`, the grouping key that `deps`, `callers`, and `impact` already use). DOT clusters by source file instead of layer.
- **The HTML page uses no external library.** The page is one self-contained file with a hand-written Canvas 2D renderer inlined as a TypeScript string. It needs no external library, no CDN, and no new dependency, and it works offline. This choice keeps the compiled binary self-contained and avoids a vendored bundle.
- **The layout is computed at export time.** A deterministic force-directed simulation with a fixed seed and an iteration cap produces coordinates that the export embeds. The page only draws. This choice makes the output deterministic and testable.

---

## Functional Requirements

### V1 — DOT Export Command

Add `repo-graph export-dot <db> [options]` that writes a `.dot` document to stdout or a file.

**Options:**
- `--output <file>` (`-o <file>`) — write to a file instead of stdout.
- `--package <id>` — include only nodes with the given `package_id` (repeatable).
- `--node-type <type>` — include only nodes of the given type (repeatable).
- `--edge-type <type>` — include only edges of the given type (repeatable).
- `--from <node>` — start from one node and include its closure up to `--depth`.
- `--depth <n>` — max traversal hops from `--from` (default: 1).

**`--from` resolution:**
- `--from` takes a node id, an exact name (case-insensitive), or a unique partial name, as `resolveNode` does.
- A file node is addressed by its `file:<abs path>` id or its basename.
- An absolute path is no match.
- Green adds no path lookup.
- No match exits 1 and reports no matches.
- An ambiguous match exits 2 and lists the candidates.
- A placeholder root is no match, unless `--node-type unresolved` is given.
- The root stays selected whatever the filters say.
- The closure runs first, walks all edge types in both directions, then filters apply.
- The closure walks node rows only and walks through nodes that a later filter drops.
- `--depth` accepts whole numbers from 1 to 10 with default 1.
- `--depth` follows `parseDiffArgs`: 0, negative, decimal, and `1e1` are usage errors.
- A `--depth` above 10 clamps to 10 with one stderr warning, like `diff`.
- A `--depth` without `--from` is a usage error (exit 2).

**DOT formatting:**
- The document is a directed graph (`digraph`).
- The first line is `digraph repo_graph {` and the last line is `}`.
- The document has no trailing newline.
- An empty graph gives exactly `digraph repo_graph {\n}`.
- Nodes group by source file: one `subgraph cluster_<k>` per non-empty `file_path`.
- The cluster id uses a generated index `k` (0-based, byte-sorted path order).
- Clusters come first in `k` order, each with its nodes sorted by id.
- Nodes with an empty `file_path` follow all clusters.
- The cluster label holds the project-relative file path.
- Every node id and every label is a double-quoted string.
- Escape rules: `\` becomes `\\`, `"` becomes `\"`, and each of `\n`, `\r\n`, and `\r` becomes one `\n` escape.
- Drop NUL characters before any other step.
- Truncate a node label above 200 code points to its first 199 code points plus `…` (U+2026). The cap covers node labels only: cluster labels (file paths) and edge labels (types) are escaped but never truncated.
- The 200-code-point cap counts the ellipsis inside the limit and never splits a surrogate pair.
- Ids are never truncated.
- Node `label` holds the node display name.
- Node `shape` varies by type: `box` (function), `ellipse` (class), `diamond` (interface), `hexagon` (type alias).
- Other types carry no `shape` attribute.
- Edge `label` shows the edge type.
- Write each edge as stored `source -> target`.
- Emit each statement as one line ending with `;`.
- Emit no timestamp, no date, and no random value.
- Sort nodes by id in UTF-8 byte order.
- Sort edges by source, then target, then type in UTF-8 byte order.
- Two runs over the same selection produce identical bytes.
- Validity has a test oracle that needs no `dot` binary (a small DOT syntax validator in the test or a round-trip parser).

### V2 — HTML Export Command

Add `repo-graph export-html <db> [options]` that writes one self-contained `.html` file.

**Options:** Same filter and output options as DOT export, plus:
- `--title <title>` — page title (default: "repo-graph Visualization").

**Page contents:**
- The file holds all JS and CSS inline and references no external URL.
- The page structure is `<!DOCTYPE html>`, `<html lang="en">`, `<head>` with `<meta charset="utf-8">`, `<title>`, one `<style>`, then `<body>` with `<h1>`, `<canvas id="rg-canvas">`, `<input id="rg-search">`, `<div id="rg-details">`, `<div id="rg-legend">`, then exactly two `<script>` elements.
- The graph data is one `<script type="application/json" id="rg-data">` block.
- The renderer is one `<script>` with inlined client code.
- JSON-encode the block and escape `<`, `>`, `&`, U+2028, and U+2029 as `\u003c`, `\u003e`, `\u0026`, `\u2028`, and `\u2029`.
- HTML-escape the `--title` text in `<title>` and `<h1>`: `&` to `&amp;`, `<` to `&lt;`, `>` to `&gt;`, `"` to `&quot;`, `'` to `&#39;`.
- The client script sets text with `textContent` and never uses `innerHTML`.
- Cap each embedded node label at 200 code points with the V1 truncation rule (cluster and edge labels are escaped but never truncated).
- Write edges as index triples `[sourceIndex, targetIndex, edgeTypeIndex]` to bound size.
- The data block holds `{ nodes, edges, edgeTypes }` with node keys `id`, `label`, `type`, `file`, `package`, `x`, `y`.
- Node order follows byte order of id; `edgeTypes` is sorted and distinct; `x` and `y` are finite with at most one decimal.
- The layout coordinates come from `graphing-tools/export-layout.ts` (`computeLayout(nodeCount, edges)` returns `{ x, y, interactions }`).
- The layout uses a uniform cell grid, a falling iteration count, a fixed seed, and rounded coordinates.
- At 10 000 nodes and 13 000 edges, `interactions` stays at or below 50 000 000.
- The hand-written Canvas 2D renderer lives in `graphing-tools/export-html-client.ts` as `CLIENT_LOGIC` (pure functions, no DOM) plus `CLIENT_BOOT` (DOM glue).
- The renderer text stays under 100 KB.
- `CLIENT_BOOT` reads the data block with `textContent`, draws, and sets `document.body.dataset.rendered` to the node count after the first draw.
- The page supports pan, zoom, search by label, click for node details, edge hover, and a legend.
- The node panel shows type, file path, `package_id`, and incoming and outgoing edge counts.
- The legend shows node types.
- A test uses a node named `'</script><script>alert(1)</script>'`.
- Scale tests use a 120 000 ms limit.

### V3 — Filter Engine

Both exporters share one typed filter engine (a typed function, no SQL string template in this spec).

**Selection pipeline:**
1. Without `from`, the pool is every node row; with `from`, the pool is the closure.
2. A placeholder is a node whose `tags` JSON array holds `unresolved`.
3. Invalid or NULL `tags` is not a placeholder.
4. `unresolved` is a pseudo-type of `--node-type`.
5. Without node types, the pool keeps every non-placeholder.
6. With real types only, the pool keeps non-placeholders of those types.
7. With `unresolved` only, the pool keeps exactly the placeholders.
8. With real types plus `unresolved`, the pool keeps resolved nodes of those types plus all placeholders.
9. A placeholder of a listed real type stays excluded without `unresolved`.
10. An unknown type gives an empty result with exit 0, not a usage error.
11. `--package` filters next with AND; a NULL `package_id` never matches.
12. The `--from` closure runs first over all edge types in both directions, and later filters restrict it.
13. The root stays selected whatever the filters say.
14. `--edge-type` then selects edges among the selected nodes.
15. An edge is kept only when both endpoints are selected and its type passes `--edge-type`.
16. No `--edge-type` filter means all edge types among selected nodes.
17. An edge is dropped when an endpoint has no node row or is not selected.
18. Dropped edges produce one line: `Dropped edges: dangling=<n>, filtered=<m>`.
19. The line appears only when `n + m` is above 0.
20. `dangling` counts edges whose other endpoint has no node row.
21. `filtered` counts edges whose other endpoint has a row and is not selected.
22. With `--edge-type`, drop selected nodes left without a kept edge, except the `--from` root.
23. Without `--edge-type`, keep all selected nodes.
24. Emit each (source, target, type) triple once.
25. Sort nodes by id and edges by source, target, type in UTF-8 byte order.
26. `selectExportGraph` converts each `file_path` with `toRelativePath` when the database holds a project root inside the path; an empty path stays empty and ids keep the stored absolute path.
27. An empty result is a valid empty document with exit 0 and a stderr note.

This wording resolves the filter conflict: `--node-type` selects nodes, `--edge-type` selects edges among those nodes, and unconnected nodes drop out only with `--edge-type`.

**Types and symbols:**
- Add `ExportGraphNode` (`id`, `type`, `name`, `file_path`, `package_id: string | null`) to `contract.ts` (`GraphNode` and `GraphEdge` are taken).
- Add `ExportGraphEdge` (`source`, `target`, `type`) to `contract.ts`.
- Add `ExportGraph` (`nodes`, `edges`) to `contract.ts`.
- Add `ExportSelectOptions` (`packages?`, `nodeTypes?`, `edgeTypes?`, `from?`, `depth?`) to `contract.ts`.
- Add `ExportSelection` (`ok` with graph and notes, `none` with query, `ambiguous` with query and candidates) to `contract.ts`.
- Create `graphing-tools/export-filter.ts` with `selectExportGraph(db, options)`.
- Create `graphing-tools/export-dot.ts` with `exportDot(graph)`.
- Create `graphing-tools/export-html.ts` with `exportHtml(graph, options)`.
- Create `graphing-tools/export-html-client.ts` with `CLIENT_LOGIC` and `CLIENT_BOOT`.
- Create `graphing-tools/export-layout.ts` with `computeLayout(nodeCount, edges)`.
- Tests are `export-filter.test.ts`, `export-dot.test.ts`, `export-html.test.ts`, `export-cli.test.ts`, `export-html-cli.test.ts`, `export-fixtures.test.ts` (helper), `export-cli-common.test.ts` (helper), and `export-docs.test.ts`.

---

## CLI Contract

**Usage lines:**
- `Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]`
- `Usage: repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]`

**Parser rules:**
- Add the usage constants and strict parsers for both verbs.
- A missing `<db>` is a usage error.
- An unknown option, an extra positional, a missing value, and the `--flag=value` form are usage errors.
- An empty string as the value of any value option is a usage error.
- A value that starts with `-` counts as a missing value, so `--title "-x"` cannot pass.
- A repeat of any option except `--package`, `--node-type`, and `--edge-type` is a usage error.
- The three repeatable options are an allowed exception to the repeated-flag rule.
- `-o` is an alias of `--output`.
- There is no `--json` because the output is the artifact.

**Exit codes:**
- 0 means success, an empty result, or a depth clamp.
- 1 means `--from` has no match, including a placeholder root.
- 2 means usage error, missing database (`Database not found: <dbPath>`), ambiguous `--from` (stderr holds `Ambiguous name` plus the candidate table), or `--output` refusal.
- 4 means runtime error, such as a failed write.

**Stdout and stderr:**
- Both handlers use `console.log` and never use `process.stdout.write` nor `process.exit` inside a handler.
- The document has no trailing newline.
- Stdout holds the document plus the one newline of `console.log`.
- A `-o` file holds the document exactly.
- Stderr holds the selection notes in order, then with `-o` the last line is the absolute `Wrote` path.
- Stdout stays empty on every non-zero exit.

**Wiring:**
- Add a usage-error catch for `argv[2]` `export-dot` and `export-html` in `repo-graph.ts`.
- Open the database read-only.
- Add help text for both verbs.
- Document both verbs in `README.md`, `graphing-tools/README.md`, and the build-graph skill.

**`--output` behavior:**
- Without `--output`, the document goes to stdout and nothing else goes there.
- This rule covers DOT and HTML alike.
- With `--output`, resolve a relative path against the working directory.
- `Wrote <path>` shows the resolved absolute path.
- Create parent folders and overwrite an existing file.
- Write a temp file in the same directory and rename it over the target.
- Remove the temp file when a write fails.
- The database check uses `realpathSync` when both paths exist, else `path.resolve`, so a symlink to the database is refused.
- Refusal text for the database path is `Refused --output <path>: it is the database file.`
- Refusal text for a directory is `Refused --output <path>: it is a directory.`
- Print nothing to stdout and print `Wrote <path>: <n> nodes, <m> edges` to stderr.
- An `--output` path that equals the database path is refused with exit 2 before any write.
- An `--output` path that is an existing directory is refused with exit 2.
- A write failure exits 4.

---

## Non-Functional Requirements

- DOT export of a 10k-node synthetic graph has a recorded time receipt (target 5 s, advisory).
- HTML export of a 10k-node synthetic graph produces a file below 20 MB (test under 20 971 520 bytes).
- The HTML page renders a 5k-node graph with the network off (receipt in headless Chrome).
- All existing tests continue to pass.
- New tests cover the filter engine, DOT output, HTML output, and CLI wiring.
- Coverage of the new modules is a receipt (`bun test --coverage`, 80 percent lines, advisory).
- The renderer script stays under 100 KB and the HTML holds no external URL (tests).

---

## Acceptance Criteria

- [ ] `repo-graph export-dot graph.db --package root --edge-type calls` produces valid DOT syntax.
- [ ] `repo-graph export-html graph.db --from <id-or-name from a test fixture> --depth 2 -o graph.html` produces a working HTML file.
- [ ] Opening the HTML file in a browser shows an interactive graph with search, zoom, and clickable nodes.
- [ ] Filtering by `--node-type function` excludes all non-function nodes from both exports.
- [ ] The output holds no http or https URL in `src`, `href`, `@import`, or `url()`, and headless Chrome renders it with the network off.
- [ ] All existing tests continue to pass.

---

## Out of Scope

- Real-time graph updates in the HTML page (static export only).
- Server-mode web application (use `export-html` and open the file).
- Custom color themes or CSS overrides (default palette only).
- 3D graph rendering (deferred to a follow-up track).
- PDF/PNG rasterization (use `dot` CLI on the DOT output).
- `--layout` algorithm choice (one deterministic force-directed layout; additional layouts need a stated need).
