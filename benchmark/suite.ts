import { Database } from "bun:sqlite";
import { Project } from "ts-morph";
import { mkdirSync } from "fs";
import { dirname, join } from "path";
import { runCallers, runDeps, runPath, runStats } from "../graphing-tools/commands";
import { persistSnapshotFromFilesAtomically } from "../graphing-tools/persistence";
import { scanProject } from "../graphing-tools/scanner-core";
import { BENCHMARK_SEED } from "./generator";

/** Query functions that can be injected by tests. */
export interface SuiteQueries {
  deps(db: Database, name: string): unknown;
  callers(db: Database, name: string): unknown;
  path(db: Database, from: string, to: string): unknown;
  stats(db: Database): unknown;
}

interface Metrics {
  scan: { durationMs: number };
  deps: { p50: number; p95: number; p99: number; samples: number };
  callers: { p50: number; p95: number; p99: number; samples: number };
  path: { p50: number; p95: number; p99: number; samples: number };
  stats: { durationMs: number };
}

interface SuiteResult {
  metrics: Metrics;
  startupExcludedMs: number;
}

const DEFAULT_QUERIES: SuiteQueries = {
  deps: (db, name) => runDeps(db, name, false),
  callers: (db, name) => runCallers(db, name),
  path: (db, from, to) => runPath(db, from, to),
  stats: (db) => runStats(db),
};

/**
 * Return a deterministic sample of items for a seed.
 *
 * @param values Candidate items.
 * @param count Number of values to choose.
 * @param seed Seed for the deterministic generator.
 * @returns Selected values in draw order.
 */
function seededSample<T>(values: T[], count: number, seed: number): T[] {
  const pool = [...values];
  let state = seed >>> 0;
  const result: T[] = [];
  for (let i = 0; i < count; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const index = state % pool.length;
    result.push(pool.splice(index, 1)[0]!);
  }
  return result;
}

/**
 * Calculate the nearest-rank percentile.
 *
 * @param samples Values to rank.
 * @param p Percentile from 1 through 100.
 * @returns The nearest-rank sample.
 */
export function percentile(samples: number[], p: number): number {
  if (samples.length === 0) throw new Error("percentile needs at least one sample");
  if (!Number.isFinite(p) || p <= 0 || p > 100) throw new Error("percentile must be greater than 0 and at most 100");
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil((p / 100) * sorted.length) - 1]!;
}

/**
 * Scan a generated project and measure the five benchmark workloads.
 *
 * @param projectDir Generated project directory.
 * @param options Database path, optional seed, and optional query overrides.
 * @returns Benchmark metrics and excluded startup time.
 */
export async function runSuite(
  projectDir: string,
  options: { dbPath: string; seed?: number; queries?: SuiteQueries },
): Promise<SuiteResult> {
  const seed = options.seed ?? BENCHMARK_SEED;
  const queries = options.queries ?? DEFAULT_QUERIES;
  const scanStarted = performance.now();
  const project = new Project({ tsConfigFilePath: join(projectDir, "tsconfig.json") });
  const sourceFiles = project.getSourceFiles().map((source) => source.getFilePath()).sort();
  const packageMap = new Map(sourceFiles.map((path) => [path, "root"]));
  const snapshot = scanProject(project, packageMap, undefined, projectDir) as Parameters<typeof persistSnapshotFromFilesAtomically>[1];
  mkdirSync(dirname(options.dbPath), { recursive: true });
  persistSnapshotFromFilesAtomically(options.dbPath, snapshot, sourceFiles, {
    projectRoot: projectDir,
    packageMap,
  });
  const scanDuration = Math.max(0, performance.now() - scanStarted);

  const db = new Database(options.dbPath, { readonly: true });
  try {
    const names = (db.prepare("SELECT name FROM nodes WHERE type = 'function' ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name);
    const picked = seededSample(names, Math.min(220, names.length), seed);
    const depsNames = picked.slice(0, 100);
    const callerNames = picked.slice(100, 200);
    const pathNames = picked.slice(200, 220);
    const measureMany = (run: () => unknown, samples: number) => {
      const durations: number[] = [];
      for (let i = 0; i < samples; i++) {
        const started = performance.now();
        run();
        durations.push(Math.max(0, performance.now() - started));
      }
      return { p50: percentile(durations, 50), p95: percentile(durations, 95), p99: percentile(durations, 99), samples };
    };
    let depIndex = 0;
    const deps = measureMany(() => queries.deps(db, depsNames[depIndex++] ?? picked[0]!), 100);
    let callerIndex = 0;
    const callers = measureMany(() => queries.callers(db, callerNames[callerIndex++] ?? picked[0]!), 100);
    let pathIndex = 0;
    const path = measureMany(() => {
      const from = pathNames[pathIndex++] ?? picked[0]!;
      const to = pathNames[pathIndex++] ?? picked[1]!;
      queries.path(db, from, to);
    }, 20);
    const statsStarted = performance.now();
    queries.stats(db);
    const statsDuration = Math.max(0, performance.now() - statsStarted);
    return {
      metrics: {
        scan: { durationMs: scanDuration },
        deps,
        callers,
        path,
        stats: { durationMs: statsDuration },
      },
      startupExcludedMs: 0,
    };
  } finally {
    db.close();
  }
}
