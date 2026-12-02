import { execFileSync } from "child_process";
import { createHash } from "crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { Database } from "bun:sqlite";
import { createSchema } from "./schema";
import { setMeta } from "./meta";
import { main } from "./repo-graph";

/**
 * Shared fixtures for the `repo-graph diff` Phase 1 Red tests.
 *
 * Track: git_diff_mode_20260716. Strategy: test-strategy.md section 7.
 * Every fixture builds its temp git repositories under `tmpdir()` (never
 * `/tmp`), runs real git, real SQLite, and real ts-morph scans. No stub and
 * no mock. The caller removes each fixture in `afterAll`.
 *
 * Fixture git calls run with `GIT_CONFIG_GLOBAL=/dev/null` and
 * `GIT_CONFIG_NOSYSTEM=1`, plus `-c user.name=T -c user.email=t@example.com
 * -c commit.gpgsign=false`.
 *
 * Contract names Green must follow (strategy section 6):
 *   `graphing-tools/git.ts` exports `runGit` and `resolveGitRef` (moved
 *   verbatim from `verify.ts`); `graphing-tools/diff.ts` holds the verb core
 *   and imports `./git`; `repo-graph.ts` gains `handleDiff` (which opens the
 *   DB with `{ readonly: true }`), the `diff` case, the strict parser behind
 *   `DIFF_USAGE`, and the usage-error catch for `argv[2] === "diff"`.
 *   `DIFF_USAGE` is
 *   `Usage: repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]`.
 *   `parseArgs(["bun","repo-graph","diff",...])` returns
 *   `{ subcommand: "diff", args: { dbPath, ref, committed, json, depth, scope, strict } }`
 *   with `committed`, `json`, `strict` defaulting to `false` and `depth`,
 *   `scope` defaulting to `undefined`.
 */

/** Extra git history tags pinned at the base commit. */
export const SHELL_TAG = "rg;touch${IFS}pwned";
export const BASE_TAG = "v-base";

/** One committed git repository plus its scan database (which lives outside the repo). */
export interface DiffFixture {
  /** Scratch directory that holds the repo and the database. Removed by `cleanup`. */
  base: string;
  /** Working tree of the temp git repository. */
  root: string;
  /** Scan of the C1 tree. The tests never write to it. */
  dbPath: string;
  /** Full sha of the C1 commit (`HEAD~2` once C3 lands). */
  baseSha: string;
}

/** Environment for every fixture git call. */
function fixtureEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
}

