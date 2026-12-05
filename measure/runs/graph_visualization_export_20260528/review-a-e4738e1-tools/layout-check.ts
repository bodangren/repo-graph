// Review A r3: check the fixed layout on hubs, a 125k synthetic graph, determinism,
// and the exported page's on-canvas coverage. Read-only against the repo modules.
import { computeLayout } from "../../../../graphing-tools/export-layout";
import { exportHtml } from "../../../../graphing-tools/export-html";
import type { ExportGraph } from "../../../../graphing-tools/contract";

const CANVAS_W = 1200;
const CANVAS_H = 800;
const PADDING = 36;

function stats(values: number[]): { finite: number; bad: number; maxAbs: number; exponent: number } {
  let finite = 0;
  let bad = 0;
  let maxAbs = 0;
  let exponent = 0;
  for (const value of values) {
    if (Number.isFinite(value)) finite += 1;
    else bad += 1;
    const magnitude = Math.abs(value);
    if (magnitude > maxAbs) maxAbs = magnitude;
    if (/e/i.test(JSON.stringify(value))) exponent += 1;
  }
  return { finite, bad, maxAbs, exponent };
}

function fitView(xs: number[], ys: number[]): { x: number; y: number; k: number } {
  let minX = xs[0]!;
  let maxX = xs[0]!;
  let minY = ys[0]!;
  let maxY = ys[0]!;
  for (let i = 1; i < xs.length; i++) {
    if (xs[i]! < minX) minX = xs[i]!;
    if (xs[i]! > maxX) maxX = xs[i]!;
    if (ys[i]! < minY) minY = ys[i]!;
    if (ys[i]! > maxY) maxY = ys[i]!;
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const usableWidth = Math.max(1, CANVAS_W - PADDING * 2);
  const usableHeight = Math.max(1, CANVAS_H - PADDING * 2);
  let k = Math.min(spanX ? usableWidth / spanX : Infinity, spanY ? usableHeight / spanY : Infinity);
  if (!Number.isFinite(k)) k = 1;
  k = Math.max(0.01, Math.min(10, k));
  return { x: CANVAS_W / 2 - (minX + maxX) * k / 2, y: CANVAS_H / 2 - (minY + maxY) * k / 2, k };
}

function onCanvas(xs: number[], ys: number[]): { inside: number; drawnRadius: number; k: number } {
  const view = fitView(xs, ys);
  let inside = 0;
  for (let i = 0; i < xs.length; i++) {
    const sx = xs[i]! * view.k + view.x;
    const sy = ys[i]! * view.k + view.y;
    if (sx >= 0 && sx <= CANVAS_W && sy >= 0 && sy <= CANVAS_H) inside += 1;
  }
  return { inside, drawnRadius: 5 * view.k, k: view.k };
}

function star(leaves: number): Array<[number, number]> {
  return Array.from({ length: leaves }, (_, i) => [0, i + 1] as [number, number]);
}

function runStar(leaves: number): void {
  const edges = star(leaves);
  const started = performance.now();
  const first = computeLayout(leaves + 1, edges);
  const firstMs = performance.now() - started;
  const second = computeLayout(leaves + 1, edges);
  const same = JSON.stringify(first.x) === JSON.stringify(second.x)
    && JSON.stringify(first.y) === JSON.stringify(second.y);
  const values = [...first.x, ...first.y];
  const s = stats(values);
  const canvas = onCanvas(first.x, first.y);
  const unique = new Set(values).size;
  console.log(`star leaves=${leaves} nodes=${leaves + 1} ms=${firstMs.toFixed(1)} interactions=${first.interactions} `
    + `finite=${s.finite} bad=${s.bad} maxAbs=${s.maxAbs.toFixed(1)} exponent=${s.exponent} `
    + `sameBytes=${same} unique=${unique} inside=${canvas.inside}/${leaves + 1} k=${canvas.k.toFixed(3)} drawnRadiusPx=${canvas.drawnRadius.toFixed(2)}`);
}

function runSynthetic125k(): void {
  const count = 125000;
  let state = 987654321;
  const next = (): number => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < 250000; i++) {
    const source = Math.floor(next() * count) % count;
    let target = Math.floor(next() * count) % count;
    if (target === source) target = (target + 1) % count;
    edges.push([source, target]);
  }
  const started = performance.now();
  const layout = computeLayout(count, edges);
  const elapsed = performance.now() - started;
  const values = [...layout.x, ...layout.y];
  const s = stats(values);
  const canvas = onCanvas(layout.x, layout.y);
  console.log(`synthetic nodes=${count} edges=${edges.length} ms=${elapsed.toFixed(0)} interactions=${layout.interactions} `
    + `finite=${s.finite} bad=${s.bad} maxAbs=${s.maxAbs.toFixed(1)} exponent=${s.exponent} `
    + `inside=${canvas.inside}/${count} k=${canvas.k.toFixed(3)}`);
}

function makeHubGraph(leaves: number): ExportGraph {
  const nodes: ExportGraph["nodes"] = [
    { id: "file:/r.ts", type: "file", name: "r.ts", file_path: "/r.ts", package_id: "root" },
  ];
  for (let i = 0; i < leaves; i++) {
    nodes.push({ id: `function:/r.ts:f${i}`, type: "function", name: `f${i}`, file_path: "/r.ts", package_id: "root" });
  }
  const edges: ExportGraph["edges"] = nodes.slice(1).map((node) => ({
    source: "file:/r.ts",
    target: node.id,
    type: "contains",
  }));
  return { nodes, edges };
}

function runPage(leaves: number): void {
  const html = exportHtml(makeHubGraph(leaves), {});
  const startMarker = '<script type="application/json" id="rg-data">';
  const start = html.indexOf(startMarker) + startMarker.length;
  const end = html.indexOf("</script>", start);
  const data = JSON.parse(html.slice(start, end).replaceAll("\\u003c", "<").replaceAll("\\u003e", ">").replaceAll("\\u0026", "&")) as {
    nodes: Array<{ x: number; y: number }>;
  };
  const xs = data.nodes.map((node) => node.x);
  const ys = data.nodes.map((node) => node.y);
  const canvas = onCanvas(xs, ys);
  const s = stats([...xs, ...ys]);
  console.log(`page leaves=${leaves} nodes=${data.nodes.length} bytes=${html.length} bad=${s.bad} maxAbs=${s.maxAbs.toFixed(1)} `
    + `inside=${canvas.inside}/${data.nodes.length} k=${canvas.k.toFixed(3)} drawnRadiusPx=${canvas.drawnRadius.toFixed(2)}`);
  Bun.write(process.env["PAGE_OUT"] ?? "/home/daniebo/.cache/repo-graph-scratch/review-a-e4738e1/hub-page.html", html);
}

function runComplete(size: number): void {
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < size; i++) {
    for (let j = i + 1; j < size; j++) edges.push([i, j]);
  }
  const started = performance.now();
  const layout = computeLayout(size, edges);
  const elapsed = performance.now() - started;
  const values = [...layout.x, ...layout.y];
  const s = stats(values);
  console.log(`complete nodes=${size} edges=${edges.length} ms=${elapsed.toFixed(0)} interactions=${layout.interactions} `
    + `finite=${s.finite} bad=${s.bad} maxAbs=${s.maxAbs.toFixed(1)} exponent=${s.exponent}`);
}

const mode = process.argv[2] ?? "all";
if (mode === "complete") runComplete(2100);
if (mode === "stars" || mode === "all") {
  runStar(40);
  runStar(200);
  runStar(2000);
}
if (mode === "large" || mode === "all") runSynthetic125k();
if (mode === "page" || mode === "all") runPage(2000);
