import { mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { spawnSync } from "child_process";
import { buildImpactReport } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-p1-27a74b2";
const RG = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const out: string[] = [];
function note(line: string): void {
  out.push(line);
  console.log(line);
}
function sh(cmd: string, args: string[], cwd: string) {
  return spawnSync(cmd, args, { cwd, encoding: "utf8", env: process.env, timeout: 600000 });
}
function git(cwd: string, ...args: string[]) {
  const r = sh("git", args, cwd);
  if (r.status !== 0) note(`GIT FAIL ${args.join(" ")} code=${r.status} ${r.stderr}`);
  return r;
}
function write(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

// 1) Delete a file that has three importers.
const A = join(S, "projA");
const dbA = join(S, "A.db");
git(A, "checkout", "--", ".");
const del = sh("bash", ["-c", "rm -f src/core.ts"], A);
note(`DELETE core.ts code=${del.status}`);
const r = sh("bun", [RG, "diff", dbA, "HEAD", "--json"], A);
let json: any = null;
try {
  json = JSON.parse(r.stdout);
} catch {
  note(`DELETE diff no JSON code=${r.status} stderr=${(r.stderr ?? "").slice(0, 300)}`);
}
if (json) {
  const body = buildImpactReport(json, { runUrl: "https://example.test/run" });
  write(join(S, "report-deleted-core.md"), body);
  note(`CASE deleted-core: code=${r.status} files=${JSON.stringify(json.files.map((f: any) => ({ path: f.path, status: f.status, nodes: f.nodes, edges: f.edges })))} blast=${JSON.stringify((json.blastRadius ?? []).map((e: any) => ({ file: e.file, n: e.dependentCount, deps: (e.dependents ?? []).map((d: any) => d.path) })))}`);
  note(`CASE deleted-core body affected=${body.includes("### 🔥 Affected Entry Points")} len=${body.length}`);
}
git(A, "checkout", "--", ".");

// 2) Rename report text (written by probe2).
try {
  const rename = require("fs").readFileSync(join(S, "report-rename.md"), "utf8");
  note(`CASE rename body=${JSON.stringify(rename.split("\n").slice(11).join("\\n"))}`);
} catch {
  note("CASE rename: no report-rename.md");
}

// 3) Hostile path render with pandoc.
const hostile = buildImpactReport(
  {
    files: [
      { path: "a|b.ts", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
      { path: "a`b.ts", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
      { path: "a<b>.ts", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
      { path: "a\nb.ts", status: "modified", nodes: { added: 0, removed: 0, changed: 1 }, edges: { added: 0, removed: 0 } },
    ],
    totals: { nodes: { added: 0, removed: 0, changed: 4 }, edges: { added: 0, removed: 0 } },
  } as any,
  { runUrl: "https://example.test/run" },
);
write(join(S, "report-hostile.md"), hostile);
const h = sh("pandoc", ["-f", "gfm", "-t", "html", join(S, "report-hostile.md")], S);
write(join(S, "html-hostile.html"), h.stdout ?? "");
const htmlLines = (h.stdout ?? "").split("\n");
const start = htmlLines.findIndex((line) => line.includes("<details>"));
note(`CASE hostile markdownRowLines=${JSON.stringify(hostile.split("\n").filter((line) => line.startsWith("| `")))}`);
note(`CASE hostile htmlAfterDetails=${JSON.stringify(htmlLines.slice(start, start + 10))}`);
note(`CASE hostile escapedPipeCell=${(h.stdout ?? "").includes("<code>a|b.ts</code>")} backtickCode=${(h.stdout ?? "").includes("<code>a\\</code>")}`);

// 4) Cap boundary: a body just under and just over 60000.
for (const count of [150, 260]) {
  const files = Array.from({ length: count }, (_, i) => ({
    path: `src/${"z".repeat(180)}-${i}.ts`,
    status: "modified",
    nodes: { added: 1, removed: 0, changed: 0 },
    edges: { added: 1, removed: 0 },
  }));
  const body = buildImpactReport({ files, totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } } } as any, { runUrl: "https://example.test/run" });
  note(`CASE cap files=${count} len=${body.length} truncated=${body.includes("Report truncated")} rows=${body.split("\n").filter((line) => line.startsWith("| `")).length} closed=${body.endsWith("</details>")}`);
}

writeFileSync(join(S, "probe3.log"), out.join("\n"));
