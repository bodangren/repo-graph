// Review A independent DOT oracle. A general DOT tokenizer and a recursive parser, not the test validator.
// It opens the scan database read-only and writes no file.
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import { readFileSync, statSync } from "fs";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";
import { exportDot } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-dot";
import type { ExportGraph, ExportSelectOptions } from "/home/daniebo/Desktop/repo-graph/graphing-tools/contract";

type Tok = { k: "id" | "str" | "p"; v: string; line: number };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  let line = 1;
  while (i < src.length) {
    const c = src[i]!;
    if (c === "\n") { line++; i++; continue; }
    if (c === " " || c === "\t") { i++; continue; }
    if (c === "\0") throw new Error(`raw NUL outside a string at line ${line}`);
    if (c === '"') {
      let v = "";
      i++;
      for (;;) {
        if (i >= src.length) throw new Error(`unterminated string at line ${line}`);
        const d = src[i]!;
        if (d === '"') { i++; break; }
        if (d === "\n" || d === "\r") throw new Error(`raw line break inside a string at line ${line}`);
        if (d === "\0") throw new Error(`raw NUL inside a string at line ${line}`);
        if (d === "\\") {
          const e = src[i + 1];
          if (e === "\\") v += "\\";
          else if (e === '"') v += '"';
          else if (e === "n") v += "\n";
          else throw new Error(`escape \\${e} at line ${line}`);
          i += 2;
          continue;
        }
        v += d;
        i++;
      }
      out.push({ k: "str", v, line });
      continue;
    }
    if (src.startsWith("->", i)) { out.push({ k: "p", v: "->", line }); i += 2; continue; }
    if ("{}[];,=".includes(c)) { out.push({ k: "p", v: c, line }); i++; continue; }
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i, i + 200));
    if (m) { out.push({ k: "id", v: m[0], line }); i += m[0].length; continue; }
    throw new Error(`unexpected character ${JSON.stringify(c)} at line ${line}`);
  }
  return out;
}

type Parsed = {
  clusters: Array<{ id: string; label: string; nodes: string[] }>;
  nodes: Map<string, { label: string; shape?: string; cluster: string | null; order: number }>;
  edges: Array<{ s: string; t: string; label: string; line: number }>;
  statementLines: number[];
};

function parse(src: string): Parsed {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const take = (k?: Tok["k"], v?: string): Tok => {
    const t = toks[p];
    if (!t) throw new Error(`unexpected end, wanted ${v ?? k}`);
    if ((k && t.k !== k) || (v !== undefined && t.v !== v)) throw new Error(`line ${t.line}: wanted ${v ?? k}, got ${t.k} ${JSON.stringify(t.v)}`);
    p++;
    return t;
  };
  const res: Parsed = { clusters: [], nodes: new Map(), edges: [], statementLines: [] };
  const attrs = (): Map<string, string> => {
    const m = new Map<string, string>();
    take("p", "[");
    for (;;) {
      const key = take("id").v;
      take("p", "=");
      const t = toks[p++]!;
      if (t.k === "p") throw new Error(`line ${t.line}: attribute value missing`);
      if (m.has(key)) throw new Error(`line ${t.line}: attribute ${key} twice`);
      m.set(key, t.v);
      const n = take("p");
      if (n.v === "]") break;
      if (n.v !== ",") throw new Error(`line ${n.line}: wanted , or ]`);
    }
    return m;
  };
  const stmts = (cluster: { id: string; label: string; nodes: string[] } | null) => {
    while (peek() && !(peek()!.k === "p" && peek()!.v === "}")) {
      const t = peek()!;
      if (t.k === "id" && t.v === "subgraph") {
        if (cluster) throw new Error(`line ${t.line}: nested subgraph`);
        p++;
        const id = take("id").v;
        take("p", "{");
        const c = { id, label: "", nodes: [] as string[] };
        res.clusters.push(c);
        stmts(c);
        take("p", "}");
        continue;
      }
      if (t.k === "id" && toks[p + 1]?.v === "=") {
        p++;
        take("p", "=");
        const v = take("str").v;
        const semi = take("p", ";");
        res.statementLines.push(semi.line);
        if (t.v !== "label" || !cluster) throw new Error(`line ${t.line}: graph attribute ${t.v} outside a cluster`);
        cluster.label = v;
        continue;
      }
      const a = take("str");
      if (peek()?.v === "->") {
        p++;
        const b = take("str");
        const at = attrs();
        const semi = take("p", ";");
        if (semi.line !== a.line) throw new Error(`line ${a.line}: edge statement spans lines`);
        res.statementLines.push(semi.line);
        res.edges.push({ s: a.v, t: b.v, label: at.get("label") ?? "<none>", line: a.line });
        continue;
      }
      const at = attrs();
      const semi = take("p", ";");
      if (semi.line !== a.line) throw new Error(`line ${a.line}: node statement spans lines`);
      res.statementLines.push(semi.line);
      if (res.nodes.has(a.v)) throw new Error(`node ${a.v} declared twice`);
      res.nodes.set(a.v, { label: at.get("label") ?? "<none>", shape: at.get("shape"), cluster: cluster?.id ?? null, order: res.nodes.size });
      if (cluster) cluster.nodes.push(a.v);
    }
  };
  take("id", "digraph");
  if (take("id").v !== "repo_graph") throw new Error("graph name");
  take("p", "{");
  stmts(null);
  take("p", "}");
  if (p !== toks.length) throw new Error("trailing tokens after the closing brace");
  return res;
}

