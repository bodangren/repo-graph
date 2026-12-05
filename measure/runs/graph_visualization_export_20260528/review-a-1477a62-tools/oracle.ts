// Review A Phase 3: independent oracle for export-html on a real scan of this repository.
// It runs the HEAD CLI (scratch copy) in real processes and parses the page with its own code.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-1477a62";
const W = join(S, "oracle");
const DB = join(S, "repo.db");
const CLI = join(S, "copy/graphing-tools/repo-graph.ts");
rmSync(W, { recursive: true, force: true });
mkdirSync(W, { recursive: true });
const { selectExportGraph } = await import(join(S, "copy/graphing-tools/export-filter.ts"));
const { CLIENT_LOGIC, CLIENT_BOOT } = await import(join(S, "copy/graphing-tools/export-html-client.ts"));

const enc = new TextEncoder();
const LS = String.fromCharCode(0x2028);
const UNSAFE_BLOCK = new RegExp("[<>&\\u2028\\u2029]");
const SEPARATORS = new RegExp("[\\u2028\\u2029]");
function bcmp(a: string, b: string): number {
  const x = enc.encode(a), y = enc.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}
function cap(name: string): string {
  const cps = Array.from(name.split("\u0000").join(""));
  return cps.length > 200 ? cps.slice(0, 199).join("") + "…" : cps.join("");
}
function count(hay: string, needle: string): number { return hay.split(needle).length - 1; }

const db = new Database(DB, { readonly: true });
const id = (name: string, type = "function") =>
  (db.query("select id from nodes where name = ? and type = ? order by id limit 1").get(name, type) as { id: string }).id;
const R = { exportDot: id("exportDot"), resolveNode: id("resolveNode"), scanProject: id("scanProject"), computeLayout: id("computeLayout"), exportHtml: id("exportHtml") };

type Opt = { packages?: string[]; nodeTypes?: string[]; edgeTypes?: string[]; from?: string; depth?: number; title?: string };
const sets: Opt[] = [
  {}, { packages: ["repo-graph"] }, { nodeTypes: ["function"] }, { nodeTypes: ["unresolved"] },
  { nodeTypes: ["function", "unresolved"] }, { edgeTypes: ["calls"] }, { packages: ["repo-graph"], edgeTypes: ["calls"] },
  { from: R.exportDot, depth: 1 }, { from: R.exportDot, depth: 2 }, { from: R.exportDot, depth: 3 },
  { from: R.resolveNode, depth: 1, edgeTypes: ["calls"] }, { from: R.resolveNode, depth: 2, edgeTypes: ["calls"] }, { from: R.resolveNode, depth: 3, edgeTypes: ["calls"] },
  { from: R.scanProject, depth: 2, packages: ["repo-graph"] }, { from: R.computeLayout, depth: 1, nodeTypes: ["function"] },
  { from: R.exportHtml, depth: 3, nodeTypes: ["function", "unresolved"] }, { nodeTypes: ["class", "interface"], edgeTypes: ["implements", "extends"] },
  { edgeTypes: ["imports"], nodeTypes: ["file"] }, { edgeTypes: ["contains"] }, { packages: ["repo-graph"], title: "</title><script>x</script> & 'q'  " },
];
const toArgs = (o: Opt) => [
  ...(o.packages ?? []).flatMap((p) => ["--package", p]), ...(o.nodeTypes ?? []).flatMap((t) => ["--node-type", t]),
  ...(o.edgeTypes ?? []).flatMap((t) => ["--edge-type", t]), ...(o.from ? ["--from", o.from] : []),
  ...(o.depth !== undefined ? ["--depth", String(o.depth)] : []), ...(o.title !== undefined ? ["--title", o.title] : []),
];
function escTitle(t: string): string { return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }

