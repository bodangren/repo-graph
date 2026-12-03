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
- `--from <id-or-name>` resolves with the existing `resolveNode` helper (node id, exact name, or file path).
- No match exits 1 and reports no matches.
- An ambiguous match exits 2 and lists the candidates.
- The closure follows edges in both directions.
- `--depth` accepts whole numbers from 1 to 10 with default 1.
- A `--depth` above 10 clamps to 10 with one stderr warning, like `diff`.
- A `--depth` without `--from` is a usage error (exit 2).

**DOT formatting:**
- The document is a directed graph (`digraph`).
- Nodes group by source file: one `subgraph cluster_<k>` per non-empty `file_path`.
- The cluster id uses a generated index `k` (0-based, byte-sorted path order).
- The cluster label holds the project-relative file path.
- Nodes with an empty `file_path` stay outside any cluster.
- Every node id and every label is a double-quoted string.
- Escape the backslash, the double quote, and newlines in quoted strings.
- Drop NUL characters.
- Truncate a label above 200 characters and end it with an ellipsis.
- Node `label` holds the node display name.
- Node `shape` varies by type: `box` (function), `ellipse` (class), `diamond` (interface), `hexagon` (type alias).
- Edge `label` shows the edge type.
- Write each edge as stored `source -> target`.
- Emit no timestamp.
- Sort nodes by id in byte order.
- Sort edges by source, then target, then type in byte order.
- Two runs over the same selection produce identical bytes.
- Validity has a test oracle that needs no `dot` binary (a small DOT syntax validator in the test or a round-trip parser).

### V2 — HTML Export Command

Add `repo-graph export-html <db> [options]` that writes one self-contained `.html` file.

**Options:** Same filter and output options as DOT export, plus:
- `--title <title>` — page title (default: "repo-graph Visualization").

**Page contents:**
- The file holds all JS and CSS inline and references no external URL.
- The graph data is one `<script type="application/json">` block.
- JSON-encode the block and escape `<`, `>`, `&`, U+2028, and U+2029 as `\u003c`, `\u003e`, `\u0026`, `\u2028`, and `\u2029`.
- HTML-escape the `--title` text in `<title>` and in the heading.
- The client script sets text with `textContent` and never uses `innerHTML`.
- Cap each embedded label at 200 characters.
- Write edges as index triples to bound size.
- The layout coordinates come from the export-time simulation and are embedded in the data.
- The hand-written Canvas 2D renderer is inlined as a TypeScript string constant.
- The page supports pan, zoom, search by label, click for node details, edge hover, and a legend.
- The node panel shows type, file path, `package_id`, and incoming and outgoing edge counts.
- The legend shows node types.
- A test uses a node named `'</script><script>alert(1)</script>'`.

### V3 — Filter Engine

Both exporters share one typed filter engine (a typed function, no SQL string template in this spec).

**Selection pipeline:**
1. Node filters (`--package`, `--node-type`, and the `--from` closure) select nodes first.
2. Unresolved placeholder nodes (`node_type` unresolved) are excluded by default.
3. `--node-type unresolved` includes the placeholders.
4. `--edge-type` then selects edges among the selected nodes.
5. An edge is dropped when an endpoint has no node row or is not selected.
6. The count of dropped edges goes to one stderr line.
7. No `--edge-type` filter means all edge types among selected nodes.
8. With `--edge-type`, drop nodes left without a kept edge, except the `--from` root.
9. Emit each (source, target, type) triple once.
10. An empty result is a valid empty document with exit 0 and a stderr note.

This wording resolves the filter conflict: `--node-type` selects nodes, `--edge-type` selects edges among those nodes, and unconnected nodes drop out.

**Types and symbols:**
- Add `ExportGraphNode` and `ExportGraphEdge` to `contract.ts` (`GraphNode` and `GraphEdge` are taken).
- Create `graphing-tools/export-filter.ts` with `selectExportGraph(db, options)`.
- Create `graphing-tools/export-dot.ts` with `exportDot(graph)`.
- Create `graphing-tools/export-html.ts` with `exportHtml(graph, options)`.
- Tests are `export-filter.test.ts`, `export-dot.test.ts`, `export-html.test.ts`, and `export-cli.test.ts`.

---

## CLI Contract

**Usage lines:**
- `Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]`
- `Usage: repo-graph export-html <db> [same options] [--title <title>]`

**Parser rules:**
- Add the usage constants and strict parsers for both verbs.
- An unknown option, an extra positional, a missing value, and the `--flag=value` form are usage errors.
- A repeat of any option except `--package`, `--node-type`, and `--edge-type` is a usage error.
- The three repeatable options are an allowed exception to the repeated-flag rule.
- `-o` is an alias of `--output`.
- There is no `--json` because the output is the artifact.

**Exit codes:**
- 0 means success.
- 1 means `--from` has no match.
- 2 means usage error, missing database, or ambiguous `--from`.
- 4 means runtime error.

**Wiring:**
- Add a usage-error catch for `argv[2]` `export-dot` and `export-html` in `repo-graph.ts`.
- Open the database read-only.
- Add help text for both verbs.
- Document both verbs in `README.md`, `graphing-tools/README.md`, and the build-graph skill.

**`--output` behavior:**
- Without `--output`, the document goes to stdout and nothing else goes there.
- This rule covers DOT and HTML alike.
- With `--output`, resolve a relative path against the working directory.
- Create parent folders and overwrite an existing file.
- Write a temp file in the same directory and rename it over the target.
- Print nothing to stdout and print `Wrote <path>: <n> nodes, <m> edges` to stderr.
- An `--output` path that equals the database path is refused with exit 2 before any write.
- An `--output` path that is an existing directory is refused with exit 2.
- A write failure exits 4.

---

## Non-Functional Requirements

- DOT export of a 10k-node synthetic graph has a recorded time receipt (target 5 s, advisory).
- HTML export of a 10k-node synthetic graph produces a file below 20 MB (test).
- The HTML page renders a 5k-node graph with the network off (receipt in headless Chrome).
- All existing tests continue to pass.
- New tests cover the filter engine, DOT output, HTML output, and CLI wiring.
- Coverage of the new modules is a receipt (`bun test --coverage`, 80 percent lines, advisory).
- The renderer script stays small and the HTML holds no external URL (tests).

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
