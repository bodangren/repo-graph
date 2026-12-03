import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync, appendFileSync } from "fs";
import { join, dirname } from "path";

// Edge scenarios for review C r2. Same cases as r1. Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-a24548c";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, env, encoding: "utf8" });
const w = (root: string, rel: string, c: string) => {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, c);
};
const diff = (...a: string[]) => {
  const r = Bun.spawnSync(["bun", REPO_GRAPH, "diff", ...a], { cwd: `${S}/cwd`, env });
  return { code: r.exitCode, out: r.stdout.toString().trimEnd(), err: r.stderr.toString().trimEnd() };
};
const show = (title: string, r: { code: number; out: string; err: string }) =>
  console.log(`## ${title}\nexit=${r.code}\n--- stdout\n${r.out}\n--- stderr\n${r.err}\n`);

const root = `${S}/edge`;
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
git(root, "init", "-q");
w(root, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(root, "src/a.ts", `export function a(): number {\n  return 1;\n}\n`);
w(root, "src/b.ts", `export function b(): number {\n  return 2;\n}\n`);
w(root, "src/c.ts", `export function c(): number {\n  return 3;\n}\n`);
w(root, "scripts/tool.ts", `export function tool(): number {\n  return 4;\n}\n`);
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "e1");
const rg = Bun.spawnSync(["bun", REPO_GRAPH, "scan", root, `${S}/edge.db`], { cwd: `${S}/cwd`, env });
console.log("scan exit", rg.exitCode);
w(root, "src/b.ts", `export function b(): number {\n  return 22;\n}\n`);
w(root, "scripts/tool.ts", `export function tool(): number {\n  return 44;\n}\n// more\n`);
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "e2");
appendFileSync(join(root, "src/b.ts"), `export function extraWt(): number {\n  return 7;\n}\n`);
git(root, "rm", "-q", "--cached", "src/c.ts");

show("outside-include file + git rm --cached, HEAD~1 working tree", diff(`${S}/edge.db`, "HEAD~1"));
show("same, JSON", diff(`${S}/edge.db`, "HEAD~1", "--json"));
show("--committed HEAD~1", diff(`${S}/edge.db`, "HEAD~1", "--committed"));
show("db1 HEAD~1 --committed (unknown: ghost.ts)", diff(`${S}/db1.db`, "HEAD~1", "--committed"));
show("db1 HEAD~1 --committed --json", diff(`${S}/db1.db`, "HEAD~1", "--committed", "--json"));

const base = diff(`${S}/db1.db`, "HEAD~2", "--json");
const flagged = diff(`${S}/db1.db`, "HEAD~2", "--json", "--depth", "3", "--scope", "src/", "--strict");
console.log("## later-phase flags identical to plain run (json):", base.out === flagged.out && base.err === flagged.err, "exit", flagged.code);
const baseH = diff(`${S}/db1.db`, "HEAD~2");
const flaggedH = diff(`${S}/db1.db`, "HEAD~2", "--strict", "--depth", "11", "--scope", "nomatch/");
console.log("## human identical with later-phase flags:", baseH.out === flaggedH.out && baseH.err === flaggedH.err, "exit", flaggedH.code);
