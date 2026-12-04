/**
 * Probe p6: one very large source file inside a bounded update batch.
 *
 * The fixture is a hub plus small leaves. After the scan, leaf0.ts is replaced
 * by a generated file with many declarations. The update of hub.ts takes the
 * bounded fallback (owner cap 8) and must parse the large leaf. This probe
 * records the VmHWM peak; it does not assert a limit.
 *
 * Usage: bun p6-bigfile.ts [functionCount]
 */
import { copyFileSync, existsSync, rmSync, statSync, writeFileSync } from "fs";
import { join } from "path";
import { makeHubFixture, runChild, sha256Of } from "./lib.ts";

const count = Number(process.argv[2] ?? "80000");
const fixture = await makeHubFixture(80, `p6-${count}`);
const bigLeaf = join(fixture.root, "leaf0.ts");

function buildBig(fileCount: number): number {
  const parts: string[] = ['import { hub } from "./hub";'];
  for (let i = 0; i < fileCount; i += 1) {
    parts.push(`/** Generated declaration ${i}. */`);
    parts.push(`export function generated${i}(value: number): number { return value + ${i} + hub(); }`);
  }
  const text = parts.join("\n") + "\n";
  writeFileSync(bigLeaf, text);
  return Buffer.byteLength(text);
}

function copyPristine(): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    rmSync(`${fixture.dbPath}${suffix}`, { force: true });
  }
  copyFileSync(fixture.pristineDbPath, fixture.dbPath);
}

const bytes = buildBig(count);
const bigStat = statSync(bigLeaf);

function sidecars(dbPath: string): string[] {
  return ["-journal", "-wal", "-shm"].filter((s) => existsSync(`${dbPath}${s}`));
}

// Guard disabled: measure the raw scan peak of the large file.
copyPristine();
const raw = await runChild(
  ["update", fixture.dbPath, fixture.hubPath, "--json"],
  { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
  180_000,
  3000,
);
const rawSidecars = sidecars(fixture.dbPath);
console.error("[p6] raw", raw.exitCode, "peak", Math.round(raw.peakMiB), "killed", raw.killed, "elapsed", Math.round(raw.elapsedMs));

// Guard enabled with a limit far below the raw peak: where does it stop?
copyPristine();
const guarded = await runChild(
  ["update", fixture.dbPath, fixture.hubPath, "--json"],
  { REPO_GRAPH_MAX_RSS_MB: "1024", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
  180_000,
  3000,
);
const guardedSidecars = sidecars(fixture.dbPath);
console.error("[p6] guarded", guarded.exitCode, "peak", Math.round(guarded.peakMiB), "killed", guarded.killed);

console.log(JSON.stringify({
  probe: "p6-bigfile",
  functionCount: count,
  bytes,
  megabytes: Math.round((bytes / (1024 * 1024)) * 100) / 100,
  raw: {
    exit: raw.exitCode,
    peakMiB: Math.round(raw.peakMiB),
    killed: raw.killed,
    elapsedMs: Math.round(raw.elapsedMs),
    sidecars: rawSidecars,
    stderrTail: raw.stderr.slice(-400),
    stdoutFirst: raw.stdout.slice(0, 200),
  },
  guarded: {
    exit: guarded.exitCode,
    peakMiB: Math.round(guarded.peakMiB),
    killed: guarded.killed,
    elapsedMs: Math.round(guarded.elapsedMs),
    sidecars: guardedSidecars,
    stderr: guarded.stderr.slice(-600),
    stdoutFirst: guarded.stdout.slice(0, 200),
  },
}, null, 2));
