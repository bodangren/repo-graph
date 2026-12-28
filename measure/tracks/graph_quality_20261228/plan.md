# Implementation Plan: Graph quality and simpler commands

Order: S1 first, because the later stories change behavior that only the Bun comparison protects today. S2 before S3,
because S3 decides what happens to the calls that S2 cannot resolve. S2 to S4 change the database format; release them together.

Blast radius: repo-graph does not read Rust, so the graph has no callers for `rust/`. Use the compiler and `git grep`.

## Phase S1: Tests and CI without Bun
_Story ref: spec.md#story-s1_

- [ ] Task: Define the test contract
    - [ ] List the behavior that the Bun tests cover, and mark what S2 to S6 will change on purpose
    - [ ] Choose the fixture projects: small, monorepo with workspace packages, broken syntax, contracts, malformed configuration
    - [ ] Define how expected output is stored and updated, with paths, times, and memory masked
- [ ] Task: Write command tests in `rust/tests/`
    - [ ] Run every command through the binary; compare stdout, stderr, exit code, and database rows
    - [ ] Port the update tests, including failures, budgets, and rollback
    - [ ] Take the first expected output from version 005c00b, which matches the Bun version
- [ ] Task: Build and use the Rust binary in the GitHub Action
    - [ ] Write failing tests for the action contract
    - [ ] Build with a cache, or use a release binary with a checksum; record the choice in `tech-stack.md`
    - [ ] Replace the parts of the action that need Bun, or record why its entry script stays
- [ ] Task: Declare the Bun version deprecated in all documents, `AGENTS.md`, and the `build-graph` skill
- [ ] Task: Generate docs and run doctor; extend both to `rust/`
- [ ] Task: Measure - User Manual Verification 'Phase S1: Tests and CI without Bun' (Protocol in workflow.md)

## Phase S2: Calls reach their real target
_Story ref: spec.md#story-s2_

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
- [ ] Task: Rewrite `help`, the README, and the `build-graph` skill around the two commands
- [ ] Task: Repeat the baseline table, and release the new version
- [ ] Task: Generate docs and run doctor
- [ ] Task: Measure - User Manual Verification 'Phase S6: Two main commands' (Protocol in workflow.md)
