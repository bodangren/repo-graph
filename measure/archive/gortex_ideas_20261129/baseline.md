# Phase 1 Baseline

Date: 2026-11-29

Source revision: `e819ab3`

Source checkout: `/home/daniebo/Desktop/repo-graph`

Target checkout: `/home/daniebo/Desktop/reading-advantage-monorepo`

Database: `/tmp/opencode/repo-graph/monorepo-baseline.db`

Measured before the reach table; repeat after Green.

## Scan receipt

The full scan ran under the heavy-run lock.

```bash
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "cd /home/daniebo/Desktop/repo-graph && /usr/bin/time -v bun graphing-tools/repo-graph.ts scan /home/daniebo/Desktop/reading-advantage-monorepo /tmp/opencode/repo-graph/monorepo-baseline.db > /tmp/opencode/repo-graph/baseline-scan.log 2>&1"
```

| Field | Result |
| --- | ---: |
| Exit status | 0 |
| Wall time | 84.76 s |
| Scanner elapsed time | 80.106 s |
| Maximum RSS | 3,077,496 KiB |
| Nodes | 167,307 |
| Edges | 223,701 |

The readonly database count matched the scan output.

```bash
bun -e 'import { Database } from "bun:sqlite"; const db = new Database("/tmp/opencode/repo-graph/monorepo-baseline.db", { readonly: true }); const nodes = db.query("SELECT COUNT(*) AS count FROM nodes").get(); const edges = db.query("SELECT COUNT(*) AS count FROM edges").get(); console.log(JSON.stringify({ nodes: nodes.count, edges: edges.count })); db.close();'
```

The scan log is `/tmp/opencode/repo-graph/baseline-scan.log`. No fallback database was needed. `heavy-run` emitted two null-byte command-substitution warnings. The scan returned exit status 0.

## Query commands

Each command used the source checkout. No command used the installed binary.

```bash
bun graphing-tools/repo-graph.ts impact /tmp/opencode/repo-graph/monorepo-baseline.db /home/daniebo/Desktop/reading-advantage-monorepo/packages/domain/src/db-contract.ts --json
bun graphing-tools/repo-graph.ts impact /tmp/opencode/repo-graph/monorepo-baseline.db /home/daniebo/Desktop/reading-advantage-monorepo/apps/reading-advantage/components/ui/button.tsx --json
bun graphing-tools/repo-graph.ts affected /tmp/opencode/repo-graph/monorepo-baseline.db /home/daniebo/Desktop/reading-advantage-monorepo/packages/domain/src/db-contract.ts --json
bun graphing-tools/repo-graph.ts affected /tmp/opencode/repo-graph/monorepo-baseline.db /home/daniebo/Desktop/reading-advantage-monorepo/apps/reading-advantage/components/ui/button.tsx --json
bun graphing-tools/repo-graph.ts affected /tmp/opencode/repo-graph/monorepo-baseline.db /home/daniebo/Desktop/reading-advantage-monorepo/packages/domain/src/db-contract.ts /home/daniebo/Desktop/reading-advantage-monorepo/apps/reading-advantage/components/ui/button.tsx --json
```

The timing harness used this command.

```bash
bun -e "$(cat /tmp/opencode/repo-graph/query-timing.js)"
```

The harness measured wall time with `performance.now()` around `Bun.spawnSync()`. Each query ran in a separate Bun process. Timing includes process startup and JSON output. The harness inserted no warm-up runs. The token proxy equals output bytes divided by four.

## Results

All five runs of each query returned exit status 0. Byte counts were identical across the five runs of each query.

| Query | Run 1 (ms) | Run 2 (ms) | Run 3 (ms) | Run 4 (ms) | Run 5 (ms) | Median (ms) | JSON bytes | Bytes / 4 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| impact `db-contract.ts` | 1427.02 | 1402.37 | 1403.12 | 1410.65 | 1354.97 | 1403.12 | 182,119 | 45,529.75 |
| impact `button.tsx` | 707.72 | 754.11 | 736.23 | 763.00 | 788.39 | 754.11 | 196,104 | 49,026.00 |
| affected `db-contract.ts` | 263.14 | 276.47 | 257.35 | 261.10 | 260.26 | 261.10 | 105,650 | 26,412.50 |
| affected `button.tsx` | 239.33 | 258.37 | 258.66 | 238.18 | 233.90 | 239.33 | 227,631 | 56,907.75 |
| affected both files | 286.14 | 265.02 | 287.29 | 275.00 | 251.96 | 275.00 | 333,213 | 83,303.25 |

The raw timing record is `/tmp/opencode/repo-graph/query-timings.json`.

## Timing note

