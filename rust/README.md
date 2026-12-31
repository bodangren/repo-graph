# repo-graph in Rust

The Rust version of repo-graph is the only maintained version. The TypeScript version for Bun is
deprecated.

This version began as a port of the Bun version at commit `ae4836c`. It keeps the arguments, the `graph.db` format, the
output, and the exit codes of that commit, except for the differences below. It works on a database that the Bun version
wrote.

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
- A command that reads or updates a database does not create a missing one. It reports `Database not found`.
- `update` gives a new file the package id of a full scan, and `filesDeleted` counts only removed file records.
- `update` checks both of its limit variables before any work.
- `explore` and `impact` are the two main commands. `search`, `deps`, `callers`, and `inspect` are old names with the
  same stdout and exit codes, and write a note with the replacement to stderr. `impact` has `--direction`, `explore` has
  `--type=`, and `explore --json` holds the documentation of a match.
- `impact` finds a file from its name without a folder, such as `users.ts`. A path that is not in the graph and not on
  disk is not found (exit 1).
- `search`, `deps`, `callers`, `inspect`, `path`, `stats`, `files`, `audit`, `explore`, `affected`, and `impact` refuse
  an option that they do not have, and never read it as a name. `query` refuses an option after the SQL.
- `--limit` and `--depth` take a whole number of 0 or more. `--depth` takes 1 or more in `diff`, `verify`, and the exports.
- `affected --filter` needs a pattern and names a bad one as a usage error. `install-hooks --path` needs a path.
- A `--name=value` argument is a usage error, except `--type=` of `explore` and `search`, `--from-package=` and
  `--to-package=` of `impact`, `deps`, and `callers`, and `scan --config=` and `--include=`. An option without its value or with an empty one is also
  a usage error.
- The generated hooks do nothing where `graph.db` is missing, for example in a new git worktree. To upgrade hooks that an
  earlier version installed, run `repo-graph install-hooks` again in the repository, with the same `--path` if you used
  one.
- Without `--path`, `install-hooks` writes to the hooks directory that git uses: the shared one in a linked worktree, or
  `core.hooksPath`. It refuses a directory outside the repository, because other repositories can use it. Outside a
  repository it writes to `./.git/hooks`. It installs no hook when git cannot read the repository that holds the
  directory, or when it cannot save the backup of a custom hook. Without `--path` it needs git 2.31 or later.
- Where `--include-source` or the reason of `verify` would quote a `.env*` file, or a link to one, a note takes its place.
  A `.env*` file cannot be the configuration or the benchmark baseline.
- No command writes over a `.env*` file. `init`, `scan`, `benchmark --update-baseline`, `--output` of `benchmark` and the
  exports, and the backup of a custom hook refuse one, or a link to one. `install-hooks` also refuses to back up a hook that
  is one.
- The generated hooks pass deleted files, and both names of a renamed file, to `update`.
- `deps` and `callers` with `--depth` print each row once, and `install-hooks` warns once for each custom hook.
- Not covered: a `__proto__` key in `tsconfig.json`, and unpaired surrogate escapes inside a configuration error message.
