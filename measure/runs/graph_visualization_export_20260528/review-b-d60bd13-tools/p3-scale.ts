// p3: output size and time. Usage: bun p3-scale.ts <case>
//   cluster <files> <nodes>      exportDot in-process, nodes spread over <files> distinct file paths
//   cli-edges <nodes> <edges> [stdout|file] [idlen]   real CLI over a real-schema DB
//   longid <idlen> <nodes> <edges>
import { statSync } from "fs";
import { join } from "path";
import { exportDot } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-dot";
import { SCRATCH, TMP, CLI, fill, makeDbAt, show } from "./lib";

const [which, ...a] = process.argv.slice(2);

function mb(n: number): string {
  return (n / 1048576).toFixed(1) + " MB";
}

if (which === "cluster") {
  const files = Number(a[0]);
  const nodes = Number(a[1]);
  const g = {
    nodes: Array.from({ length: nodes }, (_, i) => ({
      id: `function:/r/f${i % files}.ts:n${i}`,
      type: "function",
      name: `n${i}`,
      file_path: `f${i % files}.ts`,
      package_id: "p",
    })),
    edges: [] as Array<{ source: string; target: string; type: string }>,
  };
  const t0 = performance.now();
  const doc = exportDot(g);
  console.log(`cluster files=${files} nodes=${nodes}: ${Math.round(performance.now() - t0)} ms, doc ${mb(doc.length)}, rss ${mb(process.memoryUsage().rss)}`);
} else if (which === "cli-edges" || which === "longid") {
  let nodes: number, edges: number, mode: string, idlen: number;
  if (which === "cli-edges") {
    nodes = Number(a[0]);
    edges = Number(a[1]);
    mode = a[2] ?? "stdout";
    idlen = Number(a[3] ?? 0);
  } else {
    idlen = Number(a[0]);
    nodes = Number(a[1]);
    edges = Number(a[2]);
    mode = "file";
  }
  const dbPath = join(SCRATCH, `scale-${which}-${nodes}-${edges}-${idlen}.sqlite`);
  const db = makeDbAt(dbPath);
  const pad = "x".repeat(idlen);
  const files = Math.max(1, Math.floor(nodes / 100));
  const ns = Array.from({ length: nodes }, (_, i) => ({
    id: `function:/rg-probe/f${i % files}.ts:n${i}${pad}`,
    type: "function",
    name: `n${i}`,
    file_path: `/rg-probe/f${i % files}.ts`,
    package_id: "p",
  }));
  const es = Array.from({ length: edges }, (_, i) => ({
    source: ns[i % nodes]!.id,
    target: ns[(i * 7 + 1 + Math.floor(i / nodes) * 13) % nodes]!.id,
    type: ["calls", "imports", "uses", "contains"][(i + Math.floor(i / nodes)) % 4]!,
  }));
  fill(db, ns, es);
  db.close();
  const out = join(SCRATCH, `scale-out-${nodes}-${edges}-${idlen}.dot`);
  const args = ["export-dot", dbPath, ...(mode === "file" ? ["-o", out] : [])];
  const t0 = performance.now();
  const p = Bun.spawnSync(["/usr/bin/time", "-f", "MAXRSS_KB=%M", "bun", CLI, ...args], {
    cwd: SCRATCH,
    env: { ...process.env, TMPDIR: TMP },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 100000,
    killSignal: "SIGKILL",
  } as never);
  const ms = Math.round(performance.now() - t0);
  const err = p.stderr.toString();
  const rss = Number(err.match(/MAXRSS_KB=(\d+)/)?.[1] ?? 0) * 1024;
  const size = mode === "file" ? statSync(out).size : p.stdout.length;
  const wrote = err.match(/Wrote .*: (\d+) nodes, (\d+) edges/);
  console.log(
    `${which} nodes=${nodes} edgesRequested=${edges} idlen=${idlen} mode=${mode}: exit=${p.exitCode} ${ms} ms, output ${mb(size)}, maxRSS ${mb(rss)}, ${wrote ? `wrote ${wrote[1]} nodes/${wrote[2]} edges` : "stderr=" + show(err.replace(/MAXRSS_KB=\d+\n?/, ""), 200)}`,
  );
}
