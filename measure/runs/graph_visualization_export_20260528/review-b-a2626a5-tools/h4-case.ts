// h4: one in-process scale case for exportHtml / computeLayout.
// usage: bun h4-case.ts <kind> <nodes> <edges> [filePathLen] [nameLen] [write]
// kinds: random | star | complete | dup | selfloop
import { writeFileSync } from "fs";
import { join } from "path";
import { SCRATCH } from "./lib";
import { exportHtml } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-html";
import { computeLayout } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-layout";
import type { ExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/contract";

const [kind = "random", nArg = "1000", eArg = "1000", fpArg = "0", nameArg = "12", write = "no"] = process.argv.slice(2);
const N = Number(nArg);
const E = Number(eArg);
const fpLen = Number(fpArg);
const nameLen = Number(nameArg);

let seed = 12345;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

const nodes: ExportGraph["nodes"] = [];
for (let i = 0; i < N; i++) {
  const dir = `/home/user/project/packages/pkg${i % 50}/src/dir${i % 300}`;
  const file = fpLen > 0 ? "/" + "f".repeat(fpLen - 1) : `${dir}/file${i % 2000}.ts`;
  const name = nameLen > 12 ? ("n" + i + "_").padEnd(nameLen, "x") : `symbol${i}`;
  nodes.push({ id: `function:${file}:${name}:${i}`, type: i % 7 === 0 ? "class" : "function", name, file_path: file, package_id: `pkg${i % 50}` });
}
const edges: ExportGraph["edges"] = [];
const seen = new Set<string>();
const push = (a: number, b: number, t: string) => {
  const key = `${a}|${b}|${t}`;
  if (seen.has(key)) return;
  seen.add(key);
  edges.push({ source: nodes[a]!.id, target: nodes[b]!.id, type: t });
};
if (kind === "star") {
  for (let i = 1; i < N; i++) push(0, i, "calls");
} else if (kind === "complete") {
  for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) push(i, j, "calls");
} else if (kind === "selfloop") {
  for (let i = 0; i < N; i++) push(i, i, i % 2 ? "calls" : "contains");
  for (let i = 0; i < E; i++) push(Math.floor(rnd() * N), Math.floor(rnd() * N), "calls");
} else if (kind === "dup") {
  // duplicate ids of nodes (same id twice) and the same edge repeated with 3 types
  for (let i = 0; i < E; i++) {
    const a = Math.floor(rnd() * N), b = Math.floor(rnd() * N);
    push(a, b, "calls"); push(a, b, "imports"); push(a, b, "references");
  }
  nodes.push(...nodes.slice(0, Math.min(1000, N)));
} else {
  for (let i = 0; i < E; i++) push(Math.floor(rnd() * N), Math.floor(rnd() * N), i % 5 === 0 ? "imports" : "calls");
}
const graph: ExportGraph = { nodes, edges };
const gcBefore = process.memoryUsage().rss;
const t0 = performance.now();
const html = exportHtml(graph, { title: "t" });
const t1 = performance.now();
const bytes = Buffer.byteLength(html);
const out: Record<string, unknown> = {
  kind, nodes: nodes.length, edges: edges.length, filePathLen: fpLen, nameLen,
  exportHtmlMs: Math.round(t1 - t0), htmlBytes: bytes, htmlMiB: Math.round(bytes / 1048576 * 10) / 10,
  over20MiB: bytes > 20971520, maxRssMiB: Math.round((process.resourceUsage().maxRSS) / 1024), rssBeforeMiB: Math.round(gcBefore / 1048576),
};
// layout alone
const idx = new Map(nodes.map((n, i) => [n.id, i] as const));
const le: Array<[number, number]> = [];
for (const e of edges) { const a = idx.get(e.source), b = idx.get(e.target); if (a !== undefined && b !== undefined) le.push([a, b]); }
const t2 = performance.now();
const lay = computeLayout(nodes.length, le);
const t3 = performance.now();
let nan = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
for (let i = 0; i < lay.x.length; i++) {
  if (!Number.isFinite(lay.x[i]!) || !Number.isFinite(lay.y[i]!)) nan++;
  minX = Math.min(minX, lay.x[i]!); maxX = Math.max(maxX, lay.x[i]!); minY = Math.min(minY, lay.y[i]!); maxY = Math.max(maxY, lay.y[i]!);
}
const iterations = Math.max(2, Math.min(24, Math.floor(240000 / nodes.length)));
out.layoutMs = Math.round(t3 - t2);
out.interactions = lay.interactions;
out.iterations = iterations;
out.interactionsPerNodeIter = Math.round((lay.interactions - le.length * iterations) / (nodes.length * iterations) * 100) / 100;
out.nonFinite = nan;
out.bbox = [minX, maxX, minY, maxY];
// positions: distinct count
const pos = new Set<string>();
for (let i = 0; i < lay.x.length; i++) pos.add(lay.x[i] + "," + lay.y[i]);
out.distinctPositions = pos.size;
if (write !== "no") writeFileSync(join(SCRATCH, `scale-${kind}-${N}-${E}.html`), html);
console.log(JSON.stringify(out));
