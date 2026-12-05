// l2: export a real graph DB through the real CLI and measure what the layout did to the coordinates.
// usage: bun l2-real.ts <db> <outfile.html> [extra export-html args...]
import { readFileSync } from "fs";
import { createHash } from "crypto";
import { SCRATCH, runCli } from "./lib";
import { join } from "path";

const [db, out, ...extra] = process.argv.slice(2);
const before = createHash("sha256").update(readFileSync(db!)).digest("hex");
const r = runCli(["export-html", db!, "-o", out!, ...extra], join(SCRATCH, "run"), { timeoutMs: 100000 });
const html = readFileSync(out!, "utf8");
const m = html.match(/<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/)!;
const data = JSON.parse(m[1]!) as { nodes: Array<{ x: number; y: number; type: string }>; edges: number[][] };
const deg = new Float64Array(data.nodes.length);
for (const e of data.edges) { deg[e[0]!]++; deg[e[1]!]++; }
let maxDeg = 0;
for (const d of deg) maxDeg = Math.max(maxDeg, d);
const xs = data.nodes.map((n) => n.x), ys = data.nodes.map((n) => n.y);
const abs = data.nodes.flatMap((n) => [Math.abs(n.x), Math.abs(n.y)]).sort((a, b) => a - b);
const q = (p: number) => abs[Math.min(abs.length - 1, Math.floor(p * abs.length))]!;
// fitView as in the page (loop form)
const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
const spanX = maxX - minX, spanY = maxY - minY;
const k0 = Math.min(spanX ? (1200 - 72) / spanX : Infinity, spanY ? (800 - 72) / spanY : Infinity);
const k = Math.max(0.01, Math.min(10, Number.isFinite(k0) ? k0 : 1));
const vx = 600 - (minX + maxX) * k / 2, vy = 400 - (minY + maxY) * k / 2;
let inside = 0;
for (const n of data.nodes) {
  const sx = n.x * k + vx, sy = n.y * k + vy;
  if (sx >= 0 && sx <= 1200 && sy >= 0 && sy <= 800) inside++;
}
// distinct screen cells (4px) occupied: a diverged layout stacks nodes in a few cells
const cells = new Set<string>();
for (const n of data.nodes) cells.add(Math.floor((n.x * k + vx) / 4) + "," + Math.floor((n.y * k + vy) / 4));
console.log(JSON.stringify({
  exit: r.code, stderr: r.stderr.trim().slice(0, 200), nodes: data.nodes.length, edges: data.edges.length, maxDegree: maxDeg,
  maxAbs: Number(abs[abs.length - 1]!.toPrecision(4)), p50: Number(q(0.5).toPrecision(4)), p90: Number(q(0.9).toPrecision(4)), p99: Number(q(0.99).toPrecision(4)),
  fitK: Number(k.toPrecision(4)), nodesInsideViewport: inside, distinctScreenCells4px: cells.size, dbHashEqual: createHash("sha256").update(readFileSync(db!)).digest("hex") === before,
  htmlBytes: html.length,
}));
