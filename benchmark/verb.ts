import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { BASELINE_TOLERANCE, compareMetrics, readBaseline, writeBaseline, type Metrics } from "./baseline";
import { BENCHMARK_SEED, DEFAULT_FILE_COUNT, generateProject } from "./generator";
import { buildReport, checkIndexes, formatTimestamp, measureSizeReceipt, writeReport } from "./report";
import { runSuite, type SuiteQueries } from "./suite";

export interface BenchmarkArgs {
  output?: string;
  updateBaseline?: boolean;
  files?: number;
}

/**
 * Run the benchmark suite, compare its metrics, and write a report.
 *
 * @param args Parsed benchmark options.
 * @param options Injectable root, timestamp, and query functions.
 * @returns Exit code, report data, and report path.
 */
export async function runBenchmark(
  args: BenchmarkArgs,
  options: { root?: string; now?: Date; queries?: SuiteQueries } = {},
): Promise<{ exitCode: number; report: ReturnType<typeof buildReport>; reportPath: string }> {
  const root = resolve(options.root ?? process.cwd());
  const now = options.now ?? new Date();
  const files = args.files ?? DEFAULT_FILE_COUNT;
  if (!Number.isSafeInteger(files) || files < 1) throw new Error("Usage: --files needs a whole number of 1 or more");
  const started = performance.now();
  const projectDir = mkdtempSync(join(tmpdir(), "rg-bench-project-"));
  const dbPath = join(projectDir, "graph.db");
  try {
    generateProject(projectDir, { files, seed: BENCHMARK_SEED });
    const suite = await runSuite(projectDir, { dbPath, seed: BENCHMARK_SEED, queries: options.queries, startupExcludedMs: started });
    const sizeReceipt = measureSizeReceipt(dbPath);
    const indexes = checkIndexes(dbPath);
    const baselinePath = join(root, "benchmark", "baseline.json");
    let baselineInfo: Record<string, unknown>;
    let exitCode = 0;
    if (args.updateBaseline) {
      writeBaseline(root, suite.metrics, { now });
      baselineInfo = { state: "updated", path: baselinePath, tolerance: BASELINE_TOLERANCE, comparisons: [] };
    } else {
      const baseline = readBaseline(root);
      if (!baseline) {
        console.log("baseline is missing");
        baselineInfo = { state: "missing", path: baselinePath, tolerance: BASELINE_TOLERANCE, comparisons: [] };
      } else {
        const comparisons = compareMetrics(suite.metrics, baseline.metrics);
        const exceeded = comparisons.filter((item) => item.status === "exceeded");
        for (const item of exceeded) console.error(`${item.metric} exceeded`);
        exitCode = exceeded.length > 0 ? 1 : 0;
        baselineInfo = {
          state: exceeded.length > 0 ? "exceeded" : "within-tolerance",
          path: baselinePath,
          tolerance: BASELINE_TOLERANCE,
          comparisons,
        };
      }
    }
    const report = buildReport({
      metrics: suite.metrics as Metrics,
      fileCount: files,
      startupExcludedMs: suite.startupExcludedMs,
      totalDurationMs: Math.max(0, performance.now() - started),
      baseline: baselineInfo,
      indexes,
      sizeReceipt,
      now,
    });
    const reportPath = args.output
      ? resolve(root, args.output)
      : join(root, "benchmark", "results", `${formatTimestamp(now)}.json`);
    writeReport(report, reportPath);
    return { exitCode, report, reportPath };
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
}
