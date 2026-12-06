import { mkdirSync, writeFileSync, rmSync } from "fs";
import { join, dirname } from "path";
import { spawnSync } from "child_process";
import { buildImpactReport, summarizeChanges } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-p1-27a74b2";
const RG = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const lines: string[] = [];

function note(line: string): void {
  lines.push(line);
  console.log(line);
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function sh(cmd: string, args: string[], cwd: string) {
  return spawnSync(cmd, args, { cwd, encoding: "utf8", env: process.env, timeout: 600000 });
}

function git(cwd: string, ...args: string[]) {
  const r = sh("git", args, cwd);
  if (r.status !== 0) note(`GIT FAIL ${args.join(" ")} code=${r.status} ${r.stderr}`);
  return r;
}

function rg(cwd: string, ...args: string[]) {
  return sh("bun", [RG, ...args], cwd);
}

function parseDiff(name: string, cwd: string, db: string) {
  const r = rg(cwd, "diff", db, "HEAD", "--json");
  note(`DIFF ${name}: code=${r.status} stdoutBytes=${(r.stdout ?? "").length} stderr=${(r.stderr ?? "").trim().slice(0, 300)}`);
  if (r.status !== 0) return null;
  let json: any;
  try {
    json = JSON.parse(r.stdout);
  } catch (error) {
    note(`DIFF ${name}: JSON parse failed: ${error}`);
    return null;
  }
  write(join(S, `json-${name}.json`), JSON.stringify(json, null, 2));
  return json;
}

function render(name: string, json: any) {
  if (!json) return;
  let body = "";
  let sums: any = {};
  try {
    body = buildImpactReport(json, { runUrl: "https://github.com/o/r/actions/runs/42" });
    write(join(S, `report-${name}.md`), body);
  } catch (error) {
    note(`REPORT ${name}: THREW ${error}`);
    return;
  }
  try {
    sums = summarizeChanges(json);
  } catch (error) {
    sums = { error: String(error) };
  }
  const rows = body.split("\n").filter((line) => line.startsWith("| "));
  const detailsStart = body.indexOf("<details>");
  const detailsEnd = body.indexOf("</details>");
  note(
    `CASE ${name}: files=${(json.files ?? []).length} unknown=${json.unknown} totals=${JSON.stringify(json.totals)} warnings=${(json.warnings ?? []).length} len=${body.length} sums=${JSON.stringify(sums)}`,
  );
  note(`CASE ${name} firstLine=${JSON.stringify(body.split("\n")[0])} hasHeading=${body.includes("## 📊 repo-graph Impact Report")} details=${detailsStart}:${detailsEnd} truncated=${body.includes("Report truncated")}`);
  note(`CASE ${name} metricRows=${rows.slice(0, 5).join(" | ")}`);
  const p = sh("pandoc", ["-f", "gfm", "-t", "html", join(S, `report-${name}.md`)], S);
  const html = p.stdout ?? "";
  write(join(S, `html-${name}.html`), html);
  note(
    `RENDER ${name}: pandocCode=${p.status} tables=${(html.match(/<table>/g) ?? []).length} detailsTags=${(html.match(/<details>/g) ?? []).length} rawPipes=${html.includes("| `")} escapedDetails=${html.includes("&lt;details&gt;")}`,
  );
}

// ---------- Project A: 5 source files, core.ts has 3 depth-1 dependents ----------
const A = join(S, "projA");
rmSync(A, { recursive: true, force: true });
mkdirSync(join(A, "src/api"), { recursive: true });
writeFileSync(join(A, "src/core.ts"), "export function core(): number {\n  return 1;\n}\n");
writeFileSync(join(A, "src/api/router.ts"), 'import { core } from "../core";\nexport function route(): number {\n  return core();\n}\n');
writeFileSync(join(A, "src/cli.ts"), 'import { route } from "./api/router";\nexport function main(): number {\n  return route();\n}\n');
writeFileSync(join(A, "src/util.ts"), 'import { core } from "./core";\nexport function util(): number {\n  return core();\n}\n');
writeFileSync(join(A, "src/core.test.ts"), 'import { core } from "./core";\nexport function checkCore(): number {\n  return core();\n}\n');
writeFileSync(join(A, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, module: "esnext", target: "es2020" }, include: ["src"] }, null, 2));
git(A, "init", "-q", "-b", "main");
git(A, "config", "user.email", "review-c@example.test");
git(A, "config", "user.name", "Review C");
git(A, "add", "-A");
git(A, "commit", "-q", "-m", "base");

