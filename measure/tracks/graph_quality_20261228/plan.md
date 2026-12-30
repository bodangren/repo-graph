# Implementation Plan: Graph quality and simpler commands

Order: S1 first, because the later stories change behavior that only the Bun comparison protects today. S2 before S3,
because S3 decides what happens to the calls that S2 cannot resolve. S2 to S4 change the database format; release them together.

Blast radius: repo-graph does not read Rust, so the graph has no callers for `rust/`. Use the compiler and `git grep`.

## Phase S1: Tests and CI without Bun [checkpoint: 6a4001d]
_Story ref: spec.md#story-s1_

Spec review 2026-12-28 (GLM 5.3): FAIL on `4832db3`, one blocker (no home for the contract and fixtures) and one wrong sentence in the baseline. Both are fixed. No second round, because both fixes are wording. Evidence: `measure/runs/graph_quality_20261228/spec-review-4832db3.json`.

- [x] Task: Define the test contract in `rust/tests/README.md`, with its fixtures in `rust/tests/fixtures/`
    - [x] List the behavior that the Bun tests cover, and mark what S2 to S6 will change on purpose
    - [x] Choose the fixture projects: small, monorepo with workspace packages, broken syntax, contracts, malformed configuration. Copy what fits from `graphing-tools/fixtures/`; the Bun fixtures stay unchanged
    - [x] Define how expected output is stored and updated, with paths, times, and memory masked
    - Evidence: `rust/tests/README.md`, commit 72c7d83. `rust/` is the same as at `005c00b`. The review of S1 covers this contract.
- [x] Task: Write command tests in `rust/tests/` 76d0c10
    - [x] Run every command through the binary; compare stdout, stderr, exit code, and database rows
    - [x] Port the update tests, including failures, budgets, and rollback
    - [x] Take the first expected output from version 005c00b, which matches the Bun version
    - Evidence: commits 07cbd66 to 9eb54ca and 76d0c10. 250 tests pass without Bun on the `PATH`, under two `TMPDIR` values. The worker proved that a changed output line fails four tests.
- [x] Task: Stop tracking the runtime files of the goals plugin a1dfaef
    - Evidence: commit a1dfaef; `git status` is clean, and the files stay on disk
- [x] Task: Build and use the Rust binary in the GitHub Action 1cc69a0
    - [x] Write failing tests for the action contract
    - [x] Build with a cache, or use a release binary with a checksum; record the choice in `tech-stack.md`
    - [x] Replace the parts of the action that need Bun, or record why its entry script stays
    - Evidence: commits e6aa9ee (Red) and 1cc69a0 (Green); 155 action tests pass. A local fake pull request gave the same outputs with Rust and Bun. Not yet proven on GitHub: the cache, the toolchain install, the release build time, and the comment. These need a push.
- [x] Task: Fix the defects that the command tests found 65162d8
    - [x] `update` gives added and renamed files the package id `root`; a full scan gives `project` (breaks NFR-2)
    - [x] Read commands and `update` create a missing database, then exit 4
    - [x] `install-hooks --path` without a value installs into `.git` and overwrites its hooks
    - [x] `update` on a missing path outside the root reports `filesDeleted: 1` and no mutation
    - [x] Smaller faults: `files --limit 1.5`, the raw error of `affected --filter '?'`, unknown files listed as affected, repeated rows of `deps --depth 3`, a double warning of `install-hooks`, the `update` help line, `REPO_GRAPH_UPDATE_MAX_FILES=0`
    - Round 1: commits c9e273f to 30c5184; 256 command tests pass on the rerun of the track owner. Left as deliberate: the meaning of `?` in `--filter`, and unknown files listed as affected
    - [x] Round 2 (65162d8): the git hooks skip the update when `graph.db` is missing; `install-hooks --path=<dir>` installs into `./.git`; `deps --limit 1.5` prints `3.5 more`; `affected --filter` without a value is ignored
    - Evidence: commits c9e273f to 30c5184, 7ebcc20 and 65162d8; 269 command tests pass on the rerun without Bun
    - At the release: hooks that are already installed need `install-hooks` again, or they block commits where `graph.db` is missing
- [x] Task: Fix the defects that the fix rounds found 8a9580a
    - [x] `--limit=N`, `--depth=N` and other `--name=value` forms are ignored or read as a file name
    - [x] `impact --edge-type` without a value is ignored
    - [x] `install-hooks` fails with `ENOTDIR` in a linked worktree
    - Evidence: commits 96354dc (Red) and 8a9580a (Green); 281 command tests pass on the rerun without Bun. The open parsing items are in S6
- [x] Task: Declare the Bun version deprecated in all documents, `AGENTS.md`, and the `build-graph` skill 131f302
    - Evidence: commit 131f302; `README.md` and `tech-stack.md` already said it. At the release, install the new skill copy over `~/.agents/skills/build-graph/`
- [x] Task: Generate docs and run doctor; extend both to `rust/` 461bace
    - Evidence: commits d065590 and 461bace; `doctor` passed with clippy on `rust/`
- [x] Task: Measure - User Manual Verification 'Phase S1: Tests and CI without Bun' (Protocol in workflow.md) 6a4001d
    - Evidence at 6a4001d: `cargo test` 374 passed (288 command tests rerun by the track owner), `bun test` 1663 passed and 0 failed, `doctor` passed. Review (`measure/runs/graph_quality_20261228/s1-review-58ef0f5.json`): FAIL at 58ef0f5 with 7 findings, PASS at 6a4001d. The action and the hooks are not yet proven on GitHub or macOS
    - Manual check for the owner: in `rust/`, run `cargo test`; after the push, read the `repo-graph` job of the pull request

