// Criterion 1 on a self-scan of this repository, with the probe's own DOT checker (copied from probe.ts).
// Usage: bun selfscan.ts <repo> <self.db> <outDir>
import { Database } from "bun:sqlite";
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { mkdirSync, readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const repo = process.argv[2]!;
const db = process.argv[3]!;
const outDir = process.argv[4]!;
const cli = join(repo, "graphing-tools/repo-graph.ts");
mkdirSync(outDir, { recursive: true });

type Parsed = {
  clusters: Array<{ k: number; label: string; nodes: string[] }>;
  nodes: Map<string, { label: string; shape?: string }>;
  edges: Array<{ s: string; t: string; label: string }>;
  loose: string[];
};
function unq(s: string): string {
  if (s.length < 2 || s[0] !== '"' || s[s.length - 1] !== '"') throw new Error(`not quoted: ${s.slice(0, 40)}`);
  let out = "";
  for (let i = 1; i < s.length - 1; i++) {
    const c = s[i]!;
    if (c === "\\") {
      const n = s[++i];
      if (n === "\\") out += "\\";
      else if (n === '"') out += '"';
      else if (n === "n") out += "\n";
      else throw new Error(`bad escape \\${n}`);
    } else if (c === '"') throw new Error("raw quote inside string");
    else if (c === "\n" || c === "\r" || c === "\0") throw new Error("raw break or NUL inside string");
    else out += c;
  }
  return out;
}
function skeleton(line: string): { skel: string; strs: string[] } {
  let skel = "";
  const strs: string[] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') {
        if (line[j] === "\\") j++;
        j++;
      }
      if (j >= line.length) throw new Error("unterminated string");
      strs.push(line.slice(i, j + 1));
      skel += "S";
      i = j + 1;
    } else {
      skel += c;
      i++;
    }
  }
  return { skel, strs };
}
function parseDot(doc: string): Parsed {
  if (doc.endsWith("\n")) throw new Error("trailing newline");
  const lines = doc.split("\n");
  if (lines[0] !== "digraph repo_graph {") throw new Error("bad first line");
  if (lines[lines.length - 1] !== "}") throw new Error("bad last line");
  const res: Parsed = { clusters: [], nodes: new Map(), edges: [], loose: [] };
  let cur: Parsed["clusters"][number] | null = null;
  let depth = 1;
  for (let li = 1; li < lines.length - 1; li++) {
    const line = lines[li]!.trim();
    const { skel, strs } = skeleton(line);
    let m: RegExpMatchArray | null;
    if ((m = skel.match(/^subgraph cluster_(\d+) \{$/))) {
      if (cur !== null) throw new Error("nested cluster");
      cur = { k: Number(m[1]), label: "", nodes: [] };
      res.clusters.push(cur);
      depth++;
    } else if (skel === "}") {
      if (cur === null) throw new Error("stray close");
      cur = null;
      depth--;
    } else if (skel === "label=S;") {
      if (cur === null) throw new Error("label outside cluster");
      cur.label = unq(strs[0]!);
    } else if ((m = skel.match(/^S \[label=S(?:, shape=(box|ellipse|diamond|hexagon))?\];$/))) {
      const id = unq(strs[0]!);
      const label = unq(strs[1]!);
      if (res.nodes.has(id)) throw new Error(`node repeated: ${id.slice(0, 30)}`);
      res.nodes.set(id, { label, shape: m[1] });
      if (cur !== null) cur.nodes.push(id);
      else res.loose.push(id);
    } else if (skel === "S -> S [label=S];") {
      if (cur !== null) throw new Error("edge inside cluster");
      res.edges.push({ s: unq(strs[0]!), t: unq(strs[1]!), label: unq(strs[2]!) });
    } else throw new Error(`unrecognised line ${li + 1}: ${line.slice(0, 80)}`);
  }
  if (depth !== 1 || cur !== null) throw new Error("brace imbalance");
  return res;
}
const bytecmp = (a: string, b: string): number => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const sha = (p: string): string => createHash("sha256").update(readFileSync(p)).digest("hex");

const sql = new Database(db, { readonly: true });
const pkgRows = sql.query("select package_id, count(*) c from nodes group by package_id order by c desc").all() as Array<{ package_id: string | null; c: number }>;
const callsRows = (sql.query("select count(*) c from edges where type='calls'").get() as { c: number }).c;
sql.close();
console.log("package ids:", JSON.stringify(pkgRows), "| calls edge rows:", callsRows);
const pkg = pkgRows.find((r) => r.package_id !== null)!.package_id!;
const hash0 = sha(db);
const mtime0 = statSync(db).mtimeMs;

const outFile = join(outDir, "c1.dot");
const r = spawnSync("bun", [cli, "export-dot", db, "--package", pkg, "--edge-type", "calls", "-o", outFile], { encoding: "utf8", maxBuffer: 1 << 28 });
console.log("export-dot --package", pkg, "--edge-type calls -o: exit", r.status, "| stderr:", JSON.stringify(r.stderr.trimEnd().split("\n").map((l) => l.replace(outDir, "<out>"))));
const doc = readFileSync(outFile, "utf8");
const p = parseDot(doc);
const edgesSorted = p.edges.every((e, i) => i === 0 || (bytecmp(p.edges[i - 1]!.s, e.s) || bytecmp(p.edges[i - 1]!.t, e.t) || bytecmp(p.edges[i - 1]!.label, e.label)) <= 0);
const clustersSorted = p.clusters.every((c, i) => i === 0 || bytecmp(p.clusters[i - 1]!.label, c.label) <= 0);
const nodesSorted = p.clusters.every((c) => c.nodes.every((n, i) => i === 0 || bytecmp(c.nodes[i - 1]!, n) <= 0));
const distinctEdges = new Set(p.edges.map((e) => `${e.s}\u0000${e.t}\u0000${e.label}`)).size;
console.log(
  `valid DOT by own checker: clusters=${p.clusters.length} nodes=${p.nodes.size} edges=${p.edges.length} distinctEdges=${distinctEdges} loose=${p.loose.length}`,
  `| all edge labels calls: ${p.edges.every((e) => e.label === "calls")}`,
  `| endpoints declared: ${p.edges.every((e) => p.nodes.has(e.s) && p.nodes.has(e.t))}`,
  `| sorted (clusters/nodes/edges): ${clustersSorted}/${nodesSorted}/${edgesSorted}`,
  `| cluster ids 0..n-1: ${p.clusters.every((c, i) => c.k === i)}`,
);
const r2 = spawnSync("bun", [cli, "export-dot", db, "--package", pkg, "--edge-type", "calls"], { encoding: "buffer", maxBuffer: 1 << 28 });
console.log("stdout run: exit", r2.status, "| stdout bytes", r2.stdout.length, "= file bytes + 1:", r2.stdout.length === Buffer.byteLength(doc) + 1, "| byte-equal after the newline:", Buffer.compare(r2.stdout.subarray(0, r2.stdout.length - 1), Buffer.from(doc)) === 0);
// the Wrote line numbers equal the checker counts
const wrote = r.stderr.trimEnd().split("\n").pop()!.match(/: (\d+) nodes, (\d+) edges$/);
console.log("Wrote counts equal checker counts:", wrote !== null && Number(wrote[1]) === p.nodes.size && Number(wrote[2]) === p.edges.length);
console.log("database hash unchanged:", sha(db) === hash0, "| mtime unchanged:", statSync(db).mtimeMs === mtime0, "| sidecars:", readdirSync(join(db, "..")).filter((n) => /-(wal|shm|journal)$/.test(n)).length);