/** Run one git command in `cwd` with the fixture identity. Returns stdout. */
export function runFixtureGit(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, env: fixtureEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

/** Write `rel` under `root`, creating parent directories. */
export function writeRepoFile(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

/** C1 contents of `src/a.ts`: `alpha` has JSDoc and calls `beta` and `helper`. */
const A_TS_C1 = `import { beta } from "./b";

/** Doubles with beta, then finishes with helper. */
export function alpha(n: number): number {
  return helper(beta(n));
}

/** Adds one. */
export function beta(n: number): number {
  return n + 1;
}

export function helper(n: number): number {
  return n * 2;
}
`;

/** C2 contents of `src/a.ts`: `alpha` gains exactly one line. */
const A_TS_C2 = `import { beta } from "./b";

/** Doubles with beta, then finishes with helper. */
export function alpha(n: number): number {
  const doubled = beta(n);
  return helper(doubled);
}

/** Adds one. */
export function beta(n: number): number {
  return n + 1;
}

export function helper(n: number): number {
  return n * 2;
}
`;

const B_TS_C1 = `import { alpha } from "./a";

/** Uses alpha. */
export function useAlpha(): number {
  return alpha(1);
}
`;

/** Working-tree contents of `src/b.ts`: same line count as C1. */
const B_TS_WORKTREE = `import { alpha } from "./a";

/** Uses alpha. */
export function useAlpha(): number {
  return alpha(1) + 1;
}
`;

/** Write the C1 tree into `root`. */
function writeBaseTree(root: string): void {
  writeRepoFile(root, "tsconfig.json", `{
  "compilerOptions": { "strict": true, "target": "es2020", "module": "commonjs", "jsx": "react" },
  "include": ["src/**/*.ts", "src/**/*.tsx"]
}
`);
  writeRepoFile(root, "src/a.ts", A_TS_C1);
  writeRepoFile(
    root,
    "src/a.test.ts",
    `import { alpha } from "./a";

/** Exercises alpha. */
export function alphaCase(): number {
  return alpha(2);
}
`,
  );
  writeRepoFile(
    root,
    "src/latest.ts",
    `import { alpha } from "./a";

/** Latest caller of alpha. */
export function latest(): number {
  return alpha(3);
}
`,
  );
  writeRepoFile(root, "src/b.ts", B_TS_C1);
  writeRepoFile(
    root,
    "src/app/top.ts",
    `import { useAlpha } from "../b";

/** Top entry. */
export function top(): number {
  return useAlpha();
}
`,
  );
  writeRepoFile(
    root,
    "src/c.tsx",
    `/** Renders c. */
export function C(): string {
  return "c";
}
`,
  );
  writeRepoFile(
    root,
    "src/doc.ts",
    `/** Original text. */
export function documented(): number {
  return 1;
}
`,
  );
  writeRepoFile(
    root,
    "src/tagged.ts",
    `function tagged(): number {
  return 1;
}
`,
  );
  writeRepoFile(
    root,
    "src/gone.ts",
    `/** Gone soon. */
export function gone(): number {
  return 1;
}
`,
  );
  writeRepoFile(
    root,
    "src/user.ts",
    `import { gone } from "./gone";

/** Uses gone. */
export function user(): number {
  return gone();
}
`,
  );
  writeRepoFile(
    root,
    "src/old.ts",
    `/** Legacy entry. */
export function legacy(): number {
  return 1;
}

/** Second legacy entry. */
export function legacyTwo(): number {
  return 2;
}
`,
  );
  writeRepoFile(
    root,
    "src/user2.ts",
    `import { legacy } from "./old";

/** Uses legacy. */
export function userTwo(): number {
  return legacy();
}
`,
  );
  writeRepoFile(
    root,
    "src/sp ace é.ts",
    `/** Spaced name. */
export function spaced(): number {
  return 1;
}
`,
  );
  writeRepoFile(
    root,
    "src/stable.ts",
    `/** Stable entry. */
export function stable(): number {
  return 1;
}
`,
  );
  writeRepoFile(root, "README.md", "# Fixture\n");
  writeRepoFile(root, "data.json", '{"v":1}\n');
  writeRepoFile(root, "src/script.js", "module.exports = 1;\n");
}

/** Apply the C2 (`change`) commit contents to the working tree. */
function writeChangeTree(root: string): void {
  writeRepoFile(root, "src/a.ts", A_TS_C2);
  writeRepoFile(
    root,
    "src/c.tsx",
    `/** Renders c. */
export function C(): string {
  return "changed";
}
`,
  );
  writeRepoFile(
    root,
    "src/doc.ts",
    `/** Changed text. */
export function documented(): number {
  return 1;
}
`,
  );
  writeRepoFile(
    root,
    "src/tagged.ts",
    `export function tagged(): number {
  return 1;
}
`,
  );
  writeRepoFile(
    root,
    "src/sp ace é.ts",
    `/** Spaced name. */
export function spaced(): number {
  return 2;
}
`,
  );
  writeRepoFile(
    root,
    "src/new.ts",
    `/** Options for the new maker. */
export interface NewOptions {
  value: number;
}

/** Makes a new value. */
export const makeNew = (options: NewOptions): number => {
  return options.value;
};
`,
  );
  writeRepoFile(
    root,
    "src/ghost.ts",
    `/** Ghost entry. */
export function ghost(): number {
  return 1;
}
`,
  );
  runFixtureGit(root, "rm", "-q", "src/gone.ts");
  runFixtureGit(root, "mv", "src/old.ts", "src/renamed.ts");
  writeRepoFile(root, "README.md", "# Fixture changed\n");
  writeRepoFile(root, "data.json", '{"v":2}\n');
  writeRepoFile(root, "src/script.js", "module.exports = 2;\n");
}

/**
 * Build the main git fixture (strategy section 7.1, F-G): C1 (`base`,
 * scanned, tagged `v-base` and the shell-safety tag), C2 (`change`), C3
 * (`churn`), then the working-tree edits. Returns the fixture paths.
 */
export async function makeDiffFixture(): Promise<DiffFixture> {
  const base = mkdtempSync(join(tmpdir(), "rg-diff-test-"));
  const root = join(base, "repo");
  const dbPath = join(base, "main.db");
  mkdirSync(root, { recursive: true });
  runFixtureGit(root, "init", "-q");
  writeBaseTree(root);
  runFixtureGit(root, "add", "-A");
  runFixtureGit(root, "commit", "-q", "-m", "base");
  runFixtureGit(root, "tag", BASE_TAG);
  runFixtureGit(root, "tag", SHELL_TAG);
  const baseSha = runFixtureGit(root, "rev-parse", "HEAD").trim();
  const scanCode = await main(["bun", "repo-graph", "scan", root, dbPath]);
  if (scanCode !== 0) throw new Error(`fixture scan failed with exit ${scanCode}`);
  writeChangeTree(root);
  runFixtureGit(root, "add", "-A");
  runFixtureGit(root, "commit", "-q", "-m", "change");
  writeRepoFile(
    root,
    "src/extra.ts",
    `/** Extra entry. */
export function extra(): number {
  return 1;
}
`,
  );
  runFixtureGit(root, "rm", "-q", "src/stable.ts", "src/ghost.ts");
  runFixtureGit(root, "add", "-A");
  runFixtureGit(root, "commit", "-q", "-m", "churn");
  writeRepoFile(root, "src/b.ts", B_TS_WORKTREE);
  writeRepoFile(
    root,
    "src/staged.ts",
    `/** Staged entry. */
export function staged(): number {
  return 1;
}
`,
  );
  runFixtureGit(root, "add", "src/staged.ts");
  writeRepoFile(
    root,
    "src/untracked.ts",
    `/** Untracked entry. */
export function untracked(): number {
  return 1;
}
`,
  );
  return { base, root, dbPath, baseSha };
}

/** Remove the scratch directory of a fixture. */
export function cleanupFixture(fixture: { base: string }): void {
  rmSync(fixture.base, { recursive: true, force: true });
}

/** The 14 C1 TypeScript paths, project-relative. */
export const C1_TS_PATHS = [
  "src/a.test.ts",
  "src/a.ts",
  "src/app/top.ts",
  "src/b.ts",
  "src/c.tsx",
  "src/doc.ts",
  "src/gone.ts",
  "src/latest.ts",
  "src/old.ts",
  "src/sp ace é.ts",
  "src/stable.ts",
  "src/tagged.ts",
  "src/user.ts",
  "src/user2.ts",
];

/** Expected `files` (`path`, `gitStatus`) for `diff <db> HEAD~2 --json`, sorted ascending. */
export const EXPECTED_DIFF_FILES = [
  { path: "src/a.ts", gitStatus: "M" },
  { path: "src/b.ts", gitStatus: "M" },
  { path: "src/c.tsx", gitStatus: "M" },
  { path: "src/doc.ts", gitStatus: "M" },
  { path: "src/extra.ts", gitStatus: "A" },
  { path: "src/gone.ts", gitStatus: "D" },
  { path: "src/new.ts", gitStatus: "A" },
  { path: "src/old.ts", gitStatus: "D" },
  { path: "src/renamed.ts", gitStatus: "A" },
  { path: "src/sp ace é.ts", gitStatus: "M" },
  { path: "src/stable.ts", gitStatus: "D" },
  { path: "src/staged.ts", gitStatus: "A" },
  { path: "src/tagged.ts", gitStatus: "M" },
];

/** Project-relative `.ts`/`.tsx` paths that hold at least one node in `db`. */
export function dbTsPaths(dbPath: string, projectRoot: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.query("SELECT DISTINCT file_path AS p FROM nodes").all() as { p: string }[];
    const out = new Set<string>();
    for (const { p } of rows) {
      const rel = p.startsWith(projectRoot) ? p.slice(projectRoot.length).replace(/^\/+/, "") : p;
      if (rel.endsWith(".ts") || rel.endsWith(".tsx")) out.add(rel.split("\\").join("/"));
    }
    return [...out].sort();
  } finally {
    db.close();
  }
}

/**
 * Build the monorepo fixture F-H: the project root is `pkg/` (with its own
 * tsconfig), one commit changes `pkg/src/p.ts` and a file outside `pkg/`,
 * and the scan runs on `pkg/`.
 */
export async function makeMonorepoFixture(): Promise<{ base: string; pkg: string; dbPath: string }> {
  const base = mkdtempSync(join(tmpdir(), "rg-diff-test-"));
  const root = join(base, "repo");
  const pkg = join(root, "pkg");
  const dbPath = join(base, "mono.db");
  mkdirSync(join(pkg, "src"), { recursive: true });
  writeRepoFile(root, "outside.txt", "one\n");
  writeRepoFile(pkg, "tsconfig.json", `{
  "compilerOptions": { "strict": true, "target": "es2020", "module": "commonjs" },
  "include": ["src/**/*.ts"]
}
`);
  writeRepoFile(
    pkg,
    "src/p.ts",
    `/** Package entry. */
export function p(): number {
  return 1;
}
`,
  );
  runFixtureGit(root, "init", "-q");
  runFixtureGit(root, "add", "-A");
  runFixtureGit(root, "commit", "-q", "-m", "base");
  const scanCode = await main(["bun", "repo-graph", "scan", pkg, dbPath]);
  if (scanCode !== 0) throw new Error(`monorepo fixture scan failed with exit ${scanCode}`);
  writeRepoFile(
    pkg,
    "src/p.ts",
    `/** Package entry. */
export function p(): number {
  return 2;
}
`,
  );
  writeRepoFile(root, "outside.txt", "two\n");
  runFixtureGit(root, "add", "-A");
  runFixtureGit(root, "commit", "-q", "-m", "change");
  return { base, pkg, dbPath };
}

/**
 * Build a scanned project that is not inside a git work tree. The caller sets
 * `GIT_CEILING_DIRECTORIES` to the scratch parent around the `main()` call
 * (restored in `finally`) so no parent repository leaks in.
 */
export async function makeNonGitFixture(): Promise<{ base: string; root: string; dbPath: string }> {
  const base = mkdtempSync(join(tmpdir(), "rg-diff-test-"));
  const root = join(base, "plain");
  const dbPath = join(base, "plain.db");
  mkdirSync(join(root, "src"), { recursive: true });
  writeRepoFile(root, "tsconfig.json", `{
  "compilerOptions": { "strict": true, "target": "es2020", "module": "commonjs" },
  "include": ["src/**/*.ts"]
}
`);
  writeRepoFile(
    root,
    "src/only.ts",
    `/** Lone entry. */
export function only(): number {
  return 1;
}
`,
  );
  const scanCode = await main(["bun", "repo-graph", "scan", root, dbPath]);
  if (scanCode !== 0) throw new Error(`non-git fixture scan failed with exit ${scanCode}`);
  return { base, root, dbPath };
}

/**
 * Create a bare database with `createSchema` plus an optional project root.
 * A missing root models the unknown-project-root usage error.
 */
export function makeBareDb(dir: string, projectRoot: string | undefined): string {
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "bare.db");
  const db = new Database(dbPath);
  try {
    createSchema(db);
    if (projectRoot !== undefined) setMeta(db, "project_root", projectRoot);
  } finally {
    db.close();
  }
  return dbPath;
}

