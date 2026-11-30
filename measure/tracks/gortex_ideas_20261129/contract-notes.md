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

## Real-graph check

Date: 2026-11-30. Source tree: `/home/daniebo/Desktop/reading-advantage-monorepo`. All scans used the heavy-run wrapper. All queries opened the database read-only. No network call and no vulnerability probe ran. Paths below are relative to the project root. Env values and query strings are not recorded.

### Scan receipt and deviation

The planned command used `/tmp/opencode/repo-graph/monorepo-contracts.db` as the output:

```bash
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "cd /home/daniebo/Desktop/repo-graph && /usr/bin/time -v bun graphing-tools/repo-graph.ts scan /home/daniebo/Desktop/reading-advantage-monorepo /tmp/opencode/repo-graph/monorepo-contracts.db"
```

Five runs of that command exited 4 with `disk I/O error` inside atomic persistence. `strace` showed `pwrite64(...) = -1 EDQUOT (Disk quota exceeded)` on the temporary database file at offset 180895744. The `/tmp` tmpfs reports 3.3 GB free, but the user quota is exhausted by earlier scratch databases in `/tmp/opencode/repo-graph`. Setting `SQLITE_TMPDIR=/dev/shm` did not help: the temporary database itself lives beside the output path. No scratch file was deleted or moved.

The successful run wrote to `/dev/shm/monorepo-contracts.db` (16 GB free) and then used a symlink at the planned path. This is the one deviation from the task command. Symlink: `/tmp/opencode/repo-graph/monorepo-contracts.db -> /dev/shm/monorepo-contracts.db`.

```bash
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "cd /home/daniebo/Desktop/repo-graph && /usr/bin/time -v bun graphing-tools/repo-graph.ts scan /home/daniebo/Desktop/reading-advantage-monorepo /dev/shm/monorepo-contracts.db"
```

| Field | Baseline (`monorepo-final2.db`) | This scan | Delta |
|---|---:|---:|---:|
| Exit status | 0 | 0 | — |
| Wall time (`/usr/bin/time -v`) | 84.76 s | 93.64 s (1:33.64) | +8.88 s (+10.5 %) |
| Scanner elapsed time | 80.106 s (115.034 s on a loaded host) | 93.099 s | — |
| Max RSS | 3,077,496 KB (3.08 GB) | 3,029,560 KB (3.03 GB) | -47,936 KB (-1.6 %) |
| Nodes | 167,307 | 168,008 | +701 (+0.42 %) |
| Edges | 223,701 | 225,607 | +1,906 (+0.85 %) |

The host ran other heavy jobs during both scans. Wall time is not a controlled benchmark. The added 1,906 edges equal the 520 `provides` plus 1,386 `consumes` contract edges.

### Contract counts

Source: `audit --json` and read-only SQL on the scanned graph.

| Item | Count |
|---|---:|
| Contract nodes, HTTP (`http:`) | 488 |
| Contract nodes, env (`env:`) | 211 |
| Contract nodes, total | 699 |
| `provides` edges | 520 |
| `consumes` edges | 1,386 |
| Matched contracts, HTTP | 237 |
| Matched contracts, env | 2 |
| Matched contracts, total | 239 |
| Unresolved dynamic fetch targets | 127 (81 files) |

The audit reports orphan **entries**, not distinct contracts. One contract can own several provider or consumer sites.

| Orphan kind | Audit entries | Distinct contracts |
|---|---:|---:|
| `dead-route` | 241 | 225 |
| `unserved-fetch` | 33 | 26 |
| `unread-env` | 16 | 16 |
| `unset-env` | 859 | 193 |

The monorepo config has no `contracts.allow` list, so no dead route was suppressed. `audit --json` exited 1 because other issues and contract orphans exist. The new arrays sit under `contractOrphans` with `matched`, `unresolved`, `deadRoutes`, `unservedFetches`, `unreadEnvs`, and `unsetEnvs`. Each orphan entry has `kind`, `contractId`, `file`, and `line`. The rest of the JSON shape is unchanged.

