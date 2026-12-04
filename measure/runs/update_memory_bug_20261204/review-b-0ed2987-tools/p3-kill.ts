/**
 * Probe p3: failure atomicity under SIGTERM and SIGKILL (progress-logged).
 */
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, rmSync, statSync } from "fs";
import { join } from "path";
import {
  makeHubFixture,
  runChild,
  runChildSignalled,
  leftoverStageDirs,
  sha256Of,
  hasControlChars,
} from "./lib.ts";

function log(...parts: unknown[]): void {
  console.error("[p3]", ...parts);
}

log("building fixture");
const fixture = await makeHubFixture(80, "p3");
log("fixture ready", fixture.base);

function copyPristine(): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    rmSync(`${fixture.dbPath}${suffix}`, { force: true });
  }
  copyFileSync(fixture.pristineDbPath, fixture.dbPath);
}

function sidecarList(dbPath: string): string[] {
  return ["-journal", "-wal", "-shm"].filter((s) => existsSync(`${dbPath}${s}`));
}

copyPristine();
log("baseline update");
const base = await runChild(
  ["update", fixture.dbPath, fixture.hubPath, "--json"],
  { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
  30_000,
);
log("baseline done", base.exitCode, Math.round(base.elapsedMs), "ms", Math.round(base.peakMiB), "MiB");

const pristineHash = sha256Of(fixture.pristineDbPath);
const pristineSize = statSync(fixture.pristineDbPath).size;

interface KillRow {
  signal: string;
  delayMs: number;
  sent: string;
  exit: number | null;
  elapsedMs: number;
  peakMiB: number;
  dbExists: boolean;
  sizeBytes: number;
  sidecarsBeforeRecovery: string[];
  integrity: string;
  files: number;
  postRecoverySameAsPristine: boolean;
  postRecoverySize: number;
  stderrFirstLine: string;
  stderrHasControl: boolean;
  leftoverStageDirs: number;
}

const rows: KillRow[] = [];
const plans: Array<{ signal: "SIGTERM" | "SIGKILL" | "SIGINT"; delayMs: number }> = [
  { signal: "SIGTERM", delayMs: 120 },
  { signal: "SIGTERM", delayMs: 300 },
  { signal: "SIGTERM", delayMs: 600 },
  { signal: "SIGKILL", delayMs: 120 },
  { signal: "SIGKILL", delayMs: 300 },
  { signal: "SIGKILL", delayMs: 600 },
  { signal: "SIGINT", delayMs: 300 },
];

for (const plan of plans) {
  copyPristine();
  log("kill", plan.signal, plan.delayMs);
  const run = await runChildSignalled(
    ["update", fixture.dbPath, fixture.hubPath, "--json"],
    { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
    plan.delayMs,
    plan.signal,
    15_000,
  );
  const sidecarsBefore = sidecarList(fixture.dbPath);
  const dbExists = existsSync(fixture.dbPath);
  let integrity = "missing";
  let files = -1;
  let postRecoveryHash = "";
  let postRecoverySize = 0;
  if (dbExists) {
    try {
      const db = new Database(fixture.dbPath);
      try {
        integrity = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
        files = (db.prepare("SELECT COUNT(*) AS c FROM files").get() as { c: number }).c;
      } finally {
        db.close();
      }
      postRecoveryHash = sha256Of(fixture.dbPath);
      postRecoverySize = statSync(fixture.dbPath).size;
    } catch (err) {
      integrity = `open-failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  rows.push({
    signal: plan.signal,
    delayMs: plan.delayMs,
    sent: run.sent,
    exit: run.exitCode,
    elapsedMs: Math.round(run.elapsedMs),
    peakMiB: Math.round(run.peakMiB),
    dbExists,
    sizeBytes: dbExists ? statSync(fixture.dbPath).size : 0,
    sidecarsBeforeRecovery: sidecarsBefore,
    integrity,
    files,
    postRecoverySameAsPristine: postRecoveryHash === pristineHash,
    postRecoverySize,
    stderrFirstLine: run.stderr.split("\n")[0],
    stderrHasControl: hasControlChars(run.stderr),
    leftoverStageDirs: leftoverStageDirs().length,
  });
  log("kill result", run.sent, run.exitCode, integrity, sidecarsBefore.length, "sidecars");
}

copyPristine();
const beforeGuard = sha256Of(fixture.dbPath);
const guardStop = await runChild(
  ["update", fixture.dbPath, fixture.hubPath, "--json"],
  { REPO_GRAPH_MAX_RSS_MB: "1", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
  15_000,
);
const guardResult = {
  exit: guardStop.exitCode,
  dbUnchanged: sha256Of(fixture.dbPath) === beforeGuard,
  sidecars: sidecarList(fixture.dbPath),
  leftoverStageDirs: leftoverStageDirs().length,
};
log("guard stop", guardResult.exit, guardResult.dbUnchanged);

console.log(JSON.stringify({
  probe: "p3-kill",
  fixtureFiles: 80,
  baseline: { exit: base.exitCode, elapsedMs: Math.round(base.elapsedMs), peakMiB: Math.round(base.peakMiB) },
  pristineHash,
  pristineSize,
  rows,
  guardStop: guardResult,
  leftoverStageDirNames: leftoverStageDirs(),
}, null, 2));
