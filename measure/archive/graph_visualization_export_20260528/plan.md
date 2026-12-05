# Implementation Plan: Graph Visualization Export (DOT & HTML)

Features are implemented in dependency order: shared filter engine first, then DOT export, then HTML export. Each phase holds one Red task, one Green task, and manual verification. Commit after each top-level task.

---

## Phase 1 — Contract & Filter Engine [checkpoint: f8eb048]

Shared selection pipeline before any exporter.

- [x] Task: Add export options to contract — 9010097
    - [x] Add `ExportGraphNode`, `ExportGraphEdge`, `ExportGraph`, `ExportSelectOptions`, and `ExportSelection` to `contract.ts` with the fields of test-strategy section 6.1 and 6.2
    - [x] Add `ExportDotCommandArgs` and `ExportHtmlCommandArgs` interfaces to `contract.ts`
    - [x] Extend `Subcommand`, `ParsedArgsHints`, and `ParsedArgs` for both verbs
    - [x] Keep `file_path` project-relative through `toRelativePath`
    - [x] Commit: `feat(export): add the export contract types`
    - Evidence: `bun run typecheck` exit 0; `bun run typecheck:compat` exit 0; focused `bun test` 126 pass 0 fail; `bun run lint` exit 0; union change breaks no exhaustive switch.

- [x] Task: Red Phase 1 — filter engine tests (`export-fixtures.test.ts`, `export-filter.test.ts`) — 6288d41 (r2 fix d9c6ba5)
    - Evidence: Red tests committed as 6288d415d08bdbb7be43ee66c2a1b48cc2b47c43 (EF-0 passes; EF-1 to EF-14 fail on the absent engine)
    - [x] Add EF-0: fixture control (15 nodes, 13 rows, 3 placeholders, doubled `e1`, dangling targets, backward `e8`)
    - [x] Add EF-1: default selection with byte order and the dropped-edge note
    - [x] Add EF-2: `packages` filter with NULL-package rule
    - [x] Add EF-3: `nodeTypes` filter with unknown-type empty result
    - [x] Add EF-4: placeholder pseudo-type `unresolved`
    - [x] Add EF-5: `edgeTypes` filter with empty-result notes
    - [x] Add EF-6: combined `--node-type` plus `--edge-type` pipeline
    - [x] Add EF-7: `from` resolution (id, exact, partial, file id, basename, ambiguous, no match)
    - [x] Add EF-8: closure depths 1 to 4 on G1, both directions
    - [x] Add EF-9: closure with filters (root kept, closure-first order)
    - [x] Add EF-10: depth clamp on the chain with one warning
    - [x] Add EF-11: bare database, G2 paths, missing project root
    - [x] Add EF-12: 10 000-node scale with bounded query count
    - [x] Add EF-13: real-scan placeholder and dangling preconditions
    - [x] Add EF-14: engine static shape (`selectExportGraph`, no I/O, reuses `resolve`, `paths`, `meta`)
    - [x] Engine only: assert notes, never exit codes or stderr text — honored at HEAD (`export-filter.test.ts` holds no exit-code or stderr assertion; the one `exitCode` read in `export-fixtures.test.ts:338` is a fixture-setup guard, not an engine assertion)

- [x] Task: Green Phase 1 — shared filter engine — ccf1a9f
    - [x] Create `graphing-tools/export-filter.ts` with `selectExportGraph(db, options)`
    - [x] Implement the V3 selection pipeline including the `--from` closure
    - [x] Reuse `resolveNode`, `toRelativePath`, and the unresolved-tag parse
    - [x] Run `bun test`; confirm Phase 1 tests pass
    - [x] Commit: `feat(export): add the shared export filter engine`
    - Evidence: implementation ccf1a9fc76ee3e124a3f494ca3f78c3144a3d0ab; targeted 48 pass, EXISTING_SET 316 pass, FULL 1246 pass and 7 skip, 0 fail; typecheck, typecheck:compat, lint, generate, and doctor exit 0.

- [x] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md) — 5827bd7
    - Evidence: verify-notes.md; mechanical, no human sign-off.

---

## Phase 2 — DOT Export with CLI Wiring [checkpoint: 1d63224]

