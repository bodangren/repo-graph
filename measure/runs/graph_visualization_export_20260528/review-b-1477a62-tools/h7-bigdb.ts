// h7: build a real-schema DB with N nodes and E edges for CLI scale and pipe probes.
// usage: bun h7-bigdb.ts <out.db> <nodes> <edges>
import { fill, makeDbAt } from "./lib";

const [out, nArg, eArg] = process.argv.slice(2);
const N = Number(nArg);
const E = Number(eArg);
let seed = 4242;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const db = makeDbAt(out!);
const nodes: Parameters<typeof fill>[1] = [];
for (let i = 0; i < N; i++) {
  const file = `/rg-probe/packages/pkg${i % 50}/src/dir${i % 300}/file${i % 2000}.ts`;
  nodes.push({ id: `function:${file}:symbol${i}`, type: i % 7 === 0 ? "class" : "function", name: `symbol${i}`, file_path: file, package_id: `pkg${i % 50}` });
}
const edges: Parameters<typeof fill>[2] = [];
const seen = new Set<string>();
while (edges.length < E) {
  const a = Math.floor(rnd() * N), b = Math.floor(rnd() * N);
  const type = edges.length % 5 === 0 ? "imports" : "calls";
  const key = `${a}|${b}|${type}`;
  if (seen.has(key)) continue;
  seen.add(key);
  edges.push({ source: nodes[a]!.id, target: nodes[b]!.id, type });
}
fill(db, nodes, edges);
db.close();
console.log("built", out, N, E);
