// Phase acceptance probe: how does the diff verb treat a conflicted file in an unfinished merge?
// It builds a scratch repository, runs the product through main(), and prints the result.
// Run: bun measure/runs/git_diff_mode_20260716/phase-acceptance-7ca59ec-tools/probe-unmerged.ts
import { execFileSync } from "child_process";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { main } from "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph";

const root = "/home/daniebo/.cache/repo-graph-scratch/acceptance-7ca59ec/probe-u";
rmSync(root, { recursive: true, force: true });
mkdirSync(join(root, "src"), { recursive: true });
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (...args: string[]): string => {
  try {
    return execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    return `ERR ${(e as { stdout?: string }).stdout ?? ""}`;
  }
};
writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ include: ["src/**/*.ts"] }));
writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
writeFileSync(join(root, "src/b.ts"), "export const b = 1;\n");
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-q", "-m", "c1");
git("checkout", "-q", "-b", "side");
writeFileSync(join(root, "src/a.ts"), "export const a = 2;\n");
git("commit", "-qam", "side");
git("checkout", "-q", "main");
writeFileSync(join(root, "src/a.ts"), "export const a = 3;\n");
git("commit", "-qam", "main");
git("merge", "side");
console.log("git status:", git("status", "--short").trim());
console.log("raw name-status vs HEAD~1:", JSON.stringify(git("diff", "-z", "--name-status", "-M", "--relative", "HEAD~1", "--")));
const db = join("/home/daniebo/.cache/repo-graph-scratch/acceptance-7ca59ec", "probe-u.db");
rmSync(db, { force: true });
const origLog = console.log;
const captured: string[] = [];
console.log = (...a: unknown[]) => void captured.push(a.join(" "));
await main(["bun", "repo-graph", "scan", root, db]);
captured.length = 0;
const code = await main(["bun", "repo-graph", "diff", db, "HEAD~1", "--json"]);
console.log = origLog;
console.log("diff exit:", code, "stdout:", captured.join("\n"));
