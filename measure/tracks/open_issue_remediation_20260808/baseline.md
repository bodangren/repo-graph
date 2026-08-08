# Phase 1 Baseline: Open Issue Remediation

Captured 2026-08-08 (Asia/Shanghai) at source revision `e04d966` (`chore(measure): Start open issue remediation`). This is a pre-runtime-change receipt for GitHub issues [#1](https://github.com/bodangren/repo-graph/issues/1), [#2](https://github.com/bodangren/repo-graph/issues/2), and [#3](https://github.com/bodangren/repo-graph/issues/3).

The measurements below use the checkout source through the bundled Bun
1.3.14 runtime and locked dependencies. The globally installed `repo-graph`
binary was not used for source behavior measurements because it predates this
checkout's CLI surface and scanner passes (`repo-graph version` is unsupported
and its scan omitted the current derived passes). Temporary databases were
written under `/tmp`; no Phase 2 tests or runtime changes are part of this
receipt.

## Common source baseline

Command:

```bash
/usr/bin/time -v /tmp/fleet-bun-baseline-package/package/bin/bun \
  graphing-tools/repo-graph.ts scan . /tmp/open_issue_remediation_baseline.db
```

Observed full-scan receipt:

| Measure | Value |
|---|---:|
| Source files scanned | 60 |
| Nodes persisted | 2,584 |
| Edges persisted | 3,146 |
| Wall time | 7.70 s |
| Maximum RSS | 642,368 KiB |
| Exit status | 0 |

The scan emitted these stage diagnostics on stderr: `project_discovery`,
`primary_extraction`, `schema_pass`, `framework_pass`, `string_literal_pass`,
`param_flow_pass`, `route_pass`, `call_resolution`, `deduplication`, and
`persistence`. The resulting self-graph had 60 file rows and no field/route
nodes because this repository does not contain a supported schema or route
fixture in its scanned source. The control audit therefore exited 0 with empty
issue arrays; it is not evidence that issue #3 is fixed.

## Issue #1 — continuous-improvement checkpoint

