// Live acceptance probe for git_diff_mode Phase 4. Run: bun live.ts <workdir>
// Builds a scratch git repo, scans it, and checks the seven spec acceptance criteria.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

const work = process.argv[2];
if (!work || !work.startsWith("/home/daniebo/.cache/repo-graph-scratch/")) throw new Error("bad workdir");
const CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const repo = join(work, "repo");
const db = join(work, "graph.db");
rmSync(repo, { recursive: true, force: true });
rmSync(db, { force: true });
mkdirSync(join(repo, "src"), { recursive: true });

const env = { ...process.env, TMPDIR: join(work, "tmp"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
mkdirSync(join(work, "tmp"), { recursive: true });

function run(cmd: string, args: string[], cwd: string) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
const git = (...a: string[]) => run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], repo);
const rg = (...a: string[]) => run("bun", [CLI, ...a], repo);
const sha = () => createHash("sha256").update(readFileSync(db)).digest("hex");

const results: Array<{ id: string; ok: boolean; note: string }> = [];
function check(id: string, ok: boolean, note: string) {
  results.push({ id, ok, note });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}: ${note}`);
}

writeFileSync(join(repo, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", strict: true }, include: ["src"] }));
writeFileSync(join(repo, "src/b.ts"), "export function helper(x: number): number {\n  const y = x + 1;\n  return y;\n}\n\nexport function other(): number {\n  return 2;\n}\n");
writeFileSync(join(repo, "src/a.ts"), 'import { helper } from "./b";\nexport function useA(): number {\n  return helper(1);\n}\n');
writeFileSync(join(repo, "src/c.ts"), 'import { useA } from "./a";\nexport function useC(): number {\n  return useA();\n}\n');
writeFileSync(join(repo, "src/x.test.ts"), 'import { helper } from "./b";\nexport function testHelper(): number {\n  return helper(2);\n}\n');
writeFileSync(join(repo, "src/gone.ts"), "export function gone(): number {\n  return 9;\n}\n");
writeFileSync(join(repo, "src/user.ts"), 'import { gone } from "./gone";\nexport function useGone(): number {\n  return gone();\n}\n');
writeFileSync(join(repo, "README.md"), "# scratch\n");
git("init", "-q");
git("add", "-A");
const c1 = git("commit", "-q", "-m", "base");
check("setup-commit", c1.code === 0, `exit ${c1.code}`);
const scan = rg("scan", repo, db);
check("setup-scan", scan.code === 0 && existsSync(db), `exit ${scan.code}`);
const baseHash = sha();

// Working-tree edits: one added line inside one function; deleted file; README edit.
writeFileSync(join(repo, "src/b.ts"), "export function helper(x: number): number {\n  const y = x + 1;\n  const z = y * 2;\n  return z;\n}\n\nexport function other(): number {\n  return 2;\n}\n");
git("rm", "-q", "src/gone.ts");
writeFileSync(join(repo, "README.md"), "# scratch\nchanged\n");

// Criterion 1
const j = rg("diff", db, "HEAD", "--json");
check("exit-json", j.code === 0, `exit ${j.code}`);
const report = JSON.parse(j.out);
const bEntry = report.files.find((f: any) => f.path === "src/b.ts");
console.log("b.ts entry:", JSON.stringify(bEntry));
check("C1 modified", bEntry?.status === "modified", `status ${bEntry?.status}`);
check(
  "C1 node counts",
  bEntry?.nodes?.added === 0 && bEntry?.nodes?.removed === 0 && bEntry?.nodes?.changed === 2 && !("deltaReason" in bEntry),
  `nodes ${JSON.stringify(bEntry?.nodes)} edges ${JSON.stringify(bEntry?.edges)}`,
);
// Independent oracle: node spans of b.ts in the old DB against a fresh scan of the edited tree.
const oracleDb = join(work, "oracle.db");
rmSync(oracleDb, { force: true });
const oscan = rg("scan", repo, oracleDb);
check("C1 oracle scan", oscan.code === 0, `exit ${oscan.code}`);
const q = (d: string) => {
  const r = rg("query", "--json", d, "select id, line_start, line_end from nodes where file_path like '%src/b.ts' order by id");
  return JSON.parse(r.out) as Array<{ id: string; line_start: number; line_end: number }>;
};
const before = q(db);
const after = q(oracleDb);
console.log("old nodes:", JSON.stringify(before.map((n) => [n.id.slice(n.id.indexOf("src/b.ts")), n.line_start, n.line_end])));
console.log("new nodes:", JSON.stringify(after.map((n) => [n.id.slice(n.id.indexOf("src/b.ts")), n.line_start, n.line_end])));
const key = (id: string) => id.slice(id.indexOf("src/b.ts"));
const spanChanged = before.filter((n) => {
  const m = after.find((x) => key(x.id) === key(n.id));
  return m && m.line_end - m.line_start !== n.line_end - n.line_start;
}).length;
check("C1 oracle span-changed count equals reported changed", spanChanged === bEntry?.nodes?.changed, `oracle ${spanChanged} reported ${bEntry?.nodes?.changed}`);

// Criterion 2
const goneEntry = report.files.find((f: any) => f.path === "src/gone.ts");
const goneBlast = report.blastRadius.find((b: any) => b.file === "src/gone.ts");
check("C2 removed", goneEntry?.status === "removed", `status ${goneEntry?.status}`);
check(
  "C2 importer listed",
  !!goneBlast?.dependents?.some((d: any) => d.path === "src/user.ts"),
  `dependents ${JSON.stringify(goneBlast?.dependents)}`,
);

// Criterion 3
const topKeys = Object.keys(report).sort().join(",");
check("C3 top keys", topKeys === "blastRadius,committed,depth,files,ignored,ref,totals,unknown,warnings", topKeys);
check(
  "C3 types",
  report.ref === "HEAD" && report.committed === false && report.depth === 1 && Array.isArray(report.warnings) && report.ignored === 1 && report.unknown === 0,
  `ref ${report.ref} depth ${report.depth} ignored ${report.ignored} unknown ${report.unknown}`,
);
check("C3 file keys", report.files.every((f: any) => ["path", "gitStatus", "status", "nodes", "edges"].every((k) => k in f)), JSON.stringify(report.files.map((f: any) => Object.keys(f).sort().join("|"))));
check("C3 blast keys", report.blastRadius.every((b: any) => Object.keys(b).sort().join(",") === "dependentCount,dependents,file"), "keys ok");

// Criterion 4
const d3 = JSON.parse(rg("diff", db, "HEAD", "--depth", "3", "--json").out);
const bBlast = d3.blastRadius.find((b: any) => b.file === "src/b.ts");
const aff = JSON.parse(rg("affected", db, "src/b.ts", "--depth", "3", "--json").out);
const norm = (p: string) => p.replace(/^\.\//, "");
const affPaths: string[] = (aff.affected as any[]).map((g) => norm(g.path)).filter((p) => p !== "src/b.ts").sort();
const diffPaths: string[] = bBlast.dependents.map((d: any) => norm(d.path)).sort();
console.log("depth3 diff:", JSON.stringify(diffPaths), "affected:", JSON.stringify(affPaths));
check("C4 depth3 equals affected", diffPaths.length > 0 && JSON.stringify(diffPaths) === JSON.stringify([...new Set(affPaths)].sort()), `diff ${diffPaths.length} affected ${affPaths.length}`);

// Criterion 5
const dep1 = report.blastRadius.find((b: any) => b.file === "src/b.ts").dependents;
const testDep = dep1.find((d: any) => d.path === "src/x.test.ts");
const srcDep = dep1.find((d: any) => d.path === "src/a.ts");
check("C5 test dependent grouped apart", testDep?.group === "test" && srcDep?.group === "source", `x.test.ts ${testDep?.group}, a.ts ${srcDep?.group}`);
const human = rg("diff", db, "HEAD");
check("C5 human sections", /source \(1\):/.test(human.out) && /tests \(1\):/.test(human.out), human.out.split("\n").filter((l) => /source \(|tests \(/.test(l)).join(" | "));

// Criterion 6
const bad = rg("diff", db, "no-such-ref-xyz");
check("C6 invalid ref exit 2", bad.code === 2 && bad.out === "" && /does not name a commit/.test(bad.err), `exit ${bad.code} stderr ${JSON.stringify(bad.err.trim())}`);
const badJson = rg("diff", db, "no-such-ref-xyz", "--json");
check("C6 invalid ref --json exit 2", badJson.code === 2 && badJson.out === "", `exit ${badJson.code}`);

// Criterion 7
const stale = rg("diff", db, "HEAD");
const staleLine = stale.err.split("\n").find((l) => l.includes("Diff stale file src/b.ts"));
check("C7 stale warning real counts", !!staleLine && /nodes added 0, removed 0, changed 2/.test(staleLine) && /repo-graph update/.test(staleLine), JSON.stringify(staleLine));
const strict = rg("diff", db, "HEAD", "--strict");
check("C7 --strict exit 1", strict.code === 1, `exit ${strict.code}`);
const nonStrict = rg("diff", db, "HEAD");
check("C7 no --strict exit 0", nonStrict.code === 0, `exit ${nonStrict.code}`);
const afterReads = sha();
check("read-only DB hash unchanged across all diff runs", afterReads === baseHash, `${baseHash.slice(0, 12)} -> ${afterReads.slice(0, 12)}`);
const up = rg("update", db, "src/b.ts");
check("C7 update exit 0", up.code === 0, up.out.trim());
const cur = rg("diff", db, "HEAD", "--json");
const curRep = JSON.parse(cur.out);
const curB = curRep.files.find((f: any) => f.path === "src/b.ts");
check("C7 scan-current null counts", curB?.deltaReason === "scan-current" && curB?.nodes?.added === null && curB?.edges?.added === null, JSON.stringify(curB));
check("C7 scan-current warning", curRep.warnings.some((w: string) => w.includes("scan-current")), JSON.stringify(curRep.warnings));
const curStrict = rg("diff", db, "HEAD", "--strict");
check("C7 scan-current --strict exit 0", curStrict.code === 0, `exit ${curStrict.code}`);
check("C7 blast radius still computed for scan-current", curRep.blastRadius.find((b: any) => b.file === "src/b.ts").dependents.length >= 2, "dependents present");

const failed = results.filter((r) => !r.ok);
console.log(`\nTOTAL ${results.length} checks, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