## Phase S2: Calls reach their real target
_Story ref: spec.md#story-s2_

- [ ] Task: Follow-ups of the S1 review
    - [ ] Treat configuration files and the benchmark baseline the same way as the other `.env` cases
    - [ ] Make the message for an old git version clearer
    - [ ] Remove the duplicate test name `AC-6e`, and set `WORKING_DIRECTORY` in the key tests
- [ ] Task: Measure the baseline inside the scanner
    - [ ] Count unresolved calls by reason: workspace package, re-export, imported object, external, global, local value
    - [ ] Explain the known cases, such as 524 calls to `cn` from `@/lib/utils`
- [ ] Task: Define the resolution rules and the edge metadata, with fixtures for each reason
- [ ] Task: Write failing tests for workspace packages, re-exports, `export *` cycles, default exports, imported objects, and same-name functions
- [ ] Task: Map built files of workspace packages to their source (`rust/src/tsresolve.rs`)
    - [ ] Use `package.json` `exports`, `types`, and `main` with `outDir`, `rootDir`, and project references
    - [ ] Keep the declaration file as target when no source matches
- [ ] Task: Follow re-exports and imported objects in the call resolver (`resolve_calls` and `call_target` in `rust/src/scan.rs`)
- [ ] Task: Make updates find callers through re-exports, and compare with a full scan
    - [ ] `update` adds a file that no `tsconfig.json` lists, and a full scan skips it (found in S1, breaks NFR-2)
- [ ] Task: Check 50 random new edges by hand, and compare time and memory with NFR-1
- [ ] Task: Generate docs and run doctor
- [ ] Task: Measure - User Manual Verification 'Phase S2: Calls reach their real target' (Protocol in workflow.md)

## Phase S3: One node for each external function, and a smaller database
_Story ref: spec.md#story-s3_

- [ ] Task: Define schema version 3
    - [ ] Define ids for external functions, and where the text of an unknown call is stored
    - [ ] Remove the unused tables and columns; list the SQL in documents and skills that uses them
    - [ ] Measure the size of each table and index, and decide which indexes to drop and whether to store node ids as integers
- [ ] Task: Write failing tests for external nodes, unknown calls, and databases of version 2
- [ ] Task: Write external nodes and edges without placeholders in scan and update
- [ ] Task: Adapt the readers: `search`, `explore`, `impact`, `path`, `audit`, `export-dot`, `export-html`, `diff`, and `verify`
- [ ] Task: Detect an old database in every command
- [ ] Task: Compare size, scan, and query times with the baseline
- [ ] Task: Generate docs and run doctor
- [ ] Task: Measure - User Manual Verification 'Phase S3: One node for each external function, and a smaller database' (Protocol in workflow.md)

## Phase S4: Uses of types
_Story ref: spec.md#story-s4_

- [ ] Task: Define the `uses_type` edge: positions, source node, metadata, and whether impact follows it
- [ ] Task: Write failing tests for every position in the story, generics, `typeof`, type-only imports, and same-name types
- [ ] Task: Extract type uses in the existing walk (`rust/src/extract.rs`), and resolve them with the rules of S2
- [ ] Task: Point `implements` and `extends` edges to the declaration
- [ ] Task: Use the edges in `verify`, `impact`, and `affected`
- [ ] Task: Make updates refresh the users of a changed type, and compare with a full scan
- [ ] Task: Check 50 types without a user by hand, and compare with NFR-1
- [ ] Task: Generate docs and run doctor
- [ ] Task: Measure - User Manual Verification 'Phase S4: Uses of types' (Protocol in workflow.md)

## Phase S5: Answers are current
_Story ref: spec.md#story-s5_

- [ ] Task: Define the refresh contract: which commands refresh, the size limit, messages, `--no-refresh`, and an environment variable
- [ ] Task: Write failing tests for changed, new, deleted, and renamed files, branch switches, a read-only database, and two processes at once
- [ ] Task: Find changed files from size and time, and hash only the candidates
- [ ] Task: Find new files without a full project load
- [ ] Task: Run the bounded update before a query, and warn when it is too large
- [ ] Task: Decide whether `install-hooks` stays, and record the decision
- [ ] Task: Measure the check on the baseline monorepo
- [ ] Task: Generate docs and run doctor
- [ ] Task: Measure - User Manual Verification 'Phase S5: Answers are current' (Protocol in workflow.md)

## Phase S6: Two main commands
_Story ref: spec.md#story-s6_

- [ ] Task: Compare the facts and options of `search`, `inspect`, `deps`, `callers`, `explore`, and `impact` in one table
- [ ] Task: Define the options that `explore` and `impact` need, such as a direction and a package filter
- [ ] Task: Write failing tests for the new options, and for the JSON structure of the old names
- [ ] Task: Add the options, and make the old names thin wrappers with a note on stderr
    - [ ] Read commands ignore unknown options, and most ignore options of other commands in the space form (found in S1)
    - [ ] `search x --from-package app` advises `--from-package=app`, which `search` then refuses (found in S1)
- [ ] Task: Rewrite `help`, the README, and the `build-graph` skill around the two commands
- [ ] Task: Repeat the baseline table, and release the new version
- [ ] Task: Generate docs and run doctor
- [ ] Task: Measure - User Manual Verification 'Phase S6: Two main commands' (Protocol in workflow.md)
