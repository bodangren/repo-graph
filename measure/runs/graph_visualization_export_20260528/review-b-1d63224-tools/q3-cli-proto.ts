// q3: real CLI over a real-schema DB whose nodes.file_path holds prototype keys, an empty path and a NUL path.
// Stdout must equal the d60bd13 exporter on the same selected graph, plus one newline.
import { Database } from "bun:sqlite";
import { join } from "path";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";
import type { ExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/contract";
import { SCRATCH, fill, makeDbAt, oldExportDotPath, runCli, sha, show, shaOf } from "./lib";
import { statSync, readFileSync } from "fs";

const { exportDot: oldDot } = (await import(oldExportDotPath())) as { exportDot: (g: ExportGraph) => string };
const dir = join(SCRATCH, "q3");
const dbPath = join(dir, "db.sqlite");
const KEYS = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "__defineGetter__", "prototype", "then", "toJSON", "", "a\0b", "\0", "__proto__ "];
const db = makeDbAt(dbPath, "/rg-probe");
const nodes = KEYS.flatMap((k, i) => [0, 1].map((j) => ({ id: `function:/rg-probe/x${i}.ts:n${j}`, type: "function", name: `n${j}`, file_path: k, package_id: "root" })));
const edges = nodes.slice(0, -1).map((n, i) => ({ source: n.id, target: nodes[i + 1]!.id, type: "calls" }));
fill(db, nodes, edges);
// read back what SQLite stores for the NUL paths (the DB may cut at NUL)
const back = db.prepare("SELECT file_path FROM nodes ORDER BY id").all() as Array<{ file_path: string }>;
console.log(`stored file_path values (distinct, JSON): ${JSON.stringify([...new Set(back.map((r) => r.file_path))])}`);
db.close();

const h0 = sha(dbPath);
const m0 = statSync(dbPath).mtimeMs;
const r = runCli(["export-dot", dbPath], dir);
console.log(`CLI default: exit=${r.code} signal=${r.signal} ${r.ms} ms stdoutLen=${r.stdout.length} stderr=${show(r.stderr, 200)}`);

const ro = new Database(dbPath, { readonly: true });
const sel = selectExportGraph(ro, {});
ro.close();
if (sel.kind !== "ok") throw new Error("selection not ok: " + sel.kind);
const expected = oldDot(sel.graph) + "\n";
console.log(`stdout equals d60bd13 exporter output + newline: ${r.stdout === expected} (sha ${shaOf(r.stdout).slice(0, 12)} vs ${shaOf(expected).slice(0, 12)})`);
const clusters = (r.stdout.match(/^ {2}subgraph cluster_\d+ \{$/gm) ?? []).length;
const distinct = new Set(sel.graph.nodes.map((n) => n.file_path).filter((p) => p !== "")).size;
const nodeLines = r.stdout.split("\n").filter((l) => /^( {2}| {4})"/.test(l) && !l.includes(" -> ")).length;
console.log(`clusters=${clusters} distinct non-empty paths=${distinct} node lines=${nodeLines} selected nodes=${sel.graph.nodes.length}`);
const labels = [...r.stdout.matchAll(/^ {4}label="((?:[^"\\]|\\.)*)";$/gm)].map((m) => m[1]);
console.log(`cluster labels: ${JSON.stringify(labels)}`);

// the same through --output, and with a filter (--from) that keeps one __proto__ node
const out = join(dir, "out.dot");
const r2 = runCli(["export-dot", dbPath, "-o", out], dir);
console.log(`CLI -o: exit=${r2.code} file equals stdout run: ${readFileSync(out, "utf8") + "\n" === r.stdout} stderr=${show(r2.stderr, 160)}`);
const r3 = runCli(["export-dot", dbPath, "--from", "function:/rg-probe/x0.ts:n0", "--depth", "2"], dir);
console.log(`CLI --from x0 depth 2: exit=${r3.code} clusters=${(r3.stdout.match(/^ {2}subgraph cluster_\d+ \{$/gm) ?? []).length} label0=${show(r3.stdout.split("\n")[2] ?? "", 80)} stderr=${show(r3.stderr, 160)}`);
console.log(`DB unchanged: sha equal=${sha(dbPath) === h0} mtime equal=${statSync(dbPath).mtimeMs === m0}`);