Unresolved targets are counted per file under meta key `contract_unresolved`. The five largest counts are 8 in `services/worker/src/__tests__/health-server.test.ts`, 7 in `apps/reading-advantage/lib/classroom-utils.ts`, 5 in `apps/reading-advantage/components/questions/mc-question-card.tsx`, 5 in `apps/reading-advantage/components/questions/sa-question-card.tsx`, and 4 in `apps/reading-advantage/components/lesson/lesson-progress-bar.tsx`. These are dynamic fetch targets that the extractor cannot normalize.

### Five sample orphans per kind

`dead-route`:

1. `http:DELETE /api/admin/employees/{}/sessions` — `apps/accounts/app/api/admin/employees/[accountId]/sessions/route.ts`, line 17
2. `http:DELETE /api/licenses` — `apps/primary-advantage/app/api/licenses/route.ts`, line 228
3. `http:DELETE /api/upload/csv/cleanup` — `apps/primary-advantage/app/api/upload/csv/cleanup/route.ts`, line 8
4. `http:DELETE /api/v1/ai/insights/cache` — `apps/reading-advantage/app/api/v1/ai/insights/cache/route.ts`, line 20
5. `http:DELETE /api/v1/lesson/sentences/update/{}` — `apps/reading-advantage/app/api/v1/lesson/sentences/update/[sentenceId]/route.ts`, line 28

`unserved-fetch`:

1. `http:GET /__ping` — `apps/primary-advantage/tests/pwa/takeover.spec.ts`, line 53
2. `http:GET /__ping` — `apps/primary-advantage/tests/pwa/takeover.spec.ts`, line 54
3. `http:GET /api/students/me/lessons/{}/progress` — `apps/science-advantage/app/(student)/student/classes/[classId]/lessons/[lessonSlug]/page.tsx`, line 51
4. `http:GET /api/v1/articles/generate/custom-generate/user-generated` — `apps/reading-advantage/components/admin/article-creation.tsx`, line 424
5. `http:GET /api/v1/licenses` — `apps/reading-advantage/components/system/active-users.tsx`, line 147

`unread-env` (names only; values are not recorded):

1. `env:PGBOUNCER_AUTH_QUERY` — `docker-compose.yml`, line 60
2. `env:PGBOUNCER_AUTH_TYPE` — `docker-compose.yml`, line 58
3. `env:PGBOUNCER_AUTH_USER` — `docker-compose.yml`, line 59
4. `env:PGBOUNCER_BIND_ADDRESS` — `docker-compose.yml`, line 62
5. `env:PGBOUNCER_DATABASE` — `docker-compose.yml`, line 51

`unset-env`:

1. `env:A34_REQUIRE_SOURCES` — `apps/www-reading-advantage/src/lib/__tests__/primary-page-images.test.ts`, line 27
2. `env:A34_SOURCE_ROOT` — `apps/www-reading-advantage/src/lib/__tests__/primary-page-images.test.ts`, line 23
3. `env:A45_STORYTIME_SOURCE_ROOT` — `apps/www-reading-advantage/src/lib/__tests__/storytime-page-images.test.ts`, line 12
4. `env:ACCESS_KEY` — `apps/primary-advantage/app/api/schools/ranking/__tests__/route.test.ts`, line 60
5. `env:ACCESS_KEY` — `apps/primary-advantage/app/api/schools/ranking/__tests__/route.test.ts`, line 66

### Source read of three orphans per kind

"Real" means the static source confirms no matching provider or consumer in the scanned graph. A false positive means a real dependency exists but the matcher missed it.

