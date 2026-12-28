#!/usr/bin/env bun
/**
 * Benchmark the Rust binary against the Bun binary: wall time and peak memory, with alternating runs.
 *
 * Usage: bun rust/bench/compare.ts --bun <binary> --rust <binary> --out <folder> [--runs 3] [--lock <file>]
 *          [--only scan,update,query] [--memory-cap 1500M] <repository>...
 *
 * With --memory-cap, both versions run in a systemd scope that stops them at that size, so a large scan cannot
 * exhaust the machine. A stopped run is reported and not compared.
 *
 * Every database goes to the output folder; the repositories are only read. Commands run one at a time.
 */
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { basename, join, resolve } from "path";
import { parseArgs } from "util";

type Version = "bun" | "rust";
interface Sample { ms: number; mb: number; code: number }
interface Row { repository: string; command: string; bun: Sample; rust: Sample; faster: number; smaller: number }

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    bun: { type: "string" },
    rust: { type: "string" },
    out: { type: "string" },
    runs: { type: "string", default: "3" },
    lock: { type: "string" },
    only: { type: "string", default: "scan,update,query" },
    "memory-cap": { type: "string" },
  },
});
if (!values.bun || !values.rust || !values.out || positionals.length === 0) {
  console.error("Usage: compare.ts --bun <binary> --rust <binary> --out <folder> [--runs 3] [--lock <file>] [--only scan,update,query] <repository>...");
  process.exit(3);
}
const binaries: Record<Version, string> = { bun: resolve(values.bun), rust: resolve(values.rust) };
const out = resolve(values.out);
const runs = Number(values.runs);
const groups = new Set(values.only!.split(","));
mkdirSync(out, { recursive: true });

/** Run one command and return its wall time, peak memory, and exit code. */
function measure(version: Version, args: string[], cwd: string): Sample {
  // GNU time starts the binary from a tiny process. A direct child of Bun would report Bun's own memory as its floor.
  const report = join(out, "time.txt");
  const command = ["/usr/bin/time", "-q", "-o", report, "-f", "%e %M", binaries[version], ...args];
  // The scope starts before GNU time does, so its startup is not part of the measurement.
  if (values["memory-cap"]) command.unshift("systemd-run", "--user", "--scope", "-q", "-p", `MemoryMax=${values["memory-cap"]}`, "-p", "MemorySwapMax=0", "--");
  const child = Bun.spawnSync(values.lock ? ["flock", values.lock, ...command] : command, { cwd, stdout: "ignore", stderr: "ignore" });
  const [seconds, kilobytes] = readFileSync(report, "utf8").trim().split("\n").at(-1)!.split(" ").map(Number);
  return { ms: seconds! * 1000, mb: kilobytes! / 1024, code: child.exitCode };
}

