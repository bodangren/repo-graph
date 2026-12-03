// Extra spec-rule probes on scratch repos. Run: bun probe-extra.ts <workdir>
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const work = process.argv[2];
if (!work || !work.startsWith("/home/daniebo/.cache/repo-graph-scratch/final-67630c8/")) throw new Error("bad workdir");
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, "tmp"), { recursive: true });
const env = { ...process.env, TMPDIR: join(work, "tmp"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
const CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const repo = join(work, "repo");
const db = join(work, "graph.db");
mkdirSync(join(repo, "src"), { recursive: true });
mkdirSync(join(repo, "src2"), { recursive: true });
const run = (cmd: string, args: string[], cwd = repo) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const git = (...a: string[]) => run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a]);
const rg = (...a: string[]) => run("bun", [CLI, ...a]);
const results: Array<{ id: string; ok: boolean; note: string }> = [];
function check(id: string, ok: boolean, note: string) {
  results.push({ id, ok, note });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}: ${note}`);
}

writeFileSync(join(repo, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", strict: true }, include: ["src", "src2"] }));
writeFileSync(join(repo, "src/m.ts"), "export function m(): number {\n  return 1;\n}\n");
writeFileSync(join(repo, "src/p.ts"), "export function p(): number {\n  return 2;\n}\n");
writeFileSync(join(repo, "src/use.ts"), 'import { m } from "./m";\nexport const u = m();\n');
writeFileSync(join(repo, "src2/use2.ts"), 'import { m } from "../src/m";\nexport const u2 = m();\n');
git("init", "-q");
git("add", "-A");
git("commit", "-q", "-m", "c1");
writeFileSync(join(repo, "src/m.ts"), "export function m(): number {\n  const v = 1;\n  return v;\n}\n");
git("add", "-A");
git("commit", "-q", "-m", "c2");
check("scan", rg("scan", repo, db).code === 0, "ok");

// D1 --committed vs working tree: a working-tree-only edit is listed without --committed and not with it.
writeFileSync(join(repo, "src/p.ts"), "export function p(): number {\n  const w = 2;\n  return w;\n}\n");
const wt = JSON.parse(rg("diff", db, "HEAD~1", "--json").out);
const cm = JSON.parse(rg("diff", db, "HEAD~1", "--committed", "--json").out);
check("D1 working-tree mode lists committed and uncommitted edits", wt.files.map((f: any) => f.path).sort().join() === "src/m.ts,src/p.ts", JSON.stringify(wt.files.map((f: any) => f.path)));
check("D1 --committed lists only the ref..HEAD change", cm.files.map((f: any) => f.path).join() === "src/m.ts" && cm.committed === true, JSON.stringify(cm.files.map((f: any) => f.path)));

// D3 scope literal prefix: 'src' also matches 'src2/'
const sc = JSON.parse(rg("diff", db, "HEAD~1", "--scope", "src", "--json").out);
const mB = sc.blastRadius.find((b: any) => b.file === "src/m.ts");
check("D3 --scope src matches src2/ (literal prefix)", mB.dependents.some((d: any) => d.path === "src2/use2.ts") && mB.dependents.some((d: any) => d.path === "src/use.ts"), JSON.stringify(mB.dependents.map((d: any) => d.path)));
const sc2 = JSON.parse(rg("diff", db, "HEAD~1", "--scope", "src/", "--json").out);
const mB2 = sc2.blastRadius.find((b: any) => b.file === "src/m.ts");
check("D3 --scope src/ excludes src2/", !mB2.dependents.some((d: any) => d.path === "src2/use2.ts") && mB2.dependents.some((d: any) => d.path === "src/use.ts"), JSON.stringify(mB2.dependents.map((d: any) => d.path)));

// D4: modified file with DB nodes but no files row counts as stale (warn + --strict exit 1)
const dbNoRow = join(work, "norow.db");
copyFileSync(db, dbNoRow);
{
  const d = new Database(dbNoRow);
  const before = (d.query("select count(*) c from files").get() as any).c;
  d.run("delete from files where path like '%src/p.ts'");
  const after = (d.query("select count(*) c from files").get() as any).c;
  d.close();
  check("setup: files row removed from the copy", after === before - 1, `${before} -> ${after}`);
}
const nr = rg("diff", dbNoRow, "HEAD~1", "--strict");
check("D4 modified file with nodes but no files row: warns stale and --strict exit 1", nr.code === 1 && /Diff stale file src\/p\.ts/.test(nr.err), `exit ${nr.code} ${JSON.stringify(nr.err.split("\n").find((l) => l.includes("src/p.ts")) ?? "").slice(0, 160)}`);

// NFR read-only: a 0444 DB still works (no write attempt), exit 0
const roDb = join(work, "ro.db");
copyFileSync(db, roDb);
chmodSync(roDb, 0o444);
const ro = rg("diff", roDb, "HEAD~1", "--json");
check("NFR diff works on a read-only (0444) DB file", ro.code === 0 && JSON.parse(ro.out).files.length === 2, `exit ${ro.code}`);

// exit 4: corrupt DB (a text file) is an uncaught runtime failure
const bad = join(work, "notadb.db");
writeFileSync(bad, "this is not a sqlite database\n".repeat(50));
const c4 = rg("diff", bad, "HEAD~1");
check("exit 4 for a corrupt DB file", c4.code === 4, `exit ${c4.code} ${JSON.stringify(c4.err.trim().slice(0, 100))}`);
check("missing DB leaves no file behind", rg("diff", join(work, "absent.db"), "HEAD~1").code === 2 && !existsSync(join(work, "absent.db")), "exit 2, no file");

const failed = results.filter((r) => !r.ok);
console.log(`\nTOTAL ${results.length} checks, ${failed.length} failed`);
for (const f of failed) console.log(`FAILED: ${f.id}: ${f.note}`);
process.exit(failed.length ? 1 : 0);