/** Write garbage bytes to `dir/corrupt.db` and return its path. */
export function corruptDb(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "corrupt.db");
  writeFileSync(dbPath, "this is not a sqlite database\n");
  return dbPath;
}

/** SHA-256 and mtime snapshot of a file, for the read-only checks. */
export function fileStamp(path: string): { sha256: string; mtimeMs: number } {
  const bytes = readFileSync(path);
  const stat = statSync(path);
  return { sha256: createHash("sha256").update(bytes).digest("hex"), mtimeMs: stat.mtimeMs };
}

/**
 * Import a production module by a caller-supplied name. The non-literal
 * specifier keeps `bun run typecheck` green while the module is absent: at
 * Red the import throws `Cannot find module`, which fails the test for the
 * stated missing-module reason. Green keeps the module behind the recorded
 * contract name (`diff`, `git`).
 */
export async function importModule(spec: string): Promise<unknown> {
  return await import("./" + spec);
}

/** Remove block and line comments so a source scan sees code only. */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** Captured `main()` result with split stdout and stderr lines. */
export interface Captured {
  exitCode: number;
  stdout: string[];
  stderr: string[];
}

/**
 * Run a `main` call with output captured. A throw from `main` propagates to
 * the caller, so an unknown verb fails the calling test.
 */
export async function runMain(argv: string[]): Promise<Captured> {
  const { main: entry } = (await import("./repo-graph")) as typeof import("./repo-graph");
  const stdout: string[] = [];
  const stderr: string[] = [];
  const originals = {
    log: console.log,
    error: console.error,
    warn: console.warn,
    stderrWrite: process.stderr.write.bind(process.stderr),
  };
  const lines = (parts: unknown[]): string[] => parts.map(String).join(" ").split("\n");
  console.log = (...parts: unknown[]) => {
    stdout.push(...lines(parts));
  };
  console.error = (...parts: unknown[]) => {
    stderr.push(...lines(parts));
  };
  console.warn = (...parts: unknown[]) => {
    stderr.push(...lines(parts));
  };
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(...String(chunk).split("\n"));
    return true;
  }) as typeof process.stderr.write;
  try {
    const exitCode = await entry(argv);
    return { exitCode, stdout, stderr };
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
    process.stderr.write = originals.stderrWrite;
  }
}
