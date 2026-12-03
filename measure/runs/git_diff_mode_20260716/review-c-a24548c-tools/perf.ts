import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";

// Timing probe for many added files. Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-a24548c";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, env, encoding: "utf8" });

const count = Number(process.argv[2] ?? "1900");
const root = `${S}/perf${count}`;
rmSync(root, { recursive: true, force: true });
mkdirSync(join(root, "src"), { recursive: true });
git(root, "init", "-q");
writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ include: ["src/**/*.ts"] }));
writeFileSync(join(root, "src/base.ts"), "export function base(): number {\n  return 0;\n}\n");
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "p1");
execFileSync("bun", [REPO_GRAPH, "scan", root, `${S}/perf${count}.db`], { cwd: `${S}/cwd`, env, encoding: "utf8" });
for (let i = 0; i < count; i++) {
  writeFileSync(join(root, `src/n${String(i).padStart(5, "0")}.ts`), `export function n${i}(): number {\n  return ${i};\n}\n`);
}
git(root, "add", "-A");
const t0 = performance.now();
const r = Bun.spawnSync(["bun", REPO_GRAPH, "diff", `${S}/perf${count}.db`, "HEAD", "--json"], { cwd: `${S}/cwd`, env });
console.log(`added=${count} exit=${r.exitCode} ms=${Math.round(performance.now() - t0)} stdout_bytes=${r.stdout.length} stderr=${JSON.stringify(r.stderr.toString().trim().slice(0, 200))}`);
