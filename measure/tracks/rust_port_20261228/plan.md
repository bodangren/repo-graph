# Implementation Plan: Rust port

## Phase 1 — Scanner and storage

- [x] Task: Config parsing and module resolution with TypeScript 6.0 semantics
- [x] Task: Extraction in one pass per file, on parallel workers
- [x] Task: Schema, reach table, search index, and atomic persistence
- [x] Task: Row-by-row comparison with Bun on four repositories

## Phase 2 — Commands

- [x] Task: `update` with closure discovery and the full-scan fallback
- [x] Task: Query, traversal, verification, audit, diff, export, and benchmark commands
- [x] Task: Run the existing command-line tests against the Rust binary
- [x] Task: Remove the known differences: TSX and broken sources in `verify`, files with syntax errors, SQLite version, `init` on a read-only file

## Phase 3 — Performance

- [x] Task: Alternating benchmark of both versions on all repositories
- [x] Task: Optimize to the goal (10x average speed, 10x memory), rechecking output after each change
- [x] Task: Stress test on the largest monorepo
- [x] Task: Document build, results, and known differences; rewrite the main README
- [x] Task: Install the Rust version in place of the Bun version
