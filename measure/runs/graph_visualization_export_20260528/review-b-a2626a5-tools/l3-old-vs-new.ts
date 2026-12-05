// l3: build the same graph with the 1477a62 renderer and the a2626a5 renderer; compare layout, data block, size.
// usage: bun l3-old-vs-new.ts <real.html from the new CLI> <outdir>
// The old files come from `git show 1477a62:<path>` into <outdir>/old/graphing-tools (scratch only).
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

const [pageIn, outDir] = process.argv.slice(2) as [string, string];
const REPO = "/home/daniebo/Desktop/repo-graph";
const oldDir = join(outDir, "old", "graphing-tools");
mkdirSync(oldDir, { recursive: true });
for (const f of ["export-html.ts", "export-html-client.ts", "export-layout.ts", "contract.ts"]) {
  const p = Bun.spawnSync(["git", "-C", REPO, "show", `1477a62:graphing-tools/${f}`]);
  if (p.exitCode !== 0) throw new Error(`git show failed for ${f}`);
  writeFileSync(join(oldDir, f), p.stdout);
}
const oldMod = (await import(join(oldDir, "export-html.ts"))) as { exportHtml: (g: unknown, o?: unknown) => string };
const newMod = (await import(join(REPO, "graphing-tools/export-html.ts"))) as { exportHtml: (g: unknown, o?: unknown) => string };

const html = readFileSync(pageIn, "utf8");
const m = html.match(/<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/)!;
const d = JSON.parse(m[1]!) as { nodes: Array<Record<string, string>>; edges: number[][]; edgeTypes: string[] };
const graph = {
  nodes: d.nodes.map((n) => ({ id: n.id, type: n.type, name: n.label, file_path: n.file, package_id: n.package })),
  edges: d.edges.map((e) => ({ source: d.nodes[e[0]!]!.id, target: d.nodes[e[1]!]!.id, type: d.edgeTypes[e[2]!]! })),
};
const oldHtml = oldMod.exportHtml(graph, { title: "t" });
const newHtml = newMod.exportHtml(graph, { title: "t" });
writeFileSync(join(outDir, "real-old.html"), oldHtml);
writeFileSync(join(outDir, "real-new.html"), newHtml);
function stats(label: string, h: string) {
  const dm = h.match(/<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/)!;
  const dd = JSON.parse(dm[1]!) as { nodes: Array<{ x: number; y: number }> };
  const abs = dd.nodes.flatMap((n) => [Math.abs(n.x), Math.abs(n.y)]).sort((a, b) => a - b);
  const xs = dd.nodes.map((n) => n.x), ys = dd.nodes.map((n) => n.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const k = Math.max(0.01, Math.min(10, Math.min((1200 - 72) / (maxX - minX || 1), (800 - 72) / (maxY - minY || 1))));
  const vx = 600 - (minX + maxX) * k / 2, vy = 400 - (minY + maxY) * k / 2;
  let inside = 0;
  for (const n of dd.nodes) { const sx = n.x * k + vx, sy = n.y * k + vy; if (sx >= 0 && sx <= 1200 && sy >= 0 && sy <= 800) inside++; }
  return { label, bytes: h.length, maxAbs: Number(abs[abs.length - 1]!.toPrecision(4)), p50: Number(abs[Math.floor(abs.length / 2)]!.toPrecision(4)), fitK: Number(k.toPrecision(4)), nodesInsideViewport: inside, nodes: dd.nodes.length };
}
console.log(JSON.stringify([stats("old 1477a62", oldHtml), stats("new a2626a5", newHtml)]));
