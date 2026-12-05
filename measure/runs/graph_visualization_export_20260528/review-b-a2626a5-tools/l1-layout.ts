// l1: computeLayout probe at a2626a5. Imports product code by absolute path (no source copy).
// usage: bun l1-layout.ts <kind> <nodes> <edges> [leaves]
// kinds: random | star | complete | selfloop | dup | invalid | isolated | hubs | chain
// LAYOUT=<path> picks another export-layout.ts (the 1477a62 copy in scratch) for an old-versus-new comparison.
const { computeLayout } = (await import(process.env.LAYOUT ?? "/home/daniebo/Desktop/repo-graph/graphing-tools/export-layout")) as {
  computeLayout: (n: number, e: Array<[number, number]>) => { x: number[]; y: number[]; interactions: number };
};

const [kind = "random", nArg = "1000", eArg = "1000", kArg = "10"] = process.argv.slice(2);
const N = Number(nArg);
const E = Number(eArg);
const K = Number(kArg);
let seed = 12345;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const edges: Array<[number, number]> = [];
if (kind === "star") for (let i = 1; i < N; i++) edges.push([0, i]);
else if (kind === "complete") for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) edges.push([i, j]);
else if (kind === "selfloop") {
  for (let i = 0; i < N; i++) edges.push([i, i]);
  for (let i = 0; i < E; i++) edges.push([Math.floor(rnd() * N), Math.floor(rnd() * N)]);
} else if (kind === "dup") {
  for (let i = 0; i < E; i++) {
    const a = Math.floor(rnd() * N), b = Math.floor(rnd() * N);
    edges.push([a, b], [a, b], [b, a]);
  }
} else if (kind === "invalid") {
  for (let i = 0; i < E; i++) edges.push([Math.floor(rnd() * N), Math.floor(rnd() * N)]);
  edges.push([NaN, 1], [1, NaN], [Infinity, 0], [0, -Infinity], [-1, 2], [2, -1], [N, 0], [0, N], [N + 5, N + 5], [1.5, 2], [0.1, 0.2], [1e308, 0], [-0, 1], [undefined as unknown as number, 1], [null as unknown as number, 1], ["1" as unknown as number, 2]);
} else if (kind === "isolated") {
  // no edges at all
} else if (kind === "hubs") {
  // K hubs, each linked to leaves: file -> its functions (real code graph shape)
  const perHub = Math.max(1, Math.floor((N - K) / K));
  for (let h = 0; h < K; h++) for (let l = 0; l < perHub; l++) {
    const leaf = K + h * perHub + l;
    if (leaf < N) edges.push([h, leaf]);
  }
} else if (kind === "chain") for (let i = 1; i < N; i++) edges.push([i - 1, i]);
else for (let i = 0; i < E; i++) edges.push([Math.floor(rnd() * N), Math.floor(rnd() * N)]);

const rss0 = process.memoryUsage().rss;
const t0 = performance.now();
const lay = computeLayout(N, edges);
const t1 = performance.now();
const lay2 = computeLayout(N, edges);
let det = lay.x.length === lay2.x.length && lay.interactions === lay2.interactions;
for (let i = 0; det && i < lay.x.length; i++) if (lay.x[i] !== lay2.x[i] || lay.y[i] !== lay2.y[i]) det = false;
let nonFinite = 0, moreThanOneDecimal = 0, maxAbs = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
for (let i = 0; i < lay.x.length; i++) {
  for (const v of [lay.x[i]!, lay.y[i]!]) {
    if (!Number.isFinite(v)) { nonFinite++; continue; }
    if (Math.abs(Math.round(v * 10) / 10 - v) > 1e-9 * Math.max(1, Math.abs(v))) moreThanOneDecimal++;
    maxAbs = Math.max(maxAbs, Math.abs(v));
  }
  minX = Math.min(minX, lay.x[i]!); maxX = Math.max(maxX, lay.x[i]!);
  minY = Math.min(minY, lay.y[i]!); maxY = Math.max(maxY, lay.y[i]!);
}
const iterations = Math.max(2, Math.min(24, Math.floor(240000 / Math.max(1, N))));
const radius = Math.sqrt(N) * 14;
const jsonLen = JSON.stringify({ x: lay.x, y: lay.y }).length;
console.log(JSON.stringify({
  kind, N, edges: edges.length, ms: Math.round(t1 - t0), interactions: lay.interactions, iterations,
  perNodeIter: Math.round((lay.interactions / iterations - edges.length) / N * 100) / 100,
  upperBound: iterations * (32 * N + edges.length), under50M: lay.interactions <= 50000000,
  deterministic: det, nonFinite, moreThanOneDecimal, maxAbs: Number(maxAbs.toPrecision(4)),
  initialRadius: Math.round(radius), bbox: [minX, maxX, minY, maxY].map((v) => Number(v.toPrecision(4))),
  jsonChars: jsonLen, rssMiB: Math.round(process.memoryUsage().rss / 1048576), maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
}));
