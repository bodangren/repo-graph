import { afterAll, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  compareMetrics, readBaseline,
  type Comparison, type Metrics,
} from "/home/daniebo/Desktop/repo-graph/benchmark/baseline";
import { generateProject } from "/home/daniebo/Desktop/repo-graph/benchmark/generator";
import { runSuite, type SuiteQueries } from "/home/daniebo/Desktop/repo-graph/benchmark/suite";
import { runBenchmark } from "/home/daniebo/Desktop/repo-graph/benchmark/verb";
import { runCallers, runDeps, runPath, runStats } from "/home/daniebo/Desktop/repo-graph/graphing-tools/commands";

/**
 * Adversarial tests, round 2, for the benchmark modules.
 *
 * Track: query_performance_benchmarks_20260528. Audited HEAD: 2823239.
 * Role: adversarial-testing r2 (Phase 3 — Green).
 *
 * Scope: the fixes of round 1. F1 (20 distinct path pairs), F2 (measured
 * startup), F3 (reachable pairs), and the new baseline checks in readBaseline
 * and compareMetrics. Every live test passes at 2823239 and fails on a mutant
 * that undoes its fix (see the mutation receipt in the r2 result JSON).
 *
 * Run (light, safe in the full suite):
 *   bun test measure/runs/query_performance_benchmarks_20260528/adversarial-tests/benchmark-adversarial-r2.test.ts
 * Run with the defect tests (they FAIL at 2823239 on purpose):
 *   RG_ADVERSARIAL_R2_DEFECTS=1 bun test <same path>
 *
 * Adoption: the imports use absolute paths. When the file moves into
 * `benchmark/`, replace the prefix `/home/daniebo/Desktop/repo-graph/benchmark/`
 * with `./`, replace `/home/daniebo/Desktop/repo-graph/graphing-tools/` with
 * `../graphing-tools/`, and set REPO to `join(import.meta.dir, "..")`.
 *
 * Rules kept: no wall-clock reads, no sleeps, no timer-based assertions. The
 * startup test reads a counter clock (a spy on the global clock). The process
 * test asserts only "finite and above 0".
 */

const REPO = "/home/daniebo/Desktop/repo-graph";
const ENTRY = join(REPO, "graphing-tools", "repo-graph.ts");
const DEFECTS = process.env.RG_ADVERSARIAL_R2_DEFECTS === "1";
const defect = DEFECTS ? it : it.skip;
const TIMEOUT = 240_000;
const FIXED = new Date("2026-12-03T12:00:00.000Z");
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
  const dir = mkdtempSync(join(REAL_TMP, "rg-adv2-"));
  scratchDirs.push(dir);
  return dir;
}

/** Run `fn` with console output captured; keep the thrown error instead of throwing. */
async function capture<T>(fn: () => Promise<T>): Promise<{ value?: T; error?: Error; stdout: string[]; stderr: string[] }> {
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

const NOOP: SuiteQueries = { deps: () => ({}), callers: () => ({}), path: () => ({}), stats: () => ({}) };

interface Call {
  kind: "deps" | "callers" | "path";
  args: string[];
  exitCode: number;
}

/** Real queries that record each call with its exit code. */
function recorder(): { calls: Call[]; queries: SuiteQueries } {
  const calls: Call[] = [];
  const queries: SuiteQueries = {
    deps: (db, name) => {
      const result = runDeps(db, name, false);
      calls.push({ kind: "deps", args: [name], exitCode: result.exitCode });
      return result;
    },
    callers: (db, name) => {
      const result = runCallers(db, name);
      calls.push({ kind: "callers", args: [name], exitCode: result.exitCode });
      return result;
    },
    path: (db, from, to) => {
      const result = runPath(db, from, to);
      calls.push({ kind: "path", args: [from, to], exitCode: result.exitCode });
      return result;
    },
    stats: (db) => runStats(db),
  };
  return { calls, queries };
}

let dbCounter = 0;

/** Run the suite with real recording queries and return every call. */
async function drawOn(projectDir: string, seed: number | undefined): Promise<Call[]> {
  return (await drawWithStartup(projectDir, seed)).calls;
}

/** Like `drawOn`, and keep the startup figure that `runSuite` returns without an entry reading. */
async function drawWithStartup(projectDir: string, seed: number | undefined): Promise<{ calls: Call[]; startupExcludedMs: number }> {
  const { calls, queries } = recorder();
  const result = await runSuite(projectDir, { dbPath: join(scratch(), `g${dbCounter++}.db`), seed, queries });
  return { calls, startupExcludedMs: result.startupExcludedMs };
}

function pathCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.kind === "path");
}