The first harness attempt stopped on run 3 of `impact db-contract.ts`. Bun could not resolve `@ts-morph/common`. A direct query passed before the complete second attempt. The table reports only the complete second attempt.

## After the reach table

Source revision: commit `cd36b5d`. The reach change is commit `d977754d48dbe46bc8db9dbfca0c622c6f764fec`.

Database: `/tmp/opencode/repo-graph/monorepo-final.db`.

### Scan receipt

The full scan ran under the heavy-run lock with the committed code.

```bash
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "cd /home/daniebo/Desktop/repo-graph && /usr/bin/time -v bun graphing-tools/repo-graph.ts scan /home/daniebo/Desktop/reading-advantage-monorepo /tmp/opencode/repo-graph/monorepo-final.db > /tmp/opencode/repo-graph/final-scan.log 2>&1"
```

| Field | Before | After |
| --- | ---: | ---: |
| Exit status | 0 | 0 |
| Wall time | 84.76 s | 89.79 s |
| Scanner elapsed time | 80.106 s | 89.084 s |
| Maximum RSS | 3,077,496 KiB | 3,028,288 KiB |
| Nodes | 167,307 | 167,307 |
| Edges | 223,701 | 223,701 |
| Reach rows | 0 (no reach table) | 712,060 |
| Database size | 340,537,344 bytes | 1,039,654,912 bytes |

The scan log is `/tmp/opencode/repo-graph/final-scan.log`. `heavy-run` emitted two null-byte command-substitution warnings. The scan returned exit status 0. The database grew to 3.05 times the baseline size. The node count and edge count did not change.

### Query timing receipt

The harness used the same method as the baseline. The harness file is `/tmp/opencode/repo-graph/query-timing-final.js`.

```bash
bun -e "$(cat /tmp/opencode/repo-graph/query-timing-final.js)"
```

| Query | Before median (ms) | After median (ms) | After / before | Before bytes | After bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| impact `db-contract.ts` | 1403.12 | 979.77 | 0.698 | 182,119 | 182,119 |
| impact `button.tsx` | 754.11 | 538.70 | 0.714 | 196,104 | 196,104 |
| affected `db-contract.ts` | 261.10 | 267.40 | 1.024 | 105,650 | 105,650 |
| affected `button.tsx` | 239.33 | 298.51 | 1.247 | 227,631 | 227,631 |
| affected both files | 275.00 | 308.46 | 1.122 | 333,213 | 333,213 |

The raw timing record is `/tmp/opencode/repo-graph/query-timings-final.json`. All 25 runs returned exit status 0. Byte counts were identical across the five runs of each query.

### Equivalence receipt

The copy `/tmp/opencode/repo-graph/final-nobfs.db` is a byte copy of the final database with the `reach` table dropped. The code then uses the BFS. The harness removed only `freshness.checkedAt` before each comparison. The harness file is `/tmp/opencode/repo-graph/equivalence-final.js`.

```bash
bun -e "$(cat /tmp/opencode/repo-graph/equivalence-final.js)"
```

| Query | Final vs no-BFS answer | Final bytes | No-BFS bytes | Baseline bytes | Final vs baseline bytes |
| --- | --- | ---: | ---: | ---: | --- |
| impact `db-contract.ts` | Identical | 182,119 | 182,119 | 182,119 | Equal |
| impact `button.tsx` | Identical | 196,104 | 196,104 | 196,104 | Equal |
| affected `db-contract.ts` | Identical | 105,650 | 105,650 | 105,650 | Equal |
| affected `button.tsx` | Identical | 227,631 | 227,631 | 227,631 | Equal |
| affected both files | Identical | 333,213 | 333,213 | 333,213 | Equal |

The baseline byte counts come from `/tmp/opencode/repo-graph/query-timings.json`. A content check also passed for the saved baseline answer `/tmp/opencode/repo-graph/equivalence-impact-db-contract-baseline.json` and `/tmp/opencode/repo-graph/impact-db-contract.json`. Both matched the final answer after `freshness.checkedAt` was removed. No difference was found. `measure/tech-debt.md` has 16 lines, so no row was added.

### Incremental receipt

The self graph was scanned into `/tmp/opencode/repo-graph/self2.db`. The scan returned exit status 0. It recorded 3,485 nodes and 4,425 edges in 2,886 ms. The `reach` table held 29,130 rows.

```bash
bun graphing-tools/repo-graph.ts update /tmp/opencode/repo-graph/self2.db graphing-tools/affected.ts
```

The update returned exit status 0 in 1,667 ms. It updated 1 file. The `reach` table held 29,130 rows after the update. A clean scan of the same tree into `/tmp/opencode/repo-graph/self2-clean.db` returned exit status 0. It recorded 3,485 nodes and 4,425 edges in 2,734 ms.

