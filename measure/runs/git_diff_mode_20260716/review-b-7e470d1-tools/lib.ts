// Probe helpers for the review-b Phase 3 audit (7e470d1). Run with bun. Writes only under the scratch root.
import { execFileSync, spawnSync } from "child_process";
import { mkdirSync, rmSync, writeFileSync, existsSync, statSync, readdirSync, readFileSync, chmodSync, symlinkSync, linkSync, utimesSync } from "fs";
import { join } from "path";
import { createHash } from "crypto";

export const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-b-7e470d1";
export const REPO = "/home/daniebo/Desktop/repo-graph";
export const CLI = join(REPO, "graphing-tools/repo-graph.ts");

export const cleanEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  ...extra,
});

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

export interface Proj { root: string; db: string; tmp: string; base: string }

/** Make a fresh project with src/a.ts and src/b.ts (b imports a), scan it, commit and tag it as base. */
export function makeProject(name: string, files: Record<string, string> = {}, tsconfig?: string): Proj {
  const base = join(SCRATCH, "work", name);
  rmSync(base, { recursive: true, force: true });
  const root = join(base, "proj");
  const tmp = join(base, "tmp");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(root, "tsconfig.json"), tsconfig ?? '{"compilerOptions":{"strict":true,"target":"es2020","module":"commonjs"},"include":["src/**/*.ts"]}\n');
  writeFileSync(join(root, "src/a.ts"), "export function a(): number { return 1; }\n");
  writeFileSync(join(root, "src/b.ts"), 'import { a } from "./a";\nexport function b(): number { return a() + 2; }\n');
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  git(root, "init", "-q", ".");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "tag", "base");
  const db = join(base, "proj.db");
  const r = spawnSync("bun", [CLI, "scan", root, db], { env: cleanEnv({ TMPDIR: tmp }), encoding: "utf8" });
  if (r.status !== 0) throw new Error("scan failed: " + r.stderr + r.stdout);
  return { root, db, tmp, base };
}

export function commitAll(root: string, msg: string): void {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", msg);
}

export interface RunResult { code: number | null; out: string; err: string; ms: number; signal: string | null }

export function runDiff(db: string, args: string[], tmp: string, opts: { env?: Record<string, string>; cwd?: string; timeout?: number } = {}): RunResult {
  const t0 = Date.now();
  const r = spawnSync("bun", [CLI, "diff", db, ...args], {
    env: cleanEnv({ TMPDIR: tmp, ...(opts.env ?? {}) }),
    encoding: "utf8",
    cwd: opts.cwd,
    timeout: opts.timeout ?? 20000,
    killSignal: "SIGKILL",
    maxBuffer: 512 * 1024 * 1024,
  });
  return { code: r.status, out: r.stdout, err: r.stderr, ms: Date.now() - t0, signal: r.signal };
}

/** Run the diff verb under strace (read/open family) and return the trace text. */
export function runDiffTraced(db: string, args: string[], tmp: string, traceFile: string, cwd?: string, timeout = 20000): RunResult & { trace: string } {
  rmSync(traceFile, { force: true });
  const t0 = Date.now();
  const r = spawnSync("strace", ["-f", "-qq", "--kill-on-exit", "-e", "trace=openat,open,stat,lstat,newfstatat,statx,readlink,readlinkat,access,faccessat,faccessat2,getdents64,mkdir,unlink,rename", "-s", "0", "-o", traceFile, "bun", CLI, "diff", db, ...args], {
    env: cleanEnv({ TMPDIR: tmp }),
    encoding: "utf8",
    cwd,
    timeout,
    killSignal: "SIGKILL",
    maxBuffer: 512 * 1024 * 1024,
  });
  const trace = existsSync(traceFile) ? readFileSync(traceFile, "utf8") : "";
  return { code: r.status, out: r.stdout, err: r.stderr, ms: Date.now() - t0, signal: r.signal, trace };
}

/** Run under /usr/bin/time -v to capture peak RSS. */
export function runDiffRss(db: string, args: string[], tmp: string, cwd?: string, timeout = 20000): RunResult & { rssKb: number | null } {
  const t0 = Date.now();
  const r = spawnSync("/usr/bin/time", ["-v", "bun", CLI, "diff", db, ...args], {
    env: cleanEnv({ TMPDIR: tmp }),
    encoding: "utf8",
    cwd,
    timeout,
    killSignal: "SIGKILL",
    maxBuffer: 512 * 1024 * 1024,
  });
  const m = r.stderr.match(/Maximum resident set size \(kbytes\): (\d+)/);
  return { code: r.status, out: r.stdout, err: r.stderr, ms: Date.now() - t0, signal: r.signal, rssKb: m ? Number(m[1]) : null };
}

export function anyTouch(trace: string, needle: string): string[] {
  return trace.split("\n").filter((l) => l.includes(needle));
}

export { mkdirSync, rmSync, writeFileSync, existsSync, statSync, readdirSync, readFileSync, chmodSync, symlinkSync, linkSync, utimesSync, join, spawnSync, execFileSync };
