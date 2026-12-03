// Review A (7e470d1) blast-radius oracle: diff blastRadius versus `repo-graph affected` on the same DB.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-7e470d1-tools/probe-blast.ts <scratch-dir> <copy-root>
// <copy-root> holds the graphing-tools of the head under test (setup-heads.ts).
import { spawnSync } from "child_process";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";

const S = process.argv[2]!;
const COPY = process.argv[3]!;
const RG = join(COPY, "graphing-tools/repo-graph.ts");
const root = join(S, "repo");
const db = join(S, "g.db");
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const out: string[] = [];
let bad = 0;
const check = (ok: boolean, label: string) => { out.push(`${ok ? "ok  " : "FAIL"} ${label}`); if (!ok) bad++; };

function git(...args: string[]) {
  const r = spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}
function rg(...args: string[]) {
  const r = spawnSync("bun", [RG, ...args], { cwd: S, env, encoding: "utf8", maxBuffer: 1 << 28 });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
function put(rel: string, text: string) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); }
const imp = (name: string, from: string, body = `${name}()`) => `import { ${name} } from "${from}";\n`;
const fn = (name: string, body = "1") => `export function ${name}(): number {\n  return ${body};\n}\n`;

rmSync(S, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
put("tsconfig.json", `{"compilerOptions":{"strict":true},"include":["src/**/*.ts","src2/**/*.ts"]}\n`);
// Cycle: a imports b, b imports a.
put("src/a.ts", imp("bb", "./b") + fn("aa", "bb()"));
put("src/b.ts", imp("aa", "./a") + fn("bb", "0") + fn("bUsesA", "aa()"));
// Shared dependent of x and y.
put("src/x.ts", fn("xx"));
put("src/y.ts", fn("yy"));
put("src/shared.ts", imp("xx", "./x") + imp("yy", "./y") + fn("shared", "xx() + yy()"));
put("src/x.test.ts", imp("xx", "./x") + fn("xTest", "xx()"));
put("src/latest.ts", imp("xx", "./x") + fn("latest", "xx()"));
put("src/__tests__/ydir.ts", imp("yy", "../y") + fn("yDir", "yy()"));
put("src2/z.ts", imp("xx", "../src/x") + fn("zz", "xx()"));
// Chain above shared for depth checks.
put("src/deep1.ts", imp("shared", "./shared") + fn("deep1", "shared()"));
put("src/deep2.ts", imp("deep1", "./deep1") + fn("deep2", "deep1()"));
put("src/deep3.ts", imp("deep2", "./deep2") + fn("deep3", "deep2()"));
put("src/deep4.ts", imp("deep3", "./deep3") + fn("deep4", "deep3()"));
// Removed file with importers.
put("src/gone.ts", fn("gone"));
put("src/u1.ts", imp("gone", "./gone") + fn("u1", "gone()"));
put("src/u2.ts", imp("gone", "./gone") + fn("u2", "gone()"));
git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "c1");
const scan = rg("scan", root, db);
check(scan.code === 0, `scan exit ${scan.code}`);
// Changes: edit a, x, y; delete gone; add new (unrelated text).
put("src/a.ts", imp("bb", "./b") + fn("aa", "bb()") + fn("aaExtra", "2"));
put("src/x.ts", fn("xx") + fn("xxExtra", "2"));
put("src/y.ts", fn("yy") + fn("yyExtra", "3"));
rmSync(join(root, "src/gone.ts"));
put("src/new.ts", `export interface NewShape {\n  id: string;\n  size: number;\n}\nexport const makeShape = (id: string): NewShape => ({ id, size: id.length });\n`);
git("add", "-A");

