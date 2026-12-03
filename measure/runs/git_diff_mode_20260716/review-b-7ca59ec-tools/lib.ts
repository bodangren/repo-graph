// Probe helpers for the review-b audit. Run with bun. Writes only under the scratch root.
import { execFileSync, spawnSync } from "child_process";
import { mkdirSync, rmSync, writeFileSync, existsSync, statSync, readdirSync, readFileSync, chmodSync, symlinkSync } from "fs";
import { join } from "path";
import { createHash } from "crypto";

export const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-b-7ca59ec";
export const REPO = "/home/daniebo/Desktop/repo-graph";
export const CLI = join(REPO, "graphing-tools/repo-graph.ts");

export const cleanEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...extra };
  return env;
};

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e.com", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env: cleanEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Make a fresh project, scan it, commit a change. Returns paths. */
export function makeProject(name: string): { root: string; db: string; tmp: string } {
  const base = join(SCRATCH, "work", name);
  rmSync(base, { recursive: true, force: true });
  const root = join(base, "proj");
  const tmp = join(base, "tmp");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true,"target":"es2020","module":"commonjs"},"include":["src/**/*.ts"]}\n');
  writeFileSync(join(root, "src/a.ts"), "export function a(): number { return 1; }\n");
  writeFileSync(join(root, "src/b.ts"), "export function b(): number { return 2; }\n");
  writeFileSync(join(root, "readme.txt"), "one\n");
  git(root, "init", "-q", ".");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "tag", "base");
  const db = join(base, "proj.db");
  const r = spawnSync("bun", [CLI, "scan", root, db], { env: cleanEnv({ TMPDIR: tmp }), encoding: "utf8" });
  if (r.status !== 0) throw new Error("scan failed: " + r.stderr);
  return { root, db, tmp };
}

export function changeProject(root: string): void {
  writeFileSync(join(root, "src/a.ts"), "export function a(): number { return 11; }\nexport function c(): number { return 3; }\n");
  git(root, "mv", "src/b.ts", "src/bb.ts");
  writeFileSync(join(root, "readme.txt"), "two\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "change");
}

export function runDiff(db: string, args: string[], tmp: string, env: Record<string, string> = {}): { code: number | null; out: string; err: string } {
  const r = spawnSync("bun", [CLI, "diff", db, ...args], { env: cleanEnv({ TMPDIR: tmp, ...env }), encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

export { mkdirSync, rmSync, writeFileSync, existsSync, statSync, readdirSync, readFileSync, chmodSync, symlinkSync, join, spawnSync, execFileSync };
