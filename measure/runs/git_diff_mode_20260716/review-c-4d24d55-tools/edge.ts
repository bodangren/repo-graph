import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync, appendFileSync } from "fs";
import { join, dirname } from "path";

// Edge scenarios for review C. Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-4d24d55";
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

// Scenario E: file outside tsconfig include, `git rm --cached`, and --committed with a working-tree-only edit.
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
// E2 commit: edit b.ts (committed), edit tool.ts (committed, outside include)
w(root, "src/b.ts", `export function b(): number {\n  return 22;\n}\n`);
w(root, "scripts/tool.ts", `export function tool(): number {\n  return 44;\n}\n// more\n`);
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "e2");
// working-tree-only edit on b.ts (adds a function)
appendFileSync(join(root, "src/b.ts"), `export function extraWt(): number {\n  return 7;\n}\n`);
// c.ts: removed from index only (file stays on disk)
git(root, "rm", "-q", "--cached", "src/c.ts");

show("git name-status HEAD~1 (working tree)", { code: 0, out: git(root, "diff", "--name-status", "-M", "HEAD~1"), err: "" });
show("outside-include file + git rm --cached, HEAD~1 working tree", diff(`${S}/edge.db`, "HEAD~1"));
show("same, JSON", diff(`${S}/edge.db`, "HEAD~1", "--json"));
show("--committed HEAD~1 (b.ts has a working-tree-only extra function)", diff(`${S}/edge.db`, "HEAD~1", "--committed"));
show("--committed HEAD~1 JSON", diff(`${S}/edge.db`, "HEAD~1", "--committed", "--json"));

// Phase-3 flags: still no effect?
const base = diff(`${S}/db1.db`, "HEAD~2", "--json");
const flagged = diff(`${S}/db1.db`, "HEAD~2", "--json", "--depth", "3", "--scope", "src/", "--strict");
console.log("## later-phase flags identical to plain run:", base.out === flagged.out && base.err === flagged.err, "exit", flagged.code);
const baseH = diff(`${S}/db1.db`, "HEAD~2");
const flaggedH = diff(`${S}/db1.db`, "HEAD~2", "--strict", "--depth", "11", "--scope", "nomatch/");
console.log("## human identical with later-phase flags:", baseH.out === flaggedH.out, "exit", flaggedH.code, "stale files and --strict exit", flaggedH.code);

// Determinism, main scenario, four modes, three runs each.
for (const mode of [[], ["--json"], ["--committed"], ["--committed", "--json"]]) {
  const runs = [0, 1, 2].map(() => diff(`${S}/db1.db`, "HEAD~2", ...mode));
  console.log(`## determinism ${mode.join(" ") || "(human)"}:`, runs.every((r) => r.out === runs[0]!.out && r.err === runs[0]!.err && r.code === runs[0]!.code));
}
