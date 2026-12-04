/**
 * Probe p4: queries after a mid-write kill, and two concurrent updates.
 */
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, rmSync } from "fs";
import { makeHubFixture, runChild, runChildSignalled, sha256Of, leftoverStageDirs } from "./lib.ts";

function log(...parts: unknown[]): void {
  console.error("[p4]", ...parts);
}

const fixture = await makeHubFixture(80, "p4");

function copyPristine(): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    rmSync(`${fixture.dbPath}${suffix}`, { force: true });
  }
  copyFileSync(fixture.pristineDbPath, fixture.dbPath);
}

function sidecars(dbPath: string): string[] {
  return ["-journal", "-wal", "-shm"].filter((s) => existsSync(`${dbPath}${s}`));
}

const result: Record<string, unknown> = { probe: "p4-robustness" };

// 1) Kill inside the write window, recover, then run real query verbs.
copyPristine();
const kill = await runChildSignalled(
  ["update", fixture.dbPath, fixture.hubPath, "--json"],
  { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
  320,
  "SIGKILL",
  5_000,
);
const sidecarsAfterKill = sidecars(fixture.dbPath);
let integrityAfterRecovery = "not-opened";
let filesAfterRecovery = -1;
{
  const db = new Database(fixture.dbPath);
  try {
    integrityAfterRecovery = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
    filesAfterRecovery = (db.prepare("SELECT COUNT(*) AS c FROM files").get() as { c: number }).c;
  } finally {
    db.close();
  }
}
const stats = await runChild(["stats", fixture.dbPath, "--json"], {}, 20_000);
const callers = await runChild(["callers", fixture.dbPath, "hub", "--json"], {}, 20_000);
result.killAndQuery = {
  exit: kill.exitCode,
  sent: kill.sent,
  sidecarsAfterKill,
  integrityAfterRecovery,
  filesAfterRecovery,
  statsExit: stats.exitCode,
  statsFirstBytes: stats.stdout.slice(0, 60),
  statsStderrFirstLine: stats.stderr.split("\n")[0],
  callersExit: callers.exitCode,
  callersFirstBytes: callers.stdout.slice(0, 60),
  callersStderrFirstLine: callers.stderr.split("\n")[0],
  leftoverStageDirs: leftoverStageDirs().length,
};
log("kill+query", JSON.stringify(result.killAndQuery));

// 2) Two concurrent updates on the same database.
const concurrency: unknown[] = [];
for (let round = 0; round < 3; round += 1) {
  copyPristine();
  const before = sha256Of(fixture.dbPath);
  const [a, b] = await Promise.all([
    runChild(
      ["update", fixture.dbPath, fixture.hubPath, "--json"],
      { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
      30_000,
    ),
    runChild(
      ["update", fixture.dbPath, fixture.hubPath, "--json"],
      { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
      30_000,
    ),
  ]);
  let integrity = "not-opened";
  let files = -1;
  {
    const db = new Database(fixture.dbPath);
    try {
      integrity = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
      files = (db.prepare("SELECT COUNT(*) AS c FROM files").get() as { c: number }).c;
    } finally {
      db.close();
    }
  }
  concurrency.push({
    round,
    a: { exit: a.exitCode, stderrFirst: a.stderr.split("\n")[0] },
    b: { exit: b.exitCode, stderrFirst: b.stderr.split("\n")[0] },
    integrity,
    files,
    dbChanged: sha256Of(fixture.dbPath) !== before,
    sidecars: sidecars(fixture.dbPath),
  });
  log("concurrency", round, a.exitCode, b.exitCode, integrity);
}
result.concurrency = concurrency;

console.log(JSON.stringify(result, null, 2));
