import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "fs";
import { tmpdir } from "os";
import { join, relative } from "path";
import { main } from "../graphing-tools/repo-graph";

/**
 * Phase 2 Red — failing tests for the benchmark project generator.
 *
 * Track: query_performance_benchmarks_20260528. Strategy: section 7 (GEN-1 to GEN-5).
 * The module `benchmark/generator.ts` does not exist at Red. Each test loads it
 * through a non-literal specifier, so each test fails on its own with a missing
 * module error and `bun run typecheck` stays green.
 *
 * Contract names chosen here (Green must follow them):
 *   export const BENCHMARK_SEED = 20260528;
 *   export const DEFAULT_FILE_COUNT = 500;
 *   export function generateProject(dir: string, options?: { files?: number; seed?: number }): void | Promise<void>
 *
 * `dir` is an existing empty directory. A call without `seed` uses `BENCHMARK_SEED`.
 * A call without `files` uses `DEFAULT_FILE_COUNT`. The project holds `tsconfig.json`
 * and `src/**\/*.ts`. The file count is the number of `src/**\/*.ts` files. The
 * generator uses no randomness source and no clock; only the seed shapes the output.
 */

const GENERATOR_SPEC: string = "./generator";

interface GeneratorModule {
  BENCHMARK_SEED: number;
  DEFAULT_FILE_COUNT: number;
  generateProject(dir: string, options?: { files?: number; seed?: number }): void | Promise<void>;
}

async function loadGenerator(): Promise<GeneratorModule> {
  return (await import(GENERATOR_SPEC)) as GeneratorModule;
}

const TINY_FILES = 36;
const ALTERNATE_SEED = 20260529;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** Make a temp directory under the scratch TMPDIR that the test run removes. */
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rg-bench-test-"));
  tempDirs.push(dir);
  return dir;
}

/** Make an empty project directory inside a fresh temp directory. */
function makeProjectDir(): string {
  const dir = join(makeTempDir(), "project");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Return the sorted relative paths of every file under a directory. */
function listFiles(dir: string): string[] {
  const found: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else found.push(relative(dir, full));
    }
  };
  visit(dir);
  return found.sort();
}

/** Return a map from relative path to file content. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const path of listFiles(dir)) files[path] = readFileSync(join(dir, path), "utf8");
  return files;
}

/** Count the `src/**\/*.ts` files of a generated project. */
function countSourceFiles(dir: string): number {
  return listFiles(dir).filter((path) => path.startsWith("src/") && path.endsWith(".ts")).length;
}

/** Run a `main` call with console output captured and return its exit code. */
async function runMain(...args: string[]): Promise<number> {
  const originals = { log: console.log, error: console.error, warn: console.warn };
  console.log = () => {};
  console.error = () => {};
  console.warn = () => {};
  try {
    return await main(["bun", "repo-graph", ...args]);
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
  }
}

/** Remove block and line comments so a source scan sees code only. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe("benchmark generator", () => {
  it("GEN-1 the same seed and file count give the same project", async () => {
    const generator = await loadGenerator();
    const a = makeProjectDir();
    const b = makeProjectDir();
    const c = makeProjectDir();
    await generator.generateProject(a, { files: TINY_FILES, seed: generator.BENCHMARK_SEED });
    await generator.generateProject(b, { files: TINY_FILES, seed: generator.BENCHMARK_SEED });
    await generator.generateProject(c, { files: TINY_FILES });

    const first = snapshot(a);
    expect(countSourceFiles(a)).toBe(TINY_FILES);
    expect(Object.keys(first)).toContain("tsconfig.json");
    expect(Object.keys(snapshot(b))).toEqual(Object.keys(first));
    expect(snapshot(b)).toEqual(first);
    // A call without a seed uses the benchmark seed.
    expect(snapshot(c)).toEqual(first);
  });

  it("GEN-2 a different seed changes the content of at least one file", async () => {
    const generator = await loadGenerator();
    const a = makeProjectDir();
    const b = makeProjectDir();
    await generator.generateProject(a, { files: TINY_FILES, seed: generator.BENCHMARK_SEED });
    await generator.generateProject(b, { files: TINY_FILES, seed: ALTERNATE_SEED });

    expect(countSourceFiles(a)).toBe(TINY_FILES);
    expect(countSourceFiles(b)).toBe(TINY_FILES);
    const left = snapshot(a);
    const right = snapshot(b);
    const changed = Object.keys(left).filter((path) => left[path] !== right[path]);
    expect(changed.length > 0).toBe(true);
  });

  it("GEN-3 the file count parameter sets the number of src files", async () => {
    const generator = await loadGenerator();
    const small = makeProjectDir();
    const larger = makeProjectDir();
    await generator.generateProject(small, { files: 24 });
    await generator.generateProject(larger, { files: 36 });

    expect(countSourceFiles(small)).toBe(24);
    expect(countSourceFiles(larger)).toBe(36);
  });

  it("GEN-4 the 36-file project scans into a graph large enough for the draws", async () => {
    const generator = await loadGenerator();
    expect(generator.BENCHMARK_SEED).toBe(20260528);
    expect(generator.DEFAULT_FILE_COUNT).toBe(500);

    const project = makeProjectDir();
    await generator.generateProject(project, { files: TINY_FILES });
    const dbPath = join(makeTempDir(), "graph.db");
    expect(await runMain("scan", project, dbPath)).toBe(0);
    expect(statSync(dbPath).size > 0).toBe(true);

    const db = new Database(dbPath, { readonly: true });
    try {
      const functions = db.prepare("SELECT COUNT(*) AS count FROM nodes WHERE type = 'function'").get() as { count: number };
      const pairs = db
        .prepare("SELECT COUNT(*) AS count FROM (SELECT DISTINCT source, target FROM edges)")
        .get() as { count: number };
      expect(functions.count).toBeGreaterThanOrEqual(150);
      expect(pairs.count).toBeGreaterThanOrEqual(20);
    } finally {
      db.close();
    }
  }, 120_000);

  it("GEN-5 the generator source holds no randomness source and no clock", () => {
    const source = readFileSync(join(import.meta.dir, "generator.ts"), "utf8");
    const code = stripComments(source);
    expect(code.length > 0).toBe(true);
    for (const banned of ["Math.random(", "Date.now(", "new Date(", "performance.now("]) {
      expect(code.includes(banned)).toBe(false);
    }
  });
});
