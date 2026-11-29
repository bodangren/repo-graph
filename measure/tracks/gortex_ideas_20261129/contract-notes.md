# Contract layer notes

## Baseline

Source: `/tmp/opencode/repo-graph/monorepo-final2.db`.
Access: read-only via `bun:sqlite`. No scan and no database write.
Graph metadata: `project_root=/home/daniebo/Desktop/reading-advantage-monorepo`, `schemaVersion=2.0.0`, `lastIndexedAt=1795953425717` (2026-11-29). File mtime: 2026-11-29 18:57.

### Definition of counted items

- Route node: a row in `nodes` with `type='route'`.
- Route path: the `name` of a route node, split at the first space. `name` has the form `<METHOD> <path>`. Only the path part is used.
- Fetch URL literal: the metadata of a `calls` edge is a JSON object with an `expression` string. The expression contains `fetch(` followed by optional whitespace and a quote (`"`, `'`, or a backtick). The text up to the matching quote is the literal. Query strings and fragments are removed before comparison.
- Match: a fetch path matches a route path by plain string equality, or because one string starts with the other. No HTTP method check and no path-parameter normalisation.

### Exact queries and extraction

SQL run through `bun:sqlite` (readonly):

```sql
-- Route node count
SELECT count(*) AS n FROM nodes WHERE type='route';

-- Candidate call edges; metadata holds the expression string
SELECT id, source, target, metadata
FROM edges
WHERE type='calls' AND metadata LIKE '%fetch%';

-- Route names, used to build the distinct route-path set
SELECT name FROM nodes WHERE type='route';
```

JavaScript extraction applied to the candidate rows (no SQL writes):

```ts
const FETCH_RE = /fetch\(\s*(["'`])([\s\S]*?)\1/;
for (const row of candidateRows) {
  const expr = JSON.parse(row.metadata).expression ?? ""; // string
  const m = FETCH_RE.exec(expr);
  if (!m) continue;                       // no fetch URL literal
  const path = m[2].split("?")[0].split("#")[0]; // drop query and fragment
  // compare path with every distinct route path:
  // equality, path.startsWith(route), or route.startsWith(path)
}
```

Match rule in code: `url === R || url.startsWith(R) || R.startsWith(url)`, for `R` in the distinct route-path set.

### Counts

| Item | Count |
|---|---:|
| Route nodes (`type='route'`) | 747 |
| Distinct route paths (from node names) | 557 |
| All `calls` edges | 137,705 |
| `calls` edges with non-null metadata | 137,404 |
| `calls` edges with `metadata LIKE '%fetch%'` | 957 |
| `calls` expressions containing `fetch(` | 69 |
| Fetch URL string literals counted (the baseline set) | 65 |
| `fetch(` with a non-literal target (excluded as unresolved) | 4 |
| Fetch literals matched by equality or prefix | 48 |
| Fetch literals unmatched | 17 |

Match breakdown of the 48 matched literals: 30 by equality, 18 because the URL path starts with a route path, 0 because a route path starts with the URL path.

### Five sample unmatched fetch URLs

All 17 unmatched edges use a dynamic base variable. They yield three distinct path forms. Query strings are removed, so no query value or credential appears here.

1. `${endpointBase}/laq` (edge id 97347)
2. `${endpointBase}/laq` (edge id 97348)
3. `${endpointBase}/mcq` (edge id 97650)
4. `${endpointBase}/mcq` (edge id 97626; raw literal had a `_t` query, stripped)
5. `${endpointBase}/sa` (edge id 97888)

### Five ordinary sample paths (matched, clean literals)

1. `/api/auth/mode`
2. `/api/teachers`
3. `/api/schools`
4. `/api/v1/apk/complete`
5. `/api/v1/quest/heartbeat`

### Limitations

- The baseline counts only `fetch` calls with a literal first argument. Four `fetch(` sites use a variable (`fetch(url)`, `fetch(this.base + path)`) and are excluded as unresolved.
- Template literals keep `${...}` in the path. They cannot equal a `:param` route by plain string. They may still match by prefix.
- Query strings and fragments are removed before matching. This drops credentials or tokens carried in a query string, by design.
- Route paths are deduplicated (557 distinct paths for 747 nodes). Duplicate paths across apps do not inflate the match count.
- HTTP method is not compared. A fetch literal that matches a route path may still use a different method.
- Only `fetch` is in scope. Other HTTP clients in call-edge metadata are not counted in this baseline.
- Stored `expression` strings are truncated at a fixed length. The URL literal sits near `fetch(`, so truncation does not hide the counted literal.
- No scan was run and no database file was changed. Counts reflect the 2026-11-29 snapshot only.

---
