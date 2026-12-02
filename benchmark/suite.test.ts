import { afterAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

/**
 * Phase 2 Red — failing tests for the benchmark suite.
 *
 * Track: query_performance_benchmarks_20260528. Strategy: section 7 (SUI-1 to SUI-6).
 * The modules `benchmark/generator.ts` and `benchmark/suite.ts` do not exist at
 * Red. Each test loads them through a non-literal specifier, so each test fails
 * on its own with a missing module error.
 *
 * Contract names chosen here (Green must follow them):
 *   export function runSuite(projectDir: string,
 *     options: { dbPath: string; seed?: number; queries?: SuiteQueries }): Promise<SuiteResult>
 *   export function percentile(samples: number[], p: number): number   // nearest rank
 *   interface SuiteQueries {
 *     deps(db: Database, name: string): unknown;
 *     callers(db: Database, name: string): unknown;
 *     path(db: Database, from: string, to: string): unknown;
 *     stats(db: Database): unknown;
 *   }
 *   interface SuiteResult { metrics: Metrics; startupExcludedMs: number }
 *
 * `runSuite` scans `projectDir` into `dbPath` (the scan is the `scan` metric),
 * then runs the four query benchmarks on the scanned database. The default
 * `queries` wrap `runDeps(db, name, false)`, `runCallers`, `runPath`, and
 * `runStats`. `seed` defaults to `BENCHMARK_SEED`. The suite leaves the database
 * at `dbPath`; the caller removes it. The `metrics` shape is the one of
 * strategy section 7.1.
 */

const GENERATOR_SPEC: string = "./generator";
const SUITE_SPEC: string = "./suite";

interface Metrics {
  scan: { durationMs: number };
  deps: { p50: number; p95: number; p99: number; samples: number };
  callers: { p50: number; p95: number; p99: number; samples: number };
  path: { p50: number; p95: number; p99: number; samples: number };
  stats: { durationMs: number };
}

interface SuiteQueries {
  deps(db: Database, name: string): unknown;
  callers(db: Database, name: string): unknown;
  path(db: Database, from: string, to: string): unknown;
  stats(db: Database): unknown;
}

interface SuiteResult {
  metrics: Metrics;
  startupExcludedMs: number;
}

interface GeneratorModule {
  BENCHMARK_SEED: number;
  generateProject(dir: string, options?: { files?: number; seed?: number }): void | Promise<void>;
}

interface SuiteModule {
  runSuite(projectDir: string, options: { dbPath: string; seed?: number; queries?: SuiteQueries }): Promise<SuiteResult>;
  percentile(samples: number[], p: number): number;
}

async function loadGenerator(): Promise<GeneratorModule> {
  return (await import(GENERATOR_SPEC)) as GeneratorModule;
}

async function loadSuite(): Promise<SuiteModule> {
  return (await import(SUITE_SPEC)) as SuiteModule;
}

const TINY_FILES = 36;
const ALTERNATE_SEED = 20260529;

const sharedDirs: string[] = [];

afterAll(() => {
  while (sharedDirs.length > 0) {
    const dir = sharedDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface SharedProject {
  root: string;
  project: string;
  generator: GeneratorModule;
  suite: SuiteModule;
}

let sharedProject: Promise<SharedProject> | undefined;

/** Generate the 36-file project once (fixture F-B); every test that needs it awaits the same promise. */
function getProject(): Promise<SharedProject> {
  if (!sharedProject) {
    sharedProject = (async () => {
      const generator = await loadGenerator();
      const suite = await loadSuite();
      const root = mkdtempSync(join(tmpdir(), "rg-bench-test-"));
      sharedDirs.push(root);
      const project = join(root, "project");
      mkdirSync(project, { recursive: true });
      await generator.generateProject(project, { files: TINY_FILES });
      return { root, project, generator, suite };
    })();
  }
  return sharedProject;
}

/** Run the suite with console output captured. */
async function quietRun(
  shared: SharedProject,
  name: string,
  options: { seed?: number; queries?: SuiteQueries } = {},
): Promise<SuiteResult & { dbPath: string }> {
  const dbPath = join(shared.root, `${name}.db`);
  const originals = { log: console.log, error: console.error, warn: console.warn };
  console.log = () => {};
  console.error = () => {};
  console.warn = () => {};
  try {
    const result = await shared.suite.runSuite(shared.project, { dbPath, ...options });
    return { ...result, dbPath };
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
  }
}

let realRun: Promise<SuiteResult & { dbPath: string }> | undefined;

/** Run the real suite once on fixture F-B and share the result. */
function getRealRun(): Promise<SuiteResult & { dbPath: string }> {
  if (!realRun) realRun = getProject().then((shared) => quietRun(shared, "real"));
  return realRun;
}

interface Draw {
  deps: string[];
  callers: string[];
  path: [string, string][];
  stats: number;
}

/** Build counting stubs for the four query functions. The stubs record every argument. */
function recordingQueries(): { queries: SuiteQueries; draw: Draw } {
  const draw: Draw = { deps: [], callers: [], path: [], stats: 0 };
  const queries: SuiteQueries = {
    deps: (_db, name) => {
      draw.deps.push(name);
      return { output: "", exitCode: 0 };
    },
    callers: (_db, name) => {
      draw.callers.push(name);
      return { output: "", exitCode: 0 };
    },
    path: (_db, from, to) => {
      draw.path.push([from, to]);
      return { output: "", exitCode: 0 };
    },
    stats: () => {
      draw.stats += 1;
      return { output: "", exitCode: 0 };
    },
  };
  return { queries, draw };
}

const draws = new Map<string, Promise<{ draw: Draw; dbPath: string }>>();

/** Run the suite with stubs and a seed; share the recorded draw for each seed label. */
function getDraw(label: string, seed?: number): Promise<{ draw: Draw; dbPath: string }> {
  let found = draws.get(label);
  if (!found) {
    found = (async () => {
      const shared = await getProject();
      const { queries, draw } = recordingQueries();
      const run = await quietRun(shared, `draw-${label}`, { seed, queries });
      return { draw, dbPath: run.dbPath };
    })();
    draws.set(label, found);
  }
  return found;
}

/** Return every node name of a database. */
function nodeNames(dbPath: string): Set<string> {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare("SELECT DISTINCT name FROM nodes").all() as { name: string }[];
    return new Set(rows.map((row) => row.name));
  } finally {
    db.close();
  }
}

/** Collect every number of an object tree. */
function numbersOf(value: unknown): number[] {
  if (typeof value === "number") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(numbersOf);
  return [];
}

describe("benchmark suite", () => {
  it("SUI-1 one run gives exactly the five benchmarks", async () => {
    const run = await getRealRun();
    expect(Object.keys(run.metrics).sort()).toEqual(["callers", "deps", "path", "scan", "stats"]);
  }, 180_000);

  it("SUI-2 every benchmark has the pinned shape and finite values", async () => {
    const { metrics } = await getRealRun();
    expect(Object.keys(metrics.scan)).toEqual(["durationMs"]);
    expect(Object.keys(metrics.stats)).toEqual(["durationMs"]);
    for (const name of ["deps", "callers", "path"] as const) {
      expect(Object.keys(metrics[name]).sort()).toEqual(["p50", "p95", "p99", "samples"]);
      const ordered = metrics[name].p50 <= metrics[name].p95 && metrics[name].p95 <= metrics[name].p99;
      expect(ordered).toBe(true);
    }
    expect(metrics.deps.samples).toBe(100);
    expect(metrics.callers.samples).toBe(100);
    expect(metrics.path.samples).toBe(20);

    const numbers = numbersOf(metrics);
    expect(numbers.length).toBe(11 + 3);
    for (const value of numbers) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value >= 0).toBe(true);
    }
    // Clock precondition: a real scan takes a measurable time.
    expect(metrics.scan.durationMs).toBeGreaterThan(0);
  }, 180_000);

  it("SUI-3 the percentile follows the nearest-rank rule", async () => {
    const { percentile } = await loadSuite();
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(hundred, 50)).toBe(50);
    expect(percentile(hundred, 95)).toBe(95);
    expect(percentile(hundred, 99)).toBe(99);

    // One sample gives that sample for every percentile.
    for (const p of [50, 95, 99]) expect(percentile([7], p)).toBe(7);

    // Unsorted input gives the same result as sorted input.
    const reversed = [...hundred].reverse();
    const shuffled = hundred.map((_, i) => hundred[(i * 37) % 100]);
    expect(new Set(shuffled).size).toBe(100);
    for (const input of [reversed, shuffled]) {
      expect(percentile(input, 50)).toBe(50);
      expect(percentile(input, 95)).toBe(95);
      expect(percentile(input, 99)).toBe(99);
    }

    // Nearest rank (no interpolation): ceil(p/100 * n) - 1 indexes the sorted list.
    const four = [40, 10, 30, 20];
    expect(percentile(four, 50)).toBe(20);
    expect(percentile(four, 95)).toBe(40);
    expect(percentile(four, 99)).toBe(40);
  });

  it("SUI-4 the same seed draws the same nodes and pairs, another seed does not", async () => {
    const first = await getDraw("default-a");
    const second = await getDraw("default-b");
    const other = await getDraw("other", ALTERNATE_SEED);

    expect(first.draw.deps.length).toBe(100);
    expect(first.draw.path.length).toBe(20);
    expect(second.draw.deps).toEqual(first.draw.deps);
    expect(second.draw.callers).toEqual(first.draw.callers);
    expect(second.draw.path).toEqual(first.draw.path);
    const changed =
      JSON.stringify(other.draw.deps) !== JSON.stringify(first.draw.deps) ||
      JSON.stringify(other.draw.callers) !== JSON.stringify(first.draw.callers) ||
      JSON.stringify(other.draw.path) !== JSON.stringify(first.draw.path);
    expect(changed).toBe(true);
  }, 180_000);

  it("SUI-5 each benchmark runs its queries with node names of the database", async () => {
    const { draw, dbPath } = await getDraw("default-a");
    expect(draw.deps.length).toBe(100);
    expect(draw.callers.length).toBe(100);
    expect(draw.path.length).toBe(20);
    expect(draw.stats).toBeGreaterThanOrEqual(1);

    const names = nodeNames(dbPath);
    expect(names.size > 0).toBe(true);
    for (const name of [...draw.deps, ...draw.callers, ...draw.path.flat()]) {
      expect(names.has(name)).toBe(true);
    }
  }, 180_000);

  it("SUI-6 the report part startupExcludedMs is a finite number of at least zero", async () => {
    const run = await getRealRun();
    expect(typeof run.startupExcludedMs).toBe("number");
    expect(Number.isFinite(run.startupExcludedMs)).toBe(true);
    expect(run.startupExcludedMs >= 0).toBe(true);
  }, 180_000);
});
