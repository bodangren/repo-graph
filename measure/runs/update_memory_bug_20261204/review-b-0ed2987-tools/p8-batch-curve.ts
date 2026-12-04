/**
 * Probe p8: per-batch RSS curve across 40 scanner batches.
 *
 * Builds a generated project with one tsconfig and 1 280 tiny TypeScript files,
 * so planProjectBatches emits 40 batches of 32. The scan path prints one
 * "Batch i/N ... RSS X MiB" stderr line per batch. The probe reads the curve to
 * see whether the per-batch Project is released (flat curve) or leaks.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { runChild } from "./lib.ts";

const fileCount = Number(process.argv[2] ?? "1280");
const base = mkdtempSync(join(tmpdir(), "rg-rb-p8-"));
const root = join(base, "repo");
mkdirSync(root, { recursive: true });
// Two nested tsconfigs force the batched planner (a single root tsconfig takes
// the monolithic scan path and prints no Batch lines).
const perPackage = Math.floor(fileCount / 2);
for (const pkg of ["pkgA", "pkgB"]) {
  const dir = join(root, pkg);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", strict: true },
    include: ["./**/*.ts"],
  }, null, 2));
  writeFileSync(join(dir, "hub.ts"), "export function hub(): number { return 1; }\n");
  for (let i = 0; i < perPackage; i += 1) {
    writeFileSync(
      join(dir, `mod${i}.ts`),
      `import { hub } from "./hub";\nexport function fn${i}(value: number): number { return value + ${i} + hub(); }\n`,
    );
  }
}
const dbPath = join(base, "graph.db");
const run = await runChild(["scan", root, dbPath], {}, 180_000, 3500);

const batchLines = run.stderr.split("\n").filter((line) => line.startsWith("Batch "));
const points = batchLines.map((line) => {
  const m = /^Batch (\d+)\/(\d+): (\d+) files .*?RSS (\d+) MiB/.exec(line);
  return m ? { index: Number(m[1]), total: Number(m[2]), files: Number(m[3]), rss: Number(m[4]) } : null;
}).filter((p): p is { index: number; total: number; files: number; rss: number } => p !== null);

const rssValues = points.map((p) => p.rss);
const first = rssValues[0] ?? -1;
const last = rssValues[rssValues.length - 1] ?? -1;
const max = rssValues.length > 0 ? Math.max(...rssValues) : -1;
const min = rssValues.length > 0 ? Math.min(...rssValues) : -1;

console.error("[p8] files", fileCount, "batches", points.length, "first", first, "last", last, "max", max);

console.log(JSON.stringify({
  probe: "p8-batch-curve",
  fileCount,
  exit: run.exitCode,
  killed: run.killed,
  peakMiB: Math.round(run.peakMiB),
  elapsedMs: Math.round(run.elapsedMs),
  batchesObserved: points.length,
  firstBatchRss: first,
  lastBatchRss: last,
  minBatchRss: min,
  maxBatchRss: max,
  growthFirstToLast: last - first,
  curve: points,
  dbExists: existsSync(dbPath),
  dbBytes: existsSync(dbPath) ? readdirSync(base).length : 0,
  stderrTail: run.stderr.slice(-300),
}, null, 2));

rmSync(base, { recursive: true, force: true });
