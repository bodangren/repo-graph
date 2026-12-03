// Review A r2: byte identity of exportDot at HEAD against the d60bd13 renderer, plus timing.
// It opens the scan database read-only and writes no file.
import { Database } from "bun:sqlite";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";
import { exportDot } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-dot";
import { exportDot as oldDot } from "/home/daniebo/.cache/repo-graph-scratch/review-a-1d63224/old/graphing-tools/export-dot";
import type { ExportGraph, ExportGraphNode, ExportSelectOptions } from "/home/daniebo/Desktop/repo-graph/graphing-tools/contract";

const db = new Database(process.argv[2]!, { readonly: true });
const idOf = (name: string) =>
  (db.query("SELECT id FROM nodes WHERE name = ? AND type = 'function' AND file_path NOT LIKE '%.test.ts' ORDER BY id LIMIT 1").get(name) as { id: string } | null)?.id;
const roots = ["exportDot", "handleExportDot", "selectExportGraph", "parseExportDotArgs", "resolveNode"].map(idOf).filter((x): x is string => !!x);
const sets: Array<[string, ExportSelectOptions]> = [
  ["{}", {}], ["package repo-graph", { packages: ["repo-graph"] }],
  ["package repo-graph + edge calls", { packages: ["repo-graph"], edgeTypes: ["calls"] }],
  ["node-type function", { nodeTypes: ["function"] }],
  ["node-type class,interface,type_alias", { nodeTypes: ["class", "interface", "type_alias"] }],
  ["node-type function,unresolved", { nodeTypes: ["function", "unresolved"] }],
  ["node-type unresolved", { nodeTypes: ["unresolved"] }],
  ["edge-type imports", { edgeTypes: ["imports"] }],
  ["edge-type calls,contains", { edgeTypes: ["calls", "contains"] }],
  ["package nosuch", { packages: ["nosuch"] }],
];
for (const r of roots) for (const depth of [1, 2, 3]) {
  sets.push([`from ${r.split(":").pop()} d${depth}`, { from: r, depth }]);
  sets.push([`from ${r.split(":").pop()} d${depth} + calls + function`, { from: r, depth, edgeTypes: ["calls"], nodeTypes: ["function"] }]);
}
let same = 0;
let looseSets = 0;
for (const [name, opts] of sets) {
  const sel = selectExportGraph(db, opts);
  if (sel.kind !== "ok") { console.log(`${name}: kind ${sel.kind}`); continue; }
  const a = exportDot(sel.graph);
  const b = oldDot(sel.graph);
  const rev = exportDot({ nodes: [...sel.graph.nodes].reverse(), edges: [...sel.graph.edges].reverse() });
  const loose = sel.graph.nodes.filter((n) => n.file_path === "").length;
  if (loose > 0) looseSets++;
  if (a === b && a === rev) same++; else console.log(`${name}: DIFFERS (new==old ${a === b}, reversed ${a === rev})`);
}
console.log(`repo sets ${sets.length} byte-identical to d60bd13 ${same}; sets with loose nodes ${looseSets}`);
db.close();

// Hostile graph: NUL, quotes, backslashes, CR/LF, astral, long names, "" paths, odd paths, empty graph.
const n = (id: string, name: string, file_path: string, type = "function"): ExportGraphNode => ({ id, type, name, file_path, package_id: null });
const hostile: ExportGraph = {
  nodes: [
    n("b\0id", "x\0y", "z/é.ts"), n("a\"q", "q\"uote\\", "a/b.ts", "class"), n("c\r\nd", "line\r\nbreak\rcr\nlf", "a/b.ts", "interface"),
    n("unresolved:foo", "foo", "", "unresolved"), n("unresolved:Bar", "Bar", "", "unresolved"), n("ph:é", "é".repeat(250), ""),
    n("long", "x".repeat(198) + "😀" + "yy", "Z.ts", "type_alias"), n("astral", "😀".repeat(201), "a/b.ts"),
    n("dup1", "same", "\"q\".ts"), n("dup2", "same", "\\back\\.ts"), n("dup3", "same", "a/b.ts", "schema"),
    n("nl", "n", "line\nbreak.ts"), n("sp", "s", " "), n("emo", "e", "😀.ts"), n("upper", "u", "B.ts"),
  ],
  edges: [
    { source: "a\"q", target: "b\0id", type: "calls" }, { source: "a\"q", target: "b\0id", type: "imports" },
    { source: "unresolved:foo", target: "long", type: "calls" }, { source: "c\r\nd", target: "unresolved:Bar", type: "extends" },
    { source: "dup1", target: "dup2", type: "references" }, { source: "ph:é", target: "ph:é", type: "calls" },
  ],
};
const hs: Array<[string, ExportGraph]> = [
  ["hostile", hostile],
  ["hostile reversed", { nodes: [...hostile.nodes].reverse(), edges: [...hostile.edges].reverse() }],
  ["only loose", { nodes: hostile.nodes.filter((x) => x.file_path === ""), edges: [] }],
  ["no loose", { nodes: hostile.nodes.filter((x) => x.file_path !== ""), edges: [] }],
  ["empty", { nodes: [], edges: [] }],
];
for (const [name, g] of hs) console.log(`${name}: new==old ${exportDot(g) === oldDot(g)}`);
const doc = exportDot(hostile);
const lines = doc.split("\n");
const lastClose = lines.lastIndexOf("  }");
const looseLines = lines.filter((l, i) => i > lastClose && /^  "/.test(l) && !l.includes(" -> "));
console.log(`hostile clusters: ${lines.filter((l) => l.startsWith("    label=")).map((l) => l.slice(10, -1)).join(" | ")}`);
console.log(`hostile loose after last cluster: ${looseLines.length} (want 3): ${looseLines.map((l) => l.split(" [")[0]).join(" ")}`);

// Timing: many files.
function synth(nodes: number, files: number): ExportGraph {
  const g: ExportGraph = { nodes: [], edges: [] };
  for (let i = 0; i < nodes; i++) g.nodes.push(n(`id${i}`, `name${i}`, i % 97 === 0 ? "" : `src/f${i % files}.ts`));
  for (let i = 0; i < nodes; i++) g.edges.push({ source: `id${i}`, target: `id${(i * 7 + 1) % nodes}`, type: "calls" });
  return g;
}
for (const [nodes, files, compareOld] of [[10000, 200, true], [10000, 10000, true], [50000, 50000, false]] as const) {
  const g = synth(nodes, files);
  const times: number[] = [];
  let d = "";
  for (let k = 0; k < 3; k++) { const t = performance.now(); d = exportDot(g); times.push(Math.round(performance.now() - t)); }
  const eq = compareOld ? String(oldDot(g) === d) : "skipped (old takes ~20 s)";
  console.log(`synthetic ${nodes} nodes / ${files} files: ${times.join(", ")} ms; ${Buffer.byteLength(d)} B; new==old ${eq}`);
}
