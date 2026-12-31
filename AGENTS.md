# Agent Guidelines for repo-graph

## Versions

The Rust version of repo-graph is the only maintained version. The TypeScript version for Bun is
deprecated.

The Rust version is in `rust/`. Change behavior there, and test it with `cargo test` in `rust/`. The Bun version is in
`graphing-tools/`. It gets no updates, and it is not the reference for behavior.

## Measure Workflow

Load the `measure` skill and read `measure/index.md` before starting work.

This project includes `repo-graph` — the canonical CLI tool that builds a SQLite knowledge graph of the TypeScript codebase. **Use it.** It is much faster and more accurate than grepping for structural questions.

## Documentation Standards

Use JSDoc for all exported functions. Describe params and returns without repeating TypeScript types.

## Workflow Rules

### 1. Build the graph on first contact

When you start working on this project, check if `graph.db` exists. Scan only when it is missing:

```bash
test -f graph.db || repo-graph scan . ./graph.db
```

Queries refresh the graph before they answer, so do not run `update` after edits. Run `update` only before `verify` or
`diff`, which never write the graph. When a query says that the graph is out of date, run the `scan` command that it
names. Then ask again.

### 2. Query before you grep

For structural questions, **always query the graph first** instead of grepping. `explore` finds things. `impact`
follows their relationships.

| Instead of... | Query the graph |
|---------------|-----------------|
| `grep -r "function foo"` | `repo-graph explore ./graph.db foo` |
| "What uses this function?" | `repo-graph impact ./graph.db foo --direction callers` |
| "What does this module import?" | `repo-graph impact ./graph.db module.ts --direction out` |
| "How are these files connected?" | `repo-graph path ./graph.db A.ts B.ts` |

### 3. Inspect before editing exported symbols

Before modifying any **exported** function, class, interface, or schema, check its relationships to understand blast radius:

```bash

# The node with all its direct edges
repo-graph impact ./graph.db SymbolName --direction both

# Or just the callers
repo-graph impact ./graph.db SymbolName --direction callers

# Or just the edges into it
repo-graph impact ./graph.db SymbolName --direction in
```

> **Why:** This catches cross-file and cross-package dependencies that grep misses.

### 4. Use package filters in monorepos

This repo may contain multiple packages (e.g. `frontend/`, `convex/`). When querying, narrow scope with package filters:

```bash

# Only show frontend callers
repo-graph impact ./graph.db myHook --direction callers --from-package=frontend

# Only show convex dependencies
repo-graph impact ./graph.db myFunc --direction out --to-package=convex

# Cross-boundary analysis
repo-graph impact ./graph.db myFunc --direction out --from-package=frontend --to-package=convex
```

## Schema Reference

```sql
-- Key tables
nodes(id, type, name, file_path, line_start, line_end, summary, tags, package_id)
edges(id, source, target, type, metadata)
unresolved(source, type, expression, line, metadata)   -- names without a target
meta(key, value)   -- includes project_root
```

**Node types:** `file`, `function`, `class`, `interface`, `type_alias`, `schema`, `field`, `external`

**Edge types:** `contains`, `imports`, `extends`, `implements`, `calls`, `depends_on`, `has_field`, `references`, `renders`, `uses_hook`, `queries`, `mutates`

## Common Queries

```sql
-- Find schema tables and their fields
SELECT s.name AS table_name, f.name AS field_name
FROM nodes s
JOIN edges e ON e.source = s.id AND e.type = 'has_field'
JOIN nodes f ON f.id = e.target
WHERE s.type = 'schema';

-- Find React components and what they render
SELECT src.name AS component, tgt.name AS child
FROM edges e
JOIN nodes src ON src.id = e.source
JOIN nodes tgt ON tgt.id = e.target
WHERE e.type = 'renders';

-- Find all Convex API calls from frontend
SELECT n.name AS caller, e.type, e.target AS api
FROM edges e
JOIN nodes n ON n.id = e.source
WHERE e.type IN ('queries', 'mutates') AND n.package_id = 'frontend';
```
