// Q3: S19 shared reach readiness. The blast radius output must not depend on the state of the reach table: for a static DB the shared
// flag equals the per-file flag. Variants: normal, reach rows deleted + marker cleared, marker cleared, bogus node (node-count mismatch),
// swapped targets with equal totals, malformed marker, a false route with a matching marker, a row with a nonexistent source.
// Each variant is compared with the normal DB at depth 1..4 (4 is above the reach table maximum of 3). Also: DB hash unchanged by diff.
import { makeProject, runDiff, join, copyOrThrow, sha, readFileSync } from "./q3-lib";
import { Database } from "bun:sqlite";

const N = 30;
const files: Record<string, string> = {};
for (let i = 0; i < N; i++) {
  const deps = [i - 1, i - 3].filter((d) => d >= 0);
  files[`src/f${i}.ts`] = `${deps.map((d) => `import { v${d} } from "./f${d}";`).join("\n")}\nexport const v${i}: number = ${deps.length ? deps.map((d) => `v${d}`).join(" + ") : "0"} + ${i};\n`;
}
const p = makeProject("q3-reach", files);
for (let i = 0; i < N; i++) {
  const f = join(p.root, `src/f${i}.ts`);
  require("fs").writeFileSync(f, readFileSync(f, "utf8") + "// changed\n");
}
const base = p.base;
const inspect = new Database(p.db, { readonly: true });
const reachRows = (inspect.prepare("SELECT COUNT(*) AS c FROM reach").get() as { c: number }).c;
console.log("scanned DB: reach rows", reachRows, "marker", (inspect.prepare("SELECT value FROM meta WHERE key='reach_state'").get() as { value: string } | undefined)?.value);
inspect.close();

const rootId = (n: number) => `file:${join(p.root, `src/f${n}.ts`)}`;
const mutations: Record<string, (db: Database) => void> = {
  normal: () => {},
  "rows-deleted-marker-cleared": (db) => { db.exec("DELETE FROM reach; DELETE FROM meta WHERE key='reach_state'"); },
  "marker-cleared": (db) => { db.exec("DELETE FROM meta WHERE key='reach_state'"); },
  "bogus-node": (db) => { db.exec("INSERT INTO nodes (id, type, name, file_path) VALUES ('bogus-node', 'function', 'bogus', '/nonexistent/x.ts')"); },
  "swap-targets-equal-totals": (db) => {
    const rows = db.prepare("SELECT rowid AS r, source, target, depth FROM reach WHERE depth = 1 ORDER BY rowid LIMIT 2").all() as Array<{ r: number; source: string; target: string }>;
    db.exec("BEGIN");
    db.prepare("UPDATE reach SET target = 'zz-tmp' WHERE rowid = ?").run(rows[0]!.r);
    db.prepare("UPDATE reach SET target = ? WHERE rowid = ?").run(rows[0]!.target, rows[1]!.r);
    db.prepare("UPDATE reach SET target = ? WHERE rowid = ?").run(rows[1]!.target, rows[0]!.r);
    db.exec("COMMIT");
  },
  "malformed-marker": (db) => { db.exec("UPDATE meta SET value='{not json' WHERE key='reach_state'"); },
  "false-route-matching-marker": (db) => {
    db.prepare("INSERT INTO reach (source, target, depth) VALUES (?, ?, 1)").run(rootId(29), rootId(0));
    const st = JSON.parse((db.prepare("SELECT value FROM meta WHERE key='reach_state'").get() as { value: string }).value);
    st.reachRows += 1; st.depthSum += 1;
    db.prepare("UPDATE meta SET value = ? WHERE key='reach_state'").run(JSON.stringify(st));
  },
  "phantom-source-matching-marker": (db) => {
    db.prepare("INSERT INTO reach (source, target, depth) VALUES (?, ?, 1)").run("file:/etc/passwd.ts", rootId(0));
    const st = JSON.parse((db.prepare("SELECT value FROM meta WHERE key='reach_state'").get() as { value: string }).value);
    st.reachRows += 1; st.depthSum += 1;
    db.prepare("UPDATE meta SET value = ? WHERE key='reach_state'").run(JSON.stringify(st));
  },
};

const results: Record<string, Record<number, string>> = {};
for (const [name, mutate] of Object.entries(mutations)) {
  const dbPath = join(base, `v-${name}.db`);
  copyOrThrow(p.db, dbPath);
  if (name !== "normal") { const w = new Database(dbPath); mutate(w); w.close(); }
  const before = sha(dbPath);
  results[name] = {};
  for (const depth of [1, 2, 3, 4]) {
    const r = runDiff(dbPath, ["base", "--json", "--depth", String(depth)], p.tmp, { cwd: p.root });
    let br = `exit ${r.code}`;
    try { br = JSON.stringify(JSON.parse(r.out).blastRadius); } catch { /* keep */ }
    results[name]![depth] = br;
  }
  console.log(`VARIANT ${name}: DB hash unchanged by 4 runs: ${before === sha(dbPath)}`);
}
for (const [name, byDepth] of Object.entries(results)) {
  const same = [1, 2, 3, 4].map((d) => byDepth[d] === results["normal"]![d]);
  console.log(`  ${name}: blastRadius equals normal at depth 1,2,3,4 = ${same.join(",")}`);
}
const sample = JSON.parse(results["normal"]![2]!) as Array<{ file: string; dependentCount: number }>;
console.log("normal depth 2 sample:", JSON.stringify(sample.slice(0, 3)));
