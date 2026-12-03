// Check of task 3b8ee3c (group DOT nodes by file path in one pass): old exporter (d60bd13) against HEAD on one graph.
// Usage: bun scale.ts <repo> <scratchDir>
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const repo = process.argv[2]!;
const scratch = process.argv[3]!;
mkdirSync(scratch, { recursive: true });
const oldSrc = spawnSync("git", ["-C", repo, "show", "d60bd13:graphing-tools/export-dot.ts"], { encoding: "utf8", maxBuffer: 1 << 26 });
if (oldSrc.status !== 0) throw new Error("git show failed");
const oldPath = join(scratch, "export-dot-old.ts");
writeFileSync(oldPath, oldSrc.stdout);
const { exportDot: oldDot } = await import(oldPath);
const { exportDot: newDot } = await import(join(repo, "graphing-tools/export-dot.ts"));

function graph(nodes: number, files: number) {
  const ns = [];
  for (let i = 0; i < nodes; i++) {
    ns.push({ id: `function:/r/src/f${i % files}.ts:n${i}`, type: "function", name: `n${i}`, file_path: files === 0 ? "" : `./src/f${i % files}.ts`, package_id: "root" });
  }
  const es = [];
  for (let j = 0; j < nodes; j++) es.push({ source: ns[j]!.id, target: ns[(j * 31 + 17) % nodes]!.id, type: "calls" });
  return { nodes: ns, edges: es };
}
const sha = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 16);
for (const [nodes, files] of [[10000, 200], [20000, 20000], [50000, 50000]] as Array<[number, number]>) {
  const g = graph(nodes, files);
  const t0 = performance.now();
  const a = newDot(g);
  const t1 = performance.now();
  // the old exporter is quadratic in files: skip it above 20 000 files to keep the run short
  let oldMs = "skipped";
  let equal = "n/a";
  if (files <= 20000) {
    const t2 = performance.now();
    const b = oldDot(g);
    const t3 = performance.now();
    oldMs = `${Math.round(t3 - t2)} ms`;
    equal = String(a === b);
  }
  console.log(`nodes=${nodes} files=${files}: new ${Math.round(t1 - t0)} ms (${sha(a)}, ${a.length} chars) | old ${oldMs} | byte-equal ${equal}`);
}
