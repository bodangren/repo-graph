// Review C Phase 3: does the layout place connected nodes closer than random pairs? (no browser)
// Usage: bun layout-quality.ts <html-file>...
import { readFileSync } from "node:fs";

for (const file of process.argv.slice(2)) {
  const html = readFileSync(file, "utf8");
  const m = html.match(/<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/)!;
  const data = JSON.parse(m[1]!);
  const n = data.nodes.length;
  const d = (a: number, b: number) => Math.hypot(data.nodes[a].x - data.nodes[b].x, data.nodes[a].y - data.nodes[b].y);
  const edgeLen = data.edges.map((e: number[]) => d(e[0]!, e[1]!)).sort((a: number, b: number) => a - b);
  const meanEdge = edgeLen.reduce((a: number, b: number) => a + b, 0) / edgeLen.length;
  let s = 7;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  let sum = 0;
  const R = 20000;
  for (let i = 0; i < R; i++) sum += d(Math.floor(rnd() * n), Math.floor(rnd() * n));
  const meanRand = sum / R;
  const med = edgeLen[Math.floor(edgeLen.length / 2)];
  console.log(`${file.split("/").pop()}: edges=${edgeLen.length} mean edge length=${meanEdge.toFixed(1)} median=${med?.toFixed(1)} | mean random-pair distance=${meanRand.toFixed(1)} | ratio edge/random=${(meanEdge / meanRand).toFixed(2)} (1.00 means the layout ignores the edges; the spring rest length is 55)`);
}
