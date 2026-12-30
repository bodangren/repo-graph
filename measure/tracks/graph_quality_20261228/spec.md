# Graph quality and simpler commands — spec

## Overview

**Sprint goal:** An agent that asks who uses a function or a type gets a complete, current answer from one of two commands.

The Rust port made repo-graph fast and small. This track improves what the graph contains. The Rust version in `rust/` is
the only maintained version. The Bun version is deprecated, stays frozen, and is no longer the reference for behavior.

### Baseline (2026-12-28, reading-advantage-monorepo, 3,627 files)

| Fact | Value |
|---|---|
| Call edges | 78,274, of which 5,210 (7%) point to a real node |
| Placeholder nodes | 62,528 of 94,610 nodes (66%); one for each distinct unresolved target, shared by all calls to it |
| Unresolved calls to code in the repository, by import | about 6,100: 4,650 through workspace packages that resolve to built `.d.ts` files, 1,400 through resolved local imports |
| Unresolved calls to external packages, by import | about 9,900 |
| Other unresolved calls | about 45,000: globals, methods of local values, and local names such as `t` and `setLoading` |
| Interfaces and type aliases without a recorded user | 4,523 of 4,589 |
| Database size, scan time, scan memory | 580 MB, 15 to 19 s, 137 MB |
| Always empty or constant | `layers`, `tour_steps`, `nodes.layer_id`, `nodes.language_notes`; `edges.weight` is always 1 |

The import figures come from a script that reads import statements with a regular expression, so they are estimates. Task 2.1
replaces them with figures from the scanner.

## Stories

### Story S1: Tests and CI without Bun
**As a** maintainer
**I want** the Rust version to have its own command tests and to run in the GitHub Action
**So that** behavior can change without the Bun version as reference

**Acceptance Criteria:**
- Given a checkout without Bun, When `cargo test` runs in `rust/`, Then it tests every command through the binary on fixture projects, with stored expected output, exit codes, and database rows.
- Given a pull request in a consumer repository, When the action runs, Then it uses the Rust binary and gives the same outputs and report as before.
- Given the documentation, When a reader looks for the supported version, Then every page names the Rust version and calls the Bun version deprecated.

**Estimate:** L
**Priority:** Must

### Story S2: Calls reach their real target
**As a** coding agent
**I want** calls through workspace packages, re-exports, and imported objects to point to the real function
**So that** `callers` and `impact` do not miss users

**Acceptance Criteria:**
- Given a workspace package whose `exports` or `types` point to built files, When its source is in the repository, Then imports and calls resolve to the source file and symbol.
- Given a function that a module re-exports, by name or with `export *`, When another file calls it, Then the call points to the original function.
- Given an imported object such as `logger`, When a file calls `logger.warn(...)`, Then the call points to the method, or to the object if the method is not known.
- Given the monorepo of the baseline, When it is scanned, Then at least 90% of the calls to code in the repository resolve, and a manual check of 50 random new edges finds none that points to the wrong target.

**Estimate:** XL
**Priority:** Must

### Story S3: One node for each external function, and a smaller database
**As a** coding agent
**I want** unresolved calls to stop filling the graph
**So that** searches show real code and I can ask who uses a library function

**Acceptance Criteria:**
- Given calls to `eq` from `drizzle-orm` in many files, When the project is scanned, Then the graph has one external node for that function, and `impact` on it lists all callers.
- Given a call whose target is unknown, When the project is scanned, Then it creates no node, and its text stays available for SQL queries.
- Given a new database, When its schema is read, Then `layers`, `tour_steps`, `layer_id`, `language_notes`, and `weight` are gone.
- Given a database from an older version, When a command opens it, Then the command says that a new scan is needed or does the scan (S5), and never gives a wrong answer.
- Given the monorepo of the baseline, When it is scanned, Then the database is at least 50% smaller than 580 MB.

**Estimate:** L
**Priority:** Must

### Story S4: Uses of types
**As a** coding agent
**I want** the graph to record where interfaces, type aliases, and classes are used as types
**So that** I see what a type change affects

**Acceptance Criteria:**
- Given a type name in a parameter, return type, variable annotation, type argument, property, or another type, When the project is scanned, Then a `uses_type` edge leads from the enclosing declaration to the type.
- Given a type that comes through an import, a type-only import, or a re-export, When it is used, Then the edge points to its declaration.
- Given a breaking change to a type with users outside the changed files, When `verify` runs, Then it lists them and fails. It answers `unknown` only when the graph cannot know the users.
- Given the monorepo of the baseline, When it is scanned, Then a type without a recorded user is really unused, exported only for other repositories, or used in a documented unsupported way, in a sample of 50.

**Estimate:** L
**Priority:** Must

### Story S5: Answers are current
**As a** coding agent
**I want** a query to notice files that changed after the last scan
**So that** I never act on an old graph because I forgot `update`

**Acceptance Criteria:**
- Given changed, new, or deleted source files, When a query command runs, Then it updates the graph first and says so on stderr, or warns when the change is too large for a bounded update.
- Given no change, When a query runs on the monorepo of the baseline, Then the check takes at most 100 ms.
- Given a read-only database, a second process that writes, or `--no-refresh`, When a query runs, Then it answers from the stored graph, and warns if that is out of date.
- Given `verify`, When it runs, Then it still never writes the database.
- Given `--json`, When the graph is refreshed, Then stdout holds only the JSON document.

**Estimate:** L
**Priority:** Should

### Story S6: Two main commands
**As a** coding agent
**I want** one command to find things and one to follow relationships
**So that** I do not have to choose between five that overlap

**Acceptance Criteria:**
- Given `explore <query>` and `impact <node>`, When they are used with their options, Then they give every fact that `search`, `inspect`, `deps`, and `callers` give today.
- Given an old command name, When it runs, Then it still works with its present JSON structure, and stderr names the replacement.
- Given `repo-graph help`, When an agent reads it, Then it shows `explore` and `impact` first and the old names in one line.

**Estimate:** M
**Priority:** Should

## Non-Functional Requirements

- NFR-1: A full scan of the baseline monorepo stays within 20 s and 150 MB on the same laptop. A typical one-file update stays within 1 s and 50 MB.
- NFR-2: An update gives the same rows as a full scan of the same files. A test compares both for every new kind of edge.
- NFR-3: Development runs one build and one scan at a time, and keeps memory caps on the user's laptop.

## Tech debt that this track resolves

- `gortex_ideas_20261129`: no type-use edges, so `verify` exits 2 for types (S4).
- `gortex_ideas_20261129`: `implements` and `extends` edges point to `<type>:*:<name>`, so types with the same name share users (S4).
- `gortex_ideas_20261129`: contract audit misses requests behind wrapper calls. S2 makes the calls visible; the audit itself stays out of scope.

## Acceptance Criteria (track)

- All Must stories are accepted. S5 and S6 are accepted or moved to a new track by a recorded decision.
- The README, `docs/`, `help`, and the `build-graph` skill describe the new behavior, and a before-and-after table repeats the baseline.

## Out of Scope

- New features in the Bun version, and deletion of its source.
- Type inference with the TypeScript checker. Calls on local values of unknown type stay unresolved.
- Languages other than TypeScript and JavaScript.
- New contract kinds, and prebuilt binaries for other platforms than the action needs.