const dbA = join(S, "A.db");
const scanA = rg(A, "scan", ".", dbA);
note(`SCAN A: code=${scanA.status} stdout=${(scanA.stdout ?? "").trim()} stderr=${(scanA.stderr ?? "").trim().slice(0, 300)}`);

// Case 1: clean PR, no change.
render("clean", parseDiff("clean", A, dbA));

// Case 2: one modified file, blast radius of 3 dependents.
writeFileSync(join(A, "src/core.ts"), "export function core(): number {\n  return 1;\n}\nexport function core2(): number {\n  return 2;\n}\n");
render("modified", parseDiff("modified", A, dbA));

// Case 5: null counts (scan-current) and warnings.
const upd = rg(A, "update", dbA, "src/core.ts");
note(`UPDATE core.ts: code=${upd.status} stdout=${(upd.stdout ?? "").trim()} stderr=${(upd.stderr ?? "").trim().slice(0, 300)}`);
render("nullcounts", parseDiff("nullcounts", A, dbA));
git(A, "checkout", "--", "src/core.ts");

// Case 3: deleted file.
rmSync(join(A, "src/util.ts"));
render("deleted", parseDiff("deleted", A, dbA));
git(A, "checkout", "--", "src/util.ts");

// Case 4: added file (staged so `git diff HEAD` lists it).
writeFileSync(join(A, "src/added.ts"), "export function added(): number {\n  return 7;\n}\n");
git(A, "add", "src/added.ts");
render("added", parseDiff("added", A, dbA));
git(A, "reset", "-q", "--", "src/added.ts");
rmSync(join(A, "src/added.ts"));

// Case: spec C2 example text, synthetic fixture.
const specExample = {
  ref: "abc123",
  committed: false,
  files: [
    { path: "src/a.ts", gitStatus: "M", status: "modified", nodes: { added: 3, removed: 1, changed: 1 }, edges: { added: 5, removed: 2 } },
  ],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 3, removed: 1, changed: 1 }, edges: { added: 5, removed: 2 } },
  blastRadius: [
    {
      file: "src/a.ts",
      dependentCount: 2,
      dependents: [
        { path: "src/api/router.ts", group: "source" },
        { path: "src/cli.ts", group: "test" },
      ],
    },
  ],
  depth: 1,
  warnings: [],
};
render("specexample", specExample);

