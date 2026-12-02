import { afterAll, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  BASELINE_TOLERANCE, compareMetrics, readBaseline, writeBaseline,
  type Comparison, type Metrics, type PartialMetrics,
} from "/home/daniebo/Desktop/repo-graph/benchmark/baseline";
import { BENCHMARK_SEED, DEFAULT_FILE_COUNT, generateProject } from "/home/daniebo/Desktop/repo-graph/benchmark/generator";
import {
  buildReport, checkIndexes, formatTimestamp, measureSizeReceipt, writeReport,
} from "/home/daniebo/Desktop/repo-graph/benchmark/report";
import { percentile, runSuite, type SuiteQueries } from "/home/daniebo/Desktop/repo-graph/benchmark/suite";
import { runBenchmark } from "/home/daniebo/Desktop/repo-graph/benchmark/verb";
import { runCallers, runDeps, runPath } from "/home/daniebo/Desktop/repo-graph/graphing-tools/commands";
import { BENCHMARK_USAGE, parseBenchmarkArgs } from "/home/daniebo/Desktop/repo-graph/graphing-tools/cli";

/**
 * Adversarial tests for the benchmark modules and the `benchmark` verb.
 *
 * Track: query_performance_benchmarks_20260528. Audited HEAD: 510494a.
 * Role: adversarial-testing (Phase 3 — Green).
 *
 * Run (light, safe in the full suite):
 *   bun test measure/runs/query_performance_benchmarks_20260528/adversarial-tests/benchmark-adversarial.test.ts
 * Run with the defect tests (they FAIL at 510494a on purpose):
 *   RG_ADVERSARIAL_DEFECTS=1 bun test <same path>
 *
 * Gate: a test named `DEFECT ...` is skipped unless RG_ADVERSARIAL_DEFECTS=1.
 * The gate keeps `bun test` (GREEN_TEST_COMMAND) green while Green still has
 * open defects. After Green fixes a defect, delete the gate for that test.
 *
 * Adoption: the imports use absolute paths. When the file moves into
 * `benchmark/`, replace the prefix `/home/daniebo/Desktop/repo-graph/benchmark/`
 * with `./` and `/home/daniebo/Desktop/repo-graph/graphing-tools/` with
 * `../graphing-tools/`, and set REPO to `join(import.meta.dir, "..")`.
 *
 * Rules kept: no wall-clock reads, no sleeps, no timer-based assertions. The
 * verb tests use a counter clock (a spy on the global clock), never a real
 * threshold. Every test writes only under a private temp directory.
 */

const REPO = "/home/daniebo/Desktop/repo-graph";
const ENTRY = join(REPO, "graphing-tools", "repo-graph.ts");
const DEFECTS = process.env.RG_ADVERSARIAL_DEFECTS === "1";
const defect = DEFECTS ? it : it.skip;
const IS_ROOT = process.getuid?.() === 0;
const TIMEOUT = 180_000;
const FIXED = new Date("2026-12-02T12:00:00.000Z");
const REAL_TMP = tmpdir();

const NAMES = [
  "scan.durationMs",
  "deps.p50", "deps.p95", "deps.p99",
  "callers.p50", "callers.p95", "callers.p99",
  "path.p50", "path.p95", "path.p99",
  "stats.durationMs",
] as const;

const scratchDirs: string[] = [];
afterAll(() => {
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

/** Make a private scratch directory that the run removes. */
function scratch(): string {
  const dir = mkdtempSync(join(REAL_TMP, "rg-adv-"));
  scratchDirs.push(dir);
  return dir;
}

/** Run `fn` with TMPDIR pointed at a private directory so leaks are countable. */
async function withTmp<T>(fn: (tmp: string) => Promise<T> | T): Promise<T> {
  const tmp = scratch();
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try {
    return await fn(tmp);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
  }
}

/** List the benchmark temp entries (project and size-receipt directories) left in `tmp`. */
function leftovers(tmp: string): string[] {
  return readdirSync(tmp).filter((name) => name.startsWith("rg-bench-")).sort();
}

interface Captured<T> {
  value?: T;
  error?: Error;
  stdout: string[];
  stderr: string[];
}

/** Run `fn` with console output captured; keep the thrown error instead of throwing. */
async function capture<T>(fn: () => Promise<T>): Promise<Captured<T>> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn };
  console.log = (...parts: unknown[]) => void stdout.push(parts.map(String).join(" "));
  console.error = (...parts: unknown[]) => void stderr.push(parts.map(String).join(" "));
  console.warn = (...parts: unknown[]) => void stderr.push(parts.map(String).join(" "));
  try {
    return { value: await fn(), stdout, stderr };
  } catch (error) {
    return { error: error as Error, stdout, stderr };
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
  }
}

/** Run `fn` with the global clock replaced by a counter: every read adds exactly 1. */
async function withCounterClock<T>(fn: () => Promise<T>): Promise<T> {
  let tick = 0;
  const spy = spyOn(performance, "now").mockImplementation(() => ++tick);
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}

const NOOP: SuiteQueries = { deps: () => ({}), callers: () => ({}), path: () => ({}), stats: () => ({}) };

/** Build a Metrics object with every value equal to `value`. */
function metricsOf(value: number): Metrics {
  return {
    scan: { durationMs: value },
    deps: { p50: value, p95: value, p99: value, samples: 100 },
    callers: { p50: value, p95: value, p99: value, samples: 100 },
    path: { p50: value, p95: value, p99: value, samples: 20 },
    stats: { durationMs: value },
  };
}

/** Build a partial baseline that holds one metric. */
function baselineFor(name: string, value: unknown): PartialMetrics {
  const [section, key] = name.split(".") as [string, string];
  return { [section]: { [key]: value } } as unknown as PartialMetrics;
}

function statusOf(list: Comparison[], name: string): Comparison {
  const found = list.find((item) => item.metric === name);
  if (!found) throw new Error(`no comparison named ${name}`);
  return found;
}

/** Return the next larger finite double. Valid for positive finite input. */
function nextUp(x: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) + 1n);
  return view.getFloat64(0);
}

/** Return the next smaller finite double. Valid for positive finite input. */
function nextDown(x: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) - 1n);
  return view.getFloat64(0);
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Hash every file under a directory: relative path to sha256. */
function treeHashes(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, treeHashes(full, base));
    else out[full.slice(base.length + 1)] = sha256(full);
  }
  return out;
}

/** Write a baseline file at `<root>/benchmark/baseline.json`. */
function putBaseline(root: string, text: string): string {
  mkdirSync(join(root, "benchmark"), { recursive: true });
  const path = join(root, "benchmark", "baseline.json");
  writeFileSync(path, text);
  return path;
}

function runVerb(
  args: Parameters<typeof runBenchmark>[0],
  options: Parameters<typeof runBenchmark>[1] = {},
) {
  return capture(() => runBenchmark(args, { now: FIXED, queries: NOOP, ...options }));
}

// ---------------------------------------------------------------------------
// Shared fixtures (each is built once, on first use).
// ---------------------------------------------------------------------------

interface Draw {
  deps: string[];
  callers: string[];
  path: [string, string][];
}

interface DrawFixture {
  dbPath: string;
  draw: Draw;
}

let drawFixture: Promise<DrawFixture> | undefined;

