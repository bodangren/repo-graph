// Review C Phase 3: layout statistics from the data block of an exported page (no browser).
// Usage: bun layout-stats.ts <html-file>...
import { readFileSync } from "node:fs";

for (const file of process.argv.slice(2)) {
  const html = readFileSync(file, "utf8");
  const m = html.match(/<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/)!;
  const data = JSON.parse(m[1]!);
  const n = data.nodes.length;
  const xs: number[] = data.nodes.map((x: any) => x.x);
  const ys: number[] = data.nodes.map((x: any) => x.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  // nearest neighbour distance for every node, with a 24-unit grid (exact within the search ring; fall back to wider rings)
  const cell = 24;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const key = `${Math.floor(xs[i]! / cell)},${Math.floor(ys[i]! / cell)}`;
    (grid.get(key) ?? grid.set(key, []).get(key)!).push(i);
  }
  const nn = new Float64Array(n);
  let pairsClose10 = 0;
  for (let i = 0; i < n; i++) {
    let best = Infinity;
    const cx = Math.floor(xs[i]! / cell), cy = Math.floor(ys[i]! / cell);
    for (let ring = 1; ring <= 40 && best === Infinity; ring++) {
      for (let dx = -ring; dx <= ring; dx++) for (let dy = -ring; dy <= ring; dy++) {
        for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (j === i) continue;
          const d = Math.hypot(xs[i]! - xs[j]!, ys[i]! - ys[j]!);
          if (d < best) best = d;
        }
      }
    }
    nn[i] = best;
    if (best < 10) pairsClose10++;
  }
  const sorted = Array.from(nn).sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(n - 1, Math.floor(p * n))]!.toFixed(1);
  const coincident = sorted.filter((d) => d < 0.5).length;
  // distinct positions
  const distinct = new Set(data.nodes.map((x: any) => `${x.x},${x.y}`)).size;
  // fit as in the page: canvas 1200x800, padding 36, k clamp [0.01, 10]
  const spanX = maxX - minX, spanY = maxY - minY;
  const k = Math.max(0.01, Math.min(10, Math.min(spanX ? (1200 - 72) / spanX : Infinity, spanY ? (800 - 72) / spanY : Infinity)));
  // coverage: share of 40x40 world-cell grid cells that hold at least one node (blob vs spread)
  const gx = 40, gy = 40;
  const occupied = new Set<string>();
  for (let i = 0; i < n; i++) occupied.add(`${Math.min(gx - 1, Math.floor(((xs[i]! - minX) / (spanX || 1)) * gx))},${Math.min(gy - 1, Math.floor(((ys[i]! - minY) / (spanY || 1)) * gy))}`);
  // peak density: nodes in the busiest 40x40 cell
  const counts = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const key = `${Math.min(gx - 1, Math.floor(((xs[i]! - minX) / (spanX || 1)) * gx))},${Math.min(gy - 1, Math.floor(((ys[i]! - minY) / (spanY || 1)) * gy))}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const peak = Math.max(...counts.values());
  console.log(
    `${file.split("/").pop()}: nodes=${n} edges=${data.edges.length} bbox x[${minX},${maxX}] y[${minY},${maxY}] span=${spanX.toFixed(0)}x${spanY.toFixed(0)} | fit k=${k.toFixed(3)} (node radius ${(5 * k).toFixed(2)} canvas px, 5 world units drawn at scale k) | distinct positions=${distinct}/${n} coincident(<0.5)=${coincident} | nearest-neighbour distance world units: min=${sorted[0]!.toFixed(2)} p1=${q(0.01)} p5=${q(0.05)} median=${q(0.5)} p95=${q(0.95)} | nodes whose circle overlaps another (nn<10)=${pairsClose10} (${((pairsClose10 / n) * 100).toFixed(1)}%) | occupied 40x40 cells=${occupied.size}/1600 busiest cell=${peak} nodes (mean ${(n / occupied.size).toFixed(1)})`,
  );
}
