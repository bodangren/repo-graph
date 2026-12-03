import { spawnSync, execFileSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync, unlinkSync, symlinkSync } from "fs";
import { join, dirname } from "path";

// Live check of the unsafe-path wording (review C, Phase 4, audited head f7be6f7).
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-f7be6f7";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, env, encoding: "utf8" });
const w = (root: string, rel: string, c: string) => {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, c);
};
function run(args: string[]) {
  const r = spawnSync("bun", [REPO_GRAPH, ...args], { cwd: `${S}/cwd`, env, encoding: "utf8", timeout: 120000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

const lnk = `${S}/lnk2`;
rmSync(lnk, { recursive: true, force: true });
mkdirSync(lnk, { recursive: true });
git(lnk, "init", "-q");
w(lnk, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(lnk, "src/swap.ts", `export function swap(): number {\n  return 1;\n}\n`);
w(lnk, "src/real.ts", `export function real(): number {\n  return 2;\n}\n// a longer target so the size differs from swap.ts\n`);
git(lnk, "add", "-A");
git(lnk, "commit", "-q", "-m", "c1");
run(["scan", lnk, `${S}/lnk2.db`]);
unlinkSync(join(lnk, "src/swap.ts"));
symlinkSync("real.ts", join(lnk, "src/swap.ts"));

for (const extra of [[], ["--json"], ["--strict"], ["--strict", "--json"]]) {
  const r = run(["diff", `${S}/lnk2.db`, "HEAD", ...extra]);
  console.log(`lnk2 ${extra.join(" ") || "(human)"}: exit ${r.code}`);
  console.log("  stdout:", r.out.trim().slice(0, 700));
  console.log("  stderr:", r.err.trim().slice(0, 400));
}
