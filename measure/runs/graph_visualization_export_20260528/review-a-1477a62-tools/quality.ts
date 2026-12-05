// Review A Phase 3: layout structure check and first-view zoom bounds on exported pages.
import { readFileSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-1477a62";
const { CLIENT_LOGIC } = await import(join(S, "copy/graphing-tools/export-html-client.ts"));
const api = new Function(`${CLIENT_LOGIC}; return { fitView, zoomAt };`)();
const pages = ["hostile/two.html", "oracle/s14.html", "oracle/s7.html", "oracle/s8.html", "oracle/s9.html", "oracle/s0.html", "oracle/s4.html"];
for (const page of pages) {
  const html = readFileSync(join(S, page), "utf8");
  const m = /id="rg-data">([^<]*)<\/script>/.exec(html)!;
  const data = JSON.parse(m[1]!) as { nodes: Array<{ x: number; y: number }>; edges: number[][] };
  const xs = data.nodes.map((n) => n.x), ys = data.nodes.map((n) => n.y);
  const dist = (a: number, b: number) => Math.hypot(xs[a]! - xs[b]!, ys[a]! - ys[b]!);
  const edgeMean = data.edges.reduce((s, e) => s + dist(e[0]!, e[1]!), 0) / Math.max(1, data.edges.length);
  let pairSum = 0, pairs = 0;
  for (let i = 0; i < data.nodes.length; i += Math.max(1, Math.floor(data.nodes.length / 400)))
    for (let j = i + 1; j < data.nodes.length; j += Math.max(1, Math.floor(data.nodes.length / 400))) { pairSum += dist(i, j); pairs++; }
  const view = api.fitView(xs, ys, 1200, 800, 36);
  const zin = api.zoomAt(view, 600, 400, 1.15, 0.1, 8);
  console.log(`${page}: nodes=${data.nodes.length} edges=${data.edges.length} meanEdge=${edgeMean.toFixed(1)} meanPair=${(pairSum / Math.max(1, pairs)).toFixed(1)} ratio=${(edgeMean / (pairSum / Math.max(1, pairs))).toFixed(2)} fitK=${view.k.toFixed(3)} firstWheelIn k=${zin.k.toFixed(3)}${zin.k < view.k ? " (zoom-in step shrinks the view)" : ""}`);
}
