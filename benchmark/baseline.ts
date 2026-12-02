import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { hostname } from "os";
import { join } from "path";

/** Maximum allowed multiple of a baseline metric. */
export const BASELINE_TOLERANCE = 2;

export interface Metrics {
  scan: { durationMs: number };
  deps: { p50: number; p95: number; p99: number; samples: number };
  callers: { p50: number; p95: number; p99: number; samples: number };
  path: { p50: number; p95: number; p99: number; samples: number };
  stats: { durationMs: number };
}

export type PartialMetrics = {
  [K in keyof Metrics]?: Partial<Metrics[K]>;
};

export interface Comparison {
  metric: string;
  value: number;
  baseline: number | null;
  ratio: number | null;
  status: "ok" | "exceeded" | "no-baseline";
}

export interface BaselineFile {
  host: string;
  date: string;
  metrics: PartialMetrics;
}

const METRIC_PATHS = [
  ["scan", "durationMs"],
  ["deps", "p50"], ["deps", "p95"], ["deps", "p99"],
  ["callers", "p50"], ["callers", "p95"], ["callers", "p99"],
  ["path", "p50"], ["path", "p95"], ["path", "p99"],
  ["stats", "durationMs"],
] as const;

/**
 * Compare benchmark metrics with an optional partial baseline.
 *
 * @param current Current benchmark measurements.
 * @param baseline Baseline measurements, when available.
 * @param tolerance Maximum allowed ratio.
 * @returns Stable per-metric comparison results.
 */
export function compareMetrics(
  current: Metrics,
  baseline: PartialMetrics | undefined,
  tolerance = BASELINE_TOLERANCE,
): Comparison[] {
  return METRIC_PATHS.map(([section, name]) => {
    const currentSection = current[section] as unknown as Record<string, number>;
    const baselineSection = baseline?.[section] as Record<string, number> | undefined;
    const value = currentSection[name]!;
    const raw = baselineSection?.[name];
    const baselineValue = typeof raw === "number" ? raw : null;
    if (baselineValue === null) return { metric: `${section}.${name}`, value, baseline: null, ratio: null, status: "no-baseline" };
    const ratio = baselineValue === 0 ? (value > 0 ? Infinity : 1) : value / baselineValue;
    return {
      metric: `${section}.${name}`,
      value,
      baseline: baselineValue,
      ratio,
      status: ratio > tolerance ? "exceeded" : "ok",
    };
  });
}

/**
 * Write a baseline under the given project root.
 *
 * @param root Project root.
 * @param metrics Metrics to save.
 * @param options Optional timestamp.
 * @returns The baseline file path.
 */
export function writeBaseline(root: string, metrics: Metrics, options: { now?: Date } = {}): string {
  const path = join(root, "benchmark", "baseline.json");
  mkdirSync(join(root, "benchmark"), { recursive: true });
  writeFileSync(path, JSON.stringify({
    host: hostname(),
    date: (options.now ?? new Date()).toISOString(),
    metrics,
  }, null, 2) + "\n");
  return path;
}

/**
 * Read the baseline under the given project root.
 *
 * @param root Project root.
 * @returns Parsed baseline data, or undefined when no baseline exists.
 */
export function readBaseline(root: string): BaselineFile | undefined {
  const path = join(root, "benchmark", "baseline.json");
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8")) as BaselineFile;
}
