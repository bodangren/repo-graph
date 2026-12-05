// h4b: computeLayout alone with dense and adversarial index edges, plus invalid input.
// usage: bun h4b-layout.ts <case>
import { computeLayout } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-layout";

const which = process.argv[2] ?? "invalid";
let seed = 777;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

function stats(label: string, n: number, edges: Array<[number, number]>) {
  const t0 = performance.now();
  const r = computeLayout(n, edges);
  const ms = Math.round(performance.now() - t0);
  let bad = 0;
  let minX = Infinity, maxX = -Infinity;
  for (let i = 0; i < r.x.length; i++) {
    if (!Number.isFinite(r.x[i]!) || !Number.isFinite(r.y[i]!)) bad++;
    minX = Math.min(minX, r.x[i]!);
    maxX = Math.max(maxX, r.x[i]!);
  }
  const iterations = Math.max(2, Math.min(24, Math.floor(24000 / n)));
  console.log(JSON.stringify({
    label, n, edges: edges.length, ms, iterations, interactions: r.interactions,
    nodeInteractionsPerNodeIter: Math.round((r.interactions - edges.length * iterations) / (n * iterations) * 10) / 10,
    nonFinite: bad, spanX: Math.round(maxX - minX), rssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
  }));
}

if (which === "random-dense") {
  const n = 100000;
  const e: Array<[number, number]> = [];
  for (let i = 0; i < 3_000_000; i++) e.push([Math.floor(rnd() * n), Math.floor(rnd() * n)]);
  stats("N=100k E=3M random", n, e);
} else if (which === "cliques") {
  const n = 20000;
  const e: Array<[number, number]> = [];
  for (let g = 0; g < n / 100; g++) for (let a = 0; a < 100; a++) for (let b = a + 1; b < 100; b++) e.push([g * 100 + a, g * 100 + b]);
  stats("N=20k 200 cliques of 100", n, e);
} else if (which === "complete3000") {
  const n = 3000;
  const e: Array<[number, number]> = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) e.push([a, b]);
  stats("complete N=3000", n, e);
} else if (which === "bipartite") {
  const a = 1000, b = 500;
  const e: Array<[number, number]> = [];
  for (let i = 0; i < a; i++) for (let j = 0; j < b; j++) e.push([i, a + j]);
  stats("K(1000,500)", a + b, e);
} else if (which === "hub-fanin") {
  // 100 hubs, every other node linked to all hubs: dense pull on leaves toward the same point
  const n = 30000;
  const e: Array<[number, number]> = [];
  for (let i = 100; i < n; i++) for (let h = 0; h < 100; h++) e.push([i, h]);
  stats("30k leaves x 100 hubs", n, e);
} else if (which === "chain") {
  const n = 100000;
  const e: Array<[number, number]> = [];
  for (let i = 0; i + 1 < n; i++) e.push([i, i + 1]);
  stats("chain 100k", n, e);
} else if (which === "invalid") {
  const probe = (label: string, fn: () => unknown) => {
    try {
      const r = fn() as { x: number[]; y: number[]; interactions: number };
      console.log(JSON.stringify({ label, ok: true, len: r.x.length, interactions: r.interactions, nonFinite: r.x.filter((v) => !Number.isFinite(v)).length }));
    } catch (e) {
      console.log(JSON.stringify({ label, ok: false, error: String((e as Error).message).slice(0, 100) }));
    }
  };
  probe("n=0", () => computeLayout(0, []));
  probe("n=1 self edge", () => computeLayout(1, [[0, 0]]));
  probe("n=2 invalid edges", () => computeLayout(2, [[NaN, 0], [0, Infinity], [-1, 1], [1.5, 0], [0, 7], [0, 1]] as Array<[number, number]>));
  probe("n=NaN", () => computeLayout(NaN, [[0, 1]]));
  probe("n=-5", () => computeLayout(-5, []));
  probe("n=2.7", () => computeLayout(2.7, [[0, 1]]));
  probe("n=Infinity", () => computeLayout(Infinity, []));
  probe("n=1e10", () => computeLayout(1e10, []));
  probe("edges with prototype-ish", () => computeLayout(3, [["0", 1], [{ valueOf: () => 1 }, 2]] as unknown as Array<[number, number]>));
}
