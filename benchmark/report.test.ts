import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "fs";
import { hostname, tmpdir } from "os";
import { dirname, join } from "path";
import { main } from "../graphing-tools/repo-graph";

/**
 * Phase 2 Red — failing tests for the report writer.
 *
 * Track: query_performance_benchmarks_20260528. Strategy: section 7 (REP-1 to REP-4).
 * The modules `benchmark/generator.ts` and `benchmark/report.ts` do not exist at
 * Red. Each test loads them through a non-literal specifier, so each test fails
 * on its own with a missing module error.
 *
 * Contract names chosen here (Green must follow them):
 *   export function formatTimestamp(date: Date): string          // UTC, YYYY-MM-DDTHH-mm-ssZ
 *   export function buildReport(input: ReportInput): BenchmarkReport
 *   export function writeReport(report: BenchmarkReport, filePath: string): void | Promise<void>
 *   export function checkIndexes(dbPath: string): { missing: string[]; present: string[] }
 *   export function measureSizeReceipt(dbPath: string):
 *     SizeReceipt | Promise<SizeReceipt>
 *   interface ReportInput { metrics; fileCount: number; startupExcludedMs: number;
 *     totalDurationMs: number; baseline; indexes; sizeReceipt; now: Date }
 *   interface SizeReceipt { beforeBytes: number; afterBytes: number; ratio: number }
 *
 * `buildReport` adds the four fixed fields: `seed` (the benchmark seed 20260528),
 * `host` (os.hostname()), `bunVersion` (Bun.version), and `date` (now.toISOString()).
 * `writeReport` creates missing parent directories and writes the report as JSON.
 * `checkIndexes` and `measureSizeReceipt` never write to the database file that
 * they inspect. `measureSizeReceipt` copies the database to its own scratch
 * location, drops `idx_edges_source_target`, runs VACUUM, and reads the size
 * (`beforeBytes`); it then creates the index through the schema helper, runs
 * VACUUM, and reads the size (`afterBytes`). `ratio = afterBytes / beforeBytes`.
 */

const GENERATOR_SPEC: string = "./generator";
const REPORT_SPEC: string = "./report";
const NEW_INDEX = "idx_edges_source_target";
const TINY_FILES = 36;
const FIXED_INSTANT = new Date("2026-05-28T23:30:30.789Z");

const REPORT_KEYS = [
  "metrics",
  "seed",
  "fileCount",
  "host",
  "bunVersion",
  "date",
  "baseline",
  "startupExcludedMs",
  "totalDurationMs",
  "indexes",
  "sizeReceipt",
];

interface SizeReceipt {
  beforeBytes: number;
  afterBytes: number;
  ratio: number;
}

interface ReportInput {
  metrics: Record<string, unknown>;
  fileCount: number;
  startupExcludedMs: number;
  totalDurationMs: number;
  baseline: Record<string, unknown>;
  indexes: { missing: string[]; present: string[] };
  sizeReceipt: SizeReceipt;
  now: Date;
}

interface GeneratorModule {
  generateProject(dir: string, options?: { files?: number; seed?: number }): void | Promise<void>;
}

interface ReportModule {
  formatTimestamp(date: Date): string;
  buildReport(input: ReportInput): Record<string, unknown>;
  writeReport(report: Record<string, unknown>, filePath: string): void | Promise<void>;
  checkIndexes(dbPath: string): { missing: string[]; present: string[] };
  measureSizeReceipt(dbPath: string): SizeReceipt | Promise<SizeReceipt>;
}

async function loadGenerator(): Promise<GeneratorModule> {
  return (await import(GENERATOR_SPEC)) as GeneratorModule;
}

async function loadReport(): Promise<ReportModule> {
  return (await import(REPORT_SPEC)) as ReportModule;
}

