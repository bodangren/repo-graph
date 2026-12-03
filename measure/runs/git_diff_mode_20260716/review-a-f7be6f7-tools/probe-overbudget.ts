// Review A (f7be6f7): does an over-budget file count as stale (stale line, --strict)?
// 501 stale modified files; the 501st is over budget.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-f7be6f7-tools/probe-overbudget.ts <scratch-dir> <repo-root>
import { spawnSync } from "child_process";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";

const [S, R] = process.argv.slice(2) as [string, string];
const root = join(S, "repo");
const db = join(S, "g.db");
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: root, env, encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); };
const rg = (...a: string[]) => spawnSync("bun", [join(R, "graphing-tools/repo-graph.ts"), ...a], { cwd: S, env, encoding: "utf8", maxBuffer: 1 << 29 });
const fn = (n: string) => `export function ${n}(): number {\n  return 1;\n}\n`;
const pad = (i: number) => String(i).padStart(4, "0");

rmSync(S, { recursive: true, force: true });
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "tsconfig.json"), `{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n`);
for (let i = 0; i <= 500; i++) writeFileSync(join(root, `src/m${pad(i)}.ts`), fn(`m${pad(i)}`));
git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "c1");
console.log(`scan exit ${rg("scan", root, db).status}`);
for (let i = 0; i <= 500; i++) writeFileSync(join(root, `src/m${pad(i)}.ts`), fn(`m${pad(i)}`) + fn(`m${pad(i)}b`));
const r = rg("diff", db, "HEAD", "--json", "--strict");
const j = JSON.parse(r.stdout);
const over = j.files.filter((f: any) => f.deltaReason === "over-budget").map((f: any) => f.path);
const staleLines = j.warnings.filter((w: string) => w.startsWith("Diff stale file"));
console.log(`exit ${r.status}; files ${j.files.length}; over-budget ${over.join(" ")}; stale lines ${staleLines.length}`);
console.log(`over-budget stale line: ${staleLines.find((w: string) => w.startsWith(`Diff stale file ${over[0]};`))?.slice(0, 160)}`);
