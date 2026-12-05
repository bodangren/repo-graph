// Review A r2: layout stability and edge-length ratio on small fixtures and on the real pages.
// It runs computeLayout from the a2626a5 scratch copy (and from the 1477a62 copy for comparison).
import { readFileSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch";
const NEW = (await import(join(S, "review-a-a2626a5/copy/graphing-tools/export-layout.ts"))).computeLayout;
const OLD = (await import(join(S, "review-a-1477a62/copy/graphing-tools/export-layout.ts"))).computeLayout;
type E = Array<[number, number]>;

function ratio(x: number[], y: number[], edges: E): number {
  let es = 0;
  for (const [s, t] of edges) es += Math.hypot(x[t]! - x[s]!, y[t]! - y[s]!);
  let ps = 0, pc = 0;
  const step = Math.max(1, Math.floor(x.length / 600));
  for (let i = 0; i < x.length; i += step) for (let j = i + 1; j < x.length; j += step) { ps += Math.hypot(x[j]! - x[i]!, y[j]! - y[i]!); pc++; }
  return es / Math.max(1, edges.length) / (ps / Math.max(1, pc));
}
function maxAbs(x: number[], y: number[]): number {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]!), Math.abs(y[i]!));
  return m;
}
function row(name: string, n: number, edges: E) {
  const a = NEW(n, edges), b = OLD(n, edges);
  const fin = [...a.x, ...a.y].every(Number.isFinite);
  const oneDec = [...a.x, ...a.y].every((v: number) => /^-?\d+(\.\d)?$/.test(String(v)));
  console.log(`${name}: n=${n} m=${edges.length} NEW ratio=${ratio(a.x, a.y, edges).toFixed(3)} maxAbs=${maxAbs(a.x, a.y).toExponential(2)} finite=${fin} oneDecimalForm=${oneDec} interactions=${a.interactions} | OLD ratio=${ratio(b.x, b.y, edges).toFixed(3)} maxAbs=${maxAbs(b.x, b.y).toExponential(2)}`);
}

// Fixtures
const star = (d: number): E => Array.from({ length: d }, (_, i) => [0, i + 1] as [number, number]);
const cliques = (k: number): E => {
  const e: E = [];
  for (const base of [0, k]) for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++) e.push([base + i, base + j]);
  e.push([0, k]);
  return e;
};
const chain = (n: number): E => Array.from({ length: n - 1 }, (_, i) => [i, i + 1] as [number, number]);
for (const d of [3, 5, 8, 12, 20, 50, 200]) row(`star d=${d}`, d + 1, star(d));
row("two K20 cliques + bridge (T4 fixture shape)", 40, cliques(20));
row("two K5 cliques + bridge", 10, cliques(5));
row("chain 50", 50, chain(50));
// Two stars joined at their hubs (file contains functions, file imports file).
const twoStars: E = [...star(30), ...star(30).map(([s, t]) => [s + 31, t + 31] as [number, number]), [0, 31]];
row("two stars d=30 joined at hubs", 62, twoStars);

// Real pages from the oracle run
for (const page of ["s8", "s9", "s0", "s13", "s15", "s18"]) {
  const html = readFileSync(join(S, "review-a-a2626a5/oracle", `${page}.html`), "utf8");
  const data = JSON.parse(/id="rg-data">([^<]*)<\/script>/.exec(html)![1]!) as { nodes: unknown[]; edges: number[][] };
  const edges = data.edges.map((e) => [e[0]!, e[1]!] as [number, number]);
  const deg = new Map<number, number>();
  for (const [s, t] of edges) { deg.set(s, (deg.get(s) ?? 0) + 1); deg.set(t, (deg.get(t) ?? 0) + 1); }
  row(`page ${page} (max degree ${Math.max(0, ...deg.values())})`, data.nodes.length, edges);
}