function pairKey(call: Call): string {
  return call.args.join(">");
}

function metricsOf(value: number): Metrics {
  return {
    scan: { durationMs: value },
    deps: { p50: value, p95: value, p99: value, samples: 100 },
    callers: { p50: value, p95: value, p99: value, samples: 100 },
    path: { p50: value, p95: value, p99: value, samples: 20 },
    stats: { durationMs: value },
  };
}

function statusOf(list: Comparison[], name: string): Comparison {
  const found = list.find((item) => item.metric === name);
  if (!found) throw new Error(`no comparison named ${name}`);
  return found;
}

/** A complete baseline text where the metric `name` holds the raw JSON text `raw`. Other metrics hold 1000. */
function baselineText(name: (typeof NAMES)[number], raw: string): string {
  const value = (metric: string) => (metric === name ? raw : "1000");
  return `{"host":"h","date":"d","metrics":{"scan":{"durationMs":${value("scan.durationMs")}},`
    + `"deps":{"p50":${value("deps.p50")},"p95":${value("deps.p95")},"p99":${value("deps.p99")},"samples":100},`
    + `"callers":{"p50":${value("callers.p50")},"p95":${value("callers.p95")},"p99":${value("callers.p99")},"samples":100},`
    + `"path":{"p50":${value("path.p50")},"p95":${value("path.p95")},"p99":${value("path.p99")},"samples":20},`
    + `"stats":{"durationMs":${value("stats.durationMs")}}}}`;
}

/** Write `<root>/benchmark/baseline.json` and return the root. */
function rootWithBaseline(text: string): string {
  const root = scratch();
  mkdirSync(join(root, "benchmark"), { recursive: true });
  writeFileSync(join(root, "benchmark", "baseline.json"), text);
  return root;
}

/** Write a project of hand-made files: file name to function names. */
function handProject(files: Record<string, string[]>): string {
  const dir = scratch();
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ESNext", module: "ESNext", strict: true }, include: ["src/**/*.ts"] }));
  for (const [file, names] of Object.entries(files)) {
    writeFileSync(join(dir, "src", file), names.map((name) => `export function ${name}(): number { return 1; }\n`).join(""));
  }
  return dir;
}

function readThrows(root: string): Error {
  try {
    readBaseline(root);
  } catch (error) {
    return error as Error;
  }
  throw new Error("readBaseline did not throw");
}

// ---------------------------------------------------------------------------
// 1. Path pair draw (F1, F3) and determinism
// ---------------------------------------------------------------------------