const enc = new TextEncoder();
function bcmp(a: string, b: string): number {
  const x = enc.encode(a), y = enc.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}
function cap(name: string): string {
  const cps = Array.from(name.split("\0").join(""));
  return cps.length > 200 ? cps.slice(0, 199).join("") + "…" : cps.join("");
}
function shapeOf(type: string): string | undefined {
  return ({ function: "box", class: "ellipse", interface: "diamond", type_alias: "hexagon" } as Record<string, string>)[type];
}

function check(graph: ExportGraph, doc: string): string[] {
  const errs: string[] = [];
  const lines = doc.split("\n");
  if (lines[0] !== "digraph repo_graph {") errs.push("first line");
  if (lines[lines.length - 1] !== "}") errs.push("last line");
  if (doc.endsWith("\n")) errs.push("trailing newline");
  for (const [i, l] of lines.entries()) {
    const tl = l.trim();
    if (!(tl.endsWith(";") || tl.endsWith("{") || tl === "}")) errs.push(`line ${i + 1} is not one statement: ${tl.slice(0, 60)}`);
  }
  let parsed: Parsed;
  try { parsed = parse(doc); } catch (e) { return [...errs, `parse: ${(e as Error).message}`]; }
  // Node set, order and attributes.
  const ids = graph.nodes.map((n) => n.id);
  if (parsed.nodes.size !== ids.length) errs.push(`node count ${parsed.nodes.size} != ${ids.length}`);
  for (const n of graph.nodes) {
    const d = parsed.nodes.get(n.id);
    if (!d) { errs.push(`missing node ${n.id}`); continue; }
    if (d.label !== cap(n.name)) errs.push(`label of ${n.id}`);
    if (d.shape !== shapeOf(n.type)) errs.push(`shape of ${n.id}: ${d.shape}`);
    const c = parsed.clusters.find((x) => x.id === d.cluster);
    if (n.file_path === "" ? d.cluster !== null : c?.label !== n.file_path) errs.push(`cluster of ${n.id}`);
  }
  // Cluster ids, labels and order.
  const paths = [...new Set(graph.nodes.map((n) => n.file_path).filter((x) => x !== ""))].sort(bcmp);
  if (parsed.clusters.length !== paths.length) errs.push(`cluster count ${parsed.clusters.length} != ${paths.length}`);
  parsed.clusters.forEach((c, k) => {
    if (c.id !== `cluster_${k}`) errs.push(`cluster id ${c.id} at ${k}`);
    if (c.label !== paths[k]) errs.push(`cluster label at ${k}`);
    for (let i = 1; i < c.nodes.length; i++) if (bcmp(c.nodes[i - 1]!, c.nodes[i]!) >= 0) errs.push(`node order in ${c.id}`);
  });
  const loose = [...parsed.nodes.entries()].filter(([, v]) => v.cluster === null);
  const lastClustered = Math.max(-1, ...[...parsed.nodes.values()].filter((v) => v.cluster !== null).map((v) => v.order));
  if (loose.some(([, v]) => v.order < lastClustered)) errs.push("a loose node before a cluster node");
  for (let i = 1; i < loose.length; i++) if (bcmp(loose[i - 1]![0], loose[i]![0]) >= 0) errs.push("loose node order");
  // Edges: count, endpoints, order, labels, equality with the selection.
  if (parsed.edges.length !== graph.edges.length) errs.push(`edge count ${parsed.edges.length} != ${graph.edges.length}`);
  for (const e of parsed.edges) {
    if (!parsed.nodes.has(e.s)) errs.push(`undeclared source ${e.s}`);
    if (!parsed.nodes.has(e.t)) errs.push(`undeclared target ${e.t}`);
  }
  const want = [...graph.edges].sort((a, b) => bcmp(a.source, b.source) || bcmp(a.target, b.target) || bcmp(a.type, b.type));
  want.forEach((w, i) => {
    const g = parsed.edges[i];
    if (!g || g.s !== w.source || g.t !== w.target || g.label !== w.type) errs.push(`edge ${i} differs`);
  });
  const triples = new Set(parsed.edges.map((e) => `${e.s}\u0001${e.t}\u0001${e.label}`));
  if (triples.size !== parsed.edges.length) errs.push("duplicate edge triple");
  return errs;
}

