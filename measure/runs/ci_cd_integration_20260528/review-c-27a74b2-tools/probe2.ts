import { mkdirSync, writeFileSync, rmSync, readFileSync } from "fs";
import { join } from "path";
import { spawnSync } from "child_process";
import { buildImpactReport, summarizeChanges } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-p1-27a74b2";
const RG = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const out: string[] = [];
function note(line: string): void {
  out.push(line);
  console.log(line);
}
function sh(cmd: string, args: string[], cwd: string, input?: string) {
  return spawnSync(cmd, args, { cwd, encoding: "utf8", env: process.env, input, timeout: 600000 });
}
function git(cwd: string, ...args: string[]) {
  const r = sh("git", args, cwd);
  if (r.status !== 0) note(`GIT FAIL ${args.join(" ")} code=${r.status} ${r.stderr}`);
  return r;
}
function rg(cwd: string, ...args: string[]) {
  return sh("bun", [RG, ...args], cwd);
}
function write(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

// 1) Corrected details Markdown: blank line after summary + table header row.
const corrected = [
  "<!-- repo-graph-impact -->",
  "## \u{1F4CA} repo-graph Impact Report",
  "",
  "| Metric | Count |",
  "|--------|-------|",
  "| Nodes added | 1 |",
  "",
  "### \u{1F525} Affected Entry Points",
  "- `src/api/router.ts`",
  "",
  "<details>",
  "<summary>Full diff</summary>",
  "",
  "| File | Status | Nodes | Edges |",
  "|------|--------|-------|-------|",
  "| `src/core.ts` | modified | 1 added, 0 removed, 1 changed | 1 added, 0 removed |",
  "",
  "- Diff stale file src/core.ts; counts: nodes added 1.",
  "",
  "</details>",
  "",
].join("\n");
write(join(S, "corrected.md"), corrected);
const fixed = sh("pandoc", ["-f", "gfm", "-t", "html", join(S, "corrected.md")], S);
note(`FIXCHECK: pandocCode=${fixed.status} tables=${((fixed.stdout ?? "").match(/<table>/g) ?? []).length} rows=${((fixed.stdout ?? "").match(/<tr>/g) ?? []).length} rawPipes=${(fixed.stdout ?? "").includes("| `")}`);

// 2) Docs-only and JSON-only PRs against the real diff verb.
const A = join(S, "projA");
const dbA = join(S, "A.db");
for (const [name, file, text] of [
  ["docs", "README.md", "# Readme\n\nSome docs.\n"],
  ["json", "config.json", '{"a":1}\n'],
  ["testonly", "src/core.test.ts", 'import { core } from "./core";\nexport function checkCore(): number {\n  return core() + 1;\n}\n'],
] as Array<[string, string, string]>) {
  const target = join(A, file);
  const original = (() => {
    try {
      return readFileSync(target, "utf8");
    } catch {
      return null;
    }
  })();
  writeFileSync(target, text);
  git(A, "add", file);
  const r = rg(A, "diff", dbA, "HEAD", "--json");
  const stderr = (r.stderr ?? "").trim();
  let files = -1;
  let rendered = "no-json";
  try {
    const json = JSON.parse(r.stdout);
    files = (json.files ?? []).length;
    const body = buildImpactReport(json, { runUrl: "https://example.test/run" });
    write(join(S, `report-${name}.md`), body);
    rendered = `len=${body.length} sums=${JSON.stringify(summarizeChanges(json))} rows=${JSON.stringify(body.split("\n").filter((line) => line.startsWith("| `")))}`;
  } catch {
    rendered = `no-json stdout=${JSON.stringify((r.stdout ?? "").slice(0, 200))}`;
  }
  note(`CASE ${name}: diffCode=${r.status} files=${files} ${rendered} stderr=${JSON.stringify(stderr.slice(0, 400))}`);
  git(A, "reset", "-q", "--", file);
  if (original === null) rmSync(target);
  else writeFileSync(target, original);
}

// 3) Rename case.
const renames = join(S, "projR");
rmSync(renames, { recursive: true, force: true });
mkdirSync(join(renames, "src"), { recursive: true });
writeFileSync(join(renames, "src/one.ts"), "export function one(): number {\n  return 1;\n}\n");
writeFileSync(join(renames, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }, null, 2));
git(renames, "init", "-q", "-b", "main");
git(renames, "config", "user.email", "review-c@example.test");
git(renames, "config", "user.name", "Review C");
git(renames, "add", "-A");
git(renames, "commit", "-q", "-m", "base");
const dbR = join(S, "R.db");
const scanR = rg(renames, "scan", ".", dbR);
note(`SCAN R: code=${scanR.status}`);
git(renames, "mv", "src/one.ts", "src/two.ts");
const rr = rg(renames, "diff", dbR, "HEAD", "--json");
note(`CASE rename: diffCode=${rr.status} stderr=${JSON.stringify((rr.stderr ?? "").trim().slice(0, 300))}`);
try {
  const json = JSON.parse(rr.stdout);
  const body = buildImpactReport(json, { runUrl: "https://example.test/run" });
  write(join(S, "report-rename.md"), body);
  note(`CASE rename: files=${JSON.stringify((json.files ?? []).map((f: any) => ({ path: f.path, status: f.status, renamedFrom: f.renamedFrom })))} rows=${JSON.stringify(body.split("\n").filter((line) => line.startsWith("| `")))}`);
} catch {
  note(`CASE rename: no JSON stdout=${JSON.stringify((rr.stdout ?? "").slice(0, 200))}`);
}

// 4) Truncation notice without a run URL.
const bigBody = buildImpactReport(
  {
    files: Array.from({ length: 400 }, (_, i) => ({
      path: `src/${"y".repeat(200)}-${i}.ts`,
      status: "modified",
      nodes: { added: 1, removed: 0, changed: 0 },
      edges: { added: 1, removed: 0 },
    })),
    totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  } as any,
  {},
);
note(`CASE trunc-no-url: len=${bigBody.length} tail=${JSON.stringify(bigBody.slice(-120))}`);

// 5) A totals object that holds nulls (not produced by diff.ts, robustness only).
const sumNull = summarizeChanges({ files: [], totals: { nodes: { added: null, removed: 0, changed: 1 }, edges: { added: null, removed: 1 } } } as any);
note(`CASE totals-null: summarize=${JSON.stringify(sumNull)}`);

writeFileSync(join(S, "probe2.log"), out.join("\n"));
