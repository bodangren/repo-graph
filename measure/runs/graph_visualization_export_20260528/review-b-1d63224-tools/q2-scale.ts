// q2: time of exportDot by number of files and nodes. Usage:
//   bun q2-scale.ts cluster <new|old> <files> <nodes>     exportDot in process
//   bun q2-scale.ts cli <files> <nodes> <edges> [file]    real CLI over a real-schema DB, with /usr/bin/time
import { statSync } from "fs";
import { join } from "path";
import type { ExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/contract";
import { CLI, SCRATCH, TMP, fill, makeDbAt, oldExportDotPath, shaOf, show } from "./lib";

const [which, ...a] = process.argv.slice(2);
const mb = (n: number) => (n / 1048576).toFixed(1) + " MB";

if (which === "cluster") {
  const impl = a[0]!;
  const files = Number(a[1]);
  const count = Number(a[2]);
  const exportDot: (g: ExportGraph) => string =
    impl === "old"
      ? ((await import(oldExportDotPath())) as { exportDot: (g: ExportGraph) => string }).exportDot
      : ((await import("/home/daniebo/Desktop/repo-graph/graphing-tools/export-dot")) as { exportDot: (g: ExportGraph) => string }).exportDot;
  const g: ExportGraph = {
    nodes: Array.from({ length: count }, (_, i) => ({
      id: `function:/r/f${i % files}.ts:n${i}`,
      type: "function",
      name: `n${i}`,
      file_path: `f${i % files}.ts`,
      package_id: "p",
    })),
    edges: [],
  };
  const t0 = performance.now();
  const doc = exportDot(g);
  const ms = Math.round(performance.now() - t0);
  console.log(`${impl} files=${files} nodes=${count}: ${ms} ms, doc ${mb(doc.length)}, rss ${mb(process.memoryUsage().rss)}, sha=${shaOf(doc).slice(0, 12)}`);
} else if (which === "cli") {
  const files = Number(a[0]);
  const nodes = Number(a[1]);
  const edges = Number(a[2]);
  const toFile = a[3] === "file";
  const dbPath = join(SCRATCH, `scale-cli-${files}-${nodes}-${edges}.sqlite`);
  const db = makeDbAt(dbPath);
  const ns = Array.from({ length: nodes }, (_, i) => ({
    id: `function:/rg-probe/f${i % files}.ts:n${i}`,
    type: "function",
    name: `n${i}`,
    file_path: `/rg-probe/f${i % files}.ts`,
    package_id: "p",
  }));
  const es = Array.from({ length: edges }, (_, i) => ({
    source: ns[i % nodes]!.id,
    target: ns[(i * 7 + 1) % nodes]!.id,
    type: ["calls", "imports", "uses", "contains"][i % 4]!,
  }));
  fill(db, ns, es);
  db.close();
  const out = join(SCRATCH, `scale-out-${files}-${nodes}-${edges}.dot`);
  const t0 = performance.now();
  const p = Bun.spawnSync(["/usr/bin/time", "-f", "MAXRSS_KB=%M", "bun", CLI, "export-dot", dbPath, ...(toFile ? ["-o", out] : [])], {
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
  const size = toFile ? statSync(out).size : p.stdout.length;
  console.log(`cli files=${files} nodes=${nodes} edges=${edges} ${toFile ? "file" : "stdout"}: exit=${p.exitCode} signal=${(p as { signalCode?: string }).signalCode ?? "none"} ${ms} ms, output ${mb(size)}, maxRSS ${mb(rss)}, stderr=${show(err.replace(/MAXRSS_KB=\d+\n?/, ""), 160)}`);
}
