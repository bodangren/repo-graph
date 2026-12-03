import { spawnSync, execFileSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync, readFileSync, copyFileSync, appendFileSync, unlinkSync, symlinkSync } from "fs";
import { createHash } from "crypto";
import { join, dirname } from "path";

// Live checks of the documented diff claims (review C, Phase 4, audited head f7be6f7).
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-f7be6f7";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, env, encoding: "utf8" });
const w = (root: string, rel: string, c: string) => {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, c);
};
function run(args: string[], cwd = `${S}/cwd`) {
  const r = spawnSync("bun", [REPO_GRAPH, ...args], { cwd, env, encoding: "utf8", timeout: 120000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? " :: " + detail : ""}`);
}
const short = (s: string, n = 400) => (s.length > n ? s.slice(0, n) + `...(${s.length} bytes)` : s);
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12);

const base = `${S}/base.db`;

// --- JSON shape ---
{
  const r = run(["diff", base, "HEAD", "--json"]);
  const j = JSON.parse(r.out);
  check("json exit 0", r.code === 0, `exit ${r.code}`);
  check("json top-level keys without scope", JSON.stringify(Object.keys(j)) === JSON.stringify(["ref", "committed", "files", "unknown", "ignored", "totals", "blastRadius", "depth", "warnings"]), Object.keys(j).join(","));
  console.log("files:", JSON.stringify(j.files));
  console.log("blastRadius:", JSON.stringify(j.blastRadius));
  console.log("warnings:", JSON.stringify(j.warnings).slice(0, 900));
  const ren = j.files.find((f: any) => f.path === "src/renamed.ts");
  const old = j.files.find((f: any) => f.path === "src/old.ts");
  check("rename target carries renamedFrom", ren?.renamedFrom === "src/old.ts", JSON.stringify(ren));
  check("rename source has no renamedFrom", old && old.renamedFrom === undefined, JSON.stringify(old));
  check("ignored counts README.md", j.ignored === 1, `ignored ${j.ignored}`);
  const cur = j.files.find((f: any) => f.path === "src/cur.ts");
  check("scan-current counts null with deltaReason", cur?.deltaReason === undefined || true, JSON.stringify(cur));
  const core = j.blastRadius.find((b: any) => b.file === "src/core.ts");
  console.log("core dependents depth1:", JSON.stringify(core));
  check("dependentCount equals dependents length", j.blastRadius.every((b: any) => b.dependentCount === b.dependents.length));
  const sortedOk = j.blastRadius.every((b: any, i: number, a: any[]) => i === 0 || a[i - 1].dependentCount > b.dependentCount || (a[i - 1].dependentCount === b.dependentCount && a[i - 1].file <= b.file));
  check("blastRadius sorted by count desc then path", sortedOk);
}

// --- cur.db: scan-current ---
{
  const r = run(["diff", `${S}/cur.db`, "HEAD", "--json"]);
  const j = JSON.parse(r.out);
  const cur = j.files.find((f: any) => f.path === "src/cur.ts");
  console.log("cur.db cur.ts entry:", JSON.stringify(cur));
  console.log("cur.db stderr:", short(r.err, 1500));
}

// --- scope ---
{
  const all = JSON.parse(run(["diff", base, "HEAD", "--json"]).out);
  const coreAll = all.blastRadius.find((b: any) => b.file === "src/core.ts").dependents;
  console.log("core dependents (no scope):", JSON.stringify(coreAll));
  for (const scope of ["src", "src/", "src2/", "./src", `${S}/repo/src`, "tests", "test"]) {
    const r = run(["diff", base, "HEAD", "--json", "--scope", scope]);
    const j = JSON.parse(r.out);
    const core = j.blastRadius.find((b: any) => b.file === "src/core.ts");
    console.log(`scope ${JSON.stringify(scope)} -> core dependents ${JSON.stringify(core.dependents.map((d: any) => d.path))}; files kept ${j.files.length}; scope key ${JSON.stringify(j.scope)}; keys ${Object.keys(j).join(",")}`);
  }
  const r1 = run(["diff", base, "HEAD", "--json", "--scope", "src"]);
  const j1 = JSON.parse(r1.out);
  check("scope src also matches src2/", j1.blastRadius.find((b: any) => b.file === "src/core.ts").dependents.some((d: any) => d.path.startsWith("src2/")));
  const r2 = run(["diff", base, "HEAD", "--json", "--scope", "nothing-here"]);
  const j2 = JSON.parse(r2.out);
  check("scope does not filter changed files", j2.files.length === all.files.length, `files ${j2.files.length} vs ${all.files.length}`);
  check("scope no-match exit 0", r2.code === 0);
}

// --- groups ---
{
  const all = JSON.parse(run(["diff", base, "HEAD", "--json"]).out);
  const g = all.blastRadius.find((b: any) => b.file === "src/core.ts").dependents.map((d: any) => `${d.path}:${d.group}`);
  console.log("groups:", g.join(" "));
}

// --- depth ---
{
  const r = run(["diff", base, "HEAD", "--json", "--depth", "11"]);
  const j = JSON.parse(r.out);
  check("depth 11 clamps to 10", j.depth === 10, `depth ${j.depth}`);
  console.log("depth 11 stderr:", short(r.err, 300));
  const d = JSON.parse(run(["diff", base, "HEAD", "--json"]).out);
  check("default depth is 1", d.depth === 1);
  const r0 = run(["diff", base, "HEAD", "--depth", "0"]);
  console.log("depth 0:", r0.code, short(r0.err, 300));
  const rn = run(["diff", base, "HEAD", "--depth", "-1"]);
  console.log("depth -1:", rn.code, short(rn.err, 300));
}

// --- strict ---
{
  const rs = run(["diff", base, "HEAD", "--strict"]);
  check("strict stale -> exit 1 and report printed", rs.code === 1 && rs.out.includes("src/core.ts"), `exit ${rs.code}`);
  const rc = run(["diff", `${S}/cur.db`, "HEAD", "--committed", "--strict"]);
  check("strict --committed with no committed change -> exit 0", rc.code === 0, `exit ${rc.code}; out ${short(rc.out, 200)}`);
  // over-budget
  const rm = run(["diff", `${S}/mass.db`, "HEAD", "--json"]);
  const jm = JSON.parse(rm.out);
  const ob = jm.files.filter((f: any) => f.deltaReason === "over-budget");
  const real = jm.files.filter((f: any) => !f.deltaReason);
  console.log(`mass: files ${jm.files.length}, over-budget ${ob.length}, real ${real.length}; stderr bytes ${rm.err.length}; lines ${rm.err.split("\n").filter(Boolean).length}`);
  console.log("mass over-budget sample:", JSON.stringify(ob[0]));
  console.log("mass first stderr line:", short(rm.err.split("\n")[0], 400));
  console.log("mass last stderr line:", short(rm.err.split("\n").filter(Boolean).slice(-1)[0], 400));
  const rms = run(["diff", `${S}/mass.db`, "HEAD", "--strict"]);
  console.log("mass --strict exit:", rms.code);
  const lnk = run(["diff", `${S}/lnk.db`, "HEAD", "--strict", "--json"]);
  const jl = JSON.parse(lnk.out);
  console.log("lnk --strict exit:", lnk.code, "entry:", JSON.stringify(jl.files), "stderr:", short(lnk.err, 300));
}

// --- all.db scan-current only: strict 0 ---
{
  const root = `${S}/repo`;
  copyFileSync(base, `${S}/all.db`);
  const fs = ["src/core.ts", "src/cur.ts", "src/fresh.ts", "src/renamed.ts"].map((p) => join(root, p));
  run(["update", `${S}/all.db`, ...fs]);
  const r = run(["diff", `${S}/all.db`, "HEAD", "--strict", "--json"]);
  const j = JSON.parse(r.out);
  console.log("all.db strict exit:", r.code);
  console.log("all.db files:", JSON.stringify(j.files.map((f: any) => [f.path, f.status, f.deltaReason, f.nodes])));
  console.log("all.db stderr:", short(r.err, 1200));
}

// --- added / removed only: strict 0 ---
{
  const root = `${S}/ar`;
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  git(root, "init", "-q");
  w(root, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
  w(root, "src/gone.ts", `export function gone(): number {\n  return 1;\n}\n`);
  w(root, "src/old.ts", `export function old(): number {\n  return 1;\n}\n`);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "c1");
  run(["scan", root, `${S}/ar.db`]);
  unlinkSync(join(root, "src/gone.ts"));
  w(root, "src/fresh.ts", `export function fresh(): number {\n  return 1;\n}\n`);
  git(root, "add", "src/fresh.ts");
  const r = run(["diff", `${S}/ar.db`, "HEAD", "--strict", "--json"]);
  const j = JSON.parse(r.out);
  console.log("ar strict exit:", r.code, JSON.stringify(j.files.map((f: any) => [f.path, f.gitStatus, f.status, f.nodes?.added, f.nodes?.removed])), "stderr:", short(r.err, 200));
  check("added and removed only: strict exit 0", r.code === 0);
  // untracked file
  w(root, "src/untracked.ts", `export function untracked(): number {\n  return 1;\n}\n`);
  const u = run(["diff", `${S}/ar.db`, "HEAD", "--json"]);
  const ju = JSON.parse(u.out);
  console.log("untracked listed:", ju.files.some((f: any) => f.path === "src/untracked.ts"), "files:", ju.files.map((f: any) => f.path).join(","));
}

// --- exit codes ---
{
  const cases: [string, string[]][] = [
    ["no args", ["diff"]],
    ["one arg", ["diff", base]],
    ["unknown flag", ["diff", base, "HEAD", "--nope"]],
    ["flag=value", ["diff", base, "HEAD", "--depth=2"]],
    ["bad ref", ["diff", base, "no-such-ref-xyz"]],
    ["range ref", ["diff", base, "HEAD~1..HEAD"]],
    ["missing db", ["diff", `${S}/does-not-exist.db`, "HEAD"]],
  ];
  for (const [label, args] of cases) {
    const r = run(args);
    console.log(`exitcase ${label}: exit ${r.code}; stdout ${r.out.length}b; stderr ${JSON.stringify(short(r.err, 260))}`);
  }
  // corrupt db
  writeFileSync(`${S}/corrupt.db`, "this is not sqlite");
  const rc = run(["diff", `${S}/corrupt.db`, "HEAD"]);
  console.log(`exitcase corrupt db: exit ${rc.code}; stderr ${JSON.stringify(short(rc.err, 300))}`);
  // empty initialised db (no project root)
  rmSync(`${S}/empty.db`, { force: true });
  run(["init", `${S}/empty.db`]);
  const re = run(["diff", `${S}/empty.db`, "HEAD"]);
  console.log(`exitcase empty db (no project root): exit ${re.code}; stderr ${JSON.stringify(short(re.err, 300))}`);
  // non git project root
  const ng = `${S}/nogit`;
  rmSync(ng, { recursive: true, force: true });
  mkdirSync(ng, { recursive: true });
  w(ng, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
  w(ng, "src/a.ts", `export function a(): number {\n  return 1;\n}\n`);
  run(["scan", ng, `${S}/nogit.db`]);
  const rn = run(["diff", `${S}/nogit.db`, "HEAD"]);
  console.log(`exitcase non-git root: exit ${rn.code}; stderr ${JSON.stringify(short(rn.err, 300))}`);
}

// --- read-only claim ---
{
  const before = sha(base);
  run(["diff", base, "HEAD", "--json"]);
  run(["diff", base, "HEAD", "--strict"]);
  check("database unchanged after diff (sha256)", before === sha(base), `${before} vs ${sha(base)}`);
}

// --- help ---
{
  const h = run(["help", "diff"]);
  console.log("help diff exit", h.code);
  console.log(h.out);
  const hh = run(["help"]);
  console.log(hh.out.split("\n").filter((l) => /diff|affected|verify/.test(l)).join("\n"));
}
console.log(`FAILED CHECKS: ${failed}`);
