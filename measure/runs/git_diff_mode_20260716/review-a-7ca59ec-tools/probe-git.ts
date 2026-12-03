// Review A probe: git rename and copy output under user config, and the diff verb on edge cases.
// It writes only under the scratch directory.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-7ca59ec-tools/probe-git.ts
import { execFileSync } from "child_process";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { main } from "../../../../graphing-tools/repo-graph";

const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-a-7ca59ec/probe";
rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(SCRATCH, { recursive: true });
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
const show = (s: string): string => s.split("\0").join(" | ");

// 1. Rename and copy output with config variants.
const r = join(SCRATCH, "r");
mkdirSync(r);
git(r, "init", "-q");
const body = "export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n";
writeFileSync(join(r, "x.ts"), body);
writeFileSync(join(r, "old.ts"), body.replace("a = 1", "q = 9"));
git(r, "add", "-A");
git(r, "commit", "-qm", "base");
writeFileSync(join(r, "y.ts"), body);
writeFileSync(join(r, "x.ts"), body + "// m\n");
git(r, "mv", "old.ts", "renamed.ts");
git(r, "add", "-A");
for (const cfg of [[], ["-c", "diff.renames=copies"], ["-c", "diff.renames=false"]]) {
  const withM = git(r, ...cfg, "diff", "-z", "--name-status", "-M", "--relative", "HEAD", "--");
  const noM = git(r, ...cfg, "diff", "-z", "--name-status", "--relative", "HEAD", "--");
  console.log(`cfg=${cfg.join(" ") || "(none)"}\n  with -M: ${show(withM)}\n  no -M:   ${show(noM)}`);
}

// 2. The diff verb when the user config sets diff.renames=copies (copy source still exists).
const db = join(SCRATCH, "r.db");
git(r, "stash", "-q");
await main(["bun", "repo-graph", "scan", r, db]);
git(r, "stash", "pop", "-q");
const prev = process.env.GIT_CONFIG_PARAMETERS;
process.env.GIT_CONFIG_PARAMETERS = "'diff.renames=copies'";
try {
  console.log("diff verb with diff.renames=copies:");
  await main(["bun", "repo-graph", "diff", db, "HEAD", "--json"]);
} finally {
  if (prev === undefined) delete process.env.GIT_CONFIG_PARAMETERS;
  else process.env.GIT_CONFIG_PARAMETERS = prev;
}
console.log("diff verb with default config:");
await main(["bun", "repo-graph", "diff", db, "HEAD", "--json"]);

// 3. Sort with a far rename: a.ts renamed to z.ts, m.ts modified.
const s = join(SCRATCH, "s");
mkdirSync(s);
git(s, "init", "-q");
writeFileSync(join(s, "a.ts"), body);
writeFileSync(join(s, "m.ts"), "export const m = 1;\n");
git(s, "add", "-A");
git(s, "commit", "-qm", "base");
const sdb = join(SCRATCH, "s.db");
await main(["bun", "repo-graph", "scan", s, sdb]);
git(s, "mv", "a.ts", "z.ts");
writeFileSync(join(s, "m.ts"), "export const m = 2;\n");
console.log("raw git:", show(git(s, "diff", "-z", "--name-status", "-M", "--relative", "HEAD", "--")));
console.log("diff verb far rename:");
await main(["bun", "repo-graph", "diff", sdb, "HEAD", "--json"]);

// 4. Missing project root directory, and an unmerged path.
rmSync(join(SCRATCH, "gone-root"), { recursive: true, force: true });
const u = join(SCRATCH, "u");
mkdirSync(u);
git(u, "init", "-q", "-b", "main");
writeFileSync(join(u, "c.ts"), "export const c = 1;\n");
git(u, "add", "-A");
git(u, "commit", "-qm", "base");
const udb = join(SCRATCH, "u.db");
await main(["bun", "repo-graph", "scan", u, udb]);
git(u, "checkout", "-qb", "other");
writeFileSync(join(u, "c.ts"), "export const c = 2;\n");
git(u, "commit", "-qam", "other");
git(u, "checkout", "-q", "main");
writeFileSync(join(u, "c.ts"), "export const c = 3;\n");
git(u, "commit", "-qam", "main");
try {
  git(u, "merge", "-q", "other");
} catch {
  // conflict expected
}
console.log("raw git unmerged:", show(git(u, "diff", "-z", "--name-status", "-M", "--relative", "HEAD~1", "--")));
console.log("diff verb unmerged:");
const code = await main(["bun", "repo-graph", "diff", udb, "HEAD~1", "--json"]);
console.log("exit", code);