| Kind | Sample | Source evidence | Verdict |
|---|---|---|---|
| dead-route | `http:DELETE /api/admin/employees/{}/sessions` | `apps/accounts/app/accounts-console.tsx:236` calls `jsonRequest(..., "DELETE", ...)` with that path. | False positive. The wrapper is not a `fetch()` call site. |
| dead-route | `http:DELETE /api/licenses` | Fetch sites at `license-table.tsx:68,246` use GET; the delete at line 309 uses `/api/licenses/${id}`. DELETE on the bare path appears only in a route test. | Real by static evidence. |
| dead-route | `http:DELETE /api/upload/csv/cleanup` | The only direct call is a `new Request(...)` in `app/api/upload/csv/cleanup/__tests__/route.test.ts:25`. | Real by static evidence. |
| unserved-fetch | `http:GET /__ping` | `takeover.spec.ts:53-54` fetches the path. No route node holds `__ping`. | Real by static evidence. |
| unserved-fetch | `http:GET /api/students/me/lessons/{}/progress` | Route `GET /api/students/:studentId/lessons/:lessonId/progress` exists in the same app. The fetch uses the literal `me` where the route uses a parameter. | False positive. Literal segments do not match parameter segments. |
| unserved-fetch | `http:GET /api/v1/articles/generate/custom-generate/user-generated` | `.../user-generated/route.ts:26` exports `GET`. The graph has the contract node and the consuming fetch, but no provider edge from that route file. | False positive. Route extraction missed an exported arrow-function handler. |
| unread-env | `env:PGBOUNCER_AUTH_QUERY` | `docker-compose.yml:60` writes the name. No `process.env` read carries it. | Real by static evidence. |
| unread-env | `env:PGBOUNCER_AUTH_TYPE` | `docker-compose.yml:58` writes the name. No `process.env` read carries it. | Real by static evidence. |
| unread-env | `env:PGBOUNCER_AUTH_USER` | `docker-compose.yml:59` writes the name. No `process.env` read carries it. | Real by static evidence. |
| unset-env | `env:A34_REQUIRE_SOURCES` | `primary-page-images.test.ts:27` reads `process.env.A34_REQUIRE_SOURCES`. No provider exists in the project env files. | Real by static evidence. |
| unset-env | `env:A45_STORYTIME_SOURCE_ROOT` | `storytime-page-images.test.ts:12` reads the name. No provider exists. | Real by static evidence. |
| unset-env | `env:ACCESS_KEY` | `schools/ranking/__tests__/route.test.ts:60` reads the name. No provider exists. | Real by static evidence. |

### Sampled accuracy

- Orphan samples: 12 distinct contracts, 3 per kind. False positives: 3 (one `dead-route`, two `unserved-fetch`). Sampled false-positive rate: **25.0 %** (3/12).
- `unserved-fetch` sample rate: **66.7 %** (2/3). `dead-route` sample rate: **33.3 %** (1/3). Both exceed the 30 % threshold from the task. `unread-env` and `unset-env` samples have 0 false positives (0/3 each).
- Ordinary local dependency cases: 3 matched route-to-fetch pairs checked. `DELETE /api/classes/{classId}` against `class-detail-header.tsx:66`, `DELETE /api/licenses/[id]` against `license-table.tsx:309`, and `DELETE /api/v1/articles/[article_id]` against `article-actions.tsx:35`. All 3 match in path and method. Wrong match rate in that sample: 0 % (0/3).

### Findings and limitations

- Wrong dependency matches exist. The two `unserved-fetch` misses come from a literal `me` that should match a parameter segment, and from a route file whose exported arrow-function `GET` is not extracted as a route provider. The `dead-route` miss comes from a `jsonRequest` wrapper that the matcher does not follow.
- The sampled rates above describe 12 sampled contracts, not the whole graph. No full-graph accuracy measurement was run.
- The task response to a rate above 30 % is one Green fix, or allow-list entries plus a tech-debt row. Implementation is out of scope here. A tech-debt row in `measure/tech-debt.md` records the finding. Allow-list entries would live in the scanned project's `build-graph.config.json`, which is outside this repository.
- Env-write discovery is project-root only. Nested `.env` files are not providers. Env-file edits alone do not refresh env contracts in a bounded update.
- `process.env["NAME"]` and destructured env reads are not extracted. A dynamic `method` option falls back to GET.
- The contract layer proves static dependency shape only. It is not a security check and not a coverage proof. A route can have another caller through a wrapper, a form, or an external client. An env read can be set outside the repository.
- The planned output path is a symlink to `/dev/shm` because of the tmpfs user quota. The symlink and the `/dev/shm` database are scratch artifacts, not committed files.

