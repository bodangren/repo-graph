# Audit, contracts, and import resolution

The Rust version of repo-graph is the only maintained version. The TypeScript version for Bun is
deprecated.

`repo-graph audit` compares a graph with the current source. A scan also records HTTP and environment contracts, and
how every import was resolved.

## Audit

Audit reads the current source for files already represented in the graph; it
does not require a full graph rescan. Field and route identities are derived
with the same extractor used by scanning, so supported `defineTable`, `z.object`,
supported object-schema (an exported object literal with `schema` in its name, or with a `z.` or `v.` value), and recognized route declaration forms are checked
directly against persisted IDs.

```bash
repo-graph audit ./graph.db
repo-graph audit ./graph.db --json
repo-graph audit ./graph.db --docs --json
```

In JSON output, `derivedNodes.current` contains supported field/route identities
that still exist, while removed or renamed identities appear in both
`derivedNodes.stale` and `staleSymbols`. `unauditedSymbols` and
`derivedNodes.unsupported` are reserved for source forms the shared extractor
does not support yet; each disclosure includes a reason. A supported field or
route must not be reported as unaudited. Unsupported disclosures remain
explicit audit findings, rather than being silently treated as current.

`--docs` adds exported/public JSDoc contract findings. Add `--include-internal`
when internal nodes should be included in that documentation audit.

## Contracts (HTTP and environment)

A scan also records two static dependency families. HTTP contract ids have the
form `http:<METHOD> <path>`. Route parameters written as `[id]`, `:id`, or
`${id}` normalize to `{}`. Env contract ids have the form `env:<NAME>`. A route
handler or an env-file write provides a contract. A `fetch(...)` call site or a
`process.env.NAME` read consumes it. The graph stores `provides` and `consumes`
edges with the source file and line in `edges.metadata`. These edge types stay
outside impact traversal, so `affected` and `impact` output does not change.

`repo-graph audit --json` adds a `contractOrphans` object. It holds `matched`,
`unresolved`, and four lists: `deadRoutes`, `unservedFetches`, `unreadEnvs`, and
`unsetEnvs`. Each orphan entry holds `kind`, `contractId`, `file`, and `line`.
Text output adds a `contract_orphans` table. A provider without a consumer is a
dead route or an unread env. A consumer without a provider is an unserved fetch
or an unset env. Dynamic fetch targets that cannot be normalized are counted as
`unresolved` and never listed as orphans. Their per-file counts sit under meta
key `contract_unresolved`. HTTP matching pairs exact canonical ids first, then
matches a literal fetch segment against a parameter route segment with the same
method and segment count. A graph without the contract-layer initialization
marker (written before contract tracking) reports `initialized: false` with a
diagnostic instead of partial orphan results; run a full scan to initialize.

Framework-called routes can be allowed in `build-graph.config.json` below the
project root:

```json
{"contracts": {"allow": ["http:GET /api/health", "http:POST /webhooks/example"]}}
```

Only dead-route orphans use the allow list. A missing or malformed config gives
an empty list.

Env writes come from `.env`, `.env.example`, `.env.local`, `turbo.json` `env`
and `globalEnv` lists and task-level `env` lists, docker-compose `environment`
sections, and `next.config` (`js`, `mjs`, `ts`) `env` keys. Only variable names
and source lines are stored. Env values are never read into the graph.
Discovery is project-root only. Nested env files are not providers. An env-file
edit alone does not refresh env contracts in a bounded update; run a full scan
for that change. `process.env["NAME"]` and destructured reads are not
extracted. A fetch whose request `method` cannot be resolved statically is
counted as unresolved. Only direct `fetch(...)` call sites are matched.
Wrapper calls, form posts, and external clients are outside the match set.
Contract checks are static dependency evidence. They are not a security check
and not a coverage proof.

Orphan output is not reliable for env contracts (next.config providers). Treat unset-env and unread-env results as advisory.

## Import resolution and actionability

Import edges persist a JSON metadata object in `edges.metadata`. Consumers and
audits must use this metadata instead of path-name heuristics:

| `resolution` | `actionability` | Meaning |
|---|---|---|
| `resolved-internal` | `non-actionable` | Target resolves to an indexed internal source file. |
| `intentionally-excluded` | `non-actionable` | Target is generated, declaration-only, non-TypeScript, or excluded by config. |
| `external` | `non-actionable` | Package or module is outside the indexed source set. |
| `unresolved` | `actionable` | A missing internal TypeScript target; `reason` is `missing-internal-target`. |
| `unresolved` | `non-actionable` | An unresolved module such as a package alias; `reason` is `unresolved-module`. |

The metadata vocabulary is `resolution`, `actionability`, optional
`specifier`, optional `targetPath`, and optional `reason`. Reasons are
`generated`, `declaration-only`, `non-typescript`, `excluded-by-config`,
`external-package`, `missing-internal-target`, and `unresolved-module`.
Generated Convex declarations and CSS imports therefore do not become
actionable orphan edges, while a genuinely missing internal target remains an
audit failure.

## Old command names

Old names still work, and each one writes a note that names its replacement.

| Old name | Use |
|---|---|
| `search <db> <query>` | `explore <db> <query> --depth 0` |
| `callers <db> <node>` | `impact <db> <node> --direction callers` |
| `deps <db> <node>` | `impact <db> <node> --direction in` |
| `deps <db> <node> --downstream` | `impact <db> <node> --direction out` |
| `inspect <db> <node>` | `impact <db> <node> --direction both` |
