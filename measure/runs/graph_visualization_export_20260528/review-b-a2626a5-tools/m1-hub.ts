// m1: minimal CLI repro. One file node linked by `contains` to K function nodes; export with the real CLI; print the coordinates.
// usage: bun m1-hub.ts <K> [more K...]
import { mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { SCRATCH, fill, makeDbAt, runCli } from "./lib";

for (const arg of process.argv.slice(2)) {
  const K = Number(arg);
  const dir = join(SCRATCH, "hub");
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, `hub${K}.db`);
  const db = makeDbAt(dbPath);
  const file = "/rg-probe/a.ts";
  const nodes = [{ id: `file:${file}`, type: "file", name: "a.ts", file_path: file, package_id: "root" }];
  const edges: Array<{ source: string; target: string; type: string }> = [];
  for (let i = 0; i < K; i++) {
    nodes.push({ id: `function:${file}:f${i}`, type: "function", name: `f${i}`, file_path: file, package_id: "root" });
    edges.push({ source: `file:${file}`, target: `function:${file}:f${i}`, type: "contains" });
  }
  fill(db, nodes, edges);
  db.close();
  const out = join(dir, `hub${K}.html`);
  const r = runCli(["export-html", dbPath, "-o", out], dir);
  const html = readFileSync(out, "utf8");
  const data = JSON.parse(html.match(/<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/)![1]!) as { nodes: Array<{ x: number; y: number }> };
  const abs = data.nodes.flatMap((n) => [Math.abs(n.x), Math.abs(n.y)]);
  console.log(JSON.stringify({ leaves: K, exit: r.code, nodes: data.nodes.length, maxAbs: Number(Math.max(...abs).toPrecision(4)) }));
}