Issue: [Make continuous-improvement reporting an explicit workflow checkpoint](https://github.com/bodangren/repo-graph/issues/1).

### Preserved reproduction

1. Load `.agents/skills/build-graph/SKILL.md`.
2. Complete a repo-graph workflow that exposes ambiguous or broken guidance.
3. Observe that the current guidance has no explicit end-of-workflow
   checkpoint or required submission result.

The current tracked skill ends with a passive instruction to create an issue
when a utility or skill problem is found. It does not require searching open
and closed issues, enforce the repo-graph/build-graph scope, require an issue
URL or actual submission error, or allow an explicit `no-report-warranted`
receipt. The tracked and installed copies also differ:

| Copy | Path | SHA-256 |
|---|---|---|
| Tracked | `.agents/skills/build-graph/SKILL.md` | `dacbc72d35ca918d5765b888f2960c24e4c8141c366185eed77209c8bc880ca3` |
| Installed | `/home/daniebo/.agents/skills/build-graph/SKILL.md` | `2c51a75013733725697a510a01d29c1abd091b4348866ead5dd1dbff984d1a6b` |

The baseline deliberately does not submit or close an issue. Release evidence
must include an open-and-closed duplicate search, one of the three typed
outcomes, and (after skill synchronization) matching checksums.

## Issue #2 — explicit-file update work is whole-project

Issue: [repo-graph update does not complete for a small changed-file set](https://github.com/bodangren/repo-graph/issues/2).

### Preserved reproduction

Against an existing graph for the reported TypeScript monorepo, run:

```bash
repo-graph update ./graph.db \
  packages/game-cartridges/src/puzzle-suitability.ts \
  packages/game-cartridges/src/puzzle-cutover-qc.ts \
  apps/advantage-games/src/app/qc/puzzle-qc-data.ts \
  apps/advantage-games/src/components/apk/LegacyPuzzleCartridgeQc.tsx \
  apps/advantage-games/tests/e2e/qc/legacy-puzzle-cartridges.spec.ts
```

The reported consumer had 3,465 indexed files and 89,943 nodes. The command
exceeded 900 seconds without output; the graph remained stale and did not
contain `LegacyPuzzleCartridgeQc`. The consumer repository is not available in
this checkout, so that exact wall-time failure remains an external-consumer
receipt rather than a locally rerun timeout.

### Local execution-path receipt

The current CLI path is:

```text
handleUpdate
  -> createProject(projectRoot)            # loads the project-wide source set
  -> runUpdate(dbPath, project, files)
     -> addRequestedSourceFiles
     -> scanProject(project)                # current implementation scans all loaded files
     -> persistSnapshotAtomically/persistGraph
```

Command used for the one-file control update:

```bash
cp /tmp/open_issue_remediation_baseline.db /tmp/open_issue_remediation_update_baseline.db
/usr/bin/time -v /tmp/fleet-bun-baseline-package/package/bin/bun \
  graphing-tools/repo-graph.ts update \
  /tmp/open_issue_remediation_update_baseline.db graphing-tools/contract.ts --json
```

Observed receipt:

| Measure | Value |
|---|---:|
| Requested files | 1 |
| Source files presented to `scanProject` | 60 |
| Result mode | `incremental` |
| `fallbackToFullScan` | `false` |
| `filesUpdated` / `filesDeleted` | `1` / `0` |
| Reported nodes deleted / inserted | `52` / `52` |
| Reported edges deleted / inserted | `77` / `77` |
| Wall time | 8.69 s |
| Maximum RSS | 632,600 KiB |
| Exit status | 0 |

The returned `incremental` label and one-file mutation counts are therefore
not a scan-work receipt: persistence still receives the complete project
snapshot. The update emitted no stage diagnostics on stderr, and its JSON
stdout contained only the legacy result fields. This is the normalized local
baseline for the Phase 2 architecture tests.

## Issue #3 — derived-node audit and excluded imports

Issue: [audit: fresh scans fail on unaudited route/field nodes and excluded local imports](https://github.com/bodangren/repo-graph/issues/3).

### Preserved reproduction

Against a consumer containing fields, routes, generated declarations, and CSS
imports, run:

```bash
build-graph scan ./ /tmp/fleet-commander.graph.db
build-graph audit /tmp/fleet-commander.graph.db --json
echo $?
```

The reported consumer receipt was 639 files, 5,248 nodes, and 7,071 edges.
The audit exited `1` despite zero missing files and zero stale symbols. It
reported 160 missing-target import edges (79 generated API declarations, 70
generated server declarations, 10 generated data-model declarations, and one
CSS import), plus 282 `field` and 154 `route` entries in
`unauditedSymbols`.

### Local minimal reproduction

The smallest source shape that preserves the current defect is:

```ts
// schema.ts
export const users = defineTable({ name: v.string(), slug: v.string() });

// app/api/lessons/route.ts
export function GET() { return new Response("ok"); }

// consumer.ts
import "./styles.css";
import "./_generated/api";
```

The source scanner and persistence layer were run against that temporary
fixture, followed by `runAudit(db, { json: true })`. The current result was:

| Finding | Count |
|---|---:|
| `missingFiles` | 0 |
| `staleSymbols` | 0 |
| `orphanEdges` | 1 (the CSS target) |
| `duplicateNodes` | 0 |
| `unauditedSymbols` | 3 (two fields, one route) |
| Exit code | 1 (`ExitCode.NotFound`) |

The local declaration file was included by its temporary TypeScript project,
so it became a file node; the missing generated-declaration behavior remains
preserved by the reported consumer reproduction above. Current source behavior
in `findStaleSymbols()` unconditionally discloses persisted fields/routes as
unsupported, and current orphan filtering still combines metadata checks with
path-name heuristics.

## Normalized graph comparison baseline

Incremental and clean full-scan receipts are equal only after canonicalizing
the following persisted surfaces:

| Surface | Compare | Normalize/ignore |
|---|---|---|
| `nodes` | All persisted columns, including package ownership and documentation | SQLite rowids and physical index identifiers |
| `edges` | Source, target, type, direction, weight, and canonicalized metadata | Row order; JSON object key order in metadata |
| `nodes_fts` | One indexed row per node and all indexed text | Internal FTS rowids and insertion order |
| `files` | Path, content hash, size, freshness status, node count, and errors | `indexed_at`; compare `modified_at` only with controlled fixture mtimes |
| `documentation` | Parsed version, description, params, returns, tags, and declaration form | JSON key order |
| `meta` | Schema version and project root; supplied commit SHA when held constant | `lastIndexedAt` and uncontrolled commit/timestamp values |

Rows are sorted by stable IDs/paths before comparison. The Phase 2 mutation
matrix must cover add, edit, documentation-only edit, rename, delete, import,
call, schema, and route changes. A result that matches only node/edge counts is
not a closure receipt.

## Baseline limitations

- The original five-file consumer timeout and the reported 639-file audit
  counts are recorded from issue #2/#3 because those consumer repositories are
  unavailable locally.
- The global executable is stale relative to this checkout; release smoke
  tests must use a rebuilt canonical binary before any issue is closed.
- No runtime implementation or Phase 2 test was changed to produce this
  receipt.