| Measure | Updated database | Clean database |
| --- | --- | --- |
| Reach rows | 29,130 | 29,130 |
| SHA-256 of ordered rows | `3466c45baa5475649c005b57db5ecbf3b58fbcce521798bdeb78e20` | `3466c45baa5475649c005b57db5ecbf3b58fbcce521798bdeb78e20` |
| Result | Identical | Identical |

The checksum used `SELECT source, target, depth, extra_paths FROM reach ORDER BY source, target, depth`.

### Gate receipt

| Gate | Exit status |
| --- | ---: |
| `bun run typecheck` | 0 |
| `bun run typecheck:compat` | 0 |
| `bun run lint` | 0 |
| `bun test` via heavy-run | 0 (512 pass, 0 fail) |
| `bun run generate` | 0 |
| `bun run doctor` | 1 |

`doctor` reported one fault: "Generated docs are stale". ESLint passed inside `doctor`. The generated file was uncommitted when the gate ran. Commit `d977754` included the regenerated `measure/generated/architecture.json`. No lint or type fault was found in the new files.

### Claim

Median query time on the monorepo graph changed from 1403.12 ms to 979.77 ms and from 754.11 ms to 538.70 ms for impact, and from 261.10 ms to 267.40 ms, 239.33 ms to 298.51 ms, and 275.00 ms to 308.46 ms for affected. The database grew from 340,537,344 bytes to 1,039,654,912 bytes. The scan wall time rose from 84.76 s to 89.79 s.
Correction (r4): the impact median gain comes from the rewritten edge query, not from the reach table; impact never reads reach, and affected reads reach only where the validity marker checks the node count, the row count and the depth sum only.

## After remediation r4

Source revision: the r4 fix commit on top of `9d97582`. Database: `/tmp/opencode/repo-graph/monorepo-final2.db`.

### Scan receipt

```bash
bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "cd /home/daniebo/Desktop/repo-graph && /usr/bin/time -v bun graphing-tools/repo-graph.ts scan /home/daniebo/Desktop/reading-advantage-monorepo /tmp/opencode/repo-graph/monorepo-final2.db > /tmp/opencode/repo-graph/final2-scan.log 2>&1"
```

| Field | Before | After r4 |
| --- | ---: | ---: |
| Exit status | 0 | 0 |
| Wall time | 84.76 s | 115.72 s (host load average 7 to 11) |
| Scanner elapsed time | 80.106 s | 115.034 s |
| Nodes | 167,307 | 167,307 |
| Edges | 223,701 | 223,701 |
| Reach rows | none | 712,060 |
| Database size | 340,537,344 bytes | 1,039,654,912 bytes |

The marker in `meta` reads `{"format":"2","reachRows":712060,"depthSum":1417128,"nodes":167307,"unsafe":false}`. The graph has 149 `calls` self-loops, all on function nodes, so reach reads stay on. The scan log is `/tmp/opencode/repo-graph/final2-scan.log`.

### Equivalence receipt

`/tmp/opencode/repo-graph/final2-nobfs.db` is a copy of the database with the `reach` table and the marker dropped, so the code uses the BFS. The harness is `/tmp/opencode/repo-graph/equivalence-final2.js`. It removes only `freshness.checkedAt`.

| Query | Reach vs BFS answer | Bytes | Baseline bytes |
| --- | --- | ---: | ---: |
| impact `db-contract.ts` | Identical | 182,119 | 182,119 |
| impact `button.tsx` | Identical | 196,104 | 196,104 |
| affected `db-contract.ts` | Identical | 105,650 | 105,650 |
| affected `button.tsx` | Identical | 227,631 | 227,631 |
| affected both files | Identical | 333,213 | 333,213 |

### Query timing receipt

The harness method is the same as the baseline. The harness files are `query-timing-final2.js` and `query-timing-nobfs2b.js` in `/tmp/opencode/repo-graph/`. The host load average was 6.7 to 7.4 during the runs. A first run on the no-reach copy had a 1,884 ms outlier on the last query, so the table lists the second run.

| Query | Baseline median (ms) | r4 with reach (ms) | r4 without reach (ms) |
| --- | ---: | ---: | ---: |
| impact `db-contract.ts` | 1403.12 | 895.7 | 894.6 |
| impact `button.tsx` | 754.11 | 536.1 | 510.3 |
| affected `db-contract.ts` | 261.10 | 319.9 | 280.0 |
| affected `button.tsx` | 239.33 | 337.4 | 249.9 |
| affected both files | 275.00 | 340.2 | 271.0 |

Impact is equal with and without the table, which confirms the gain is the edge query rewrite. Affected is slower with the table on this graph. The raw records are `query-timings-final2.json`, `query-timings-nobfs2.json`, and `query-timings-nobfs2b.json`.