/** Scan a 40-file project (240 function nodes) and record the names the suite draws. */
function getDrawFixture(): Promise<DrawFixture> {
  if (!drawFixture) {
    drawFixture = (async () => {
      const root = scratch();
      const project = join(root, "project");
      generateProject(project, { files: 40 });
      const draw: Draw = { deps: [], callers: [], path: [] };
      const queries: SuiteQueries = {
        deps: (_db, name) => void draw.deps.push(name),
        callers: (_db, name) => void draw.callers.push(name),
        path: (_db, from, to) => void draw.path.push([from, to]),
        stats: () => undefined,
      };
      const dbPath = join(root, "graph.db");
      await capture(() => runSuite(project, { dbPath, queries }));
      return { dbPath, draw };
    })();
  }
  return drawFixture;
}

let smallDb: Promise<string> | undefined;

/** Scan a 3-file project once and share the database path. Tests copy it before they change it. */
function getSmallDb(): Promise<string> {
  if (!smallDb) {
    smallDb = (async () => {
      const root = scratch();
      const project = join(root, "project");
      generateProject(project, { files: 3 });
      const dbPath = join(root, "graph.db");
      await capture(() => runSuite(project, { dbPath, queries: NOOP }));
      return dbPath;
    })();
  }
  return smallDb;
}

// ---------------------------------------------------------------------------
// 1. Ratio and tolerance math
// ---------------------------------------------------------------------------

describe("AT-BAS ratio and tolerance math", () => {
  it("AT-BAS-1 a ratio of exactly 2.0 passes for every metric and every baseline magnitude", () => {
    expect(BASELINE_TOLERANCE).toBe(2);
    for (const b of [1e-9, 0.1, 0.3, 1 / 3, 1, 7.77, 123456.789, 1e9, 1e300]) {
      for (const name of NAMES) {
        const result = statusOf(compareMetrics(metricsOf(2 * b), baselineFor(name, b)), name);
        expect(result.ratio).toBe(2);
        expect(result.status).toBe("ok");
      }
    }
  });

  it("AT-BAS-2 the next double above 2.0 times the baseline fails, the next one below passes", () => {
    for (const b of [1e-9, 0.1, 0.3, 1 / 3, 1, 7.77, 123456.789, 1e9, 1e300]) {
      for (const name of NAMES) {
        const above = statusOf(compareMetrics(metricsOf(nextUp(2 * b)), baselineFor(name, b)), name);
        expect(above.status).toBe("exceeded");
        const below = statusOf(compareMetrics(metricsOf(nextDown(2 * b)), baselineFor(name, b)), name);
        expect(below.status).toBe("ok");
      }
    }
  });

  it("AT-BAS-3 a caller-supplied tolerance is honored at its own boundary", () => {
    const at = (value: number, baseline: number, tolerance: number) =>
      statusOf(compareMetrics(metricsOf(value), baselineFor("deps.p50", baseline), tolerance), "deps.p50").status;
    expect(at(1, 1, 1)).toBe("ok");
    expect(at(nextUp(1), 1, 1)).toBe("exceeded");
    expect(at(0.5, 1, 0.5)).toBe("ok");
    expect(at(nextUp(0.5), 1, 0.5)).toBe("exceeded");
    expect(at(3, 1, 3)).toBe("ok");
    expect(at(nextUp(3), 1, 3)).toBe("exceeded");
  });

  it("AT-BAS-4 a zero baseline: zero value passes, any positive value fails with an infinite ratio", () => {
    const zero = statusOf(compareMetrics(metricsOf(0), baselineFor("deps.p50", 0)), "deps.p50");
    expect(zero).toMatchObject({ status: "ok", ratio: 1, baseline: 0, value: 0 });
    for (const value of [Number.MIN_VALUE, 1e-300, 1, 1e300]) {
      const result = statusOf(compareMetrics(metricsOf(value), baselineFor("deps.p50", 0)), "deps.p50");
      expect(result.status).toBe("exceeded");
      expect(result.ratio).toBe(Infinity);
    }
  });

  it("AT-BAS-5 denormal and overflow extremes keep the comparison exact", () => {
    const tiny = Number.MIN_VALUE;
    expect(statusOf(compareMetrics(metricsOf(2 * tiny), baselineFor("scan.durationMs", tiny)), "scan.durationMs").status).toBe("ok");
    expect(statusOf(compareMetrics(metricsOf(3 * tiny), baselineFor("scan.durationMs", tiny)), "scan.durationMs").status).toBe("exceeded");
    expect(statusOf(compareMetrics(metricsOf(1e300), baselineFor("scan.durationMs", 1e-300)), "scan.durationMs").status).toBe("exceeded");
    const huge = statusOf(compareMetrics(metricsOf(1e300), baselineFor("scan.durationMs", Infinity)), "scan.durationMs");
    expect(huge).toMatchObject({ status: "ok", ratio: 0 });
    expect(statusOf(compareMetrics(metricsOf(1e300), baselineFor("scan.durationMs", 1e308)), "scan.durationMs").status).toBe("ok");
  });

  it("AT-BAS-6 wrong-typed baseline values never throw and count as no baseline", () => {
    for (const raw of ["1", "NaN", true, false, null, [], {}, [1], { p50: 1 }]) {
      const results = compareMetrics(metricsOf(5), baselineFor("deps.p50", raw));
      expect(results.length).toBe(11);
      expect(statusOf(results, "deps.p50")).toMatchObject({ status: "no-baseline", baseline: null, ratio: null });
    }
  });

  it("AT-BAS-7 non-object sections never throw and give 11 no-baseline entries", () => {
    const weird = { scan: [], deps: "x", callers: null, path: 5, stats: true } as unknown as PartialMetrics;
    const results = compareMetrics(metricsOf(1), weird);
    expect(results.map((item) => item.metric)).toEqual([...NAMES]);
    expect(results.every((item) => item.status === "no-baseline")).toBe(true);
    for (const top of [undefined, {} as PartialMetrics]) {
      expect(compareMetrics(metricsOf(1), top).every((item) => item.status === "no-baseline")).toBe(true);
    }
  });

  it("AT-BAS-8 prototype keys in a parsed baseline do not leak into the comparison or the global prototype", () => {
    const parsed = JSON.parse(
      '{"metrics":{"__proto__":{"deps":{"p50":0}},"constructor":{"prototype":{"scan":{"durationMs":0}}},"toString":{"durationMs":0}}}',
    ) as { metrics: PartialMetrics };
    const results = compareMetrics(metricsOf(1), parsed.metrics);
    expect(results.every((item) => item.status === "no-baseline")).toBe(true);
    expect(({} as Record<string, unknown>).deps).toBeUndefined();
    expect(({} as Record<string, unknown>).scan).toBeUndefined();
  });

  it("AT-BAS-9 frozen inputs are never mutated and the 11 names keep their order", () => {
    const current = metricsOf(1);
    const baseline = { scan: { durationMs: 1 }, deps: { p50: 1, p95: 1, p99: 1 } } as PartialMetrics;
    for (const part of Object.values(current)) Object.freeze(part);
    for (const part of Object.values(baseline)) Object.freeze(part);
    Object.freeze(current);
    Object.freeze(baseline);
    const results = compareMetrics(current, baseline);
    expect(results.map((item) => item.metric)).toEqual([...NAMES]);
    expect(results.filter((item) => item.status === "ok").length).toBe(4);
  });

  defect("DEFECT AT-BAS-10 a negative baseline is not accepted as a passing gate", () => {
    const results = compareMetrics(metricsOf(5), baselineFor("deps.p50", -1));
    // A negative baseline gives a negative ratio, which never exceeds the tolerance.
    expect(["no-baseline", "exceeded"]).toContain(statusOf(results, "deps.p50").status);
  });
});

