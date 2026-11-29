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