DOT renderer plus the `export-dot` verb wiring.

- [x] Task: Red Phase 2 — DOT and CLI tests (`export-cli-common.test.ts`, `export-dot.test.ts`, `export-cli.test.ts`) — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - Evidence: Red tests committed as c5eeb93a09e1545d471d755351ed6e46af38201b (ED-0 passes; ED-1 to ED-7, CC-1 to CC-9, CD-1 to CD-3, ARC-1, ARC-2 fail on the absent exporter); retries 2964f1c, 8fda2b9
    - [x] Add ED-0: validator controls (one valid, five invalid documents) — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add ED-1: G1 selection through `exportDot` with shapes and order — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add ED-2: hostile graph escaping round trip — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add ED-3: label-cap table (199, 200, 201, 5000, astral, NUL) — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add ED-4: file clusters in byte order with placeholders last — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add ED-5: byte-equality determinism with UTF-8 order and shifted clock — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add ED-6: empty graph gives exactly `digraph repo_graph {\n}` — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add ED-7: 10 000-node DOT with 10 000 node statements and 10 000 edge triples — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CC-1: parser shape for `export-dot` — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CC-2: usage-error table rows for `export-dot` (depth 0, NaN, negative and fractional values rejected by the parser; Review A N5) — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CC-3: help and `Commands:` rows for `export-dot` — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CC-4: Criterion 1 through `main` with notes intact — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CC-5: `-o` write with missing folders, replace, and byte equality — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CC-6: refusal rows (database path, alias, symlink, directory, missing database) — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CC-7: real-process stdout, relative `-o`, exit codes, write failure, pipe scale — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CC-8: read-only proof (hash, mtime, no `-wal`/`-shm`/`-journal`) — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CC-9: `--from` exit codes in process — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CD-1: Criterion 1 on the real scan database — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CD-2: `export-dot` rejects `--title`; `--node-type function` gives `shape=box` — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add CD-3: hostile database through the CLI — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add ARC-1: `exportDot` purity and no `process.exit` in the handler — 8fda2b9e6ca7f3a39df6107120e986b9823b6676
    - [x] Add ARC-2: handler opens the database read-only — 8fda2b9e6ca7f3a39df6107120e986b9823b6676

- [x] Task: Green Phase 2 — DOT export and CLI wiring — initial implementation 6951703ac6a7b3be58a5afee05efbe85edb8fe12; remediation 9d83933; performance 3b8ee3c
    - [x] Create `graphing-tools/export-dot.ts` with `exportDot(graph)` — 6951703ac6a7b3be58a5afee05efbe85edb8fe12
    - [x] Add the `export-dot` usage constant and strict parser — 6951703ac6a7b3be58a5afee05efbe85edb8fe12
    - [x] Export `printDisambiguation` without behavior changes; add required JSDoc — 6951703ac6a7b3be58a5afee05efbe85edb8fe12
    - [x] Create `handleExportDot` in `repo-graph.ts` with help branch, Commands row, switch case, and usage-error catch — 6951703ac6a7b3be58a5afee05efbe85edb8fe12
    - [x] Open the database read-only — 6951703ac6a7b3be58a5afee05efbe85edb8fe12
    - [x] Write stdout with `console.log` and implement atomic `--output` writes — 6951703ac6a7b3be58a5afee05efbe85edb8fe12
    - [x] Run `bun test`; confirm Phase 2 tests pass — 6951703ac6a7b3be58a5afee05efbe85edb8fe12
    - [x] Commit: `feat(export): add Graphviz DOT export command` — 6951703ac6a7b3be58a5afee05efbe85edb8fe12
    - [x] Match all `--output` refusal text to RA-15 — 9d83933
    - [x] Group DOT nodes by file path in one pass — 3b8ee3c

- [x] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md) — bd89ba7
    - Evidence: verify-notes.md; mechanical, no human sign-off.

---

## Phase 3 — HTML Export with CLI Wiring [checkpoint: e4738e1]

Self-contained Canvas page plus the `export-html` verb wiring.