// Case: duplicate dependent from two changed files.
const dupFixture = {
  files: [
    { path: "src/a.ts", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
    { path: "src/b.ts", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  ],
  totals: { nodes: { added: 2, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  blastRadius: [
    { file: "src/a.ts", dependentCount: 1, dependents: [{ path: "src/api/router.ts", group: "source" }] },
    { file: "src/b.ts", dependentCount: 1, dependents: [{ path: "src/api/router.ts", group: "source" }] },
  ],
  warnings: [],
} as any;
const dupBody = buildImpactReport(dupFixture);
note(`CASE dup: bullets=${JSON.stringify(dupBody.split("\n").filter((line) => line.startsWith("- ")))}`);

// ---------- Project B: 200-file PR that must hit the 60000 cap ----------
const B = join(S, "projB");
rmSync(B, { recursive: true, force: true });
mkdirSync(join(B, "src"), { recursive: true });
const layers = Array.from({ length: 7 }, (_, i) => `layer-${i}-` + "x".repeat(28));
const relPaths: string[] = [];
for (let i = 0; i < 200; i++) {
  const dir = join("src", ...layers, `group-${String(i).padStart(3, "0")}`);
  const rel = join(dir, `module-${String(i).padStart(3, "0")}.ts`);
  mkdirSync(join(B, dir), { recursive: true });
  writeFileSync(join(B, rel), `export function fn${i}(): number {\n  return ${i};\n}\n`);
  relPaths.push(rel);
}
writeFileSync(join(B, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, module: "esnext", target: "es2020" }, include: ["src"] }, null, 2));
git(B, "init", "-q", "-b", "main");
git(B, "config", "user.email", "review-c@example.test");
git(B, "config", "user.name", "Review C");
git(B, "add", "-A");
git(B, "commit", "-q", "-m", "base");
const dbB = join(S, "B.db");
const scanB = rg(B, "scan", ".", dbB);
note(`SCAN B: code=${scanB.status} stdout=${(scanB.stdout ?? "").trim()} stderr=${(scanB.stderr ?? "").trim().slice(0, 300)}`);
note(`CASE big-path-sample: ${relPaths[0]} len=${relPaths[0].length}`);
for (let i = 0; i < 200; i++) {
  const target = join(B, relPaths[i]!);
  const body = (await Bun.file(target).text()) + `export function fn${i}b(): number {\n  return ${i + 1};\n}\n`;
  await Bun.write(target, body);
}
const big = parseDiff("big200", B, dbB);
if (big) {
  render("big200", big);
  const body = buildImpactReport(big, { runUrl: "https://github.com/o/r/actions/runs/42" });
  const rowsShown = body.split("\n").filter((line) => line.startsWith("| `")).length;
  const tail = body.slice(-260).replace(/\n/g, "\\n");
  note(`BIG200: files=${big.files.length} len=${body.length} rowsShown=${rowsShown} tail=${JSON.stringify(tail)}`);
}

// ---------- Inputs contract probes ----------
const inputs = await import("/home/daniebo/Desktop/repo-graph/graphing-tools/action-inputs.ts");
const envAll = {
  "INPUT_BASE-REF": "main",
  "INPUT_WORKING-DIRECTORY": "apps/x",
  "INPUT_GITHUB-TOKEN": "tok",
  "INPUT_COMMENT-ON-PR": "false",
  "INPUT_FAIL-ON-IMPACT": "true",
  "INPUT_CRITICAL-PATHS": "src/api/**, src/cli.ts\n./src/x.ts , \n",
};
note(`INPUTS all=${JSON.stringify(inputs.parseActionInputs(envAll as any))}`);
note(`INPUTS defaults=${JSON.stringify(inputs.parseActionInputs({}))}`);
note(`INPUTS underscore-only=${JSON.stringify(inputs.parseActionInputs({ INPUT_BASE_REF: "dev" }))}`);
note(`INPUTS github-base-ref=${JSON.stringify(inputs.parseActionInputs({ GITHUB_BASE_REF: "main" }))}`);
for (const value of ["yes", "1", "TRUE ", " False", ""]) {
  try {
    const r = inputs.parseActionInputs({ "INPUT_COMMENT-ON-PR": value } as any);
    note(`INPUTS bool ${JSON.stringify(value)} -> ${r.commentOnPr}`);
  } catch (error) {
    note(`INPUTS bool ${JSON.stringify(value)} -> THROW ${String((error as Error).message)}`);
  }
}
const matchRows: Array<[string, string[], boolean]> = [
  ["src/a.ts", ["src/**/*.ts"], true],
  ["src/x/y.ts", ["src/**/*.ts"], true],
  ["src/a.ts", ["*.ts"], false],
  ["src/a.ts", ["src/?.ts"], true],
  ["src/ab.ts", ["src/?.ts"], false],
  ["a[1].ts", ["a[1].ts"], true],
  ["src\\api\\router.ts", ["src/api/*.ts"], true],
  ["./src/a.ts", ["src/a.ts"], true],
  ["src/A.ts", ["src/a.ts"], false],
  ["src/a.ts", ["src/**"], true],
  ["a.ts", ["**/*.ts"], true],
  ["src/a.ts", ["src"], false],
  ["src/a.ts", ["SRC/A.TS"], false],
];
for (const [path, globs, expected] of matchRows) {
  const got = inputs.matchesCriticalPath(path, globs);
  note(`MATCH ${JSON.stringify(path)} vs ${JSON.stringify(globs)} -> ${got} expected ${expected} ${got === expected ? "ok" : "MISMATCH"}`);
}

// Missing totals error text.
try {
  buildImpactReport({ files: [] } as any);
} catch (error) {
  note(`REPORT no-totals THROW ${String((error as Error).message)}`);
}

await Bun.write(join(S, "probe.log"), lines.join("\n"));
