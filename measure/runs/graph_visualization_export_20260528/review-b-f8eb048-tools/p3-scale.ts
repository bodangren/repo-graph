// p3: scale and cyclic graphs. usage: bun p3-scale.ts <shape> <nodes> <edges> <case...>
import { Database } from "bun:sqlite";
import { existsSync } from "fs";
import { join } from "path";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";
import { ROOT, SCRATCH, countPrepares, fill, makeDb, rssMb, sha } from "./lib";

const [shape, nStr, eStr, ...cases] = process.argv.slice(2);
const N = Number(nStr);
const E = Number(eStr);
const name = `p3-${shape}-${N}-${E}.db`;
const path = join(SCRATCH, name);

let seed = 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

if (!existsSync(path)) {
  const nodes = [];
  const edges = [];
  const types = ["function", "class", "interface", "file"];
  for (let i = 0; i < N; i++)
    nodes.push({ id: `n${i}`, type: types[i % 4], name: `name${i}`, file_path: `${ROOT}/src/f${i % 200}.ts`, package_id: `p${i % 20}` });
  const ET = ["calls", "imports", "contains", "references"];
  if (shape === "ring") {
    // cycle plus self loops and chords; every node reachable from every other
    for (let i = 0; i < N; i++) {
      edges.push({ source: `n${i}`, target: `n${(i + 1) % N}`, type: "calls" });
      edges.push({ source: `n${(i + 1) % N}`, target: `n${i}`, type: "calls" });
      edges.push({ source: `n${i}`, target: `n${i}`, type: "references" });
    }
  } else if (shape === "dense") {
    for (let i = 0; i < E; i++) edges.push({ source: `n${Math.floor(rnd() * N)}`, target: `n${Math.floor(rnd() * N)}`, type: ET[i % 4] });
  } else if (shape === "hub") {
    // one hub with fan-out to every node, and back
    for (let i = 1; i < N; i++) {
      edges.push({ source: "n0", target: `n${i}`, type: "calls" });
      edges.push({ source: `n${i}`, target: "n0", type: "imports" });
    }
  }
  const db = makeDb(name);
  fill(db, nodes, edges);
  db.close();
}

const hashBefore = sha(path);
const db = new Database(path, { readonly: true });
const counter = countPrepares(db);
const mem0 = rssMb();
let peak = mem0;

const T = (p: string, k: number) => Array.from({ length: k }, (_, i) => `${p}${i}`);
const table: Record<string, any> = {
  all: {},
  from10: { from: "n0", depth: 10 },
  from10pkg: { from: "n0", depth: 10, packages: ["p1", "p2", "p3"] },
  from10edge: { from: "n0", depth: 10, edgeTypes: ["calls"] },
  from10type: { from: "n0", depth: 10, nodeTypes: ["function", "class"] },
  from10all: { from: "n0", depth: 10, packages: ["p1"], nodeTypes: ["function"], edgeTypes: ["calls"] },
  edge40k: { edgeTypes: T("nosuch", 40000) },
  edge40kmatch: { edgeTypes: [...T("nosuch", 39999), "calls"] },
  pkg40k: { packages: T("nosuch", 40000) },
  type40k: { nodeTypes: T("nosuch", 40000) },
  from10edge40k: { from: "n0", depth: 10, edgeTypes: T("nosuch", 40000) },
  edgefilter: { edgeTypes: ["calls", "imports"] },
};

for (const c of cases) {
  const opts = table[c];
  if (!opts) throw new Error("unknown case " + c);
  const before = counter.count();
  const t0 = performance.now();
  let out: string;
  try {
    const r = selectExportGraph(db, opts);
    out = r.kind === "ok" ? `ok nodes=${r.graph.nodes.length} edges=${r.graph.edges.length} notes=${r.notes.join(";").slice(0, 80)}` : r.kind;
  } catch (e: any) {
    out = `THROW ${e?.constructor?.name}: ${String(e?.message).slice(0, 100)}`;
  }
  const ms = performance.now() - t0;
  peak = Math.max(peak, rssMb());
  console.log(`${shape} N=${N} E=${E} ${c}: ${out} | ${ms.toFixed(0)} ms | queries ${counter.count() - before} | rss ${mem0}->${rssMb()} MB (peak ${peak})`);
}
db.close();
console.log("db sha unchanged:", sha(path) === hashBefore);
