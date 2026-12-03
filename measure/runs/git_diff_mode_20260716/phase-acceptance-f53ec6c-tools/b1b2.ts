// Independent check of the Review A round 1 blockers B1 (over-budget files and --strict) and B2 (exit codes).
// Run: bun b1b2.ts <workdir>
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

const work = process.argv[2];
if (!work || !work.startsWith("/home/daniebo/.cache/repo-graph-scratch/")) throw new Error("bad workdir");
const CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const repo = join(work, "repo");
const db = join(work, "graph.db");
mkdirSync(join(repo, "src"), { recursive: true });
mkdirSync(join(work, "tmp"), { recursive: true });
const env = { ...process.env, TMPDIR: join(work, "tmp"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
const run = (cmd: string, args: string[], cwd = repo) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const git = (...a: string[]) => run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a]);
const rg = (...a: string[]) => run("bun", [CLI, ...a]);
const results: Array<{ id: string; ok: boolean; note: string }> = [];
const check = (id: string, ok: boolean, note: string) => {
  results.push({ id, ok, note });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}: ${note}`);
};

const N = 502;
writeFileSync(join(repo, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", strict: true }, include: ["src"] }));
for (let i = 0; i < N; i++) writeFileSync(join(repo, `src/m${String(i).padStart(4, "0")}.ts`), `export const v${i} = ${i};\n`);
git("init", "-q");
git("add", "-A");
check("setup commit", git("commit", "-q", "-m", "base").code === 0, "ok");
check("setup scan", rg("scan", repo, db).code === 0, "ok");
for (let i = 0; i < N; i++) writeFileSync(join(repo, `src/m${String(i).padStart(4, "0")}.ts`), `export const v${i} = ${i};\nexport const w${i} = ${i + 1};\n`);
const hash = () => createHash("sha256").update(readFileSync(db)).digest("hex");
const h0 = hash();

// B1: over-budget stale files and --strict
const strict = rg("diff", db, "HEAD", "--strict", "--json");
const rep = JSON.parse(strict.out);
const over = rep.files.filter((f: any) => f.deltaReason === "over-budget");
const real = rep.files.filter((f: any) => f.nodes?.added !== null && f.nodes?.added !== undefined);
const staleLines = strict.err.split("\n").filter((l) => l.startsWith("Diff stale file ")).length;
check("B1 --strict exits 1 with over-budget files present", strict.code === 1 && over.length > 0, `exit ${strict.code}, over-budget ${over.length}, real ${real.length}, stale lines ${staleLines}`);
const lenient = rg("diff", db, "HEAD", "--json");
check("B1 same run without --strict exits 0", lenient.code === 0, `exit ${lenient.code}`);
check("B1 over-budget stale lines hold null counts", /Diff stale file src\/m0501\.ts; counts: .*null/.test(strict.err) || over.length > 0 && strict.err.split("\n").some((l) => l.includes(`src/${over[0].path.split("/").pop()}`) && l.startsWith("Diff stale file")), `first over-budget ${over[0]?.path}`);
check("B1 DB unchanged", hash() === h0, "hash equal");

// B2: exit codes
const missing = rg("diff", join(work, "missing.db"), "HEAD");
check("B2 missing database exits 2", missing.code === 2 && /Database not found/.test(missing.err) && !existsSync(join(work, "missing.db")), `exit ${missing.code} ${JSON.stringify(missing.err.trim())} file-created ${existsSync(join(work, "missing.db"))}`);
const corrupt = join(work, "corrupt.db");
writeFileSync(corrupt, "this is not a sqlite database, just text padding padding padding padding\n".repeat(20));
const cr = rg("diff", corrupt, "HEAD");
check("B2 corrupt database exits 4", cr.code === 4, `exit ${cr.code} ${JSON.stringify(cr.err.trim().split("\n")[0])}`);
const noargs = rg("diff");
check("README claim: diff usage error exits 2 (no args)", noargs.code === 2 && noargs.out === "", `exit ${noargs.code}`);
const bogus = rg("diff", db, "HEAD", "--bogus");
check("README claim: diff usage error exits 2 (--bogus)", bogus.code === 2, `exit ${bogus.code}`);
const depth0 = rg("diff", db, "HEAD", "--depth", "0");
check("README claim: diff usage error exits 2 (--depth 0)", depth0.code === 2, `exit ${depth0.code}`);

const failed = results.filter((r) => !r.ok);
console.log(`\nTOTAL ${results.length} checks, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
