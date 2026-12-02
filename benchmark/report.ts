import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "fs";
import { hostname, tmpdir } from "os";
import { dirname, join } from "path";
import { createIndexes } from "../graphing-tools/indexes";
import type { Metrics } from "./baseline";

export interface SizeReceipt {
  beforeBytes: number;
  afterBytes: number;
  ratio: number;
}

export interface BenchmarkReport {
  metrics: Metrics;
  seed: number;
  fileCount: number;
  host: string;
  bunVersion: string;
  date: string;
  baseline: Record<string, unknown>;
  startupExcludedMs: number;
  totalDurationMs: number;
  indexes: { missing: string[]; present: string[] };
  sizeReceipt: SizeReceipt;
}

export interface ReportInput {
  metrics: Metrics;
  fileCount: number;
  startupExcludedMs: number;
  totalDurationMs: number;
  baseline: Record<string, unknown>;
  indexes: { missing: string[]; present: string[] };
  sizeReceipt: SizeReceipt;
  now: Date;
}

const REQUIRED_INDEXES = ["idx_edges_source_target"];

/**
 * Format a UTC timestamp for report filenames.
 *
 * @param date Timestamp to format.
 * @returns UTC timestamp with colon-free time fields.
 */
export function formatTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-");
}

/**
 * Build the stable public benchmark report object.
 *
 * @param input Measured values and report context.
 * @returns Report with fixed metadata.
 */
export function buildReport(input: ReportInput): BenchmarkReport {
  return {
    metrics: input.metrics,
    seed: 20260528,
    fileCount: input.fileCount,
    host: hostname(),
    bunVersion: Bun.version,
    date: input.now.toISOString(),
    baseline: input.baseline,
    startupExcludedMs: input.startupExcludedMs,
    totalDurationMs: input.totalDurationMs,
    indexes: input.indexes,
    sizeReceipt: input.sizeReceipt,
  };
}

/**
 * Write a report as formatted JSON.
 *
 * @param report Report data.
 * @param filePath Destination path.
 * @returns Nothing.
 */
export function writeReport(report: BenchmarkReport, filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(report, null, 2) + "\n");
}

/**
 * Inspect required indexes without changing the database.
 *
 * @param dbPath Database path.
 * @returns Sorted present indexes and missing required indexes.
 */
export function checkIndexes(dbPath: string): { missing: string[]; present: string[] } {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all() as Array<{ name: string }>;
    const present = rows.map((row) => row.name).sort();
    return { missing: REQUIRED_INDEXES.filter((name) => !present.includes(name)), present };
  } finally {
    db.close();
  }
}

/**
 * Measure the additional database size from required indexes on a copy.
 *
 * @param dbPath Source database path.
 * @returns Before and after byte counts and their ratio.
 */
export function measureSizeReceipt(dbPath: string): SizeReceipt {
  const scratchDir = mkdtempSync(join(tmpdir(), "rg-bench-size-"));
  const scratch = join(scratchDir, "graph.db");
  try {
    copyFileSync(dbPath, scratch);
    const db = new Database(scratch);
    try {
      db.exec("DROP INDEX IF EXISTS idx_edges_source_target; VACUUM;");
      const beforeBytes = statSync(scratch).size;
      createIndexes(db);
      db.exec("VACUUM;");
      const afterBytes = statSync(scratch).size;
      return { beforeBytes, afterBytes, ratio: afterBytes / beforeBytes };
    } finally {
      db.close();
    }
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}