const isTest = (p: string) => /(?:^|\/)(?:__tests__|e2e|playwright)\//.test(p) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(p);
function affectedSet(file: string, depth: number): string[] {
  const r = rg("affected", db, join(root, file), "--depth", String(depth), "--json");
  if (r.code !== 0) throw new Error(`affected ${file}: ${r.stderr}`);
  return (JSON.parse(r.stdout).affected as Array<{ path: string }>).map((e) => e.path.replace(/^\.\//, "")).filter((p) => p !== file).sort();
}
function runDiffJson(...extra: string[]) {
  const r = rg("diff", db, "HEAD", "--json", ...extra);
  const report = r.code === 0 || r.code === 1 ? JSON.parse(r.stdout) : undefined;
  const stderrLines = r.stderr.split("\n").filter((l) => l.trim().length > 0);
  return { code: r.code, report, stderrLines };
}

for (const depth of [1, 3]) {
  const { code, report, stderrLines } = runDiffJson(...(depth === 1 ? [] : ["--depth", String(depth)]));
  check(code === 0, `depth ${depth}: exit ${code}`);
  check(report.depth === depth, `depth ${depth}: depth key ${report.depth}`);
  check(JSON.stringify(report.warnings) === JSON.stringify(stderrLines), `depth ${depth}: warnings mirror stderr (${stderrLines.length} lines)`);
  const order = report.blastRadius.map((e: { file: string; dependentCount: number }) => `${e.file}:${e.dependentCount}`);
  out.push(`     depth ${depth} order: ${order.join(" ")}`);
  const sorted = [...report.blastRadius].sort((a: any, b: any) => b.dependentCount - a.dependentCount || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  check(JSON.stringify(sorted) === JSON.stringify(report.blastRadius), `depth ${depth}: entries sorted by count desc, path asc`);
  check(report.blastRadius.length === report.files.length, `depth ${depth}: one entry per file (${report.files.length})`);
  for (const entry of report.blastRadius as Array<{ file: string; dependentCount: number; dependents: Array<{ path: string; group: string }> }>) {
    const file = report.files.find((f: any) => f.path === entry.file);
    const paths = entry.dependents.map((d) => d.path);
    check(entry.dependentCount === paths.length, `depth ${depth} ${entry.file}: count equals length`);
    check(JSON.stringify(paths) === JSON.stringify([...paths].sort()), `depth ${depth} ${entry.file}: dependents sorted`);
    check(new Set(paths).size === paths.length, `depth ${depth} ${entry.file}: no duplicate`);
    check(!paths.includes(entry.file), `depth ${depth} ${entry.file}: no self entry`);
    check(entry.dependents.every((d) => (d.group === "test") === isTest(d.path)), `depth ${depth} ${entry.file}: group by anchored isTestFile`);
    if (file.status === "added") {
      check(paths.length === 0, `depth ${depth} ${entry.file}: added file has no dependents`);
    } else {
      const oracle = affectedSet(entry.file, depth);
      check(JSON.stringify(paths) === JSON.stringify(oracle), `depth ${depth} ${entry.file} (${file.status}): equals affected [${oracle.join(", ")}]`);
    }
  }
}
// Shared dependent: shared.ts appears under both x.ts and y.ts at depth 1.
{
  const { report } = runDiffJson();
  const dep = (f: string) => report.blastRadius.find((e: any) => e.file === f).dependents.map((d: any) => d.path);
  check(dep("src/x.ts").includes("src/shared.ts") && dep("src/y.ts").includes("src/shared.ts"), "shared dependent listed under each changed file");
  check(dep("src/a.ts").join() === "src/b.ts", `cycle a<->b depth 1: a lists only b (${dep("src/a.ts").join()})`);
  check(dep("src/gone.ts").join() === "src/u1.ts,src/u2.ts", `removed gone.ts lists former importers (${dep("src/gone.ts").join()})`);
  const x = report.blastRadius.find((e: any) => e.file === "src/x.ts").dependents;
  check(x.find((d: any) => d.path === "src/x.test.ts")?.group === "test" && x.find((d: any) => d.path === "src/latest.ts")?.group === "source", "x.test.ts is test, latest.ts is source");
  const y = report.blastRadius.find((e: any) => e.file === "src/y.ts").dependents;
  check(y.find((d: any) => d.path === "src/__tests__/ydir.ts")?.group === "test", "__tests__/ydir.ts is test");
}
// Cycle at depth 3: a reaches itself through b; the self entry is dropped.
{
  const r = rg("affected", db, join(root, "src/a.ts"), "--depth", "3", "--json");
  const raw = (JSON.parse(r.stdout).affected as Array<{ path: string }>).map((e) => e.path);
  out.push(`     affected a.ts depth 3 raw: ${raw.join(", ")}`);
}
// Scope: literal prefix on dependents only.
for (const scope of ["src", "src/", "src2", "src/__tests__/"]) {
  const { report } = runDiffJson("--scope", scope);
  const x = report.blastRadius.find((e: any) => e.file === "src/x.ts");
  out.push(`     scope ${scope}: x.ts -> ${x.dependents.map((d: any) => d.path).join(", ")} (count ${x.dependentCount}); files ${report.files.length}`);
  check(report.files.length === 5 && report.scope === scope, `scope ${scope}: files unfiltered (5), scope echoed`);
  check(report.blastRadius.every((e: any) => e.dependents.every((d: any) => d.path.startsWith(scope)) && e.dependentCount === e.dependents.length), `scope ${scope}: every dependent starts with the scope`);
}
// Depth clamp: one warning; warnings order.
for (const d of ["10", "11", "100"]) {
  const { report, stderrLines } = runDiffJson("--depth", d);
  const depthLines = stderrLines.filter((l) => /depth/i.test(l));
  check(report.depth === Math.min(10, Number(d)) && depthLines.length === (Number(d) > 10 ? 1 : 0), `--depth ${d}: depth ${report.depth}, ${depthLines.length} depth line(s)`);
  check(JSON.stringify(report.warnings) === JSON.stringify(stderrLines), `--depth ${d}: warnings mirror stderr`);
  if (d === "11") out.push(...stderrLines.map((l) => `     stderr: ${l.slice(0, 110)}`));
}
// --strict: stale files exist (a, x, y) -> exit 1, report still prints.
{
  const { code, report } = runDiffJson("--strict");
  check(code === 1 && report !== undefined, `--strict with stale files: exit ${code}, report parsed`);
}
// Human mode block counts.
{
  const r = rg("diff", db, "HEAD");
  const lines = r.stdout.split("\n");
  const at = lines.findIndex((l) => l === "src/x.ts: 4 dependents");
  out.push(`     human x.ts block: ${lines.slice(at, at + 7).join(" | ")}`);
  check(at >= 0, "human line 'src/x.ts: 4 dependents'");
}
console.log(out.join("\n"));
console.log(`checks failed: ${bad}`);
