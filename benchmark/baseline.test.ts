import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "fs";
import { hostname, tmpdir } from "os";
import { join } from "path";

/**
 * Phase 2 Red — failing tests for the baseline comparison.
 *
 * Track: query_performance_benchmarks_20260528. Strategy: section 7 (BAS-1 to BAS-4).
 * The module `benchmark/baseline.ts` does not exist at Red. Each test loads it
 * through a non-literal specifier, so each test fails on its own with a missing
 * module error.
 *
 * Contract names chosen here (Green must follow them):
 *   export const BASELINE_TOLERANCE = 2;
 *   export function compareMetrics(current: Metrics, baseline: PartialMetrics | undefined,
 *     tolerance?: number): Comparison[]
 *   export function writeBaseline(root: string, metrics: Metrics,
 *     options?: { now?: Date }): string | Promise<string>   // returns the file path
 *   export function readBaseline(root: string): BaselineFile | undefined | Promise<BaselineFile | undefined>
 *   interface Comparison { metric: string; value: number; baseline: number | null;
 *     ratio: number | null; status: "ok" | "exceeded" | "no-baseline" }
 *   interface BaselineFile { host: string; date: string; metrics: PartialMetrics }
 *
 * `compareMetrics` lists the 11 compared names in this fixed order:
 *   scan.durationMs, deps.p50, deps.p95, deps.p99, callers.p50, callers.p95,
 *   callers.p99, path.p50, path.p95, path.p99, stats.durationMs.
 * `ratio = value / baseline`. A value is `exceeded` only when `ratio > tolerance`.
 * A name with no baseline value (the metric or the field is absent, or the whole
 * baseline is `undefined`) is `no-baseline`. `tolerance` defaults to
 * `BASELINE_TOLERANCE`. `writeBaseline` writes `<root>/benchmark/baseline.json`
 * as `{ host, date, metrics }` with `host = os.hostname()` and
 * `date = now.toISOString()`, and creates a missing `benchmark/` directory.
 * `readBaseline(root)` reads the same file back.
 */

const BASELINE_SPEC: string = "./baseline";

interface Metrics {
  scan: { durationMs: number };
  deps: { p50: number; p95: number; p99: number; samples: number };
  callers: { p50: number; p95: number; p99: number; samples: number };
  path: { p50: number; p95: number; p99: number; samples: number };
  stats: { durationMs: number };
}

type PartialMetrics = {
  [K in keyof Metrics]?: Partial<Metrics[K]>;
};

interface Comparison {
  metric: string;
  value: number;
  baseline: number | null;
  ratio: number | null;
  status: "ok" | "exceeded" | "no-baseline";
}

interface BaselineFile {
  host: string;
  date: string;
  metrics: PartialMetrics;
}

interface BaselineModule {
  BASELINE_TOLERANCE: number;
  compareMetrics(current: Metrics, baseline: PartialMetrics | undefined, tolerance?: number): Comparison[];
  writeBaseline(root: string, metrics: Metrics, options?: { now?: Date }): string | Promise<string>;
  readBaseline(root: string): BaselineFile | undefined | Promise<BaselineFile | undefined>;
}

async function loadBaseline(): Promise<BaselineModule> {
  return (await import(BASELINE_SPEC)) as BaselineModule;
}

const COMPARED_NAMES = [
  "scan.durationMs",
  "deps.p50",
  "deps.p95",
  "deps.p99",
  "callers.p50",
  "callers.p95",
  "callers.p99",
  "path.p50",
  "path.p95",
  "path.p99",
  "stats.durationMs",
];

const FIXED_INSTANT = new Date("2026-05-28T23:30:30.789Z");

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

/** Build a full metrics object where every compared value is `value`. */
function metricsOf(value: number): Metrics {
  return {
    scan: { durationMs: value },
    deps: { p50: value, p95: value, p99: value, samples: 100 },
    callers: { p50: value, p95: value, p99: value, samples: 100 },
    path: { p50: value, p95: value, p99: value, samples: 20 },
    stats: { durationMs: value },
  };
}

