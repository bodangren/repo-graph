// Final acceptance live probe for git_diff_mode at 67630c8. Run: bun live.ts <workdir>
// Builds scratch git repos under the workdir, scans them into scratch DBs, and checks the
// seven spec acceptance criteria plus D1 to D4 edge rules and the read-only rule.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const work = process.argv[2];
if (!work || !work.startsWith("/home/daniebo/.cache/repo-graph-scratch/final-67630c8/")) throw new Error("bad workdir");
const CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
mkdirSync(join(work, "tmp"), { recursive: true });
const env = { ...process.env, TMPDIR: join(work, "tmp"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };

function run(cmd: string, args: string[], cwd: string) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
const results: Array<{ id: string; ok: boolean; note: string }> = [];
function check(id: string, ok: boolean, note: string) {
  results.push({ id, ok, note });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}: ${note}`);
}
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

class Scratch {
  repo: string;
  db: string;
  constructor(public name: string) {
    this.repo = join(work, name, "repo");
    this.db = join(work, name, "graph.db");
    rmSync(join(work, name), { recursive: true, force: true });
    mkdirSync(this.repo, { recursive: true });
  }
  git(...a: string[]) {
    return run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], this.repo);
  }
  rg(...a: string[]) {
    return run("bun", [CLI, ...a], this.repo);
  }
  w(rel: string, text: string) {
    const p = join(this.repo, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, text);
  }
}
const TSCONFIG = JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", strict: true }, include: ["src"] });

// ---------------------------------------------------------------- main scratch repo (criteria 1 to 7)
const s = new Scratch("main");
s.w("tsconfig.json", TSCONFIG);
s.w("src/b.ts", "export function helper(x: number): number {\n  const y = x + 1;\n  return y;\n}\n\nexport function other(): number {\n  return 2;\n}\n");
s.w("src/a.ts", 'import { helper } from "./b";\nexport function useA(): number {\n  return helper(1);\n}\n');
s.w("src/c.ts", 'import { useA } from "./a";\nexport function useC(): number {\n  return useA();\n}\n');
s.w("src/x.test.ts", 'import { helper } from "./b";\nexport function testHelper(): number {\n  return helper(2);\n}\n');
s.w("src/gone.ts", "export function gone(): number {\n  return 9;\n}\n");
s.w("src/user.ts", 'import { gone } from "./gone";\nexport function useGone(): number {\n  return gone();\n}\n');
s.w("src/old.ts", "export function oldFn(): number {\n  return 7;\n}\n\nexport function oldFn2(): number {\n  return 8;\n}\n");
s.w("README.md", "# scratch\n");
s.git("init", "-q");
s.git("add", "-A");
check("setup-commit", s.git("commit", "-q", "-m", "base").code === 0, "ok");
check("setup-scan", s.rg("scan", s.repo, s.db).code === 0 && existsSync(s.db), "scan ok");
const baseHash = sha(s.db);
const baseMtime = lstatSync(s.db).mtimeMs;

// working-tree edits: one added line inside one function; deleted file; rename; added file; untracked file; README edit
s.w("src/b.ts", "export function helper(x: number): number {\n  const y = x + 1;\n  const z = y * 2;\n  return z;\n}\n\nexport function other(): number {\n  return 2;\n}\n");
s.git("rm", "-q", "src/gone.ts");
s.git("mv", "src/old.ts", "src/renamed.ts");
s.w("src/fresh.ts", "export function fresh(): number {\n  return 1;\n}\n");
s.git("add", "src/fresh.ts");
s.w("src/untracked.ts", "export const u = 1;\n");
s.w("README.md", "# scratch\nchanged\n");

const jr = s.rg("diff", s.db, "HEAD", "--json");
check("exit-json", jr.code === 0, `exit ${jr.code}`);
const report = JSON.parse(jr.out);
const ent = (p: string) => report.files.find((f: any) => f.path === p);

// Criterion 1
const bE = ent("src/b.ts");
check("C1 modified", bE?.status === "modified", `status ${bE?.status}`);
check("C1 per-node counts", bE?.nodes?.added === 0 && bE?.nodes?.removed === 0 && bE?.nodes?.changed === 2 && !("deltaReason" in bE), `nodes ${JSON.stringify(bE?.nodes)} edges ${JSON.stringify(bE?.edges)}`);
// independent oracle: node spans in the old DB against a fresh scan of the edited tree
const oracleDb = join(work, "main", "oracle.db");
rmSync(oracleDb, { force: true });
check("C1 oracle scan", s.rg("scan", s.repo, oracleDb).code === 0, "ok");
const q = (d: string) => JSON.parse(s.rg("query", "--json", d, "select id, line_start, line_end from nodes where file_path like '%src/b.ts' order by id").out) as Array<{ id: string; line_start: number; line_end: number }>;
const key = (id: string) => id.slice(id.indexOf("src/b.ts"));
const before = q(s.db);
const after = q(oracleDb);
const spanChanged = before.filter((n) => {
  const m = after.find((x) => key(x.id) === key(n.id));
  return m && m.line_end - m.line_start !== n.line_end - n.line_start;
}).length;
check("C1 oracle changed count matches", spanChanged === bE?.nodes?.changed && before.length === after.length, `oracle ${spanChanged} (nodes ${before.length}/${after.length}) reported ${bE?.nodes?.changed}`);

// Criterion 2
const goneE = ent("src/gone.ts");
const goneB = report.blastRadius.find((b: any) => b.file === "src/gone.ts");
check("C2 removed", goneE?.status === "removed", `status ${goneE?.status}`);
check("C2 former importer listed", !!goneB?.dependents?.some((d: any) => d.path === "src/user.ts"), JSON.stringify(goneB?.dependents));

// Criterion 3
const topKeys = Object.keys(report).sort().join(",");
check("C3 top-level keys", topKeys === "blastRadius,committed,depth,files,ignored,ref,totals,unknown,warnings", topKeys);
check("C3 scalar types", report.ref === "HEAD" && report.committed === false && report.depth === 1 && Array.isArray(report.warnings) && report.ignored === 1 && report.unknown === 0 && !("scope" in report), `ref ${report.ref} depth ${report.depth} ignored ${report.ignored} unknown ${report.unknown}`);
check("C3 file keys", report.files.every((f: any) => ["path", "gitStatus", "status", "nodes", "edges"].every((k) => k in f)), "all files carry path/gitStatus/status/nodes/edges");
check("C3 blast keys", report.blastRadius.every((b: any) => Object.keys(b).sort().join(",") === "dependentCount,dependents,file" && b.dependentCount === b.dependents.length), "keys and count==length ok");
check("C3 totals shape", report.totals?.nodes && report.totals?.edges && typeof report.totals.nodes.added === "number", JSON.stringify(report.totals));
const scoped = JSON.parse(s.rg("diff", s.db, "HEAD", "--scope", "src/a", "--json").out);
check("C3 scope key only with --scope", scoped.scope === "src/a", `scope ${scoped.scope}`);

// D1 rules
const renT = ent("src/renamed.ts");
const renO = ent("src/old.ts");
check("D1 rename target added with renamedFrom", renT?.gitStatus === "A" && renT?.renamedFrom === "src/old.ts", JSON.stringify(renT));
check("D1 rename old path removed", renO?.gitStatus === "D", JSON.stringify(renO));
check("D1 rename statuses (D2 table)", renO?.status === "removed" && (renT?.status === "added" || renT?.status === "modified"), `old ${renO?.status} new ${renT?.status}`);
check("D1 untracked never listed", !ent("src/untracked.ts"), "untracked.ts absent");
check("D1 non-TS counted as ignored", report.ignored === 1 && !ent("README.md"), `ignored ${report.ignored}`);
check("D1 fresh staged file added", ent("src/fresh.ts")?.status === "added", JSON.stringify(ent("src/fresh.ts")));
const addB = report.blastRadius.find((b: any) => b.file === "src/fresh.ts");
check("D3 added file dependentCount 0", addB?.dependentCount === 0 && addB.dependents.length === 0, JSON.stringify(addB));
// ordering: count desc then path asc
const ord = report.blastRadius.map((b: any) => [b.dependentCount, b.file]);
const sortedOrd = [...ord].sort((x: any, y: any) => y[0] - x[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
check("D3 sort count desc then path asc", JSON.stringify(ord) === JSON.stringify(sortedOrd), JSON.stringify(ord));
check("D3 seed absent from own dependents", report.blastRadius.every((b: any) => !b.dependents.some((d: any) => d.path === b.file)), "no self entry");

// D1 errors
const nonGit = new Scratch("nongit");
nonGit.w("tsconfig.json", TSCONFIG);
nonGit.w("src/a.ts", "export const a = 1;\n");
check("D1 nongit scan", nonGit.rg("scan", nonGit.repo, nonGit.db).code === 0, "ok");
const ng = nonGit.rg("diff", nonGit.db, "HEAD");
check("D1 non-git exit 2 with distinct message", ng.code === 2 && /not inside a git work tree/.test(ng.err) && ng.out === "", `exit ${ng.code} ${JSON.stringify(ng.err.trim().slice(0, 120))}`);
const bad = s.rg("diff", s.db, "no-such-ref-xyz");
// Criterion 6
check("C6 invalid ref exit 2 actionable", bad.code === 2 && bad.out === "" && /does not name a commit: no-such-ref-xyz/.test(bad.err), `exit ${bad.code} ${JSON.stringify(bad.err.trim())}`);
check("C6 messages differ between non-git and bad ref", ng.err !== bad.err, "distinct");
check("C6 invalid ref --json exit 2 empty stdout", (() => { const r = s.rg("diff", s.db, "no-such-ref-xyz", "--json"); return r.code === 2 && r.out === ""; })(), "ok");
const miss = s.rg("diff", join(work, "missing.db"), "HEAD");
check("D1 missing DB exit 2", miss.code === 2 && /Database not found/.test(miss.err) && !existsSync(join(work, "missing.db")), `exit ${miss.code} ${JSON.stringify(miss.err.trim().slice(0, 100))}`);
check("D1 usage errors exit 2", [["diff"], ["diff", s.db], ["diff", s.db, "HEAD", "--depth"], ["diff", s.db, "HEAD", "--scope"], ["diff", s.db, "HEAD", "--bogus"], ["diff", s.db, "HEAD", "--depth", "0"]].every((a) => s.rg(...a).code === 2), "all exit 2");
// shell safety (NFR): metacharacters in the ref cause no side effect
const pwn = join(work, "pwned-marker");
rmSync(pwn, { force: true });
const sh1 = s.rg("diff", s.db, `$(touch ${pwn})`);
const sh2 = s.rg("diff", s.db, `HEAD; touch ${pwn}`);
const sh3 = s.rg("diff", s.db, `\`touch ${pwn}\``);
check("NFR shell-safe ref (no side effect, exit 2)", [sh1, sh2, sh3].every((r) => r.code === 2) && !existsSync(pwn), `codes ${sh1.code},${sh2.code},${sh3.code}; marker exists ${existsSync(pwn)}`);

