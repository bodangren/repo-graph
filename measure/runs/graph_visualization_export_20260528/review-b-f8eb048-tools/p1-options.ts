// p1: option values (packages, nodeTypes, edgeTypes) with many and hostile values.
import { Database } from "bun:sqlite";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";
import { ROOT, fill, makeDb, sha, short, countPrepares } from "./lib";

const weird = ["a'b", "p%", "p_", "x\u0000y", "line\nbreak", "unié中😀", "q\"uote", "back\\slash", "--", "; DROP TABLE nodes; --"];
const nodes = [];
const edges = [];
const N = 3000;
for (let i = 0; i < N; i++) {
  nodes.push({
    id: `n${i}`,
    type: i % 3 === 0 ? "function" : i % 3 === 1 ? "class" : "interface",
    name: `name${i}`,
    file_path: `${ROOT}/src/f${i % 50}.ts`,
    package_id: `p${i % 10}`,
  });
}
// weird package and type nodes
weird.forEach((w, i) => {
  nodes.push({ id: `wp${i}`, type: "function", name: `wpn${i}`, file_path: `${ROOT}/w.ts`, package_id: w });
  nodes.push({ id: `wt${i}`, type: w, name: `wtn${i}`, file_path: `${ROOT}/w.ts`, package_id: "pw" });
});
for (let i = 0; i < 8000; i++) edges.push({ source: `n${i % N}`, target: `n${(i * 7 + 1) % N}`, type: i % 2 ? "calls" : "imports" });
weird.forEach((w, i) => edges.push({ source: `wp${i}`, target: `wt${i}`, type: w }));

const db = makeDb("p1.db");
fill(db, nodes, edges);
db.close();
const path = require("path").join(require("./lib").SCRATCH, "p1.db");
const hashBefore = sha(path);
const ro = new Database(path, { readonly: true });
const counter = countPrepares(ro);

function run(label: string, opts: any, expect?: (r: any) => string) {
  const t0 = performance.now();
  let out: string;
  try {
    const r = selectExportGraph(ro, opts);
    out = r.kind === "ok" ? `ok nodes=${r.graph.nodes.length} edges=${r.graph.edges.length} notes=${short(r.notes, 90)}` : r.kind;
    if (expect) out += " | " + expect(r);
  } catch (e: any) {
    out = `THROW ${e?.constructor?.name}: ${short(String(e?.message), 120)}`;
  }
  console.log(`${label}: ${out} [${(performance.now() - t0).toFixed(0)} ms, rss ${Math.round(process.memoryUsage().rss / 1048576)} MB]`);
}

const ids = (r: any) => (r.kind === "ok" ? r.graph.nodes.map((n: any) => n.id).sort().join(",") : "");
// baseline
run("baseline all", {});
// each weird package selects exactly its own node (+ nothing else)
weird.forEach((w, i) =>
  run(`pkg ${JSON.stringify(w).slice(0, 30)}`, { packages: [w] }, (r) => `ids=${short(ids(r), 50)} want=wp${i}`),
);
weird.forEach((w, i) =>
  run(`type ${JSON.stringify(w).slice(0, 30)}`, { nodeTypes: [w] }, (r) => `ids=${short(ids(r), 50)} want=wt${i}`),
);
weird.forEach((w, i) =>
  run(`edge ${JSON.stringify(w).slice(0, 30)}`, { edgeTypes: [w] }, (r) => `ids=${short(ids(r), 50)} want=wp${i},wt${i}`),
);
// wildcards: "p%" must NOT match p0..p9; here "p%" is a real package so want only wp1
run("pkg %", { packages: ["%"] });
run("pkg _", { packages: ["_"] });
run("pkg empty string", { packages: [""] });
run("type empty string", { nodeTypes: [""] });
run("edge empty string", { edgeTypes: [""] });

// very long strings
const long1m = "x".repeat(1_000_000);
run("pkg 1MB", { packages: [long1m] });
run("type 1MB", { nodeTypes: [long1m] });
run("edge 1MB", { edgeTypes: [long1m] });

// many values: the expected value sits LAST in the list. Truncation would give 0 nodes.
for (const count of [1000, 40000]) {
  const many = (last: string) => [...Array.from({ length: count - 1 }, (_, i) => `nosuch${i}`), last];
  run(`pkg x${count} (p3 last)`, { packages: many("p3") }, (r) => `want 300 p3 nodes`);
  run(`type x${count} (class last)`, { nodeTypes: many("class") }, (r) => `want 1000 class nodes + 0`);
  run(`edge x${count} (calls last)`, { edgeTypes: many("calls") });
  // none match: worst case for includes()
  run(`edge x${count} (none match)`, { edgeTypes: Array.from({ length: count }, (_, i) => `nosuch${i}`) });
  run(`pkg x${count} (none match)`, { packages: Array.from({ length: count }, (_, i) => `nosuch${i}`) });
}
// all the filters together at 40000
const m = (p: string) => Array.from({ length: 40000 }, (_, i) => `${p}${i}`);
run("all three x40000 none", { packages: m("a"), nodeTypes: m("b"), edgeTypes: m("c") });

// depth values
for (const d of [undefined, 0, -1, 1.5, NaN, Infinity, 1e21, 11, 2 ** 31, "3" as any, null as any]) {
  run(`from n0 depth=${String(d)}`, { from: "n0", depth: d });
}

console.log(`prepares: ${counter.count()}; distinct sql: ${new Set(counter.sqls).size}`);
for (const s of new Set(counter.sqls)) console.log("  sql:", short(s, 130));
ro.close();
console.log("db sha unchanged:", sha(path) === hashBefore);
