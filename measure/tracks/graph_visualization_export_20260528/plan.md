# Implementation Plan: Graph Visualization Export (DOT & HTML)

Features are implemented in dependency order: shared filter engine first, then DOT export, then HTML export. Each phase holds one Red task, one Green task, and manual verification. Commit after each top-level task.

---

## Phase 1 — Contract & Filter Engine

Shared selection pipeline before any exporter.

- [ ] Task: Add export options to contract
    - [ ] Add `ExportGraphNode` and `ExportGraphEdge` selection types to `contract.ts`
    - [ ] Add `ExportDotCommandArgs` and `ExportHtmlCommandArgs` interfaces to `contract.ts`
    - [ ] Extend `Subcommand`, `ParsedArgsHints`, and `ParsedArgs` for both verbs

- [ ] Task: Red Phase 1 — filter engine tests (`export-filter.test.ts`)
    - [ ] Add: `--package` selects only nodes with the given `package_id`
    - [ ] Add: `--node-type` selects only nodes of the given types
    - [ ] Add: placeholders drop by default and stay with `--node-type unresolved`
    - [ ] Add: `--edge-type` keeps only matching edges among selected nodes
    - [ ] Add: combined `--node-type` plus `--edge-type` resolves per the V3 pipeline
    - [ ] Add: dangling `external-module:` targets drop with one stderr count line
    - [ ] Add: `--from` resolves id, unique name, ambiguous name, and no match
    - [ ] Add: depth 1 versus depth 2 closures, both edge directions
    - [ ] Add: `--depth` without `--from` is a usage error; depth above 10 clamps with one warning
    - [ ] Add: empty result is a valid empty document with exit 0 and a stderr note

- [ ] Task: Green Phase 1 — shared filter engine
    - [ ] Create `graphing-tools/export-filter.ts` with `selectExportGraph(db, options)`
    - [ ] Implement the V3 selection pipeline including the `--from` closure
    - [ ] Reuse `resolveNode`, `toRelativePath`, and the unresolved-tag parse
    - [ ] Run `bun test`; confirm Phase 1 tests pass
    - [ ] Commit: `feat(export): add shared filter engine for graph exports`

- [ ] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md)

---

## Phase 2 — DOT Export with CLI Wiring

DOT renderer plus the `export-dot` verb wiring.

- [ ] Task: Red Phase 2 — DOT and CLI tests (`export-dot.test.ts`, `export-cli.test.ts`)
    - [ ] Add: `exportDot` produces a directed graph with quoted ids and labels
    - [ ] Add: hostile-name fixture (quote, backslash, newline, 15000-character name, non-ASCII)
    - [ ] Add: labels above 200 characters truncate with an ellipsis
    - [ ] Add: nodes group by source file into `subgraph cluster_<k>` with the path as label
    - [ ] Add: byte-equality determinism test (nodes by id; edges by source, target, type)
    - [ ] Add: small DOT syntax validator in the test as the validity oracle
    - [ ] Add: CLI usage errors, `-o` alias, repeatable options, and `--output` edge cases
    - [ ] Add: `--output` equal to the database path is refused with exit 2

- [ ] Task: Green Phase 2 — DOT export and CLI wiring
    - [ ] Create `graphing-tools/export-dot.ts` with `exportDot(graph)`
    - [ ] Add the `export-dot` usage constant and strict parser
    - [ ] Wire the help branch, Commands line, switch case, and usage-error catch in `repo-graph.ts`
    - [ ] Open the database read-only
    - [ ] Implement atomic `--output` writes (temp file plus rename) and stdout behavior
    - [ ] Run `bun test`; confirm Phase 2 tests pass
    - [ ] Commit: `feat(export): add Graphviz DOT export command`

- [ ] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md)

---

## Phase 3 — HTML Export with CLI Wiring

Self-contained Canvas page plus the `export-html` verb wiring.

- [ ] Task: Red Phase 3 — HTML and CLI tests (`export-html.test.ts`, `export-cli.test.ts`)
    - [ ] Add: one renderer script, one JSON data block, and no external URL
    - [ ] Add: node named `'</script><script>alert(1)</script>'` stays inert
    - [ ] Add: title with `<b>&"` escapes in `<title>` and in the heading
    - [ ] Add: JSON block parses back to the exact node and edge set
    - [ ] Add: label cap at 200 characters and edges as index triples
    - [ ] Add: client logic (search filter, hit test, zoom math) as pure testable functions
    - [ ] Add: CLI usage errors, `--title`, repeatable options, and `--output` edge cases
    - [ ] Add: page uses `textContent` and never `innerHTML`

- [ ] Task: Green Phase 3 — HTML export and CLI wiring
    - [ ] Create `graphing-tools/export-html.ts` with `exportHtml(graph, options)`
    - [ ] Inline the hand-written Canvas 2D renderer as a TypeScript string constant
    - [ ] Compute the deterministic force-directed layout at export time with a fixed seed and iteration cap
    - [ ] Embed coordinates, pan, zoom, search by label, node details, edge hover, and legend
    - [ ] Wire `export-html` like Phase 2 (usage, parser, help, case, catch, read-only open)
    - [ ] Run `bun test`; confirm Phase 3 tests pass
    - [ ] Commit: `feat(export): add interactive HTML visualization export`

- [ ] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md)

---

## Phase 4 — Acceptance and Hardening

Receipts, docs, docs test, performance, size, coverage, binary, and generated docs.

- [ ] Task: Red Phase 4 — docs contract test (`export-docs.test.ts`)
    - [ ] Model the test on `diff-docs.test.ts`
    - [ ] Pin the usage lines, exit codes, and `--output` behavior in `README.md`
    - [ ] Pin the verb sections and Exit Codes in `graphing-tools/README.md`
    - [ ] Pin the verbs in the build-graph skill

- [ ] Task: Green Phase 4 — acceptance and hardening
    - [ ] Update `README.md`, `graphing-tools/README.md`, and the build-graph skill
    - [ ] Record receipt R1: DOT time on a synthetic 10k-node and 13k-edge database (target 5 s, advisory)
    - [ ] Keep the HTML file size below 20 MB on the synthetic 10k-node graph (test)
    - [ ] Record receipt R2: headless Chrome opens a 5k-node page with the network off and sets `document.body.dataset.rendered`
    - [ ] Record receipt R3: per-file line coverage of the new modules from `bun test --coverage` (target 80 percent, advisory)
    - [ ] Run `bun test` (0 failures), `bun run check`, and the compiled-binary smoke test
    - [ ] Commit the regenerated `measure/generated/architecture.json`, then judge by moved paths with `git diff --exit-code measure/generated/`
    - [ ] Run `./measure/doctor.sh`, rebuild, install, and smoke-test DOT and HTML exports
    - [ ] Commit: `feat(export): harden graph visualization export`

- [ ] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md)