### Remediation (2026-11-30, Review A 192fb07)

- Fixed in the Green remediation round: literal fetch segments now match parameter route segments with the same method and segment count at audit time (F1); exported arrow route handlers are extracted as providers with file and line (F2); quoted-key and literal-template method forms resolve, and unknown method forms count as unresolved instead of claiming GET (F3); turbo task-level `env` lists and `next.config.ts` provide env contracts (F4); a graph without the contract-layer initialization marker reports `initialized: false` with a diagnostic instead of partial orphan results (F5).
- Still open: general wrapper resolution (F6, tech-debt row), the env-only update limitation, and the dynamic extraction limits listed above. The real-graph counts in this note predate the remediation and were not re-run in this role.

### Real-graph re-check after remediation (2026-11-30, R2)

This re-check runs the same static scan on the same source tree after Green fixed F1-F5. It adds evidence only. It does not change the original Real-graph check above, and it does not make a new acceptance claim. All database reads were read-only. No network call and no vulnerability probe ran. Env values, secrets, and query strings are not recorded.

#### Scan receipt

The exact task command used `/tmp/opencode/repo-graph/monorepo-contracts-r2.db` as its output:

```bash
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c 'cd /home/daniebo/Desktop/repo-graph && /usr/bin/time -v bun graphing-tools/repo-graph.ts scan /home/daniebo/Desktop/reading-advantage-monorepo /tmp/opencode/repo-graph/monorepo-contracts-r2.db'
```

That run exited 4. The scanner reached persistence, then printed `disk I/O error`. This matches the documented failure mode: the atomic temporary database sits beside the output path, and the `/tmp` user quota is exhausted. No scratch file was deleted or moved.

The successful run wrote the database to `/dev/shm/monorepo-contracts-r2.db` (14 GB free) and used a symlink at the required path. This is the one deviation. Symlink: `/tmp/opencode/repo-graph/monorepo-contracts-r2.db -> /dev/shm/monorepo-contracts-r2.db`.

```bash
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "cd /home/daniebo/Desktop/repo-graph && /usr/bin/time -v bun graphing-tools/repo-graph.ts scan /home/daniebo/Desktop/reading-advantage-monorepo /dev/shm/monorepo-contracts-r2.db"
```

| Field | Prior scan | This scan | Delta |
|---|---:|---:|---:|
| Exit status | 0 | 0 | — |
| Wall time (`/usr/bin/time -v`) | 93.64 s | 147.89 s (2:27.89) | +54.25 s (+57.9 %) |
| Scanner elapsed time | 93.099 s | 147.087 s | +53.988 s |
| Max RSS | 3,029,560 KB | 3,055,948 KB | +26,388 KB (+0.87 %) |
| Nodes | 168,008 | 168,064 | +56 (+0.03 %) |
| Edges | 225,607 | 225,669 | +62 (+0.03 %) |

The host ran other heavy jobs. The job used 166.73 s user and 22.04 s system time over 147.89 s wall time. Wall time is not a controlled benchmark.

#### Contract counts

Source: `audit --json` and read-only SQL on the scanned graph. The contract-layer initialization marker is present with value `1`; audit reports `initialized: true`.

| Item | Prior scan | This scan | Delta |
|---|---:|---:|---:|
| Contract nodes, HTTP (`http:`) | 488 | 511 | +23 |
| Contract nodes, env (`env:`) | 211 | 212 | +1 |
| Contract nodes, total | 699 | 723 | +24 |
| `provides` edges | 520 | 554 | +34 |
| `consumes` edges | 1,386 | 1,382 | -4 |
| Matched contracts, HTTP (exact) | 237 | 245 | +8 |
| Matched contracts, env (exact) | 2 | 3 | +1 |
| Matched contracts, exact total | 239 | 248 | +9 |
| Matched contracts, audit total (with pattern credits) | 239 | 252 | +13 |
| Unresolved dynamic fetch targets | 127 (81 files) | 131 (85 files) | +4 (+4 files) |