const dbPath = process.argv[2]!;
const before = { hash: createHash("sha256").update(readFileSync(dbPath)).digest("hex"), mtime: statSync(dbPath).mtimeMs };
const db = new Database(dbPath, { readonly: true });
const idOf = (name: string, type = "function") =>
  (db.query("SELECT id FROM nodes WHERE name = ? AND type = ? AND file_path NOT LIKE '%.test.ts' ORDER BY id LIMIT 1").get(name, type) as { id: string } | null)?.id;
const roots = ["exportDot", "handleExportDot", "selectExportGraph", "parseExportDotArgs", "resolveNode"].map((n) => idOf(n)).filter((x): x is string => !!x);
const sets: Array<[string, ExportSelectOptions]> = [
  ["{}", {}],
  ["package repo-graph", { packages: ["repo-graph"] }],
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
  sets.push([`from ${r.split(":").pop()} depth ${depth}`, { from: r, depth }]);
  sets.push([`from ${r.split(":").pop()} depth ${depth} + edge calls + node function`, { from: r, depth, edgeTypes: ["calls"], nodeTypes: ["function"] }]);
}
let failures = 0;
for (const [name, opts] of sets) {
  const sel = selectExportGraph(db, opts);
  if (sel.kind !== "ok") { console.log(`${name}: kind ${sel.kind}`); failures++; continue; }
  const t0 = performance.now();
  const doc = exportDot(sel.graph);
  const ms = performance.now() - t0;
  const again = exportDot({ nodes: [...sel.graph.nodes].reverse(), edges: [...sel.graph.edges].reverse() });
  const errs = check(sel.graph, doc);
  if (again !== doc) errs.push("not byte-equal on reversed input");
  const sqlEdges = sel.graph.edges.length;
  console.log(`${name}: nodes ${sel.graph.nodes.length} edges ${sqlEdges} bytes ${Buffer.byteLength(doc)} ${ms.toFixed(0)} ms -> ${errs.length === 0 ? "OK" : "FAIL " + errs.slice(0, 5).join("; ")}`);
  if (errs.length > 0) failures++;
}
// Negative controls: the oracle must reject broken documents.
const good = exportDot((selectExportGraph(db, { from: roots[0]!, depth: 1 }) as { graph: ExportGraph }).graph);
const g0 = (selectExportGraph(db, { from: roots[0]!, depth: 1 }) as { graph: ExportGraph }).graph;
const bad: Array<[string, string]> = [
  ["dropped closing brace", good.slice(0, -1)],
  ["raw quote", good.replace('label="', 'label="a"b')],
  ["raw newline in string", good.replace('label="', 'label="a\nb')],
  ["bad escape", good.replace('label="', 'label="\\t')],
  ["undeclared endpoint", good.replace(/ -> "[^"]*"/, ' -> "nosuch"')],
  ["duplicate node", good.replace(/\n(\s*"[^\n]*shape=box\];)/, "\n$1\n$1")],
];
for (const [name, doc] of bad) {
  const errs = check(g0, doc);
  console.log(`control ${name}: ${errs.length > 0 ? "rejected" : "ACCEPTED (oracle weak)"}`);
}
db.close();
const after = { hash: createHash("sha256").update(readFileSync(dbPath)).digest("hex"), mtime: statSync(dbPath).mtimeMs };
console.log(`sets ${sets.length} failures ${failures}; db unchanged: ${before.hash === after.hash && before.mtime === after.mtime}`);