- [x] Task: Red Phase 3 — HTML and CLI tests (`export-html.test.ts`, `export-html-cli.test.ts`) — original 319bdbaf33164b701251bbcbbe3787efe7c025b0; r2/r4 76341a8c9a428c96feb6663bbde05235350c0ecf; r5 fde444da72eee14e7dba84ef836f6eb0fc74cf02
    - Evidence: r5 tests: fde444da72eee14e7dba84ef836f6eb0fc74cf02
    - Evidence: r2 tests: 408f929a6ac66fd0f2d6fc9afa2a93150c10cd8e
    - Evidence: Red tests committed as 319bdbaf33164b701251bbcbbe3787efe7c025b0 (CC-3 anchored row passes by design; EH-1 to EH-10, ARC-3, the export-html CC suite, HC-1 to HC-4, refusal-exact, prototype-path fail on the absent modules and verb)
    - [x] Add EH-1: one data block, one renderer script, no external URL
    - [x] Add EH-2: hostile `</script>` name stays inert with escaped block
    - [x] Add EH-3: title escaping in `<title>` and `<h1>`
    - [x] Add EH-4: data block round trip with indexes, order, and one-decimal coordinates
    - [x] Add EH-5: label-cap table through the page
    - [x] Add EH-6: byte equality with shifted clock and unseeded-randomness static check
    - [x] Add EH-7: layout cost bound (`interactions` at or below 50 000 000)
    - [x] Add EH-8: pure client functions from `CLIENT_LOGIC` with boundary rows
    - [x] Add EH-9: fake-DOM harness sets `dataset.rendered` with `textContent` only
    - [x] Add EH-10: renderer text under 100 KB; 10 000-node file under 20 971 520 bytes
    - [x] Add HC-1: Criterion 2 on G1 through `main`
    - [x] Add HC-2: `--title` escaping through the CLI
    - [x] Add HC-3: `--node-type function` through the CLI
    - [x] Add HC-4: hostile database through the CLI
    - [x] Add ARC-3: `exportHtml` purity, client string exports, read-only handler
    - [x] Add the CC suite for `export-html` (`defineCommonCliTests`) in the new file
    - [x] Add refusal-text, grouping-key, and M13 gate rows: the full stderr line of every `--output` refusal row equals the spec text for both verbs (Review A N6, Review C N10); a prototype-key `file_path` case for the grouping (Review B S19); the mutated-handler gate reads pass and fail counts, not the exit code (M13)

- [x] Task: Green Phase 3 — HTML export and CLI wiring — original 7420e074b9c3f7d7a0e7df71632e2e3f0f98a6c5; remediation 0f94d85557b405f868d8b544d9b05b7820f43ecb; second remediation dcb49ec2c461dbb72b0d84d304db6e2d604a902a
    - [x] Create `graphing-tools/export-html.ts` with `exportHtml(graph, options)`
    - [x] Create `graphing-tools/export-html-client.ts` with `CLIENT_LOGIC` and `CLIENT_BOOT`
    - [x] Create `graphing-tools/export-layout.ts` with `computeLayout(nodeCount, edges)`
    - [x] Inline the hand-written Canvas 2D renderer as a TypeScript string constant
    - [x] Compute the deterministic force-directed layout at export time with a fixed seed and iteration cap
    - [x] Embed coordinates, pan, zoom, search by label, node details, edge hover, and legend
    - [x] Wire `export-html` like Phase 2 (usage, parser, help, case, catch, read-only open); the Commands row at `repo-graph.ts:210` already lists it
    - [x] Run `bun test`; confirm Phase 3 tests pass
    - [x] Commit: `feat(export): add interactive HTML visualization export`
    - Evidence: second remediation `dcb49ec2c461dbb72b0d84d304db6e2d604a902a`; Red 122 pass, 0 fail; Phase 1–2 119 pass, 0 fail; EXISTING_SET 316 pass, 0 fail; FULL 1,439 pass, 7 skip, 0 fail at the Green head (confirmed in `jr-green-19913ed.log`); HEAD full suite 1,476 pass, 7 skip (37 tests from another track). Typecheck, compatibility typecheck, lint, and generate exited 0. Chrome at 1600x1000 rendered 2643/2643 repository nodes, 22/22 small-graph nodes, and 257/257 selection nodes; canvas nontransparent pixels were 187792, 183402, and 232421. Ten clicks selected ten matching repository nodes. Dense 2100-node layout: 22720000 interactions.