Exact matched contracts are distinct contract nodes with at least one `provides` and one `consumes` edge. The audit total also credits consumers matched to a provider route pattern in the second pass.

Five largest per-file unresolved counts: 8 in `services/worker/src/__tests__/health-server.test.ts`, 7 in `apps/reading-advantage/lib/classroom-utils.ts`, 5 in `apps/reading-advantage/components/questions/mc-question-card.tsx`, 5 in `apps/reading-advantage/components/questions/sa-question-card.tsx`, and 4 in `apps/reading-advantage/components/lesson/lesson-progress-bar.tsx`. These match the prior check.

Orphan counts are audit entries, not distinct contracts. One contract can own several provider or consumer sites.

| Orphan kind | Audit entries, prior | Audit entries, this scan | Distinct contracts, prior | Distinct contracts, this scan |
|---|---:|---:|---:|---:|
| `dead-route` | 241 | 264 | 225 | 248 |
| `unserved-fetch` | 33 | 16 | 26 | 14 |
| `unread-env` | 16 | 17 | 16 | 17 |
| `unset-env` | 859 | 857 | 193 | 192 |

The `dead-route` rise follows F2. More exported arrow handlers are now extracted as providers. The `unserved-fetch` drop follows F1 and F2. The monorepo config still has no `contracts.allow` list, so no dead route was suppressed. `audit --json` exited 1 because other issues and contract orphans exist.

#### Static sample accuracy and earlier cases

Twelve distinct contracts from the prior orphan sample were re-checked against the new graph. Three ordinary matched dependency cases were re-checked. Status comes from provider and consumer edges in the new graph and from the audit orphan lists.

| Sample | Prior verdict | This scan | Resolution |
|---|---|---|---|
| `http:DELETE /api/admin/employees/{}/sessions` | false positive, `jsonRequest` wrapper | still `dead-route`, one provider, no consumer | Not resolved. F6 is still open. |
| `http:GET /api/students/me/lessons/{}/progress` | false positive, literal `me` | no orphan; provider pattern `http:GET /api/students/{}/lessons/{}/progress` credits the consumer | Resolved by F1. |
| `http:GET /api/v1/articles/generate/custom-generate/user-generated` | false positive, arrow handler | no orphan; one provider at `route.ts:26`, one consumer | Resolved by F2. |
| `http:DELETE /api/licenses` | real | still `dead-route`, provider only | Unchanged. |
| `http:DELETE /api/upload/csv/cleanup` | real | still `dead-route`, provider only | Unchanged. |
| `http:GET /__ping` | real | still `unserved-fetch`, consumer only | Unchanged. |
| `env:PGBOUNCER_AUTH_QUERY` | real | still `unread-env`, provider only | Unchanged. |
| `env:PGBOUNCER_AUTH_TYPE` | real | still `unread-env`, provider only | Unchanged. |
| `env:PGBOUNCER_AUTH_USER` | real | still `unread-env`, provider only | Unchanged. |
| `env:A34_REQUIRE_SOURCES` | real | still `unset-env`, consumer only | Unchanged. |
| `env:A45_STORYTIME_SOURCE_ROOT` | real | still `unset-env`, consumer only | Unchanged. |
| `env:ACCESS_KEY` | real | still `unset-env`, 15 consumers, no provider | Unchanged. |

Source re-read confirms the remaining wrapper case. `apps/accounts/app/accounts-console.tsx:236` still calls `jsonRequest(...)` with the DELETE path. The scanner does not follow wrapper calls.

Ordinary application dependency cases: all three previously matched pairs still match with the same method and path.

