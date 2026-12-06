// Review A r3 real diff probe: build a small scratch git project, scan the
// base, edit the working tree, run the shipped `repo-graph diff --json`, then
// compare the report rows and the summarizeChanges outputs to the JSON totals.
import { mkdirSync, writeFileSync, rmSync, existsSync } from "fs";
import { join } from "path";
import {
  buildImpactReport,
  summarizeChanges,
} from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts";

const ROOT = "/home/daniebo/.cache/repo-graph-scratch/review-a-89c14e9/probe";
const CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";

function sh(cmd: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync({ cmd, cwd, stdout: "pipe", stderr: "pipe" });
  return { code: proc.exitCode ?? -1, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

function must(cmd: string[], cwd: string): string {
  const r = sh(cmd, cwd);
  if (r.code !== 0) throw new Error(`command failed (${r.code}): ${cmd.join(" ")}\n${r.stderr}`);
  return r.stdout;
}

function rowValue(body: string, metric: string): number {
  const line = body.split("\n").find((entry) => entry.includes(`| ${metric} |`));
  if (!line) throw new Error(`row absent: ${metric}`);
  const m = line.match(new RegExp(`\\|\\s*${metric}\\s*\\|\\s*(\\d+)\\s*\\|`));
  if (!m) throw new Error(`no labeled integer: ${metric} in ${JSON.stringify(line)}`);
  return Number(m[1]);
}

rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, "src/mod"), { recursive: true });

writeFileSync(
  join(ROOT, "tsconfig.json"),
  JSON.stringify({ compilerOptions: { strict: true, module: "esnext", target: "esnext" }, include: ["src/**/*.ts"] }, null, 2)
);
writeFileSync(join(ROOT, "src/base.ts"), "export function base(x: number): number { return x + 1; }\nexport const BASE = 1;\n");
writeFileSync(join(ROOT, "src/util.ts"), "export function util(s: string): string { return s.trim(); }\n");
writeFileSync(join(ROOT, "src/cli.ts"), "import { base } from './base';\nimport { util } from './util';\nexport function cli(): string { return util(String(base(1))); }\n");
writeFileSync(join(ROOT, "src/mod/m3.ts"), "import { base } from '../base';\nexport const m3 = () => base(3);\n");
writeFileSync(join(ROOT, "src/mod/m4.ts"), "import { m3 } from './m3';\nexport const m4 = () => m3();\n");
writeFileSync(join(ROOT, "src/mod/m5.ts"), "import { m4 } from './m4';\nexport const m5 = () => m4();\n");

must(["git", "init", "-q"], ROOT);
must(["git", "config", "user.email", "probe@example.test"], ROOT);
must(["git", "config", "user.name", "Probe"], ROOT);
must(["git", "add", "-A"], ROOT);
must(["git", "commit", "-q", "-m", "base"], ROOT);
const baseSha = must(["git", "rev-parse", "HEAD"], ROOT).trim();

const scan = sh(["bun", CLI, "scan", ".", "./base.db"], ROOT);
if (scan.code !== 0) throw new Error(`scan failed (${scan.code}): ${scan.stderr}`);
if (!existsSync(join(ROOT, "base.db"))) throw new Error("scan produced no base.db");

// Edit the working tree: modify two files, delete one, add one.
writeFileSync(join(ROOT, "src/base.ts"), "export function base(x: number): number { return x + 2; }\nexport const BASE = 2;\n");
writeFileSync(join(ROOT, "src/cli.ts"), "import { base } from './base';\nimport { util } from './util';\nexport function cli(): string { const v = base(2); return util(String(v)); }\n");
rmSync(join(ROOT, "src/mod/m5.ts"));
writeFileSync(join(ROOT, "src/newfile.ts"), "export function added(n: number): number { return n * 2; }\n");

const diff = sh(["bun", CLI, "diff", "./base.db", baseSha, "--json"], ROOT);
if (diff.code !== 0) throw new Error(`diff failed (${diff.code}): ${diff.stderr}`);
const report = JSON.parse(diff.stdout);

const body = buildImpactReport(report);
const summary = summarizeChanges(report);

const totals = report.totals;
const expected = {
  "Nodes added": totals.nodes.added,
  "Nodes removed": totals.nodes.removed,
  "Nodes changed": totals.nodes.changed,
  "Edges added": totals.edges.added,
  "Edges removed": totals.edges.removed,
};
const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
for (const [metric, want] of Object.entries(expected)) {
  const got = rowValue(body, metric);
  checks.push({ name: `row ${metric}`, ok: got === want, detail: `report=${got} totals=${want}` });
}
checks.push({
  name: "marker first",
  ok: body.split("\n")[0] === "<!-- repo-graph-impact -->",
  detail: JSON.stringify(body.split("\n")[0]),
});
const wantNodes = totals.nodes.added + totals.nodes.removed + totals.nodes.changed;
const wantEdges = totals.edges.added + totals.edges.removed;
checks.push({ name: "summarize nodesChanged", ok: summary.nodesChanged === String(wantNodes), detail: `${summary.nodesChanged} vs ${wantNodes}` });
checks.push({ name: "summarize edgesChanged", ok: summary.edgesChanged === String(wantEdges), detail: `${summary.edgesChanged} vs ${wantEdges}` });
const filePaths = report.files.map((f: { path: string }) => f.path);
const rowsInOrder = filePaths.every((p: string, i: number) => {
  const a = body.indexOf(`| \`${p.replace(/\\/g, "/")}\` |`);
  const b = i + 1 < filePaths.length ? body.indexOf(`| \`${filePaths[i + 1].replace(/\\/g, "/")}\` |`) : Infinity;
  return a >= 0 && a < b;
});
checks.push({ name: "file rows follow files[] order", ok: rowsInOrder, detail: JSON.stringify(filePaths) });

console.log(`baseSha=${baseSha}`);
console.log(`files=${JSON.stringify(report.files.map((f: { path: string; status: string; nodes: unknown; edges: unknown }) => ({ path: f.path, status: f.status, nodes: f.nodes, edges: f.edges })))}`);
console.log(`totals=${JSON.stringify(totals)}`);
console.log(`summary=${JSON.stringify(summary)}`);
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
const failed = checks.filter((c) => !c.ok);
console.log(`result=${failed.length === 0 ? "PASS" : "FAIL"} checks=${checks.length} failed=${failed.length}`);
process.exit(failed.length === 0 ? 0 : 1);