- [x] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md) — 5a08c7e
    - Evidence: verify-notes.md; mechanical, no human sign-off.

---

## Phase 4 — Acceptance and Hardening

Receipts, docs, docs test, performance, size, coverage, binary, and generated docs.

- [x] Task: Red Phase 4 — docs contract test (`export-docs.test.ts`) — 9c565a6
    - Evidence: Red tests committed as 9c565a612274a19fb58ff8f5bd7e21c58c682bd6 (DOC-1 harness control passes; the other 15 assertions fail on the missing export docs); targeted `bun test graphing-tools/export-docs.test.ts` gives 1 pass, 15 fail; `bun run typecheck` exits 0; EXISTING_SET 316 pass, 0 fail; FULL 1477 pass, 7 skip, 15 fail with every failure in the new file. Files Green must edit: `README.md`, `graphing-tools/README.md`, `.agents/skills/build-graph/SKILL.md` (## Commands). No production source changes. Resolved from the spec: the flag oracle is the imported `EXPORT_DOT_USAGE`/`EXPORT_HTML_USAGE` constant; `-o` never appears in the `--flag` set; refusal texts and the same-directory temp-file rename are literal; `--from` accepts id, exact or unique partial name, or file basename.
    - [x] Model the test on `diff-docs.test.ts`
    - [x] Pin the usage lines, exit codes, and `--output` behavior in `README.md`
    - [x] Pin the verb sections and Exit Codes in `graphing-tools/README.md`
    - [x] Pin the verbs in the build-graph skill

- [x] Task: Green Phase 4 — acceptance and hardening — 2dd7d68
    - [x] Update `README.md`, `graphing-tools/README.md`, and the build-graph skill — 2dd7d68
        - Evidence: documentation commit 2dd7d686a4aa0efc6e752d55be29ddff00564d15; `bun test graphing-tools/export-docs.test.ts` 16 pass, 0 fail.
    - [x] Record receipt R1: DOT time on the synthetic 10 000-node database (target 5 s, advisory) — fdc9268
        - Evidence: exit 0, wall 0:00.37, peak 212,956 kB; 1,760,062 bytes.
    - [x] Record receipt R2: headless Chrome opens the 5k-node page with the network off and `data-rendered` matches — fdc9268
        - Evidence: exit 0; DOM holds `data-rendered="5000"`.
    - [x] Record receipt R3: per-file line coverage of the new modules from `bun test --coverage` (target 80 percent, advisory) — fdc9268
        - Evidence: 257 pass, 0 fail; export-dot/filter/html-client/html/layout 100% lines, export-output 96.77%.
    - [x] Record receipt R4: pipe smoke (`| wc -c` equals file size plus 1) with the HTML time — fdc9268
        - Evidence: pipe 1,558,505 against file 1,558,504; HTML wall 0:01.20.
    - [x] Record receipt R5: compiled-binary smoke (`bun run build`, DOT and HTML exits, refusal keeps the copy hash) — fdc9268
        - Evidence: build exit 0; binary DOT and HTML exit 0 and byte-equal; refusal exit 2, hash unchanged.
    - [x] Record receipt R6: optional `dot -Tsvg` (record `absent, skipped` when `dot` is missing) — fdc9268
        - Evidence: `dot` absent; recorded as `absent, skipped`.
    - [x] Record receipt R7: run `bun run generate`, commit `measure/generated/architecture.json`, then run `bun run check` and `git diff --exit-code measure/generated/` — fdc9268
        - Evidence: generate exit 0, committed `f1542fb` and `0197505`; `git diff --exit-code measure/generated/` exit 0.
    - [x] Run `bun test` (0 failures), rebuild, install, and smoke-test DOT and HTML exports — fdc9268
        - Evidence: FULL 1,492 pass, 7 skip, 0 fail; installed binary sha256 matches `./bin/repo-graph`; `--version`, scan, DOT, HTML, `stats` exit 0.
    - [x] Commit: `feat(export): harden graph visualization export`
        - Evidence: no code change in Phase 4; docs commit 2dd7d68.

- [x] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md) — fdc9268
    - Evidence: verify-notes.md; mechanical, no human sign-off.
