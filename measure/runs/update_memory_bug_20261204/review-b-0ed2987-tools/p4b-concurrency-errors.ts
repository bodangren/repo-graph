/**
 * Probe p4b: capture the full stderr of a concurrent update that fails.
 */
import { copyFileSync, existsSync, rmSync } from "fs";
import { Database } from "bun:sqlite";
import { makeHubFixture, runChild, sha256Of } from "./lib.ts";

const fixture = await makeHubFixture(80, "p4b");

function copyPristine(): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    rmSync(`${fixture.dbPath}${suffix}`, { force: true });
  }
  copyFileSync(fixture.pristineDbPath, fixture.dbPath);
}

const rounds: unknown[] = [];
for (let round = 0; round < 8; round += 1) {
  copyPristine();
  const [a, b] = await Promise.all([
    runChild(["update", fixture.dbPath, fixture.hubPath, "--json"], { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" }, 30_000),
    runChild(["update", fixture.dbPath, fixture.hubPath, "--json"], { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" }, 30_000),
  ]);
  const db = new Database(fixture.dbPath);
  let integrity = "?";
  try {
    integrity = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
  } finally {
    db.close();
  }
  rounds.push({
    round,
    aExit: a.exitCode,
    bExit: b.exitCode,
    aStderr: a.exitCode === 0 ? "" : a.stderr.slice(-600),
    bStderr: b.exitCode === 0 ? "" : b.stderr.slice(-600),
    integrity,
    sidecars: ["-journal", "-wal", "-shm"].filter((s) => existsSync(`${fixture.dbPath}${s}`)),
  });
  console.error("[p4b]", round, a.exitCode, b.exitCode, integrity);
}
console.log(JSON.stringify({ probe: "p4b-concurrency-errors", rounds }, null, 2));