| Contract | Consumer site | Provider site | Result |
|---|---|---|---|
| `http:DELETE /api/classes/{}` | `class-detail-header.tsx:66` | `app/api/classes/[classId]/route.ts:96` | matched |
| `http:DELETE /api/licenses/{}` | `license-table.tsx:309` | `app/api/licenses/[id]/route.ts:210` | matched |
| `http:DELETE /api/v1/articles/{}` | `article-actions.tsx:35` | `app/api/v1/articles/[article_id]/route.ts:33` | matched |

Wrong match rate in that ordinary sample: 0 % (0/3), unchanged from the prior check.

Sampled false positives fell from 3/12 (25.0 %) to 1/12 (8.3 %). `unserved-fetch` fell from 2/3 (66.7 %) to 0/3. `dead-route` stays at 1/3 (33.3 %) and remains above the 30 % task threshold. `unread-env` and `unset-env` stay at 0/3 each. These rates describe the same 12 sampled contracts. No full-graph accuracy measurement was run.

#### Limitations

- General wrapper resolution (F6) is still open. The remaining `dead-route` false positive comes from `jsonRequest`. It keeps the `dead-route` sample rate above the threshold. A debt row for this limitation is already in `measure/tech-debt.md` (2026-11-30, contract orphan audit misses wrapper calls).
- Unresolved dynamic fetch targets rose to 131. They stay out of orphan lists by design.
- The contract layer proves static dependency shape only. It is not a security check and not a coverage proof. This note makes no comprehensive security or coverage claim.
- Env-write files are read at scan time only. A bounded update does not refresh env contracts after an env-file edit.
- `process.env["NAME"]`, destructured env reads, and wrapper calls are not extracted. Query strings and env values are not recorded.
- The symlink and the `/dev/shm` database are scratch artifacts. They are not committed files.
- No acceptance claim is made here. This section records evidence only.

### Remediation round 2 (2026-11-30, Review A 6dad0c9)

- The static method classification now reads the complete options property list of a fetch call. A spread or an accessor `method` property can replace the method, so the method is ambiguous. An ambiguous method counts as unresolved and never claims a GET dependency.
- An ordinary next.config env key may use single quotes, double quotes, or no quotes. The key line is the provider line. A config value never names a key.
- Every turbo.json list entry keeps its own source line. A name declared in two lists keeps two provider locations.
- The earlier limitation above, that a dynamic `method` option falls back to GET, no longer holds after the first remediation round.
- The commit is `ba17e0f87300a29b579bb62d7150307bfe9cd31a`. The regression tests are in `graphing-tools/contract-remediation-r2.test.ts`. Six assertions fail before that commit and pass after it.
- No monorepo scan ran in this round. The counts above predate this fix.
- No acceptance claim is made here. This section records evidence only.

---

## Status after the F8 review

Orphan output is not reliable for env contracts (next.config providers). Treat unset-env and unread-env results as advisory.

## Text for the Measure skill (the Measure session wires it)

**New-track planning.** When a phase plan a change to a route handler or an env variable, add a contract step to the pre-edit inspect. Query the contract node with `repo-graph query <db> "SELECT id FROM nodes WHERE type='contract' AND id='http:<METHOD> <path>'"` or `id='env:<NAME>'`. Then read the `provides` and `consumes` edges for file and line. The contract layer adds HTTP and env edges to the blast radius for that phase. Use the result as dependency review evidence only. A contract check is not a security check and not a coverage proof.

**Review.** When a diff deletes or renames a route or an env write, run `repo-graph audit <db> --json` and read `contractOrphans`. A contract orphan introduced by the diff is a finding. Rate it High when a consumer has no provider, because code still calls a route or reads an env with no static provider. A provider with no consumer is a lower-severity finding. Check `contracts.allow` in `build-graph.config.json` before reporting a framework-called route. Record the audit key and the orphan entry in the review artifact. Treat the check as static dependency evidence. Verify wrappers, external clients, and out-of-repo env settings by reading source.