describe("R2-DRAW path pairs, found routes, determinism", () => {
  const COUNTS = [1, 2, 3, 10, 19, 20, 21, 40];
  const SEEDS: Array<number | undefined> = [undefined, 0, 7, Number.NaN];

  for (const files of COUNTS) {
    it(`R2-DRAW-1 ${files} files: 20 samples over min(20, files) distinct evaluate_i to value_i pairs that all have a route`, async () => {
      const project = join(scratch(), "project");
      generateProject(project, { files });
      const bySeed = new Map<number | undefined, Call[]>();
      // The generator makes 6 functions per file. The suite draws min(240, 6 * files) names.
      // deps takes the first 100. callers takes picks 100 to 199, or every pick when there are none.
      const picked = Math.min(240, 6 * files);
      const expectedDeps = Math.min(100, picked);
      const expectedCallers = picked > 100 ? Math.min(100, picked - 100) : picked;
      for (const seed of SEEDS) {
        const { calls, startupExcludedMs } = await drawWithStartup(project, seed);
        bySeed.set(seed, calls);
        // Without an entry reading, runSuite reports the reading at scan start: finite and above 0.
        expect(Number.isFinite(startupExcludedMs)).toBe(true);
        expect(startupExcludedMs > 0).toBe(true);
        expect(new Set(calls.filter((call) => call.kind === "deps").map((call) => call.args[0])).size).toBe(expectedDeps);
        expect(new Set(calls.filter((call) => call.kind === "callers").map((call) => call.args[0])).size).toBe(expectedCallers);
        // With fewer names than samples, the samples cycle through the names in draw order.
        for (const kind of ["deps", "callers"] as const) {
          const names = calls.filter((call) => call.kind === kind).map((call) => call.args[0]);
          const distinct = kind === "deps" ? expectedDeps : expectedCallers;
          names.forEach((name, index) => expect(name).toBe(names[index % distinct]));
        }
        const path = pathCalls(calls);
        expect(path.length).toBe(20);
        expect(new Set(path.map(pairKey)).size).toBe(Math.min(20, files));
        for (const call of path) {
          const from = /^evaluate(\d+)$/.exec(call.args[0]!);
          const to = /^value(\d+)$/.exec(call.args[1]!);
          expect(from).not.toBeNull();
          expect(to).not.toBeNull();
          expect(from![1]).toBe(to![1]);
          expect(Number(from![1]) < files).toBe(true);
          expect(call.exitCode).toBe(0);
        }
        if (files < 20) {
          // Fewer than 20 pairs exist: the 20 samples cycle through the pairs in draw order.
          path.forEach((call, index) => expect(pairKey(call)).toBe(pairKey(path[index % files]!)));
        }
        expect(calls.filter((call) => call.kind === "deps").length).toBe(100);
        expect(calls.filter((call) => call.kind === "callers").length).toBe(100);
      }
      // NaN reads as seed 0 (state >>> 0), so both seeds draw the same calls.
      expect(bySeed.get(Number.NaN)).toEqual(bySeed.get(0));
    }, TIMEOUT);
  }

  it("R2-DRAW-2 the default 500 files draw 20 distinct pairs and every pair has a route", async () => {
    const project = join(scratch(), "project");
    generateProject(project, { files: 500 });
    const path = pathCalls(await drawOn(project, undefined));
    expect(path.length).toBe(20);
    expect(new Set(path.map(pairKey)).size).toBe(20);
    expect(path.every((call) => call.exitCode === 0)).toBe(true);
  }, TIMEOUT);

  it("R2-DRAW-3 different seeds draw different pair sets, and every set is 20 distinct reachable pairs", async () => {
    const project = join(scratch(), "project");
    generateProject(project, { files: 120 });
    const sets = new Set<string>();
    for (const seed of [0, 1, 7, 12345]) {
      const path = pathCalls(await drawOn(project, seed));
      expect(new Set(path.map(pairKey)).size).toBe(20);
      expect(path.every((call) => call.exitCode === 0)).toBe(true);
      sets.add(path.map(pairKey).sort().join("|"));
    }
    expect(sets.size).toBeGreaterThanOrEqual(3);
  }, TIMEOUT);

  it("R2-DRAW-4 two runs with one seed make the same calls in the same order for deps, callers, and path", async () => {
    const project = join(scratch(), "project");
    generateProject(project, { files: 120 });
    const first = await drawOn(project, 7);
    const second = await drawOn(project, 7);
    expect(second.map((call) => [call.kind, ...call.args, call.exitCode])).toEqual(
      first.map((call) => [call.kind, ...call.args, call.exitCode]),
    );
  }, TIMEOUT);
});

describe("R2-DRAW hand-made projects", () => {
  it("R2-DRAW-5 a value function without an evaluate partner is never drawn, and the other pairs stay distinct and reachable", async () => {
    const names: string[] = [];
    for (let i = 0; i < 20; i++) names.push(`value${i}`, `evaluate${i}`);
    // The hand-made functions do not call each other, so this test checks names and not routes.
    const dir = handProject({ "a.ts": [...names, "value99"] });
    const { calls, queries } = recorder();
    await capture(() => runSuite(dir, { dbPath: join(scratch(), "g.db"), queries }));
    const path = pathCalls(calls);
    expect(path.length).toBe(20);
    expect(new Set(path.map(pairKey)).size).toBe(20);
    for (const call of path) {
      expect(call.args[0]).toMatch(/^evaluate\d+$/);
      expect(call.args[0]).not.toBe("evaluate99");
      expect(call.args[1]).not.toBe("value99");
    }
  }, TIMEOUT);
});

// ---------------------------------------------------------------------------
// 2. Startup figure (F2)
// ---------------------------------------------------------------------------