const tempDirs: string[] = [];
const sharedDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  while (sharedDirs.length > 0) {
    const dir = sharedDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** Make a temp directory under the scratch TMPDIR that the test run removes. */
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rg-bench-test-"));
  tempDirs.push(dir);
  return dir;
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

let templateDb: Promise<string> | undefined;

/** Generate fixture F-B and scan it once into a template database. */
function getTemplateDb(): Promise<string> {
  if (!templateDb) {
    templateDb = (async () => {
      const generator = await loadGenerator();
      const root = mkdtempSync(join(tmpdir(), "rg-bench-test-"));
      sharedDirs.push(root);
      const project = join(root, "project");
      mkdirSync(project, { recursive: true });
      await generator.generateProject(project, { files: TINY_FILES });
      const dbPath = join(root, "template.db");
      expect(await runMain("scan", project, dbPath)).toBe(0);
      return dbPath;
    })();
  }
  return templateDb;
}

/** Copy the template database into a fresh temp directory. */
async function copyTemplate(): Promise<string> {
  const template = await getTemplateDb();
  const dbPath = join(makeTempDir(), "graph.db");
  copyFileSync(template, dbPath);
  return dbPath;
}

/** Run SQL statements against a database file and close it. */
function execSql(dbPath: string, ...statements: string[]): void {
  const db = new Database(dbPath);
  try {
    for (const statement of statements) db.exec(statement);
  } finally {
    db.close();
  }
}

/** Build fixture F-C: a scanned database without the new index. */
async function legacyDatabase(): Promise<string> {
  const dbPath = await copyTemplate();
  execSql(dbPath, `DROP INDEX IF EXISTS ${NEW_INDEX}`, "VACUUM");
  return dbPath;
}

/** Build fixture F-D: a scanned database with the new index created by manual DDL. */
async function completeDatabase(): Promise<string> {
  const dbPath = await copyTemplate();
  execSql(dbPath, `CREATE INDEX IF NOT EXISTS ${NEW_INDEX} ON edges(source, target)`, "VACUUM");
  return dbPath;
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function count(dbPath: string, table: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
  } finally {
    db.close();
  }
}

/** Return the file size after a copy with DDL statements and VACUUM. */
function sizeAfter(dbPath: string, ...statements: string[]): number {
  const copy = join(makeTempDir(), "independent.db");
  copyFileSync(dbPath, copy);
  execSql(copy, ...statements, "VACUUM");
  return statSync(copy).size;
}

function sampleInput(): ReportInput {
  return {
    metrics: {
      scan: { durationMs: 12.5 },
      deps: { p50: 1, p95: 2, p99: 3, samples: 100 },
      callers: { p50: 1, p95: 2, p99: 3, samples: 100 },
      path: { p50: 1, p95: 2, p99: 3, samples: 20 },
      stats: { durationMs: 4.25 },
    },
    fileCount: TINY_FILES,
    startupExcludedMs: 17.5,
    totalDurationMs: 1234.5,
    baseline: { state: "missing", path: "/nowhere/benchmark/baseline.json", tolerance: 2, comparisons: [] },
    indexes: { missing: [NEW_INDEX], present: ["idx_edges_source"] },
    sizeReceipt: { beforeBytes: 1000, afterBytes: 1100, ratio: 1.1 },
    now: FIXED_INSTANT,
  };
}

describe("benchmark report", () => {
  it("REP-1 the timestamp is UTC and zero-padded", async () => {
    const report = await loadReport();
    expect(report.formatTimestamp(FIXED_INSTANT)).toBe("2026-05-28T23-30-30Z");
    expect(report.formatTimestamp(new Date("2026-01-02T03:04:05.000Z"))).toBe("2026-01-02T03-04-05Z");
  });

  it("REP-2 a written report holds exactly the 11 keys with the fixed values", async () => {
    const report = await loadReport();
    const input = sampleInput();
    const built = report.buildReport(input);
    const target = join(makeTempDir(), "deep", "nested", "report.json");
    expect(existsSync(dirname(target))).toBe(false);
    await report.writeReport(built, target);
    expect(existsSync(target)).toBe(true);

    const parsed = JSON.parse(readFileSync(target, "utf8")) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual([...REPORT_KEYS].sort());
    expect(parsed.seed).toBe(20260528);
    expect(parsed.host).toBe(hostname());
    expect(parsed.bunVersion).toBe(Bun.version);
    expect(parsed.date).toBe(FIXED_INSTANT.toISOString());
    expect(parsed.fileCount).toBe(input.fileCount);
    expect(parsed.metrics).toEqual(input.metrics);
    expect(parsed.baseline).toEqual(input.baseline);
    expect(parsed.startupExcludedMs).toBe(input.startupExcludedMs);
    expect(parsed.totalDurationMs).toBe(input.totalDurationMs);
    expect(parsed.indexes).toEqual(input.indexes);
    expect(parsed.sizeReceipt).toEqual(input.sizeReceipt);
  });

  it("REP-3 the index check lists the missing index and never writes", async () => {
    const report = await loadReport();

    const legacy = await legacyDatabase();
    const legacyDir = dirname(legacy);
    const legacyBefore = { hash: sha256(legacy), listing: readdirSync(legacyDir).sort() };
    const legacyResult = report.checkIndexes(legacy);
    expect(legacyResult.missing).toEqual([NEW_INDEX]);
    expect(legacyResult.present.includes(NEW_INDEX)).toBe(false);
    // The present list is real (not empty) and sorted.
    expect(legacyResult.present).toContain("idx_nodes_name");
    expect([...legacyResult.present].sort()).toEqual(legacyResult.present);
    expect({ hash: sha256(legacy), listing: readdirSync(legacyDir).sort() }).toEqual(legacyBefore);

    const complete = await completeDatabase();
    const completeDir = dirname(complete);
    const completeBefore = { hash: sha256(complete), listing: readdirSync(completeDir).sort() };
    const completeResult = report.checkIndexes(complete);
    expect(completeResult.missing).toEqual([]);
    expect(completeResult.present).toContain(NEW_INDEX);
    expect([...completeResult.present].sort()).toEqual(completeResult.present);
    expect({ hash: sha256(complete), listing: readdirSync(completeDir).sort() }).toEqual(completeBefore);
  }, 120_000);

  it("REP-4 the size receipt holds real byte counts and stays within the limit", async () => {
    const report = await loadReport();
    const dbPath = await copyTemplate();
    // Precondition: the same-schema baseline holds the reach table and edges.
    expect(count(dbPath, "reach")).toBeGreaterThan(0);
    expect(count(dbPath, "edges")).toBeGreaterThan(0);
    const inputHash = sha256(dbPath);
    const inputListing = readdirSync(dirname(dbPath)).sort();

    const receipt = await report.measureSizeReceipt(dbPath);
    expect(Number.isInteger(receipt.beforeBytes)).toBe(true);
    expect(Number.isInteger(receipt.afterBytes)).toBe(true);
    expect(receipt.afterBytes).toBeGreaterThan(receipt.beforeBytes);
    expect(receipt.ratio).toBe(receipt.afterBytes / receipt.beforeBytes);
    expect(receipt.ratio <= 1.3).toBe(true);

    // Independent copies give the same byte counts.
    expect(receipt.beforeBytes).toBe(sizeAfter(dbPath, `DROP INDEX IF EXISTS ${NEW_INDEX}`));
    expect(receipt.afterBytes).toBe(
      sizeAfter(dbPath, `DROP INDEX IF EXISTS ${NEW_INDEX}`, `CREATE INDEX ${NEW_INDEX} ON edges(source, target)`),
    );

    // The input database stays untouched.
    expect(sha256(dbPath)).toBe(inputHash);
    expect(readdirSync(dirname(dbPath)).sort()).toEqual(inputListing);
  }, 120_000);
});