// ---------------------------------------------------------------------------
// 2. Baseline file input and output
// ---------------------------------------------------------------------------

describe("AT-BFILE baseline file edge cases", () => {
  it("AT-BFILE-1 a missing file gives undefined and creates nothing", () => {
    const root = scratch();
    expect(readBaseline(root)).toBeUndefined();
    expect(readdirSync(root)).toEqual([]);
  });

  it("AT-BFILE-2 an empty, truncated, or BOM-prefixed file throws a parse error, never undefined", () => {
    for (const text of ["", "   ", '{"metrics": {', "﻿{}", "{'a':1}", "NaN", "{\"metrics\":{\"deps\":{\"p50\":NaN}}}"]) {
      const root = scratch();
      putBaseline(root, text);
      expect(() => readBaseline(root)).toThrow(SyntaxError);
    }
  });

  it("AT-BFILE-3 write then read gives back exact doubles, the host, the date, and a trailing newline", () => {
    const root = scratch();
    const metrics = metricsOf(0.1 + 0.2);
    metrics.scan.durationMs = 517.4377830000001;
    const path = writeBaseline(root, metrics, { now: FIXED });
    expect(path).toBe(join(root, "benchmark", "baseline.json"));
    const text = readFileSync(path, "utf8");
    expect(text.endsWith("}\n")).toBe(true);
    const back = readBaseline(root)!;
    expect(back.date).toBe(FIXED.toISOString());
    expect(back.metrics).toEqual(metrics);
    expect(Object.keys(JSON.parse(text))).toEqual(["host", "date", "metrics"]);
    expect((back.metrics.scan as { durationMs: number }).durationMs).toBe(517.4377830000001);
  });

  it("AT-BFILE-4 a second write replaces the file completely, with no stale tail", () => {
    const root = scratch();
    writeBaseline(root, metricsOf(123456789.123456789), { now: FIXED });
    const long = statSync(join(root, "benchmark", "baseline.json")).size;
    writeBaseline(root, metricsOf(1), { now: FIXED });
    const text = readFileSync(join(root, "benchmark", "baseline.json"), "utf8");
    expect(statSync(join(root, "benchmark", "baseline.json")).size).toBeLessThan(long);
    expect(JSON.parse(text).metrics.deps.p50).toBe(1);
  });

  it("AT-BFILE-5 writing where `benchmark` is a file throws and keeps that file", () => {
    const root = scratch();
    writeFileSync(join(root, "benchmark"), "keep");
    expect(() => writeBaseline(root, metricsOf(1))).toThrow();
    expect(readFileSync(join(root, "benchmark"), "utf8")).toBe("keep");
  });

  it("AT-BFILE-6 a directory named baseline.json throws on read and on write", () => {
    const root = scratch();
    mkdirSync(join(root, "benchmark", "baseline.json"), { recursive: true });
    expect(() => readBaseline(root)).toThrow();
    expect(() => writeBaseline(root, metricsOf(1))).toThrow();
    expect(statSync(join(root, "benchmark", "baseline.json")).isDirectory()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 3. Generator
// ---------------------------------------------------------------------------

describe("AT-GEN generator", () => {
  it("AT-GEN-1 the same seed and count give byte-identical trees in different directories", () => {
    const a = join(scratch(), "alpha");
    const b = join(scratch(), "a-much-longer-directory-name-for-beta");
    generateProject(a, { files: 12 });
    generateProject(b, { files: 12 });
    const first = treeHashes(a);
    expect(Object.keys(first).length).toBe(13);
    expect(treeHashes(b)).toEqual(first);
    for (const rel of Object.keys(first)) {
      const text = readFileSync(join(a, rel), "utf8");
      expect(text.includes(a)).toBe(false);
      expect(text.endsWith("\n")).toBe(true);
    }
  });

  it("AT-GEN-2 an N-file project is the exact prefix of a larger project", () => {
    const small = join(scratch(), "s");
    const large = join(scratch(), "l");
    generateProject(small, { files: 5 });
    generateProject(large, { files: 9 });
    const smallHashes = treeHashes(small);
    const largeHashes = treeHashes(large);
    for (const [rel, hash] of Object.entries(smallHashes)) expect(largeHashes[rel]).toBe(hash);
    expect(Object.keys(largeHashes).length - Object.keys(smallHashes).length).toBe(4);
  });

  it("AT-GEN-3 the default seed and count are the documented constants", () => {
    expect(BENCHMARK_SEED).toBe(20260528);
    expect(DEFAULT_FILE_COUNT).toBe(500);
    const a = join(scratch(), "a");
    const b = join(scratch(), "b");
    generateProject(a, { files: 4 });
    generateProject(b, { files: 4, seed: BENCHMARK_SEED });
    expect(treeHashes(a)).toEqual(treeHashes(b));
  });

  it("AT-GEN-4 one file gives a tsconfig and src/module0.ts with no import line", () => {
    const dir = join(scratch(), "one");
    generateProject(dir, { files: 1 });
    expect(Object.keys(treeHashes(dir)).sort()).toEqual(["src/module0.ts", "tsconfig.json"]);
    expect(readFileSync(join(dir, "src", "module0.ts"), "utf8")).not.toContain("import");
    const two = join(scratch(), "two");
    generateProject(two, { files: 2 });
    expect(readFileSync(join(two, "src", "module1.ts"), "utf8")).toContain('import { value0 } from "./module0";');
  });

  it("AT-GEN-5 every invalid file count throws before the disk is touched", () => {
    const bad: unknown[] = [0, -1, -0.5, 0.5, 1.5, NaN, Infinity, -Infinity, 2 ** 53, 2 ** 53 + 2, "3", [], {}, true];
    for (const files of bad) {
      const dir = join(scratch(), "never");
      expect(() => generateProject(dir, { files: files as number })).toThrow(/whole number/);
      expect(existsSync(dir)).toBe(false);
    }
  });

  it("AT-GEN-6 odd seeds (negative, fractional, zero, NaN, huge) still give parseable TypeScript, deterministically", () => {
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    for (const seed of [0, -1, -997, 1.5, NaN, 1e15, Number.MAX_SAFE_INTEGER, Infinity]) {
      const a = join(scratch(), "a");
      const b = join(scratch(), "b");
      generateProject(a, { files: 3, seed });
      generateProject(b, { files: 3, seed });
      expect(treeHashes(a)).toEqual(treeHashes(b));
      for (let i = 0; i < 3; i++) {
        const source = readFileSync(join(a, "src", `module${i}.ts`), "utf8");
        expect(() => transpiler.transformSync(source)).not.toThrow();
      }
    }
  });

  it("AT-GEN-7 a `src` path that is a file makes the generator throw instead of writing around it", () => {
    const dir = scratch();
    writeFileSync(join(dir, "src"), "not a directory");
    expect(() => generateProject(dir, { files: 2 })).toThrow();
    expect(readFileSync(join(dir, "src"), "utf8")).toBe("not a directory");
  });

  defect("DEFECT AT-GEN-8 regenerating into a reused directory leaves exactly N source files", () => {
    const dir = join(scratch(), "reuse");
    generateProject(dir, { files: 6 });
    generateProject(dir, { files: 3 });
    // The JSDoc says "Existing or new directory", and the tsconfig includes src/**/*.ts.
    expect(readdirSync(join(dir, "src")).sort()).toEqual(["module0.ts", "module1.ts", "module2.ts"]);
  });
});

// ---------------------------------------------------------------------------
// 4. Percentile and the draw
// ---------------------------------------------------------------------------

describe("AT-SUI percentile and draw", () => {
  it("AT-SUI-1 the nearest rank equals exact integer arithmetic for p50, p95, p99 at n = 1..400", () => {
    for (const p of [50, 95, 99]) {
      for (let n = 1; n <= 400; n++) {
        const samples = Array.from({ length: n }, (_, i) => ((i * 7919) % n) + 1);
        expect(new Set(samples).size).toBe(n);
        expect(percentile(samples, p)).toBe(Math.floor((p * n + 99) / 100));
      }
    }
  });

  it("AT-SUI-2 the percentile rejects bad input and never mutates, sorts, or aliases its input", () => {
    expect(() => percentile([], 50)).toThrow();
    for (const p of [0, -1, 100.0001, 101, NaN, Infinity, -Infinity]) expect(() => percentile([1], p)).toThrow();
    const input = [3, 1, 2];
    expect(percentile(input, 100)).toBe(3);
    expect(percentile(input, 0.0001)).toBe(1);
    expect(input).toEqual([3, 1, 2]);
    expect(percentile([5, 5, 5, 5], 99)).toBe(5);
    expect(percentile([-3, -1, -2], 50)).toBe(-2);
    expect(Object.is(percentile([0], 50), 0)).toBe(true);
  });

  it("AT-SUI-3 deps and callers draw 100 distinct names each, the two sets are disjoint, and every name is a function", async () => {
    const { draw, dbPath } = await getDrawFixture();
    expect(draw.deps.length).toBe(100);
    expect(draw.callers.length).toBe(100);
    expect(new Set(draw.deps).size).toBe(100);
    expect(new Set(draw.callers).size).toBe(100);
    expect(draw.deps.filter((name) => draw.callers.includes(name))).toEqual([]);
    const db = new Database(dbPath, { readonly: true });
    try {
      const known = new Set((db.prepare("SELECT name FROM nodes WHERE type = 'function'").all() as { name: string }[]).map((row) => row.name));
      for (const name of [...draw.deps, ...draw.callers, ...draw.path.flat()]) expect(known.has(name)).toBe(true);
    } finally {
      db.close();
    }
  }, TIMEOUT);

  it("AT-SUI-4 the path draw has 20 samples and no pair has equal endpoints", async () => {
    const { draw } = await getDrawFixture();
    expect(draw.path.length).toBe(20);
    for (const [from, to] of draw.path) expect(from).not.toBe(to);
  }, TIMEOUT);

  it("AT-SUI-5 the drawn deps names all return a result; the drawn callers names mostly do (the query reaches real rows)", async () => {
    const { draw, dbPath } = await getDrawFixture();
    const db = new Database(dbPath, { readonly: true });
    try {
      const deps = draw.deps.map((name) => runDeps(db, name, false));
      expect(deps.every((result) => result.exitCode === 0 && result.output.length > 0)).toBe(true);
      const callers = draw.callers.map((name) => runCallers(db, name));
      expect(callers.filter((result) => result.exitCode === 0).length).toBeGreaterThanOrEqual(50);
    } finally {
      db.close();
    }
  }, TIMEOUT);

  it("AT-SUI-6 a throwing query rejects with the original error and leaves the database unlocked", async () => {
    const root = scratch();
    const project = join(root, "project");
    generateProject(project, { files: 2 });
    const dbPath = join(root, "graph.db");
    let calls = 0;
    const queries: SuiteQueries = {
      ...NOOP,
      path: () => {
        calls += 1;
        if (calls === 3) throw new Error("boom at path call 3");
        return undefined;
      },
    };
    const result = await capture(() => runSuite(project, { dbPath, queries }));
    expect(result.error?.message).toBe("boom at path call 3");
    const db = new Database(dbPath);
    try {
      db.exec("BEGIN EXCLUSIVE; COMMIT;");
      expect(checkIndexes(dbPath).missing).toEqual([]);
    } finally {
      db.close();
    }
  }, TIMEOUT);

  defect("DEFECT AT-SUI-7 [Review A B1] the path benchmark draws 20 distinct pairs", async () => {
    const { draw } = await getDrawFixture();
    const distinct = new Set(draw.path.map((pair) => JSON.stringify(pair)));
    // At 510494a: 11 distinct pairs. suite.ts:103 takes 20 names for 20 pairs, and 20 pairs need 40.
    expect(distinct.size).toBe(20);
  }, TIMEOUT);

  defect("DEFECT AT-SUI-8 the path benchmark walks at least one reachable pair", async () => {
    const { draw, dbPath } = await getDrawFixture();
    const db = new Database(dbPath, { readonly: true });
    try {
      const found = draw.path.filter(([from, to]) => runPath(db, from, to).exitCode === 0);
      // At 510494a: 0 of 20 drawn pairs have a path, so the benchmark never times a found route.
      expect(found.length).toBeGreaterThanOrEqual(1);
    } finally {
      db.close();
    }
  }, TIMEOUT);

  defect("DEFECT AT-SUI-9 a 16-file project still draws more than one callers name", async () => {
    const root = scratch();
    const project = join(root, "project");
    generateProject(project, { files: 16 });
    const callers: string[] = [];
    const queries: SuiteQueries = { ...NOOP, callers: (_db, name) => void callers.push(name) };
    await capture(() => runSuite(project, { dbPath: join(root, "g.db"), queries }));
    // At 510494a: 96 functions give picked.slice(100, 200) = [], so 100 samples use one name.
    expect(new Set(callers).size).toBeGreaterThan(1);
  }, TIMEOUT);
});

// ---------------------------------------------------------------------------
// 5. Report
// ---------------------------------------------------------------------------

describe("AT-REP report", () => {
  it("AT-REP-1 the timestamp keeps the spec shape for edge instants and drops milliseconds without rounding", () => {
    const shape = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;
    const cases: [string, string][] = [
      ["1970-01-01T00:00:00.000Z", "1970-01-01T00-00-00Z"],
      ["2024-02-29T23:59:59.999Z", "2024-02-29T23-59-59Z"],
      ["2026-12-31T23:59:59.001Z", "2026-12-31T23-59-59Z"],
      ["9999-12-31T23:59:59.999Z", "9999-12-31T23-59-59Z"],
      ["2026-01-01T00:00:00.000Z", "2026-01-01T00-00-00Z"],
    ];
    for (const [iso, expected] of cases) {
      const text = formatTimestamp(new Date(iso));
      expect(text).toBe(expected);
      expect(shape.test(text)).toBe(true);
    }
    expect(() => formatTimestamp(new Date(NaN))).toThrow(RangeError);
  });

  it("AT-REP-2 a report built from empty and single-row data holds exactly the 11 keys and survives a JSON round trip", () => {
    const report = buildReport({
      metrics: metricsOf(0),
      fileCount: 1,
      startupExcludedMs: 0,
      totalDurationMs: 0,
      baseline: {},
      indexes: { missing: [], present: [] },
      sizeReceipt: { beforeBytes: 1, afterBytes: 1, ratio: 1 },
      now: FIXED,
    });
    expect(Object.keys(report).sort()).toEqual([
      "baseline", "bunVersion", "date", "fileCount", "host", "indexes", "metrics", "seed", "sizeReceipt", "startupExcludedMs", "totalDurationMs",
    ]);
    expect(report.seed).toBe(BENCHMARK_SEED);
    expect(report.date).toBe(FIXED.toISOString());
    expect(report.bunVersion).toBe(Bun.version);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    const single = buildReport({ ...{ metrics: metricsOf(1), fileCount: 1, startupExcludedMs: 1, totalDurationMs: 1 }, baseline: { state: "missing" }, indexes: { missing: ["idx_edges_source_target"], present: ["a"] }, sizeReceipt: { beforeBytes: 2, afterBytes: 3, ratio: 1.5 }, now: FIXED });
    expect(single.indexes).toEqual({ missing: ["idx_edges_source_target"], present: ["a"] });
  });

  it("AT-REP-3 writeReport creates nested directories, replaces a longer file fully, and ends with a newline", () => {
    const root = scratch();
    const target = join(root, "a", "b", "c", "report.json");
    const report = buildReport({
      metrics: metricsOf(1), fileCount: 1, startupExcludedMs: 0, totalDurationMs: 0, baseline: {},
      indexes: { missing: [], present: [] }, sizeReceipt: { beforeBytes: 1, afterBytes: 1, ratio: 1 }, now: FIXED,
    });
    writeReport(report, target);
    expect(readFileSync(target, "utf8").endsWith("}\n")).toBe(true);
    writeFileSync(target, "x".repeat(100_000));
    writeReport(report, target);
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(report);
  });

  it("AT-REP-4 writeReport throws for a directory target and for a file in the parent chain", () => {
    const root = scratch();
    const report = buildReport({
      metrics: metricsOf(1), fileCount: 1, startupExcludedMs: 0, totalDurationMs: 0, baseline: {},
      indexes: { missing: [], present: [] }, sizeReceipt: { beforeBytes: 1, afterBytes: 1, ratio: 1 }, now: FIXED,
    });
    mkdirSync(join(root, "dir"));
    expect(() => writeReport(report, join(root, "dir"))).toThrow();
    writeFileSync(join(root, "file"), "keep");
    expect(() => writeReport(report, join(root, "file", "sub", "r.json"))).toThrow();
    expect(readFileSync(join(root, "file"), "utf8")).toBe("keep");
  });

  it.skipIf(IS_ROOT)("AT-REP-5 writeReport throws for a read-only file and a read-only directory and changes neither", () => {
    const root = scratch();
    const report = buildReport({
      metrics: metricsOf(1), fileCount: 1, startupExcludedMs: 0, totalDurationMs: 0, baseline: {},
      indexes: { missing: [], present: [] }, sizeReceipt: { beforeBytes: 1, afterBytes: 1, ratio: 1 }, now: FIXED,
    });
    const file = join(root, "ro.json");
    writeFileSync(file, "old");
    chmodSync(file, 0o444);
    expect(() => writeReport(report, file)).toThrow();
    expect(readFileSync(file, "utf8")).toBe("old");
    const dir = join(root, "rodir");
    mkdirSync(dir);
    chmodSync(dir, 0o555);
    try {
      expect(() => writeReport(report, join(dir, "r.json"))).toThrow();
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  it("AT-REP-6 checkIndexes on an empty schema lists the required index as missing and creates no side files", () => {
    const root = scratch();
    const path = join(root, "empty.db");
    const db = new Database(path);
    db.exec("CREATE TABLE t(a)");
    db.close();
    const before = sha256(path);
    const mtime = statSync(path).mtimeMs;
    expect(checkIndexes(path)).toEqual({ missing: ["idx_edges_source_target"], present: [] });
    expect(sha256(path)).toBe(before);
    expect(statSync(path).mtimeMs).toBe(mtime);
    expect(readdirSync(root).sort()).toEqual(["empty.db"]);
  });

  it("AT-REP-7 checkIndexes sorts the present list and leaves out automatic indexes", () => {
    const path = join(scratch(), "idx.db");
    const db = new Database(path);
    db.exec("CREATE TABLE t(a UNIQUE, b, c)");
    db.exec("CREATE INDEX z_last ON t(b)");
    db.exec("CREATE INDEX idx_edges_source_target ON t(c)");
    db.exec("CREATE INDEX a_first ON t(c, b)");
    db.close();
    const result = checkIndexes(path);
    expect(result.present).toEqual(["a_first", "idx_edges_source_target", "z_last"]);
    expect(result.missing).toEqual([]);
  });

  it("AT-REP-8 checkIndexes throws for a missing path, a garbage file, and a directory, and never creates the missing path", () => {
    const root = scratch();
    const missing = join(root, "nope.db");
    expect(() => checkIndexes(missing)).toThrow();
    expect(existsSync(missing)).toBe(false);
    const garbage = join(root, "garbage.db");
    writeFileSync(garbage, "this is not a sqlite database at all, just a long line of text".repeat(10));
    expect(() => checkIndexes(garbage)).toThrow();
    expect(() => checkIndexes(root)).toThrow();
    expect(readdirSync(root).sort()).toEqual(["garbage.db"]);
  });

  it("AT-REP-9 the size receipt is consistent, leaves the source untouched, and removes its scratch directory", async () => {
    const source = await getSmallDb();
    const before = sha256(source);
    const receipt = await withTmp((tmp) => {
      const result = measureSizeReceipt(source);
      expect(leftovers(tmp)).toEqual([]);
      return result;
    });
    expect(sha256(source)).toBe(before);
    expect(receipt.afterBytes).toBeGreaterThanOrEqual(receipt.beforeBytes);
    expect(receipt.ratio).toBe(receipt.afterBytes / receipt.beforeBytes);
    expect(Number.isFinite(receipt.ratio)).toBe(true);
    expect(receipt.beforeBytes % 4096).toBe(0);
  }, TIMEOUT);

  it("AT-REP-10 the size receipt works when the index is already absent and gives the same bytes as with the index", async () => {
    const source = await getSmallDb();
    const copy = join(scratch(), "noindex.db");
    writeFileSync(copy, readFileSync(source));
    const db = new Database(copy);
    db.exec("DROP INDEX idx_edges_source_target");
    db.close();
    const withIndex = measureSizeReceipt(source);
    const without = measureSizeReceipt(copy);
    expect(without).toEqual(withIndex);
  }, TIMEOUT);

  it("AT-REP-11 the size receipt throws for a missing path and for a database with no edges table, and cleans up in both", async () => {
    await withTmp((tmp) => {
      expect(() => measureSizeReceipt(join(tmp, "absent.db"))).toThrow();
      expect(leftovers(tmp)).toEqual([]);
      const bare = join(tmp, "bare.db");
      const db = new Database(bare);
      db.exec("CREATE TABLE nodes(id)");
      db.close();
      expect(() => measureSizeReceipt(bare)).toThrow();
      expect(leftovers(tmp)).toEqual([]);
      expect(readdirSync(tmp).sort()).toEqual(["bare.db"]);
    });
  });
});

// ---------------------------------------------------------------------------
// 6. Verb: arguments, paths, baseline files, cleanup, concurrency (in process)
// ---------------------------------------------------------------------------

describe("AT-VRB verb edge cases", () => {
  it("AT-VRB-1 every invalid --files value rejects with a Usage error before any directory or file exists", async () => {
    await withTmp(async (tmp) => {
      for (const files of [0, -1, -0.5, 1.5, NaN, Infinity, -Infinity, 2 ** 53, 2 ** 53 + 2, "5" as unknown as number]) {
        const root = scratch();
        const result = await runVerb({ files }, { root });
        expect(result.error?.message.startsWith("Usage")).toBe(true);
        expect(readdirSync(root)).toEqual([]);
        expect(leftovers(tmp)).toEqual([]);
      }
    });
  });

  it("AT-VRB-2 one file and two files run end to end with the real queries and give finite, ordered metrics", async () => {
    await withTmp(async (tmp) => {
      for (const files of [1, 2]) {
        const root = scratch();
        const result = await runVerb({ files }, { root, queries: undefined });
        expect(result.error).toBeUndefined();
        const { exitCode, report } = result.value!;
        expect(exitCode).toBe(0);
        expect(report.fileCount).toBe(files);
        expect(report.indexes.missing).toEqual([]);
        for (const name of ["deps", "callers", "path"] as const) {
          const metric = report.metrics[name];
          expect(Number.isFinite(metric.p50) && metric.p50 >= 0).toBe(true);
          expect(metric.p50 <= metric.p95 && metric.p95 <= metric.p99).toBe(true);
        }
        expect(report.metrics.deps.samples).toBe(100);
        expect(report.metrics.callers.samples).toBe(100);
        expect(report.metrics.path.samples).toBe(20);
        expect(leftovers(tmp)).toEqual([]);
      }
    });
  }, TIMEOUT);

  it("AT-VRB-3 a relative --output resolves against the root, not against the process directory", async () => {
    await withTmp(async () => {
      const root = scratch();
      const relative = join("deep", "er", "report.json");
      const result = await runVerb({ files: 1, output: relative }, { root });
      expect(result.error).toBeUndefined();
      expect(result.value!.reportPath).toBe(join(root, relative));
      expect(JSON.parse(readFileSync(join(root, relative), "utf8")).fileCount).toBe(1);
      expect(existsSync(join(process.cwd(), relative))).toBe(false);
      expect(readdirSync(root).sort()).toEqual(["deep"]);
    });
  }, TIMEOUT);

  it("AT-VRB-4 an absolute --output outside the root is honored and the root gets no report", async () => {
    await withTmp(async () => {
      const root = scratch();
      const elsewhere = join(scratch(), "x", "out.json");
      const result = await runVerb({ files: 1, output: elsewhere }, { root });
      expect(result.value!.reportPath).toBe(elsewhere);
      expect(existsSync(elsewhere)).toBe(true);
      expect(existsSync(join(root, "benchmark", "results"))).toBe(false);
    });
  }, TIMEOUT);

  it("AT-VRB-5 an --output that is a directory rejects after the run, writes nothing, and removes the temp project", async () => {
    await withTmp(async (tmp) => {
      const root = scratch();
      mkdirSync(join(root, "adir"));
      const baselinePath = putBaseline(root, JSON.stringify({ host: "h", date: "d", metrics: {} }));
      const before = readFileSync(baselinePath, "utf8");
      const result = await runVerb({ files: 1, output: "adir" }, { root });
      expect(result.error?.message).toMatch(/EISDIR/);
      expect(readdirSync(join(root, "adir"))).toEqual([]);
      expect(readFileSync(baselinePath, "utf8")).toBe(before);
      expect(leftovers(tmp)).toEqual([]);
    });
  }, TIMEOUT);

  it("AT-VRB-6 an --output below a regular file rejects and removes the temp project", async () => {
    await withTmp(async (tmp) => {
      const root = scratch();
      writeFileSync(join(root, "file.txt"), "keep");
      const result = await runVerb({ files: 1, output: "file.txt/out.json" }, { root });
      expect(result.error).toBeDefined();
      expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("keep");
      expect(leftovers(tmp)).toEqual([]);
    });
  }, TIMEOUT);

  it.skipIf(IS_ROOT)("AT-VRB-7 a read-only --output file rejects with EACCES and keeps its content", async () => {
    await withTmp(async (tmp) => {
      const root = scratch();
      const target = join(root, "ro.json");
      writeFileSync(target, "old");
      chmodSync(target, 0o444);
      const result = await runVerb({ files: 1, output: target }, { root });
      expect(result.error?.message).toMatch(/EACCES/);
      expect(readFileSync(target, "utf8")).toBe("old");
      expect(leftovers(tmp)).toEqual([]);
    });
  }, TIMEOUT);

  it("AT-VRB-8 a corrupt baseline rejects with a parse error, writes no report, keeps the file, and removes the temp project", async () => {
    await withTmp(async (tmp) => {
      for (const text of ["", '{"metrics": {', "﻿{}"]) {
        const root = scratch();
        const baselinePath = putBaseline(root, text);
        const result = await runVerb({ files: 1 }, { root });
        expect(result.error).toBeInstanceOf(SyntaxError);
        expect(existsSync(join(root, "benchmark", "results"))).toBe(false);
        expect(readFileSync(baselinePath, "utf8")).toBe(text);
        expect(leftovers(tmp)).toEqual([]);
      }
    });
  }, TIMEOUT);

  it("AT-VRB-9 baselines of the wrong shape exit 0 with 11 no-baseline entries, and prototype keys do not pollute", async () => {
    await withTmp(async () => {
      const shapes = [
        "[]", "{}", "5", '"x"', '{"metrics":"abc"}', '{"metrics":[]}', '{"metrics":{"deps":{"p50":"1"}}}',
        '{"metrics":{"__proto__":{"scan":{"durationMs":0}}}}', '{"metrics":{"constructor":{"durationMs":0}}}',
      ];
      for (const text of shapes) {
        const root = scratch();
        putBaseline(root, text);
        const result = await runVerb({ files: 1 }, { root });
        expect(result.error).toBeUndefined();
        expect(result.value!.exitCode).toBe(0);
        const comparisons = result.value!.report.baseline.comparisons as Comparison[];
        expect(comparisons.length).toBe(11);
        expect(comparisons.every((item) => item.status === "no-baseline")).toBe(true);
      }
      expect(({} as Record<string, unknown>).scan).toBeUndefined();
    });
  }, TIMEOUT);

  it("AT-VRB-10 a failing query rejects with its own error, leaves no temp directory, and writes neither report nor baseline", async () => {
    await withTmp(async (tmp) => {
      const root = scratch();
      const failing: SuiteQueries = { ...NOOP, stats: () => { throw new Error("stats exploded"); } };
      const result = await runVerb({ files: 1, updateBaseline: true }, { root, queries: failing });
      expect(result.error?.message).toBe("stats exploded");
      expect(existsSync(join(root, "benchmark"))).toBe(false);
      expect(leftovers(tmp)).toEqual([]);
    });
  }, TIMEOUT);

  it("AT-VRB-11 two runs at the same time with different roots finish with their own file counts and leave nothing behind", async () => {
    await withTmp(async (tmp) => {
      const rootA = scratch();
      const rootB = scratch();
      // One outer capture: two overlapping captures would restore console to each other's stubs.
      const both = await capture(() => Promise.all([
        runBenchmark({ files: 1 }, { now: FIXED, queries: NOOP, root: rootA }),
        runBenchmark({ files: 2 }, { now: FIXED, queries: NOOP, root: rootB }),
      ]));
      expect(both.error).toBeUndefined();
      const [a, b] = both.value!;
      expect(a.report.fileCount).toBe(1);
      expect(b.report.fileCount).toBe(2);
      expect(dirOfReport(a.reportPath)).toBe(join(rootA, "benchmark", "results"));
      expect(dirOfReport(b.reportPath)).toBe(join(rootB, "benchmark", "results"));
      expect(leftovers(tmp)).toEqual([]);
    });
  }, TIMEOUT);

  it("AT-VRB-12 a normal run leaves the repo's benchmark directory unchanged and puts only benchmark/results in the root", async () => {
    await withTmp(async () => {
      const repoBenchmark = join(REPO, "benchmark");
      const cwdBenchmark = join(process.cwd(), "benchmark");
      const snapshot = () => [repoBenchmark, cwdBenchmark].map((dir) => (existsSync(dir) ? readdirSync(dir).sort() : null));
      const before = snapshot();
      const root = scratch();
      const result = await runVerb({ files: 1 }, { root });
      expect(result.value!.exitCode).toBe(0);
      expect(snapshot()).toEqual(before);
      expect(existsSync(join(repoBenchmark, "baseline.json"))).toBe(false);
      expect(readdirSync(root)).toEqual(["benchmark"]);
      expect(readdirSync(join(root, "benchmark"))).toEqual(["results"]);
      expect(readdirSync(join(root, "benchmark", "results"))).toEqual(["2026-12-02T12-00-00Z.json"]);
    });
  }, TIMEOUT);

  defect("DEFECT AT-VRB-13 [Review A B2] startupExcludedMs reports a measured, positive startup time", async () => {
    await withTmp(async () => {
      const root = scratch();
      const result = await runVerb({ files: 1 }, { root });
      // The test process has run for far more than 0 ms before runBenchmark starts.
      expect(result.value!.report.startupExcludedMs).toBeGreaterThan(0);
    });
  }, TIMEOUT);

  defect("DEFECT AT-VRB-14 a failed report write leaves the baseline unchanged", async () => {
    await withTmp(async () => {
      const root = scratch();
      mkdirSync(join(root, "adir"));
      const result = await runVerb({ files: 1, updateBaseline: true, output: "adir" }, { root });
      expect(result.error).toBeDefined();
      // At 510494a verb.ts:42 writes the baseline before verb.ts:75 writes the report.
      expect(existsSync(join(root, "benchmark", "baseline.json"))).toBe(false);
    });
  }, TIMEOUT);

  defect("DEFECT AT-VRB-15 a baseline that compares nothing is not reported as within tolerance", async () => {
    await withTmp(async () => {
      const root = scratch();
      putBaseline(root, '{"metrics":{"deps":{"p50":"1"}}}');
      const result = await runVerb({ files: 1 }, { root });
      expect(result.value!.report.baseline.state).not.toBe("within-tolerance");
    });
  }, TIMEOUT);
});

/** Return the directory part of a report path. */
function dirOfReport(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

// ---------------------------------------------------------------------------
// 7. Verb with a counter clock: exact boundary through the real verb
// ---------------------------------------------------------------------------

describe("AT-CLK exit codes at the exact tolerance boundary through the verb", () => {
  /** Every timed section reads the counter twice, so every deps, callers, path, and stats value is exactly 1. */
  async function runWithBaseline(metrics: unknown, args: Parameters<typeof runBenchmark>[0] = { files: 1 }) {
    return withTmp(async (tmp) => {
      const root = scratch();
      putBaseline(root, JSON.stringify({ host: "h", date: "d", metrics }));
      const result = await withCounterClock(() => runVerb(args, { root }));
      expect(leftovers(tmp)).toEqual([]);
      return { result, root };
    });
  }

  it("AT-CLK-1 the counter clock gives every query metric exactly 1", async () => {
    const { result } = await runWithBaseline({});
    const metrics = result.value!.report.metrics;
    for (const name of ["deps", "callers", "path"] as const) {
      expect([metrics[name].p50, metrics[name].p95, metrics[name].p99]).toEqual([1, 1, 1]);
    }
    expect(metrics.stats.durationMs).toBe(1);
  }, TIMEOUT);

  it("AT-CLK-2 a baseline of exactly half the value (ratio 2.0) exits 0", async () => {
    const { result } = await runWithBaseline({ deps: { p50: 0.5 } });
    expect(result.value!.exitCode).toBe(0);
    const comparison = statusOf(result.value!.report.baseline.comparisons as Comparison[], "deps.p50");
    expect(comparison).toMatchObject({ status: "ok", ratio: 2, baseline: 0.5, value: 1 });
    expect(result.value!.report.baseline.state).toBe("within-tolerance");
    expect(result.stderr).toEqual([]);
  }, TIMEOUT);

  it("AT-CLK-3 a baseline one double below half the value (ratio above 2.0) exits 1 and names only that metric", async () => {
    const { result } = await runWithBaseline({ deps: { p50: nextDown(0.5) }, callers: { p50: 0.5 }, stats: { durationMs: 1 } });
    expect(result.value!.exitCode).toBe(1);
    const comparisons = result.value!.report.baseline.comparisons as Comparison[];
    expect(comparisons.filter((item) => item.status === "exceeded").map((item) => item.metric)).toEqual(["deps.p50"]);
    expect(result.stderr).toEqual(["deps.p50 exceeded"]);
    expect(result.value!.report.baseline.state).toBe("exceeded");
    expect(existsSync(result.value!.reportPath)).toBe(true);
  }, TIMEOUT);

  it("AT-CLK-4 two exceeded metrics give exit 1, two stderr lines, and a report with both marked", async () => {
    const { result } = await runWithBaseline({ stats: { durationMs: 0.3 }, path: { p99: 0.1 }, deps: { p95: 1 } });
    expect(result.value!.exitCode).toBe(1);
    expect(result.stderr.sort()).toEqual(["path.p99 exceeded", "stats.durationMs exceeded"]);
  }, TIMEOUT);

  it("AT-CLK-5 a zero baseline against a positive value exits 1 with an infinite ratio; equal zero would pass", async () => {
    const { result } = await runWithBaseline({ callers: { p95: 0 } });
    expect(result.value!.exitCode).toBe(1);
    expect(statusOf(result.value!.report.baseline.comparisons as Comparison[], "callers.p95").ratio).toBe(Infinity);
  }, TIMEOUT);

  it("AT-CLK-6 --update-baseline skips an exceeded comparison, exits 0, and stores the exact counter values", async () => {
    const { result, root } = await runWithBaseline({ deps: { p50: 1e-9 } }, { files: 1, updateBaseline: true });
    expect(result.value!.exitCode).toBe(0);
    expect(result.value!.report.baseline.state).toBe("updated");
    expect(result.stderr).toEqual([]);
    const stored = JSON.parse(readFileSync(join(root, "benchmark", "baseline.json"), "utf8")) as { metrics: Metrics };
    expect(stored.metrics.deps).toEqual({ p50: 1, p95: 1, p99: 1, samples: 100 });
    expect(stored.metrics.path).toEqual({ p50: 1, p95: 1, p99: 1, samples: 20 });
    expect(stored.metrics.stats.durationMs).toBe(1);
  }, TIMEOUT);

  it("AT-CLK-7 a comparison run leaves the baseline file byte-identical", async () => {
    const { root } = await runWithBaseline({ deps: { p50: 0.5 } });
    const text = readFileSync(join(root, "benchmark", "baseline.json"), "utf8");
    expect(JSON.parse(text)).toEqual({ host: "h", date: "d", metrics: { deps: { p50: 0.5 } } });
  }, TIMEOUT);
});

// ---------------------------------------------------------------------------
// 8. Parser edge cases
// ---------------------------------------------------------------------------

describe("AT-CLI parser", () => {
  const reject: string[][] = [
    ["--files", "007"], ["--files", "+5"], ["--files", "5.0"], ["--files", " 5"], ["--files", "5 "],
    ["--files", "٣"], ["--files", "1_000"], ["--files", "0x10"], ["--files", "Infinity"], ["--files", "NaN"],
    ["--files", "9007199254740992"], ["--files", "99999999999999999999"], ["--files", "--output"],
    ["--output", "--files"], ["--output", "-"], ["--output"], ["--files"],
    ["--update-baseline", "--update-baseline"], ["--update-baseline=true"], ["--Files", "5"], ["-f", "5"], ["--"],
    ["--files", "5", "extra"], ["--update-baseline", "extra"], ["--output", "a", "b"],
    ["--files", "5", "--update-baseline", "--bogus"],
  ];
  for (const flags of reject) {
    it(`AT-CLI-1 rejects ${JSON.stringify(flags)} with a Usage error that carries the usage line`, () => {
      let error: Error | undefined;
      try {
        parseBenchmarkArgs(flags);
      } catch (caught) {
        error = caught as Error;
      }
      expect(error).toBeDefined();
      expect(error!.message.startsWith("Usage")).toBe(true);
      expect(error!.message).toContain(BENCHMARK_USAGE);
    });
  }

  it("AT-CLI-2 accepts the documented edge values and keeps --output text raw", () => {
    expect(parseBenchmarkArgs([])).toEqual({ output: undefined, updateBaseline: false, files: undefined });
    expect(parseBenchmarkArgs(["--files", "1"]).files).toBe(1);
    expect(parseBenchmarkArgs(["--files", "9007199254740991"]).files).toBe(Number.MAX_SAFE_INTEGER);
    for (const output of ["./-x.json", "with space.json", "日本.json", "~/r.json", "a/../b.json", "/abs/path.json"]) {
      expect(parseBenchmarkArgs(["--output", output]).output).toBe(output);
    }
    const flags = ["--update-baseline", "--files", "3", "--output", "o.json"];
    expect(parseBenchmarkArgs(flags)).toEqual(parseBenchmarkArgs([flags[3]!, flags[4]!, flags[1]!, flags[2]!, flags[0]!]));
  });

  defect("DEFECT AT-CLI-3 an empty --output value is a usage error", () => {
    // At 510494a the parser accepts "", and verb.ts:72 treats "" as absent, so the run writes to the default path.
    expect(() => parseBenchmarkArgs(["--output", ""])).toThrow(/^Usage/);
  });
});

// ---------------------------------------------------------------------------
// 9. Real processes: exit codes and side effects
// ---------------------------------------------------------------------------

describe("AT-PROC real process exit codes", () => {
  interface Spawned {
    code: number;
    stdout: string;
    stderr: string;
  }

  async function spawnVerb(cwd: string, tmp: string, ...args: string[]): Promise<Spawned> {
    const child = Bun.spawn([process.execPath, ENTRY, "benchmark", ...args], {
      cwd,
      env: { ...process.env, TMPDIR: tmp },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code: await child.exited, stdout, stderr };
  }

  it("AT-PROC-1 R3: a bad flag next to valid ones exits 2, prints a Usage line, and creates nothing in the directory", async () => {
    const tmp = scratch();
    const cwd = scratch();
    for (const args of [
      ["--update-baseline", "--files", "0"],
      ["--files", "1", "--update-baseline", "--bogus"],
      ["--files", "007"],
      ["--output", "-"],
      ["--files", "9007199254740992"],
    ]) {
      const run = await spawnVerb(cwd, tmp, ...args);
      expect(run.code).toBe(2);
      expect(run.stderr.startsWith("Usage")).toBe(true);
      expect(run.stdout).toBe("");
      expect(readdirSync(cwd)).toEqual([]);
      expect(leftovers(tmp)).toEqual([]);
    }
  }, TIMEOUT);

  it("AT-PROC-2 a corrupt baseline exits 4 (runtime error), never 0 or 1, and writes no report", async () => {
    const tmp = scratch();
    const cwd = scratch();
    putBaseline(cwd, "");
    const run = await spawnVerb(cwd, tmp, "--files", "1");
    expect(run.code).toBe(4);
    expect(run.stderr.length).toBeGreaterThan(0);
    expect(existsSync(join(cwd, "benchmark", "results"))).toBe(false);
    expect(leftovers(tmp)).toEqual([]);
  }, TIMEOUT);

  it("AT-PROC-3 a regression exits 1, names the metric on stderr, and still writes the --output report", async () => {
    const tmp = scratch();
    const cwd = scratch();
    putBaseline(cwd, JSON.stringify({ host: "h", date: "d", metrics: { scan: { durationMs: 1e-9 } } }));
    const output = join(cwd, "r.json");
    const run = await spawnVerb(cwd, tmp, "--files", "1", "--output", output);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("scan.durationMs exceeded");
    const report = JSON.parse(readFileSync(output, "utf8")) as { baseline: { state: string } };
    expect(report.baseline.state).toBe("exceeded");
    expect(leftovers(tmp)).toEqual([]);
  }, TIMEOUT);

  it("AT-PROC-4 an --output directory exits 4 after the run and leaves no temp directory", async () => {
    const tmp = scratch();
    const cwd = scratch();
    mkdirSync(join(cwd, "adir"));
    const run = await spawnVerb(cwd, tmp, "--files", "1", "--output", "adir");
    expect(run.code).toBe(4);
    expect(run.stderr).toContain("EISDIR");
    expect(leftovers(tmp)).toEqual([]);
  }, TIMEOUT);

  it("AT-PROC-5 a plain run exits 0, states the missing baseline, and writes one report with the 11 keys under cwd", async () => {
    const tmp = scratch();
    const cwd = scratch();
    const run = await spawnVerb(cwd, tmp, "--files", "1");
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("baseline is missing");
    const reports = readdirSync(join(cwd, "benchmark", "results"));
    expect(reports.length).toBe(1);
    expect(reports[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.json$/);
    const report = JSON.parse(readFileSync(join(cwd, "benchmark", "results", reports[0]!), "utf8")) as Record<string, unknown>;
    expect(Object.keys(report).length).toBe(11);
    expect(existsSync(join(cwd, "benchmark", "baseline.json"))).toBe(false);
    expect(leftovers(tmp)).toEqual([]);
  }, TIMEOUT);

  defect("DEFECT AT-PROC-6 a corrupt baseline message names the baseline file", async () => {
    const tmp = scratch();
    const cwd = scratch();
    putBaseline(cwd, '{"metrics": {');
    const run = await spawnVerb(cwd, tmp, "--files", "1");
    expect(run.code).toBe(4);
    // At 510494a stderr is the bare text "JSON Parse error: Expected '}'".
    expect(run.stderr).toContain("baseline.json");
  }, TIMEOUT);
});
