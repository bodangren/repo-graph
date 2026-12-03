// P5: hostile DB. Synthetic importer graphs inserted into a scratch DB; diff --depth 10 and affected --depth 10 under a RSS and time watchdog.
import { Database } from "bun:sqlite";
import { makeProject, commitAll, SCRATCH, join, writeFileSync, readFileSync, rmSync } from "./lib";
import { runWatched } from "./watch";

type Edge = [string, string];
const fid = (p: string) => `file:${p}`;

function build(name: string, make: (seed: string) => { nodes: string[]; edges: Edge[] }) {
  const p = makeProject("p5-" + name);
  const seed = join(p.root, "src/a.ts");
  const { nodes, edges } = make(seed);
  const db = new Database(p.db);
  db.exec("BEGIN");
  const addNode = db.prepare("INSERT OR IGNORE INTO nodes (id, type, name, file_path) VALUES (?, 'file', ?, ?)");
  const addEdge = db.prepare("INSERT INTO edges (source, target, type, direction, weight) VALUES (?, ?, 'imports', 'forward', 1)");
  for (const n of nodes) addNode.run(fid(n), n.split("/").pop()!, n);
  for (const [s, t] of edges) addEdge.run(fid(s), fid(t));
  db.exec("COMMIT");
  db.close();
  writeFileSync(seed, readFileSync(seed, "utf8") + "// changed\n");
  commitAll(p.root, "change");
  return p;
}

function layered(k: number, layers: number) {
  return (seed: string) => {
    const nodes: string[] = [];
    const edges: Edge[] = [];
    let prev = [seed];
    for (let l = 1; l <= layers; l++) {
      const cur = Array.from({ length: k }, (_, i) => `/synth/L${l}_${i}.ts`);
      nodes.push(...cur);
      for (const c of cur) for (const q of prev) edges.push([c, q]);
      prev = cur;
    }
    return { nodes, edges };
  };
}
function complete(n: number) {
  return (seed: string) => {
    const ns = Array.from({ length: n }, (_, i) => `/synth/K${i}.ts`);
    const edges: Edge[] = [];
    for (const a of ns) for (const b of ns) if (a !== b) edges.push([a, b]);
    for (const a of ns) edges.push([a, seed]);
    return { nodes: ns, edges };
  };
}

const cases: Array<[string, (seed: string) => { nodes: string[]; edges: Edge[] }, number]> = [
  ["chain20000", (seed) => { const nodes = Array.from({ length: 20000 }, (_, i) => `/synth/c${i}.ts`); const edges: Edge[] = [[nodes[0]!, seed]]; for (let i = 1; i < nodes.length; i++) edges.push([nodes[i]!, nodes[i - 1]!]); return { nodes, edges }; }, 10],
  ["star20000", (seed) => { const nodes = Array.from({ length: 20000 }, (_, i) => `/synth/s${i}.ts`); return { nodes, edges: nodes.map((n) => [n, seed] as Edge) }; }, 10],
  ["layer-k3", layered(3, 10), 10],
  ["layer-k4", layered(4, 10), 10],
  ["layer-k5", layered(5, 10), 10],
  ["layer-k6", layered(6, 10), 10],
  ["complete-n5", complete(5), 10],
  ["complete-n6", complete(6), 10],
  ["complete-n8", complete(8), 10],
];

for (const [name, make, depth] of cases) {
  const p = build(name, make);
  const d = await runWatched(p.db, ["base", "--json", "--depth", String(depth)], p.tmp, p.root, 2_000_000, 25_000);
  let summary = "";
  try { const j = JSON.parse(d.out); summary = `dependentCount=${j.blastRadius[0].dependentCount}`; } catch { summary = "no-json"; }
  console.log(`DIFF ${name} depth ${depth}: exit ${d.code} killedBy ${d.killedBy} ms ${d.ms} peakRssMB ${Math.round(d.peakRssKb / 1024)} stdoutKB ${Math.round(d.out.length / 1024)} ${summary}`);
  const a = await runWatched(p.db, [join(p.root, "src/a.ts"), "--depth", String(depth), "--json"], p.tmp, p.root, 2_000_000, 25_000, "affected");
  console.log(`  AFFECTED ${name} depth ${depth}: exit ${a.code} killedBy ${a.killedBy} ms ${a.ms} peakRssMB ${Math.round(a.peakRssKb / 1024)} stdoutKB ${Math.round(a.out.length / 1024)}`);
}
