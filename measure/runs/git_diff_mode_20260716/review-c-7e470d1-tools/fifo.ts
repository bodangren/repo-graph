import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync, unlinkSync, symlinkSync } from "fs";
import { join } from "path";

// Does the D4 staleness check read through a symlink? Uses a symlink to a FIFO so that a read blocks.
// Writes only under the scratch root. The diff run has a 20 s timeout.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, env, encoding: "utf8" });
const root = `${S}/fifo-repo`;
rmSync(root, { recursive: true, force: true });
mkdirSync(`${root}/src`, { recursive: true });
git(root, "init", "-q");
writeFileSync(`${root}/tsconfig.json`, JSON.stringify({ include: ["src/**/*.ts"] }));
writeFileSync(`${root}/src/p.ts`, `export function p(): number {\n  return 1;\n}\n`);
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "f1");
execFileSync("bun", [REPO_GRAPH, "scan", root, `${S}/fifo.db`], { cwd: `${S}/cwd`, env, stdio: "ignore" });
unlinkSync(join(root, "src/p.ts"));
const fifo = `${S}/fifo-target`;
rmSync(fifo, { force: true });
execFileSync("mkfifo", [fifo]);
symlinkSync(fifo, join(root, "src/p.ts"));
const t0 = performance.now();
const r = Bun.spawnSync(["bun", REPO_GRAPH, "diff", `${S}/fifo.db`, "HEAD"], { cwd: `${S}/cwd`, env, timeout: 20000 });
console.log("fifo symlink diff: exit", r.exitCode, "signal", r.signalCode, "ms", Math.round(performance.now() - t0));
console.log("stdout", JSON.stringify(r.stdout.toString().slice(0, 200)), "stderr", JSON.stringify(r.stderr.toString().slice(0, 300)));
rmSync(fifo, { force: true });
