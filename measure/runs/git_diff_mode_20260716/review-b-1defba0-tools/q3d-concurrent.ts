// Q3d: S19 concurrent writer. runDiff now checks reach readiness once. A writer commits between two changed files. Real writers do the whole
// mutation in one transaction (persistence.ts:254, :158): invalidate marker, mutate, refresh reach, finalize marker. Scenarios, all one
// transaction on a second connection, fired at the 10th blast-radius lookup of runDiff (the connection passed in is the one runDiff uses):
//   safe-update   : a new import edge f29 -> f0, reach table and marker rebuilt by a fresh scan state (simulated by copying the post-state rows)
//   unsafe-shape  : a file self-loop is added, the writer empties the reach table and writes unsafe=true (finalizeReachState, reach.ts:145)
// The per-file semantic of 7e470d1 is emulated with computeAffected calls without reachTableReady.
// usage: bun q3d-concurrent.ts   (needs q3-reach-variants.ts to have run)
import { Database } from "bun:sqlite";
import { join, SCRATCH, readFileSync, cleanEnv } from "./lib";
import { copyFileSync } from "fs";
import { REPO } from "./lib";

const base = join(SCRATCH, "work", "q3-reach");
const root = join(base, "proj");
const N = 30;
const rootId = (n: number) => `file:${join(root, `src/f${n}.ts`)}`;
process.chdir(root);
const env = cleanEnv();
Object.assign(process.env, { GIT_CONFIG_GLOBAL: env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" });
const { runDiff } = await import(`${REPO}/graphing-tools/diff.ts`);
const { computeAffected } = await import(`${REPO}/graphing-tools/affected.ts`);
const SEED_SQL = "SELECT id, file_path, type FROM nodes WHERE file_path = ? OR id = ?";

function mutateUnsafeShape(w: Database): void {
  w.exec("BEGIN");
  w.exec("DELETE FROM meta WHERE key='reach_state'");
  w.prepare("INSERT INTO edges (source, target, type, direction, weight) VALUES (?, ?, 'imports', 'forward', 1)").run(rootId(5), rootId(5));
  w.exec("DELETE FROM reach");
  const nodes = (w.prepare("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c;
  w.prepare("INSERT INTO meta (key, value) VALUES ('reach_state', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ format: "2", reachRows: 0, depthSum: 0, nodes, unsafe: true }));
  w.exec("COMMIT");
}
function mutateSafeEdge(w: Database): void {
  // adds a real dependency edge and keeps a valid marker by recomputing totals; reach rows for the new route are absent (stale snapshot semantics)
  w.exec("BEGIN");
  w.prepare("INSERT INTO edges (source, target, type, direction, weight) VALUES (?, ?, 'imports', 'forward', 1)").run(rootId(29), rootId(0));
  const rows = w.prepare("SELECT COUNT(*) AS rows, COALESCE(SUM(depth),0) AS depthSum FROM reach").get() as { rows: number; depthSum: number };
  const nodes = (w.prepare("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c;
  w.prepare("UPDATE meta SET value = ? WHERE key='reach_state'").run(JSON.stringify({ format: "2", reachRows: rows.rows, depthSum: rows.depthSum, nodes, unsafe: false }));
  w.exec("COMMIT");
}
const scenarios: Record<string, (w: Database) => void> = { "unsafe-shape": mutateUnsafeShape, "safe-edge": mutateSafeEdge };

for (const [name, mutate] of Object.entries(scenarios)) {
  const dbPath = join(base, `c-${name}.db`);
  copyFileSync(join(base, "v-normal.db"), dbPath);
  const reader = new Database(dbPath, { readonly: true });
  const writer = new Database(dbPath);
  let seeds = 0;
  let fired = -1;
  const origPrepare = reader.prepare.bind(reader);
  (reader as unknown as { prepare: unknown }).prepare = (sql: string) => {
    if (sql === SEED_SQL) { seeds++; if (seeds === 10) { mutate(writer); fired = seeds; } }
    return origPrepare(sql);
  };
  const origErr = console.error;
  console.error = () => {};
  const result = runDiff(reader, { dbPath, ref: "base", committed: false, json: true, strict: false, depth: 2 });
  console.error = origErr;
  const got = new Map((JSON.parse(result.output).blastRadius as Array<{ file: string; dependents: Array<{ path: string }> }>).map((e) => [e.file, e.dependents.map((d) => d.path).sort()]));
  // order of blast radius lookups follows report.files order (git order, then sorted by count afterwards); recover the order from the output files list
  const order = (JSON.parse(result.output).files as Array<{ path: string; status: string }>).filter((f) => f.status !== "added").map((f) => f.path);
  // truth after the mutation: BFS only, per file; per-file readiness semantic of 7e470d1 on the mutated DB
  const truthBfs = new Map<string, string[]>();
  const oldSemantic = new Map<string, string[]>();
  for (const f of order) {
    const abs = join(root, f);
    const mk = (flag: boolean | undefined) => computeAffected(reader, [abs], { depth: 2, testsOnly: false, filter: undefined, projectRoot: root, ...(flag === undefined ? {} : { reachTableReady: flag }) })
      .map((e: { path: string }) => e.path.replace(/^\.\//, "")).filter((p: string) => p !== f).sort();
    truthBfs.set(f, mk(false));
    oldSemantic.set(f, mk(undefined));
  }
  let before = 0, after = 0, afterWrongVsBfs = 0, afterWrongVsOldSemantic = 0, beforeWrongVsBfs = 0;
  order.forEach((f, idx) => {
    const same = JSON.stringify(got.get(f)) === JSON.stringify(truthBfs.get(f));
    const sameOld = JSON.stringify(got.get(f)) === JSON.stringify(oldSemantic.get(f));
    if (idx < 9) { before++; if (!same) beforeWrongVsBfs++; } else { after++; if (!same) afterWrongVsBfs++; if (!sameOld) afterWrongVsOldSemantic++; }
  });
  console.log(`SCENARIO ${name}: writer fired at lookup ${fired}; exit ${result.exitCode}; files in output ${order.length}`);
  console.log(`  files before the commit ${before}, differing from post-commit BFS truth ${beforeWrongVsBfs} (expected: snapshot before the commit)`);
  console.log(`  files after the commit ${after}, differing from post-commit BFS truth ${afterWrongVsBfs}, differing from the 7e470d1 per-file semantic ${afterWrongVsOldSemantic}`);
  const example = order.slice(9).find((f) => JSON.stringify(got.get(f)) !== JSON.stringify(truthBfs.get(f)));
  if (example) console.log(`  e.g. ${example}: got ${JSON.stringify(got.get(example))} truth ${JSON.stringify(truthBfs.get(example))}`);
  reader.close(); writer.close();
}
void readFileSync;