const dbBefore = { sha: new Bun.CryptoHasher("sha256").update(readFileSync(DB)).digest("hex"), mtime: statSync(DB).mtimeMs };
let failures = 0;
const fail = (set: number, msg: string) => { failures++; console.log(`FAIL set ${set}: ${msg}`); };
for (let s = 0; s < sets.length; s++) {
  const o = sets[s]!;
  const sel = selectExportGraph(db, { packages: o.packages, nodeTypes: o.nodeTypes, edgeTypes: o.edgeTypes, from: o.from, depth: o.depth });
  if (sel.kind !== "ok") { fail(s, `selection ${sel.kind}`); continue; }
  const target = join(W, `s${s}.html`);
  const r = Bun.spawnSync([process.execPath, CLI, "export-html", DB, ...toArgs(o), "-o", target], { cwd: W, stdout: "pipe", stderr: "pipe", env: { ...process.env, TMPDIR: join(S, "tmp") } });
  if (r.exitCode !== 0) { fail(s, `exit ${r.exitCode} ${r.stderr.toString()}`); continue; }
  if (r.stdout.length !== 0) fail(s, "stdout not empty with -o");
  const errLines = r.stderr.toString().trimEnd().split("\n");
  const wrote = `Wrote ${target}: ${sel.graph.nodes.length} nodes, ${sel.graph.edges.length} edges`;
  if (JSON.stringify(errLines) !== JSON.stringify([...sel.notes, wrote])) fail(s, `stderr ${JSON.stringify(errLines)}`);
  const html = readFileSync(target, "utf8");
  if (html.endsWith("\n")) fail(s, "trailing newline in -o file");
  // own skeleton parse
  if (!html.startsWith('<!DOCTYPE html>\n<html lang="en">')) fail(s, "doctype or lang");
  if (count(html, "<script") !== 2 || count(html, "</script") !== 2) fail(s, `script counts ${count(html, "<script")}/${count(html, "</script")}`);
  if (count(html, "<style") !== 1) fail(s, "style count");
  const m = /<script type="application\/json" id="rg-data">([^<]*)<\/script>\n<script>([\s\S]*)<\/script>\n<\/body>\n<\/html>$/.exec(html);
  if (!m) { fail(s, "data block regex"); continue; }
  if (m[2] !== CLIENT_LOGIC + CLIENT_BOOT) fail(s, "renderer is not CLIENT_LOGIC + CLIENT_BOOT");
  const raw = m[1]!;
  if (UNSAFE_BLOCK.test(raw)) fail(s, "raw unsafe char in block");
  const outside = html.replace(raw, "");
  for (const tok of ["http://", "https://", "src=", "href=", "url(", "@import", "<link", "<img", "<iframe", "<object", "<embed"]) if (outside.includes(tok)) fail(s, `outside holds ${tok}`);
  const title = o.title ?? "repo-graph Visualization";
  if (!html.includes(`<title>${escTitle(title)}</title>`) || !html.includes(`<h1>${escTitle(title)}</h1>`)) fail(s, "title escape");
  if (SEPARATORS.test(html)) fail(s, "raw U+2028 or U+2029 in the page");
  const data = JSON.parse(raw) as { nodes: Array<Record<string, unknown>>; edges: number[][]; edgeTypes: string[] };
  if (JSON.stringify(Object.keys(data)) !== JSON.stringify(["nodes", "edges", "edgeTypes"])) fail(s, `top keys ${Object.keys(data)}`);
  const wantNodes = [...sel.graph.nodes].sort((a, b) => bcmp(a.id, b.id));
  if (data.nodes.length !== wantNodes.length) fail(s, "node count");
  for (let i = 0; i < wantNodes.length; i++) {
    const g = data.nodes[i]!, w = wantNodes[i]!;
    if (JSON.stringify(Object.keys(g)) !== JSON.stringify(["id", "label", "type", "file", "package", "x", "y"])) { fail(s, `node keys ${Object.keys(g)}`); break; }
    if (g.id !== w.id || g.label !== cap(w.name) || g.type !== w.type || g.file !== w.file_path || g.package !== w.package_id) { fail(s, `node ${i} ${w.id}`); break; }
    for (const k of ["x", "y"] as const) {
      const v = g[k] as number;
      if (!Number.isFinite(v) || !/^-?\d+(\.\d)?$/.test(String(v))) { fail(s, `coordinate ${k}=${v} at ${i}`); break; }
    }
  }
  for (let i = 1; i < data.nodes.length; i++) if (bcmp(data.nodes[i - 1]!.id as string, data.nodes[i]!.id as string) >= 0) { fail(s, "node byte order"); break; }
  const wantTypes = [...new Set(sel.graph.edges.map((e: { type: string }) => e.type))].sort(bcmp);
  if (JSON.stringify(data.edgeTypes) !== JSON.stringify(wantTypes)) fail(s, "edgeTypes");
  const wantEdges = [...sel.graph.edges].sort((a, b) => bcmp(a.source, b.source) || bcmp(a.target, b.target) || bcmp(a.type, b.type));
  if (data.edges.length !== wantEdges.length) fail(s, "edge count");
  for (let j = 0; j < wantEdges.length; j++) {
    const e = data.edges[j]!, w = wantEdges[j]!;
    if (e.length !== 3 || !e.every((n) => Number.isInteger(n) && n >= 0)) { fail(s, `edge shape ${j}`); break; }
    if (e[0]! >= data.nodes.length || e[1]! >= data.nodes.length || e[2]! >= data.edgeTypes.length) { fail(s, `edge range ${j}`); break; }
    if (data.nodes[e[0]!]!.id !== w.source || data.nodes[e[1]!]!.id !== w.target || data.edgeTypes[e[2]!] !== w.type) { fail(s, `edge ${j}`); break; }
  }
  // stdout path for this set: equals the -o file plus one newline
  if (s % 5 === 0) {
    const p = Bun.spawnSync([process.execPath, CLI, "export-html", DB, ...toArgs(o)], { cwd: W, stdout: "pipe", stderr: "pipe", env: { ...process.env, TMPDIR: join(S, "tmp") } });
    if (Buffer.from(p.stdout).toString("utf8") !== html + "\n") fail(s, `stdout differs from file plus newline (${p.stdout.length} vs ${Buffer.byteLength(html) + 1})`);
    const q = Bun.spawnSync([process.execPath, CLI, "export-html", DB, ...toArgs(o)], { cwd: W, stdout: "pipe", stderr: "pipe", env: { ...process.env, TMPDIR: join(S, "tmp") } });
    if (!Buffer.from(q.stdout).equals(Buffer.from(p.stdout))) fail(s, "second run differs");
  }
  console.log(`set ${s} ok? nodes=${data.nodes.length} edges=${data.edges.length} types=${data.edgeTypes.length} bytes=${Buffer.byteLength(html)} ${JSON.stringify(toArgs(o)).slice(0, 100)}`);
}
db.close();
const dbAfter = { sha: new Bun.CryptoHasher("sha256").update(readFileSync(DB)).digest("hex"), mtime: statSync(DB).mtimeMs };
const strays = ["-wal", "-shm", "-journal"].filter((x) => existsSync(DB + x));
console.log(`sets ${sets.length} failures ${failures}; db unchanged: ${dbBefore.sha === dbAfter.sha && dbBefore.mtime === dbAfter.mtime}; stray db files ${strays.length}`);
