# `verify`: check a change to an exported symbol

The Rust version of repo-graph is the only maintained version. The TypeScript version for Bun is
deprecated.

Check one exported symbol before a commit. The verb resolves a function, class, interface, or type alias. It lists callers to depth 3 from the reach table, or from BFS when the table is missing. It classifies the change as `additive`, `breaking`, or `none`. It reports direct callers in files that are not in `--changed` or `--diff`. It then evaluates the guard rules. The verb never writes to the database. For a symbol in a `.env*` file, a note takes the place of the reason, because a reason can quote the source.

```bash
repo-graph verify <db> <symbol> [--new-sig <signature> | --diff <git-ref>] \
  [--changed <file>...] [--file <path>] [--guards <path>] [--depth N] [--json]
```

`--new-sig` takes a function signature such as `(a: number, b?: string) => number`. `--diff <ref>` compares the working tree with a git ref and supplies the changed files. `--file` chooses one symbol when a name is ambiguous. `--depth N` defaults to 3.

Verify reuses the [common exit codes](../README.md#exit-codes) with verb-specific meanings:

| Code | Meaning for `verify` |
|------|----------------------|
| `0` | Pass — additive, or breaking with every direct caller changed, and all guards pass. The only exit code that allows a commit |
| `1` | Fail verdict — an uncovered direct caller or implementor, or a failed guard. With the JSON error object, a missing database |
| `2` | No verdict could be established — usage error, unknown symbol, ambiguity, unknown baseline, stale file, bad guard file, failed git diff, or type consumers that can be missing from the graph. Never a pass |

With `--json`, stdout is one JSON object with these stable keys:

```json
{
  "symbol": "normalizeRole",
  "file": "./apps/primary-advantage/lib/authorization.ts",
  "change": "breaking",
  "callers": [{"file": "./src/a.ts", "symbol": "caller", "depth": 1}, {"file": "./src/c.ts", "symbol": "indirect", "depth": 2}],
  "uncovered": [{"file": "./src/a.ts", "symbol": "caller", "depth": 1}],
  "uncoveredTransitive": [{"file": "./src/c.ts", "symbol": "indirect", "depth": 2}],
  "guards": [{"id": "auth-pair", "kind": "co-change", "pass": true}],
  "verdict": "fail",
  "freshness": {"stale": [], "missing": [], "checkedAt": 1795953425717}
}
```

A usage error emits `{"error": "..."}`. An ambiguous name adds a `candidates` array.

The verdict is `pass`, `fail`, or `unknown`. An `unknown` verdict means that the graph cannot show all consumers of a breaking change to a class, interface, or type alias. It applies in three cases:

- The graph holds no consumer of the declaration.
- A `.d.ts` file holds the declaration.
- A `uses_type` row has the name of the declaration.

In the last two cases, an uncovered direct consumer still gives `fail`. The JSON adds a `message` field: `not all type consumers are in the graph: coverage unknown. Check the type consumers with the compiler (tsc --noEmit)`. The exit code is 2.

The safe call is `repo-graph verify <db> <symbol> --diff <pre-edit-commit-sha> --json`. Only exit 0 allows the commit. Exit 2 is never a pass.

Verify classifies by text. It reports `additive` or `none` only when it can show that every old use stays valid. All other changes are `breaking`. Additive changes are: a new optional trailing parameter or default value, a new export, an interface that gains an optional member, a type literal that gains an optional property, a wider parameter type, and a narrower return type. The rest of the declaration must be unchanged. Breaking changes include: a wider return type (a caller can assign the result to the old type), a changed generic or overload set, a removed return annotation, a class that gains a member, and a wider type alias. `none` means that the declaration is identical after comment and whitespace normalization; for a function with a return annotation, only the signature counts. A TypeScript-compiler assignability check is the full fix.

The verdict uses direct callers, type users, implementors, and extenders (depth 1). A direct caller outside the changed set is in `uncovered`. Callers at depth 2 and deeper outside the changed set are in `uncoveredTransitive` as possible impact. They never change the exit code. `callers` lists every caller to `--depth`. A declaration with a `uses_type`, `implements`, or `extends` edge to the changed symbol is a direct caller.

With `--new-sig`, the old declaration comes from git HEAD (or from the graph signature column when a scan stores one). The edited working tree is never the old declaration. When git has no copy and the file changed after the scan, verify exits 2 with `old signature unknown: use --diff <ref>`. A stale file outside the changed set also gives exit 2 and advises `repo-graph update`. The defining file always counts as changed.

`--diff` resolves the ref once to a commit sha with `git rev-parse`. A range, a leading dash, or a ref that is not a commit gives exit 2. Only exported declarations can be verified. `--file` takes the exact path of the defining file, not a suffix. Paths are canonical: `./`, `..`, backslashes, and symlinks resolve to one real path.

The command line is strict. An unknown option, an extra positional, a missing value, a flag given as a value, a repeated option, or the `--flag=value` form gives exit 2 before the database opens. With `--json` the error is one JSON object. A missing database file gives exit 1 with `Database not found`.

Guard rules live in `<db-dir>/verify-guards.json` by default. `--guards <path>` overrides the location. The file has one `rules` array:

```json
{
  "rules": [
    {"id": "pair-auth", "kind": "co-change", "when": "src/auth.ts", "require": ["src/session.ts", "src/**/auth.ts"]},
    {"id": "no-ui-to-db", "kind": "boundary", "when": "src/ui/**", "deny": "src/db/**"}
  ]
}
```

Each rule needs a text `id` and a `kind` of `co-change` or `boundary`. `when`, `require`, and `deny` take one glob or an array of globs. `co-change` passes when no changed file matches `when`, or when a changed file matches `require`. `boundary` fails when a changed file matches `when` and `deny`, and an impact edge joins the two sets. Paths match relative to the project root when they sit inside it. Verify prints each rule as pass or fail. A `boundary` rule reads edges of the scanned graph. It cannot see a new edge in a pending edit.

## Old command names

Old names still work, and each one writes a note that names its replacement.

| Old name | Use |
|---|---|
| `search <db> <query>` | `explore <db> <query> --depth 0` |
| `callers <db> <node>` | `impact <db> <node> --direction callers` |
| `deps <db> <node>` | `impact <db> <node> --direction in` |
| `deps <db> <node> --downstream` | `impact <db> <node> --direction out` |
| `inspect <db> <node>` | `impact <db> <node> --direction both` |
