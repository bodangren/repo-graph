// Review C r3 (e4738e1): visual overlap at the page's first-fit scale, from the data block. No browser.
// Usage: bun overlap.ts <html-file>...
import { readFileSync } from "node:fs";

for (const file of process.argv.slice(2)) {
  const html = readFileSync(file, "utf8");
  const m = html.match(/<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/)!;
  const data = JSON.parse(m[1]);
  const n = data.nodes.length;
  const xs: number[] = data.nodes.map((x: any) => x.x);
  const ys: number[] = data.nodes.map((x: any) => x.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  // fitView(xs, ys, 1200, 800, 36), as in export-html-client.ts
  const spanX = maxX - minX, spanY = maxY - minY;
  const usableW = 1200 - 72, usableH = 800 - 72;
  let k = Math.min(spanX ? usableW / spanX : Infinity, spanY ? usableH / spanY : Infinity);
  if (!Number.isFinite(k)) k = 1;
  k = Math.max(0.01, Math.min(10, k));
  const cell = 24;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const key = `${Math.floor(xs[i]! / cell)},${Math.floor(ys[i]! / cell)}`;
    (grid.get(key) ?? grid.set(key, []).get(key)!).push(i);
  }
  let overlap = 0, stacked = 0, minNn = Infinity;
  const nn = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let best = Infinity;
    const cx = Math.floor(xs[i]! / cell), cy = Math.floor(ys[i]! / cell);
    for (let ring = 1; ring <= 60 && best === Infinity; ring++) {
      for (let dx = -ring; dx <= ring; dx++) for (let dy = -ring; dy <= ring; dy++) {
        for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (j === i) continue;
          const d = Math.hypot(xs[i]! - xs[j]!, ys[i]! - ys[j]!);
          if (d < best) best = d;
        }
      }
    }
    nn[i] = best;
    if (Number.isFinite(best)) minNn = Math.min(minNn, best);
    if (best * k < 10) overlap++;      // two radius-5*k circles overlap in bitmap px
    if (best * k < 2) stacked++;       // centres closer than 2 bitmap px: a click cannot tell them apart
  }
  const sorted = Array.from(nn).sort((a, b) => a - b);
  const med = sorted[Math.floor(n / 2)];
  console.log(`${file.split("/").pop()}: nodes=${n} bbox=${(maxX - minX).toFixed(1)}x${(maxY - minY).toFixed(1)} fit k=${k.toFixed(3)} drawn radius=${(5 * k).toFixed(1)}px | nn world min=${minNn.toFixed(2)} median=${med?.toFixed(2)} | circles overlap (nn*k<10px)=${overlap} (${(100 * overlap / n).toFixed(1)}%) | stacked (nn*k<2px)=${stacked} | outside fit=0`);
}