describe("R2-START startupExcludedMs", () => {
  it("R2-START-1 the report carries the clock reading taken at verb entry, before the project is generated", async () => {
    const root = scratch();
    let tick = 0;
    const spy = spyOn(performance, "now").mockImplementation(() => ++tick);
    let result: Awaited<ReturnType<typeof runBenchmark>> | undefined;
    let first: number | undefined;
    try {
      const captured = await capture(() => runBenchmark({ files: 1, output: join(root, "r.json") }, { root, now: FIXED, queries: NOOP }));
      expect(captured.error).toBeUndefined();
      result = captured.value;
      first = spy.mock.results[0]!.value as number;
    } finally {
      spy.mockRestore();
    }
    expect(first).toBe(1);
    expect(result!.report.startupExcludedMs).toBe(first!);
    expect(result!.report.totalDurationMs > 0).toBe(true);
  }, TIMEOUT);

  it("R2-START-2 a real process reports a finite startup above 0 and a finite total above 0, at several file counts", async () => {
    for (const files of ["1", "3"]) {
      const cwd = scratch();
      const tmp = scratch();
      const output = join(cwd, `r-${files}.json`);
      const child = Bun.spawn([process.execPath, ENTRY, "benchmark", "--files", files, "--output", output], {
        cwd,
        env: { ...process.env, TMPDIR: tmp },
        stdout: "pipe",
        stderr: "pipe",
      });
      await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(await child.exited).toBe(0);
      const report = JSON.parse(readFileSync(output, "utf8")) as { startupExcludedMs: number; totalDurationMs: number; fileCount: number };
      expect(report.fileCount).toBe(Number(files));
      expect(Number.isFinite(report.startupExcludedMs)).toBe(true);
      expect(report.startupExcludedMs > 0).toBe(true);
      expect(Number.isFinite(report.totalDurationMs)).toBe(true);
      expect(report.totalDurationMs > 0).toBe(true);
      expect(readdirSync(tmp).filter((name) => name.startsWith("rg-bench-"))).toEqual([]);
    }
  }, TIMEOUT);
});

// ---------------------------------------------------------------------------
// 3. Baseline validation edge values
// ---------------------------------------------------------------------------