describe("baseline comparison", () => {
  it("BAS-1 exactly the tolerance passes and a hair above fails", async () => {
    const baseline = await loadBaseline();
    expect(baseline.BASELINE_TOLERANCE).toBe(2);

    const base = 3.7;
    const atLimit = baseline.compareMetrics(metricsOf(2.0 * base), metricsOf(base));
    expect(atLimit.length).toBe(11);
    for (const comparison of atLimit) {
      expect(comparison.status).toBe("ok");
      expect(comparison.ratio).toBe(2);
    }

    const above = baseline.compareMetrics(metricsOf(2.0 * base * 1.000001), metricsOf(base));
    expect(above.length).toBe(11);
    for (const comparison of above) expect(comparison.status).toBe("exceeded");

    // One metric alone decides its own status.
    const mixed = metricsOf(base);
    mixed.deps.p95 = 2.0 * base * 1.000001;
    const result = baseline.compareMetrics(mixed, metricsOf(base));
    const exceeded = result.filter((comparison) => comparison.status === "exceeded");
    expect(exceeded.map((comparison) => comparison.metric)).toEqual(["deps.p95"]);

    // An explicit tolerance argument replaces the default.
    const tight = baseline.compareMetrics(metricsOf(1.5 * base), metricsOf(base), 1.25);
    for (const comparison of tight) expect(comparison.status).toBe("exceeded");
  });

  it("BAS-2 a metric without a baseline value is reported and never fails", async () => {
    const baseline = await loadBaseline();
    const current = metricsOf(5);

    const partial = baseline.compareMetrics(current, { scan: { durationMs: 1e12 } });
    expect(partial.length).toBe(11);
    expect(partial.find((c) => c.metric === "scan.durationMs")?.status).toBe("ok");
    const others = partial.filter((c) => c.metric !== "scan.durationMs");
    expect(others.length).toBe(10);
    for (const comparison of others) expect(comparison.status).toBe("no-baseline");

    // A metric object without one field leaves that name without a baseline.
    const fieldGap = baseline.compareMetrics(current, { deps: { p50: 1e12 } });
    expect(fieldGap.find((c) => c.metric === "deps.p50")?.status).toBe("ok");
    expect(fieldGap.find((c) => c.metric === "deps.p95")?.status).toBe("no-baseline");
    expect(fieldGap.find((c) => c.metric === "deps.p99")?.status).toBe("no-baseline");

    // No baseline at all: every name is reported, none fails.
    const none = baseline.compareMetrics(current, undefined);
    expect(none.length).toBe(11);
    expect(none.some((comparison) => comparison.status === "exceeded")).toBe(false);
    for (const comparison of none) expect(comparison.status).toBe("no-baseline");
  });

  it("BAS-3 the comparison lists the 11 names in a stable order", async () => {
    const baseline = await loadBaseline();
    const first = baseline.compareMetrics(metricsOf(5), metricsOf(5));
    const second = baseline.compareMetrics(metricsOf(7), metricsOf(5));
    expect(first.map((comparison) => comparison.metric)).toEqual(COMPARED_NAMES);
    expect(second.map((comparison) => comparison.metric)).toEqual(COMPARED_NAMES);
    // Each comparison carries the compared value.
    expect(first.every((comparison) => comparison.value === 5)).toBe(true);
    expect(second.every((comparison) => comparison.value === 7)).toBe(true);
  });

  it("BAS-4 a baseline survives a write and a read and matches its own metrics", async () => {
    const baseline = await loadBaseline();
    const root = makeTempDir();
    expect(existsSync(join(root, "benchmark"))).toBe(false);

    const metrics = metricsOf(3.5);
    metrics.scan.durationMs = 120.25;
    metrics.path.p99 = 0.125;
    const written = await baseline.writeBaseline(root, metrics, { now: FIXED_INSTANT });
    expect(written).toBe(join(root, "benchmark", "baseline.json"));
    expect(existsSync(written)).toBe(true);

    const read = await baseline.readBaseline(root);
    expect(read).toEqual({ host: hostname(), date: FIXED_INSTANT.toISOString(), metrics });

    const comparisons = baseline.compareMetrics(metrics, read?.metrics);
    expect(comparisons.length).toBe(11);
    for (const comparison of comparisons) {
      expect(comparison.ratio).toBe(1);
      expect(comparison.status).toBe("ok");
    }
  });
});
