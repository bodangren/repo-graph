# repo-graph in Rust

A port of the repo-graph command line tool. It takes the same arguments, writes the same `graph.db`, prints the same
output, and uses the same exit codes as the Bun version (commit `ae4836c`). Both versions can work on one database.

## Build

Needs Rust 1.94 and a C compiler (for the embedded SQLite).

```bash
cd rust
cargo build --release       # target/release/repo-graph
cargo test
```

## Results

Measured on a 4-core laptop with other work running. Each version runs alone, and Bun runs under a 1500 MB cap.

| Work | Bun | Rust | Faster | Less memory |
|---|---|---|---|---|
| Scan of the largest monorepo (94,610 nodes) | 352 s, 1337 MB | 15.4 s, 137 MB | 22.9x | 9.7x |
| 38 update and query measurements on two repositories, geometric mean | | | 33.8x | 15.3x |

The smallest gains are `export-html` (3.2x faster on 23,858 nodes, before its layout ran on several threads) and
`export-dot` (8.8x less memory).

Repeat the measurement with `bench/compare.ts`; its header describes the options. Keep `--memory-cap`: an uncapped Bun
scan can use all memory of the machine.

## How it works

- `oxc` parses each file. A file with syntax errors goes to `src/tsparse/`, a port of TypeScript's own parser, because
  TypeScript recovers from errors in its own way and the graph depends on it. `tsconfig.json` uses that parser too.
- Files are read and extracted once, on parallel workers, and each syntax tree is freed at once.
- `vendor/libsqlite3-sys` holds the SQLite version and options of Bun 1.3.14. See its `README-repo-graph.md`.

## Known differences

- `benchmark` reports `bunVersion` as `none (repo-graph …, Rust)`, and measured times and memory differ, also in the
  message of the memory limit. A command that Bun stops at `REPO_GRAPH_MAX_RSS_MB` can finish in Rust.
- `query "pragma compile_options"` names another C compiler.
- `affected --stdin` with more than 1 MiB keeps the first 1 MiB. What Bun keeps depends on how the input arrives.
- `audit` infers return types with a subset of TypeScript's checker. No known project gives a different result, but an
  unusual type could.
- Expressions nested about 2000 levels deep overflow the stack of TypeScript. Rust reads them.
- Not covered: a `__proto__` key in `tsconfig.json`, and unpaired surrogate escapes inside a configuration error message.
