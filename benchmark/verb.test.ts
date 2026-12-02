import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { hostname, tmpdir } from "os";
import { join, relative } from "path";

/**
 * Phase 2 Red — failing tests for the `benchmark` verb core.
 *
 * Track: query_performance_benchmarks_20260528. Strategy: section 7 (VRB-1 to VRB-9).
 * The module `benchmark/verb.ts` does not exist at Red. Each test loads it
 * through a non-literal specifier, so each test fails on its own with a missing
 * module error. Every test runs the whole verb on the 36-file fixture F-B with
 * an injected root and an injected clock; no test uses a real timing threshold.
 *
 * Contract names chosen here (Green must follow them):
 *   export function runBenchmark(
 *     args: { output?: string; updateBaseline?: boolean; files?: number },
 *     options?: { root?: string; now?: Date; queries?: SuiteQueries },
 *   ): Promise<{ exitCode: number; report: BenchmarkReport; reportPath: string }>
 *   interface SuiteQueries {            // the same injection point as `runSuite`
 *     deps(db, name): unknown; callers(db, name): unknown;
 *     path(db, from, to): unknown; stats(db): unknown;
 *   }
 *
 * `root` defaults to `process.cwd()`; `now` defaults to `new Date()`. The verb
 * reads `<root>/benchmark/baseline.json` and writes `<root>/benchmark/results/`.
 * `exitCode` is 0, 1, or 2 as in the spec (a wrong command line is rejected by the
 * parser, so the core returns 0 or 1). `reportPath` is the file that holds the
 * report. The report fields follow strategy section 7.1: `report.baseline` is
 * `{ state, path, tolerance, comparisons }` with `state` one of `missing`,
 * `within-tolerance`, `exceeded`, `updated`; `--update-baseline` skips the
 * comparison (`comparisons` is `[]`). The verb prints its messages with
 * `console.log` or `console.error`. A failure after the generator wrote its
 * project (VRB-9) makes `runBenchmark` reject, or return `ExitCode.RuntimeError`
 * (4); it never returns 0 or 1. The verb removes its `rg-bench-project-*`
 * directory in a `finally` block.
 */

const VERB_SPEC: string = "./verb";

interface Comparison {
  metric: string;
  value: number;
  baseline: number | null;
  ratio: number | null;
  status: "ok" | "exceeded" | "no-baseline";
}

interface BenchmarkReport {
  metrics: Record<string, unknown>;
  seed: number;
  fileCount: number;
  baseline: { state: string; path: string; tolerance: number; comparisons: Comparison[] };
  [key: string]: unknown;
}

interface BenchmarkResult {
  exitCode: number;
  report: BenchmarkReport;
  reportPath: string;
}

interface SuiteQueries {
  deps(db: unknown, name: string): unknown;
  callers(db: unknown, name: string): unknown;
  path(db: unknown, from: string, to: string): unknown;
  stats(db: unknown): unknown;
}

interface VerbModule {
  runBenchmark(
    args: { output?: string; updateBaseline?: boolean; files?: number },
    options?: { root?: string; now?: Date; queries?: SuiteQueries },
  ): Promise<BenchmarkResult>;
}

async function loadVerb(): Promise<VerbModule> {
  return (await import(VERB_SPEC)) as VerbModule;
}

const TINY_FILES = 36;
const FIXED_INSTANT = new Date("2026-05-28T23:30:30.789Z");
const TEST_TIMEOUT = 180_000;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** Make a temp directory under the scratch TMPDIR that the test run removes. */
function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "rg-bench-test-"));
  tempDirs.push(dir);
  return dir;
}

type BaselineKind = "within" | "one-exceeded" | "partial" | "missing";

/** Metrics of an injected baseline file (fixture F-E). The extreme values make the exit code independent of timing. */
function baselineMetrics(kind: Exclude<BaselineKind, "missing">): Record<string, unknown> {
  if (kind === "partial") return { scan: { durationMs: 1e12 } };
  const big = 1e12;
  const scan = kind === "one-exceeded" ? 1e-9 : big;
  return {
    scan: { durationMs: scan },
    deps: { p50: big, p95: big, p99: big, samples: 100 },
    callers: { p50: big, p95: big, p99: big, samples: 100 },
    path: { p50: big, p95: big, p99: big, samples: 20 },
    stats: { durationMs: big },
  };
}

