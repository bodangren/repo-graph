// Review A r2: divergence census of the exported coordinates, per page in a directory.
// For each page: the max absolute coordinate, the count of nodes beyond 1e4 and 1e6,
// coordinates not in the one-decimal form, and the fitView zoom that the page will use.
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-a2626a5";
const { CLIENT_LOGIC } = await import(join(S, process.argv[3] ?? "copy", "graphing-tools/export-html-client.ts"));
const api = new Function(`${CLIENT_LOGIC}; return { fitView };`)();
const dir = process.argv[2] ?? join(S, "oracle");
const pages = readdirSync(dir).filter((f) => f.endsWith(".html")).sort((a, b) => Number(a.replace(/\D/g, "")) - Number(b.replace(/\D/g, "")));
for (const page of pages) {
  const html = readFileSync(join(dir, page), "utf8");
  const m = /id="rg-data">([^<]*)<\/script>/.exec(html);
  if (!m) continue;
  const data = JSON.parse(m[1]!) as { nodes: Array<{ x: number; y: number }>; edges: number[][] };
  const xs = data.nodes.map((n) => n.x), ys = data.nodes.map((n) => n.y);
  let maxAbs = 0, over4 = 0, over6 = 0, badForm = 0;
  for (let i = 0; i < xs.length; i++) {
    const a = Math.max(Math.abs(xs[i]!), Math.abs(ys[i]!));
    maxAbs = Math.max(maxAbs, a);
    if (a > 1e4) over4++;
    if (a > 1e6) over6++;
    if (!/^-?\d+(\.\d)?$/.test(String(xs[i])) || !/^-?\d+(\.\d)?$/.test(String(ys[i]))) badForm++;
  }
  // Distinct canvas pixels after fitView: a low count means the view collapses many nodes into one dot.
  const view = api.fitView(xs, ys, 1200, 800, 36);
  const px = new Set(xs.map((x, i) => `${Math.round(x * view.k + view.x)},${Math.round(ys[i]! * view.k + view.y)}`));
  console.log(`${page}: nodes=${xs.length} edges=${data.edges.length} maxAbs=${maxAbs.toExponential(2)} over1e4=${over4} over1e6=${over6} badForm=${badForm} fitK=${view.k.toExponential(2)} distinctPixels=${px.size}`);
}