// Criterion 4
const d3 = JSON.parse(s.rg("diff", s.db, "HEAD", "--depth", "3", "--json").out);
const bBlast = d3.blastRadius.find((b: any) => b.file === "src/b.ts");
const aff = JSON.parse(s.rg("affected", s.db, "src/b.ts", "--depth", "3", "--json").out);
const norm = (p: string) => p.replace(/^\.\//, "");
const affPaths: string[] = [...new Set((aff.affected as any[]).map((g) => norm(g.path)).filter((p) => p !== "src/b.ts"))].sort();
const diffPaths: string[] = bBlast.dependents.map((d: any) => norm(d.path)).sort();
check("C4 depth 3 equals affected", diffPaths.length >= 3 && JSON.stringify(diffPaths) === JSON.stringify(affPaths), `diff ${JSON.stringify(diffPaths)} affected ${JSON.stringify(affPaths)}`);
const d1 = report.blastRadius.find((b: any) => b.file === "src/b.ts");
check("D3 default depth is one hop", !d1.dependents.some((d: any) => d.path === "src/c.ts"), JSON.stringify(d1.dependents.map((d: any) => d.path)));
check("D3 depth 3 reaches transitive c.ts", diffPaths.includes("src/c.ts"), "c.ts present at depth 3");
const clamp = s.rg("diff", s.db, "HEAD", "--depth", "11", "--json");
const clampRep = JSON.parse(clamp.out);
check("D3 depth 11 clamps to 10 with one stderr warning", clampRep.depth === 10 && clamp.err.trim().split("\n").filter((l) => /clamp/i.test(l)).length === 1, `depth ${clampRep.depth} stderr ${JSON.stringify(clamp.err.trim().split("\n").filter((l) => /clamp/i.test(l)))}`);

// Criterion 5
const testDep = d1.dependents.find((d: any) => d.path === "src/x.test.ts");
const srcDep = d1.dependents.find((d: any) => d.path === "src/a.ts");
check("C5 test dependent grouped apart", testDep?.group === "test" && srcDep?.group === "source", `x.test.ts ${testDep?.group}, a.ts ${srcDep?.group}`);
const human = s.rg("diff", s.db, "HEAD");
check("C5 human sections source/tests", /source \(1\):/.test(human.out) && /tests \(1\):/.test(human.out), human.out.split("\n").filter((l) => /source \(|tests \(/.test(l)).join(" | "));
// scope: filters dependents only, literal prefix, never changed files
const sc = JSON.parse(s.rg("diff", s.db, "HEAD", "--scope", "src/x.test", "--json").out);
const scB = sc.blastRadius.find((b: any) => b.file === "src/b.ts");
check("D3 scope filters dependents, keeps changed files", sc.files.length === report.files.length && scB.dependents.length === 1 && scB.dependents[0].path === "src/x.test.ts" && scB.dependentCount === 1, JSON.stringify(scB));

// Criterion 7 (stale)
const stale = s.rg("diff", s.db, "HEAD");
const staleLine = stale.err.split("\n").find((l) => l.includes("Diff stale file src/b.ts"));
check("C7 stale warning real counts + update command", !!staleLine && /nodes added 0, removed 0, changed 2/.test(staleLine) && /repo-graph update/.test(staleLine), JSON.stringify(staleLine));
check("C7 --strict exit 1 on stale", s.rg("diff", s.db, "HEAD", "--strict").code === 1, "exit 1");
check("C7 stale w/o --strict exit 0", stale.code === 0, `exit ${stale.code}`);
// read-only
const afterReads = sha(s.db);
check("NFR read-only DB hash after all diff runs", afterReads === baseHash, `${baseHash.slice(0, 12)} -> ${afterReads.slice(0, 12)}`);
check("NFR read-only DB mtime unchanged", lstatSync(s.db).mtimeMs === baseMtime, "mtime equal");
check("NFR read-only no sidecar files", readdirSync(join(work, "main")).filter((f) => /graph\.db-(wal|shm|journal)$/.test(f)).length === 0 && readdirSync(s.repo).filter((f) => f.endsWith(".db") || /-(wal|shm|journal)$/.test(f)).length === 0, "none");

// Criterion 7 (scan-current) after update
check("C7 update exit 0", s.rg("update", s.db, "src/b.ts").code === 0, "ok");
const cur = s.rg("diff", s.db, "HEAD", "--json");
const curRep = JSON.parse(cur.out);
const curB = curRep.files.find((f: any) => f.path === "src/b.ts");
check("C7 scan-current null counts + reason", curB?.deltaReason === "scan-current" && curB?.nodes?.added === null && curB?.nodes?.changed === null && curB?.edges?.added === null && curB?.edges?.removed === null, JSON.stringify(curB));
check("C7 scan-current warning names scan-current, file, and update", curRep.warnings.some((w: string) => w.includes("scan-current") && w.includes("src/b.ts") && w.includes("repo-graph update")), JSON.stringify(curRep.warnings));
check("C7 scan-current --strict exit 0 (stale files none among modified)", s.rg("diff", s.db, "HEAD", "--strict").code === 0, "exit 0");
check("D3 scan-current still computes blast radius", curRep.blastRadius.find((b: any) => b.file === "src/b.ts").dependents.length >= 2, "dependents present");
{
  const sum = (sel: (f: any) => number | null) => curRep.files.reduce((n: number, f: any) => n + (sel(f) ?? 0), 0);
  check(
    "D2 totals sum only non-null counts",
    curRep.totals.nodes.added === sum((f) => f.nodes.added) && curRep.totals.nodes.removed === sum((f) => f.nodes.removed) && curRep.totals.nodes.changed === sum((f) => f.nodes.changed) && curRep.totals.edges.added === sum((f) => f.edges.added) && curRep.totals.edges.removed === sum((f) => f.edges.removed),
    JSON.stringify(curRep.totals),
  );
}

// D4: added/removed/unknown only -> --strict exits 0 with empty stderr
const ar = new Scratch("addrem");
ar.w("tsconfig.json", TSCONFIG);
ar.w("src/a.ts", 'import { gone } from "./gone";\nexport const a = gone();\n');
ar.w("src/gone.ts", "export function gone(): number {\n  return 1;\n}\n");
ar.git("init", "-q");
ar.git("add", "-A");
ar.git("commit", "-q", "-m", "base");
ar.rg("scan", ar.repo, ar.db);
ar.git("rm", "-q", "src/gone.ts");
ar.w("src/new.ts", "export const n = 1;\n");
ar.git("add", "src/new.ts");
ar.w("src/a.ts", 'export const a = 1;\n');
const arS = ar.rg("diff", ar.db, "HEAD", "--strict");
// a.ts is modified+stale, so use a variant without it
ar.git("checkout", "--", "src/a.ts");
const arS2 = ar.rg("diff", ar.db, "HEAD", "--strict");
check("D4 added/removed only: --strict exit 0, empty stderr", arS2.code === 0 && arS2.err === "", `exit ${arS2.code} stderr ${JSON.stringify(arS2.err)}`);
check("D4 control: a stale modified file does trip --strict", arS.code === 1, `exit ${arS.code}`);

// D2: unknown, symlink (unsafe-path), over-budget (502 stale files)
const big = new Scratch("big");
big.w("tsconfig.json", TSCONFIG);
for (let i = 0; i < 502; i++) big.w(`src/f${String(i).padStart(3, "0")}.ts`, `export function f${i}(): number {\n  return ${i};\n}\n`);
big.git("init", "-q");
big.git("add", "-A");
big.git("commit", "-q", "-m", "base");
big.rg("scan", big.repo, big.db);
for (let i = 0; i < 502; i++) big.w(`src/f${String(i).padStart(3, "0")}.ts`, `export function f${i}(): number {\n  const v = ${i};\n  return v;\n}\n`);
const SENTINEL = "SENTINEL-67630C8-SECRET-TOKEN-ZQ91";
writeFileSync(join(work, "link-target.txt"), `export const leak = "${SENTINEL}";\n`);
symlinkSync(join(work, "link-target.txt"), join(big.repo, "src/link.ts"));
big.git("add", "src/link.ts");
const bigHashBefore = sha(big.db);
const t0 = Date.now();
const bigR = big.rg("diff", big.db, "HEAD", "--json");
const dt = Date.now() - t0;
const bigRep = JSON.parse(bigR.out);
const over = bigRep.files.filter((f: any) => f.deltaReason === "over-budget");
const real = bigRep.files.filter((f: any) => f.nodes && f.nodes.added !== null);
const unsafe = bigRep.files.filter((f: any) => f.deltaReason === "unsafe-path");
check("D2 over-budget: 2 skipped, 500 real, exit 0", bigR.code === 0 && over.length === 2 && real.length === 500, `exit ${bigR.code} over ${over.length} real ${real.length} total ${bigRep.files.length}`);
check("D2 symlink is unsafe-path (never over-budget)", unsafe.length === 1 && unsafe[0].path === "src/link.ts" && !over.some((f: any) => f.path === "src/link.ts"), JSON.stringify(unsafe.map((f: any) => f.path)));
check("D2 no symlink target content leaked", !bigR.out.includes(SENTINEL) && !bigR.err.includes(SENTINEL), "sentinel absent from stdout and stderr");
check("D2 stderr budget line lists only skipped files; unsafe line separate", /Diff skipped unsafe path: src\/link\.ts/.test(bigR.err) && over.every((f: any) => bigR.err.includes(f.path)), "ok");
check("D2 warnings mirror stderr count", bigRep.warnings.length === bigR.err.trim().split("\n").length, `warnings ${bigRep.warnings.length} stderr lines ${bigR.err.trim().split("\n").length}`);
check("D2 502-file diff well under 30 s", dt < 30000, `${dt} ms`);
const bigStrict = big.rg("diff", big.db, "HEAD", "--strict");
check("D4 stale files with --strict exit 1", bigStrict.code === 1, `exit ${bigStrict.code}`);
check("NFR big read-only (hash unchanged by 2 diff runs)", sha(big.db) === bigHashBefore, `${bigHashBefore.slice(0, 12)} -> ${sha(big.db).slice(0, 12)}`);

// D2 unknown: file gone from disk with no DB nodes
const unk = new Scratch("unk");
unk.w("tsconfig.json", TSCONFIG);
unk.w("src/a.ts", "export const a = 1;\n");
unk.git("init", "-q");
unk.git("add", "-A");
unk.git("commit", "-q", "-m", "c1");
unk.w("src/tmp.ts", "export const t = 1;\n");
unk.git("add", "-A");
unk.git("commit", "-q", "-m", "c2");
unk.rg("scan", unk.repo, unk.db); // scan holds tmp.ts: delete it from disk after commit 3
unk.git("rm", "-q", "src/tmp.ts");
unk.git("commit", "-q", "-m", "c3");
// DB no longer knows tmp.ts only if never scanned; rescan to drop it
unk.rg("scan", unk.repo, unk.db);
const unkR = JSON.parse(unk.rg("diff", unk.db, "HEAD~1", "--committed", "--json").out);
check("D2 gone-with-no-DB-nodes counts unknown, no entry", unkR.unknown === 1 && !unkR.files.some((f: any) => f.path === "src/tmp.ts"), `unknown ${unkR.unknown} files ${JSON.stringify(unkR.files.map((f: any) => f.path))}`);
const committed = JSON.parse(unk.rg("diff", unk.db, "HEAD~1", "--committed", "--json").out);
check("D1 --committed sets committed true", committed.committed === true, `committed ${committed.committed}`);

const failed = results.filter((r) => !r.ok);
console.log(`\nTOTAL ${results.length} checks, ${failed.length} failed`);
if (failed.length) for (const f of failed) console.log(`FAILED: ${f.id}: ${f.note}`);
process.exit(failed.length ? 1 : 0);