describe("R2-BASE baseline validation", () => {
  /** Edge numbers that the read accepts, with the comparison against a current value of 1. */
  const ACCEPTED: Array<{ raw: string; baseline: number; status: "ok" | "exceeded"; ratio: (r: number | null) => boolean }> = [
    { raw: "0", baseline: 0, status: "exceeded", ratio: (r) => r === Infinity },
    { raw: "-0", baseline: 0, status: "exceeded", ratio: (r) => r === Infinity },
    { raw: "-0.0", baseline: 0, status: "exceeded", ratio: (r) => r === Infinity },
    { raw: "-1e-400", baseline: 0, status: "exceeded", ratio: (r) => r === Infinity },
    { raw: "1e-400", baseline: 0, status: "exceeded", ratio: (r) => r === Infinity },
    { raw: "5e-324", baseline: 5e-324, status: "exceeded", ratio: (r) => r === Infinity },
    { raw: "1e308", baseline: 1e308, status: "ok", ratio: (r) => r !== null && r > 0 && r < 1e-300 },
    { raw: "1.7976931348623157e308", baseline: Number.MAX_VALUE, status: "ok", ratio: (r) => r !== null && r > 0 && r < 1e-300 },
    { raw: "0.5", baseline: 0.5, status: "ok", ratio: (r) => r === 2 },
    { raw: "0.5000000000000001", baseline: 0.5000000000000001, status: "ok", ratio: (r) => r !== null && r < 2 },
    { raw: "0.4999999999999999", baseline: 0.4999999999999999, status: "exceeded", ratio: (r) => r !== null && r > 2 },
    { raw: "1E3", baseline: 1000, status: "ok", ratio: (r) => r === 0.001 },
    { raw: "9007199254740993", baseline: 9007199254740992, status: "ok", ratio: (r) => r !== null && r > 0 },
  ];

  for (const entry of ACCEPTED) {
    it(`R2-BASE-1 stats.durationMs = ${entry.raw}: the read accepts it and the comparison gives ${entry.status}`, () => {
      const root = rootWithBaseline(baselineText("stats.durationMs", entry.raw));
      const parsed = readBaseline(root)!;
      const stats = statusOf(compareMetrics(metricsOf(1), parsed.metrics), "stats.durationMs");
      // `===` treats -0 and 0 as equal; `toBe` would not.
      expect(stats.baseline === entry.baseline).toBe(true);
      expect(stats.status).toBe(entry.status);
      expect(entry.ratio(stats.ratio)).toBe(true);
      // The other ten metrics hold 1000 and stay ok at a current value of 1.
      const others = compareMetrics(metricsOf(1), parsed.metrics).filter((item) => item.metric !== "stats.durationMs");
      expect(others.every((item) => item.status === "ok")).toBe(true);
    });
  }

  for (const raw of ["1e309", "-1e309", "-5e-324", "-1", "-0.000001", "-1e300"]) {
    it(`R2-BASE-2 ${raw} in any of the 11 positions: the read throws an Error that names the metric and the file`, () => {
      for (const name of NAMES) {
        const root = rootWithBaseline(baselineText(name, raw));
        const error = readThrows(root);
        expect(error.message).toContain(name);
        expect(error.message).toContain(join(root, "benchmark", "baseline.json"));
        expect(error.message).toContain("finite number of 0 or more");
      }
    });
  }

  it("R2-BASE-3 values that are not numbers never throw, never count as exceeded, and leave that metric without a baseline", () => {
    for (const raw of ['"5"', '"1e3"', '"-0"', "[5]", "[[5]]", '{"v":5}', '{"durationMs":-5}', "null", "true", "false", "[]", "{}"]) {
      const root = rootWithBaseline(baselineText("stats.durationMs", raw));
      const parsed = readBaseline(root)!;
      const results = compareMetrics(metricsOf(1), parsed.metrics);
      expect(results.map((item) => item.metric)).toEqual([...NAMES]);
      expect(statusOf(results, "stats.durationMs")).toMatchObject({ status: "no-baseline", baseline: null, ratio: null });
      expect(results.filter((item) => item.status === "exceeded")).toEqual([]);
    }
  });

  it("R2-BASE-4 nested arrays and objects in place of a section never throw, in the file and in the comparison", () => {
    const variants = [
      '{"metrics":{"stats":[[1]]}}',
      '{"metrics":{"stats":[{"durationMs":-5}]}}',
      '{"metrics":{"stats":{"durationMs":{"durationMs":-5}}}}',
      '{"metrics":{"stats":{"durationMs":[-5]}}}',
      '{"metrics":[[]]}',
      '{"metrics":[{"stats":{"durationMs":-5}}]}',
      '{"metrics":{"__proto__":{"stats":{"durationMs":-1}}}}',
      '{"metrics":{"stats":{"__proto__":{"durationMs":-1}}}}',
      '{"__proto__":{"metrics":{"stats":{"durationMs":-1}}}}',
      '{"metrics":{"deps":{"samples":-5},"other":{"durationMs":-5}}}',
      `${"[".repeat(5000)}${"]".repeat(5000)}`,
    ];
    for (const text of variants) {
      const root = rootWithBaseline(text);
      const parsed = readBaseline(root)!;
      const results = compareMetrics(metricsOf(1), parsed.metrics);
      expect(results.length).toBe(11);
      expect(results.every((item) => item.status === "no-baseline")).toBe(true);
    }
    expect(({} as Record<string, unknown>).stats).toBeUndefined();
    expect(({} as Record<string, unknown>).durationMs).toBeUndefined();
  });

  it("R2-BASE-5 a null file, an empty file, a BOM, a trailing comma, NaN, and a bare + each throw and name the file", () => {
    const texts = ["null", "", "  \n", "﻿{}", '{"metrics":{},}', baselineText("stats.durationMs", "NaN"), baselineText("stats.durationMs", "+5")];
    for (const text of texts) {
      const root = rootWithBaseline(text);
      const error = readThrows(root);
      expect(error.message).toContain(join(root, "benchmark", "baseline.json"));
    }
  });

  it("R2-BASE-8 compareMetrics alone treats a negative baseline as no baseline, in every one of the 11 positions", () => {
    for (const name of NAMES) {
      const [section, key] = name.split(".") as [string, string];
      const baseline = { [section]: { [key]: -1 } } as unknown as Parameters<typeof compareMetrics>[1];
      const results = compareMetrics(metricsOf(5), baseline);
      expect(statusOf(results, name)).toMatchObject({ status: "no-baseline", baseline: null, ratio: null });
      expect(results.filter((item) => item.status === "exceeded")).toEqual([]);
    }
  });

  it("R2-BASE-6 an invalid baseline value rejects the verb after the run, writes no report, and removes the temp project", async () => {
    const tmp = scratch();
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = tmp;
    try {
      for (const raw of ["-1", "1e999", "-5e-324"]) {
        const root = rootWithBaseline(baselineText("path.p99", raw));
        const captured = await capture(() => runBenchmark({ files: 1 }, { root, now: FIXED, queries: NOOP }));
        expect(captured.error).toBeDefined();
        expect(captured.error!.message).toContain("path.p99");
        expect(existsSync(join(root, "benchmark", "results"))).toBe(false);
        expect(readdirSync(tmp).filter((name) => name.startsWith("rg-bench-"))).toEqual([]);
      }
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
  }, TIMEOUT);

  it("R2-BASE-7 --update-baseline recovers from every invalid baseline and the next run reads the new file", async () => {
    for (const text of [baselineText("stats.durationMs", "-1"), baselineText("deps.p50", "1e999"), "null", "{broken", ""]) {
      const root = rootWithBaseline(text);
      const update = await capture(() => runBenchmark({ files: 1, updateBaseline: true, output: join(root, "u.json") }, { root, now: FIXED, queries: NOOP }));
      expect(update.error).toBeUndefined();
      expect(update.value!.exitCode).toBe(0);
      expect(update.value!.report.baseline.state).toBe("updated");
      const stored = readBaseline(root)!;
      expect(Object.keys(stored.metrics as object).sort()).toEqual(["callers", "deps", "path", "scan", "stats"]);
      const next = await capture(() => runBenchmark({ files: 1, output: join(root, "n.json") }, { root, now: FIXED, queries: NOOP }));
      expect(next.error).toBeUndefined();
      const comparisons = next.value!.report.baseline.comparisons as Comparison[];
      expect(comparisons.length).toBe(11);
      expect(comparisons.filter((item) => item.status === "no-baseline")).toEqual([]);
    }
  }, TIMEOUT);
});

// ---------------------------------------------------------------------------
// 4. Defect tests (gated; they fail at 2823239 on purpose; nonblocking)
// ---------------------------------------------------------------------------

describe("R2-DEFECT nonblocking findings", () => {
  defect("DEFECT R2-DUP-1 a name with padded digits draws a pair that exists", async () => {
    const dir = handProject({ "a.ts": ["value007", "evaluate007"] });
    const { calls, queries } = recorder();
    await capture(() => runSuite(dir, { dbPath: join(scratch(), "g.db"), queries }));
    // At 2823239 the draw rebuilds names from Number("007") and asks for evaluate7 and value7.
    expect(pathCalls(calls)[0]!.args).toEqual(["evaluate007", "value007"]);
  }, TIMEOUT);

  defect("DEFECT R2-DUP-2 a duplicated function name never reaches the path query as an ambiguous pair", async () => {
    const names: string[] = [];
    for (let i = 0; i < 30; i++) names.push(`value${i}`, `evaluate${i}`);
    const dir = handProject({ "a.ts": names, "b.ts": ["value5", "evaluate5"] });
    const { calls, queries } = recorder();
    await capture(() => runSuite(dir, { dbPath: join(scratch(), "g.db"), queries }));
    // At 2823239 names holds value5 twice, so the pair draw can pick index 5 twice and the query is ambiguous (exit 2).
    expect(pathCalls(calls).filter((call) => call.exitCode === 2)).toEqual([]);
  }, TIMEOUT);

  defect("DEFECT R2-ERR-1 an unreadable baseline keeps its I/O error class instead of a SyntaxError", () => {
    const root = scratch();
    mkdirSync(join(root, "benchmark", "baseline.json"), { recursive: true });
    const error = readThrows(root);
    // At 2823239 the I/O error becomes a SyntaxError and loses its `code`.
    expect(error instanceof SyntaxError).toBe(false);
    expect((error as NodeJS.ErrnoException).code).toBe("EISDIR");
  });
});