/** Make a root with an injected baseline file (or none for `missing`). */
function makeRootWith(kind: BaselineKind): string {
  const root = makeRoot();
  if (kind !== "missing") {
    mkdirSync(join(root, "benchmark"), { recursive: true });
    writeFileSync(
      join(root, "benchmark", "baseline.json"),
      JSON.stringify({ host: "injected-host", date: "2026-01-01T00:00:00.000Z", metrics: baselineMetrics(kind) }),
    );
  }
  return root;
}

/** Run the verb with console output captured. Return the result and the printed text. */
async function runVerb(
  args: { output?: string; updateBaseline?: boolean; files?: number },
  options: { root: string; now?: Date; queries?: SuiteQueries },
): Promise<{ result: BenchmarkResult; output: string }> {
  const verb = await loadVerb();
  const lines: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn };
  const capture = (...parts: unknown[]): void => {
    lines.push(parts.map(String).join(" "));
  };
  console.log = capture;
  console.error = capture;
  console.warn = capture;
  try {
    const result = await verb.runBenchmark(args, { now: FIXED_INSTANT, ...options });
    return { result, output: lines.join("\n") };
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
  }
}

/** List the report files of a root (empty when the results directory is absent). */
function resultFiles(root: string): string[] {
  const dir = join(root, "benchmark", "results");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

function leakedProjects(): string[] {
  return readdirSync(tmpdir())
    .filter((name) => name.startsWith("rg-bench-project-"))
    .sort();
}

describe("benchmark verb", () => {
  it("VRB-1 a baseline far above the run exits 0 and every comparison is ok", async () => {
    const root = makeRootWith("within");
    const { result } = await runVerb({ files: TINY_FILES }, { root });
    expect(result.exitCode).toBe(0);
    expect(result.report.baseline.state).toBe("within-tolerance");
    expect(result.report.baseline.tolerance).toBe(2);
    expect(result.report.baseline.comparisons.length).toBe(11);
    for (const comparison of result.report.baseline.comparisons) expect(comparison.status).toBe("ok");
  }, TEST_TIMEOUT);

  it("VRB-2 one metric above the tolerance exits 1 and names that metric", async () => {
    const root = makeRootWith("one-exceeded");
    const { result, output } = await runVerb({ files: TINY_FILES }, { root });
    expect(result.exitCode).toBe(1);
    expect(result.report.baseline.state).toBe("exceeded");
    const exceeded = result.report.baseline.comparisons.filter((comparison) => comparison.status === "exceeded");
    expect(exceeded.map((comparison) => comparison.metric)).toEqual(["scan.durationMs"]);
    expect(result.report.baseline.comparisons.filter((comparison) => comparison.status === "ok").length).toBe(10);
    expect(output).toContain("scan.durationMs");
    expect(output).toContain("exceeded");
  }, TEST_TIMEOUT);

  it("VRB-3 a missing baseline states it, writes the report, and exits 0", async () => {
    const root = makeRootWith("missing");
    expect(existsSync(join(root, "benchmark", "baseline.json"))).toBe(false);
    const { result, output } = await runVerb({ files: TINY_FILES }, { root });
    expect(result.exitCode).toBe(0);
    expect(output).toContain("baseline is missing");
    expect(result.report.baseline.state).toBe("missing");
    expect(relative(root, result.report.baseline.path)).toBe(join("benchmark", "baseline.json"));
    expect(existsSync(result.reportPath)).toBe(true);
    expect(JSON.parse(readFileSync(result.reportPath, "utf8")).fileCount).toBe(TINY_FILES);
  }, TEST_TIMEOUT);

  it("VRB-4 a partial baseline exits 0 and the other 10 names have no baseline", async () => {
    const root = makeRootWith("partial");
    const { result } = await runVerb({ files: TINY_FILES }, { root });
    expect(result.exitCode).toBe(0);
    expect(result.report.baseline.state).toBe("within-tolerance");
    const comparisons = result.report.baseline.comparisons;
    expect(comparisons.length).toBe(11);
    expect(comparisons.find((comparison) => comparison.metric === "scan.durationMs")?.status).toBe("ok");
    const others = comparisons.filter((comparison) => comparison.metric !== "scan.durationMs");
    expect(others.length).toBe(10);
    for (const comparison of others) expect(comparison.status).toBe("no-baseline");
  }, TEST_TIMEOUT);

  it("VRB-5 --output writes the report to that file and nowhere else", async () => {
    const root = makeRootWith("missing");
    const target = join(root, "custom", "report.json");
    const { result } = await runVerb({ files: TINY_FILES, output: target }, { root });
    expect(result.exitCode).toBe(0);
    expect(result.reportPath).toBe(target);
    expect(existsSync(target)).toBe(true);
    const parsed = JSON.parse(readFileSync(target, "utf8")) as BenchmarkReport;
    expect(parsed.fileCount).toBe(TINY_FILES);
    expect(Object.keys(parsed.metrics).sort()).toEqual(["callers", "deps", "path", "scan", "stats"]);
    expect(resultFiles(root)).toEqual([]);
  }, TEST_TIMEOUT);

  it("VRB-6 the default path holds exactly one timestamped report", async () => {
    const root = makeRootWith("missing");
    const { result } = await runVerb({ files: TINY_FILES }, { root, now: FIXED_INSTANT });
    expect(result.exitCode).toBe(0);
    expect(resultFiles(root)).toEqual(["2026-05-28T23-30-30Z.json"]);
    expect(result.reportPath).toBe(join(root, "benchmark", "results", "2026-05-28T23-30-30Z.json"));
  }, TEST_TIMEOUT);

  it("VRB-7 --update-baseline replaces the baseline, skips the comparison, and exits 0", async () => {
    const root = makeRootWith("one-exceeded");
    const { result } = await runVerb({ files: TINY_FILES, updateBaseline: true }, { root });
    expect(result.exitCode).toBe(0);
    expect(result.report.baseline.state).toBe("updated");
    expect(result.report.baseline.comparisons).toEqual([]);

    const written = JSON.parse(readFileSync(join(root, "benchmark", "baseline.json"), "utf8")) as {
      host: string;
      date: string;
      metrics: Record<string, unknown>;
    };
    expect(Object.keys(written).sort()).toEqual(["date", "host", "metrics"]);
    expect(written.host).toBe(hostname());
    expect(written.date).toBe(FIXED_INSTANT.toISOString());
    expect(written.metrics).toEqual(result.report.metrics);
    // The old injected value is gone.
    expect((written.metrics.scan as { durationMs: number }).durationMs).not.toBe(1e-9);
  }, TEST_TIMEOUT);

  it("VRB-8 --files sets the file count of the run", async () => {
    const root = makeRootWith("missing");
    const { result } = await runVerb({ files: 24 }, { root });
    expect(result.exitCode).toBe(0);
    expect(result.report.fileCount).toBe(24);
    expect(JSON.parse(readFileSync(result.reportPath, "utf8")).fileCount).toBe(24);
  }, TEST_TIMEOUT);

  it("VRB-9 a failure after the project was written leaves no temp project behind", async () => {
    const root = makeRootWith("missing");
    const before = leakedProjects();
    let calls = 0;
    const failing: SuiteQueries = {
      deps: () => {
        calls += 1;
        throw new Error("injected query failure");
      },
      callers: () => {
        calls += 1;
        throw new Error("injected query failure");
      },
      path: () => {
        calls += 1;
        throw new Error("injected query failure");
      },
      stats: () => {
        calls += 1;
        throw new Error("injected query failure");
      },
    };

    let outcome: { threw: true } | { threw: false; exitCode: number };
    try {
      const { result } = await runVerb({ files: TINY_FILES }, { root, queries: failing });
      outcome = { threw: false, exitCode: result.exitCode };
    } catch {
      outcome = { threw: true };
    }

    // Precondition: the run reached the benchmarks, so the project existed.
    expect(calls).toBeGreaterThanOrEqual(1);
    // A failed run never reports success or a metric verdict.
    if (!outcome.threw) expect(outcome.exitCode).toBe(4);
    expect(leakedProjects()).toEqual(before);
  }, TEST_TIMEOUT);
});
