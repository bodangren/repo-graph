/**
 * Review B round 3: real repository export probe.
 *
 * Usage: bun l2-real.ts <dbPath> <outDir>
 * Runs the real CLI, parses the data block, reports layout bounds.
 */
import { mkdirSync, readFileSync } from "fs";
import { join } from "path";

const dbPath = process.argv[2]!;
const outDir = process.argv[3] ?? "/home/daniebo/.cache/repo-graph-scratch/review-b-e4738e1/tmp/real";
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, "real.html");
const repo = "/home/daniebo/Desktop/repo-graph";
const proc = Bun.spawnSync(["bun", join(repo, "graphing-tools/repo-graph.ts"), "export-html", dbPath, "-o", outPath], {
  cwd: outDir,
  env: { ...process.env, TMPDIR: "/home/daniebo/.cache/repo-graph-scratch/review-b-e4738e1/tmp" },
});
const html = readFileSync(outPath, "utf8");
const match = /<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/.exec(html);
const data = match ? JSON.parse(match[1]!) : null;
const values: number[] = [];
if (data) for (const node of data.nodes) values.push(node.x, node.y);
let maxAbs = 0;
let finite = true;
for (const value of values) {
  if (!Number.isFinite(value)) finite = false;
  else if (Math.abs(value) > maxAbs) maxAbs = Math.abs(value);
}
console.log(JSON.stringify({
  exitCode: proc.exitCode,
  stderrLastLine: proc.stderr.toString().trim().split("\n").pop(),
  bytes: Buffer.byteLength(html, "utf8"),
  nodes: data?.nodes.length ?? null,
  edges: data?.edges.length ?? null,
  finite,
  maxAbs,
  scriptOpen: (html.match(/<script\b/g) ?? []).length,
}, null, 2));
