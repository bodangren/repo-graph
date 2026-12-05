/**
 * Review B round 3: layout bounds and cost probes for S27, S28, S29.
 *
 * Usage: bun l1-layout.ts <case>
 *   cases: star40 star200 star2000 n125k n125k-hub2100 complete2100
 */
import { computeLayout } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-layout";

function star(leaves: number): { count: number; edges: Array<[number, number]> } {
  const edges: Array<[number, number]> = [];
  for (let i = 1; i <= leaves; i++) edges.push([0, i]);
  return { count: leaves + 1, edges };
}

function seeded(count: number, edgeCount: number): Array<[number, number]> {
  const edges: Array<[number, number]> = [];
  let state = 12345;
  for (let j = 0; j < edgeCount; j++) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    const s = state % count;
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    let t = state % count;
    if (t === s) t = (t + 1) % count;
    edges.push([s, t]);
  }
  return edges;
}

function complete(count: number): Array<[number, number]> {
  const edges: Array<[number, number]> = [];
  for (let a = 0; a < count; a++) {
    for (let b = a + 1; b < count; b++) edges.push([a, b]);
  }
  return edges;
}

const name = process.argv[2] ?? "star40";
let count = 0;
let edges: Array<[number, number]> = [];
if (name === "star40") ({ count, edges } = star(40));
else if (name === "star200") ({ count, edges } = star(200));
else if (name === "star2000") ({ count, edges } = star(2000));
else if (name === "n125k") { count = 125000; edges = seeded(125000, 125000); }
else if (name === "n125k-hub2100") {
  count = 125000;
  edges = seeded(125000, 125000);
  for (let i = 1; i <= 2000; i++) edges.push([0, i]);
} else if (name === "complete2100") { count = 2100; edges = complete(2100); }
else throw new Error(`unknown case ${name}`);

let peakRss = process.memoryUsage().rss;
const timer = setInterval(() => {
  const rss = process.memoryUsage().rss;
  if (rss > peakRss) peakRss = rss;
}, 20);
const started = performance.now();
const layout = computeLayout(count, edges);
const elapsedMs = performance.now() - started;
clearInterval(timer);
peakRss = Math.max(peakRss, process.memoryUsage().rss);

let maxAbs = 0;
let finite = true;
let oneDecimal = true;
let exponentFree = true;
for (const value of [...layout.x, ...layout.y]) {
  if (!Number.isFinite(value)) { finite = false; continue; }
  const abs = Math.abs(value);
  if (abs > maxAbs) maxAbs = abs;
  if (Math.round(value * 10) / 10 !== value) oneDecimal = false;
  if (!/^-?\d+(\.\d)?$/.test(JSON.stringify(value))) exponentFree = false;
}
const result = {
  case: name,
  count,
  edgeInput: edges.length,
  xLen: layout.x.length,
  yLen: layout.y.length,
  interactions: layout.interactions,
  elapsedMs: Math.round(elapsedMs),
  peakRssMiB: Math.round(peakRss / 1048576),
  finite,
  oneDecimal,
  exponentFree,
  maxAbs,
};
console.log(JSON.stringify(result));