/** Median of a list of numbers. */
function median(numbers: number[]): number {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Measure one command with both versions, alternating which one goes first. */
function compare(repository: string, command: string, args: (version: Version) => string[], cwd: string): Row {
  const samples: Record<Version, Sample[]> = { bun: [], rust: [] };
  for (let run = 0; run < runs; run++) {
    const order: Version[] = run % 2 ? ["rust", "bun"] : ["bun", "rust"];
    for (const version of order) samples[version].push(measure(version, args(version), cwd));
  }
  const middle = (version: Version): Sample => ({
    ms: median(samples[version].map((sample) => sample.ms)),
    mb: median(samples[version].map((sample) => sample.mb)),
    code: samples[version][0]!.code,
  });
  const [bun, rust] = [middle("bun"), middle("rust")];
  if (bun.code === 137 || bun.code === 143) console.error(`Bun was stopped at the memory cap: ${command} in ${repository}. Its figures are lower bounds.`);
  else if (bun.code !== rust.code) console.error(`Exit codes differ for ${command} in ${repository}: Bun ${bun.code}, Rust ${rust.code}`);
  // GNU time has a resolution of 10 ms, so a shorter run counts as 10 ms.
  const row = { repository, command, bun, rust, faster: bun.ms / Math.max(rust.ms, 10), smaller: bun.mb / rust.mb };
  console.log(
    `| ${repository} | ${command} | ${(bun.ms / 1000).toFixed(2)} s | ${(rust.ms / 1000).toFixed(2)} s | ${row.faster.toFixed(1)}x ` +
      `| ${bun.mb.toFixed(0)} MB | ${rust.mb.toFixed(0)} MB | ${row.smaller.toFixed(1)}x |`,
  );
  return row;
}

const rows: Row[] = [];
console.log("| Repository | Command | Bun time | Rust time | Faster | Bun memory | Rust memory | Smaller |");
console.log("|---|---|---|---|---|---|---|---|");
for (const path of positionals.map((entry) => resolve(entry))) {
  const name = basename(path);
  const database = (version: Version) => join(out, `${name}-${version}.db`);
  if (groups.has("scan")) rows.push(compare(name, "scan", (version) => ["scan", path, database(version)], path));
  for (const version of ["bun", "rust"] as const) {
    if (!existsSync(database(version))) throw new Error(`${database(version)} is missing. Run the scan group first.`);
  }
  const source = new Database(database("bun"), { readonly: true });
  // The function with the most callers, and the file with the median number of nodes.
  const popular = source.query<{ id: string; name: string; file_path: string }, []>(
    "SELECT n.id, n.name, n.file_path FROM edges e JOIN nodes n ON n.id = e.target WHERE e.type = 'calls' AND n.file_path <> '' GROUP BY n.id ORDER BY count(*) DESC, n.id LIMIT 1",
  ).get();
  const files = source.query<{ file_path: string }, []>("SELECT file_path FROM nodes WHERE file_path <> '' GROUP BY file_path ORDER BY count(*), file_path").all();
  source.close();
  if (!popular || files.length === 0) continue;
  const typical = files[files.length >> 1]!.file_path;
  if (groups.has("update")) {
    const working = (version: Version) => {
      const copy = join(out, `${name}-${version}-update.db`);
      copyFileSync(database(version), copy);
      return copy;
    };
    rows.push(compare(name, "update (typical file)", (version) => ["update", working(version), typical], path));
    rows.push(compare(name, "update (popular file)", (version) => ["update", working(version), popular.file_path], path));
  }
  if (groups.has("query")) {
    const commands: Record<string, string[]> = {
      stats: ["stats"],
      files: ["files"],
      query: ["query", "SELECT type, count(*) FROM nodes GROUP BY type"],
      search: ["search", popular.name],
      callers: ["callers", popular.name],
      deps: ["deps", popular.name],
      path: ["path", typical, popular.file_path],
      inspect: ["inspect", popular.name],
      explore: ["explore", popular.name],
      impact: ["impact", popular.name],
      affected: ["affected", popular.file_path],
      verify: ["verify", popular.name],
      diff: ["diff", "HEAD~5"],
      audit: ["audit"],
      "audit --docs": ["audit", "--docs"],
      "export-dot": ["export-dot"],
      "export-html": ["export-html", "--output", join(out, "export.html")],
    };
    for (const [command, [verb, ...rest]] of Object.entries(commands)) {
      rows.push(compare(name, command, (version) => [verb!, database(version), ...rest], path));
    }
  }
}
writeFileSync(join(out, "results.json"), JSON.stringify(rows, null, 2));
/** Average of ratios: the geometric mean, so a few very large gains cannot hide small ones. */
const average = (ratios: number[]) => Math.exp(ratios.reduce((sum, ratio) => sum + Math.log(ratio), 0) / ratios.length);
const [speed, memory] = [rows.map((row) => row.faster), rows.map((row) => row.smaller)];
console.log(`\nAverage gain (geometric mean): ${average(speed).toFixed(1)}x faster, ${average(memory).toFixed(1)}x less memory.`);
console.log(`Smallest gain: ${Math.min(...speed).toFixed(1)}x faster, ${Math.min(...memory).toFixed(1)}x less memory.`);
