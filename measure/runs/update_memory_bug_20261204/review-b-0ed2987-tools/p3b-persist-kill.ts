/**
 * Probe p3b: catch the persist window with repeated SIGKILL/SIGTERM.
 *
 * The 80-file update takes about 350 to 410 ms. This probe repeats kills near
 * that point and records whether the recovered database is either the pristine
 * content or the fully updated content, never a partial mix.
 */
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, rmSync, statSync } from "fs";
import { createHash } from "crypto";
import {
  makeHubFixture,
  runChild,
  runChildSignalled,
  leftoverStageDirs,
  sha256Of,
} from "./lib.ts";

function log(...parts: unknown[]): void {
  console.error("[p3b]", ...parts);
}

const fixture = await makeHubFixture(80, "p3b");

function copyPristine(): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    rmSync(`${fixture.dbPath}${suffix}`, { force: true });
  }
  copyFileSync(fixture.pristineDbPath, fixture.dbPath);
}

function sidecars(dbPath: string): string[] {
  return ["-journal", "-wal", "-shm"].filter((s) => existsSync(`${dbPath}${s}`));
}

function counts(dbPath: string): { integrity: string; nodes: number; edges: number; files: number } {
  const db = new Database(dbPath);
  try {
    const integrity = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
    const nodes = (db.prepare("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c;
    const edges = (db.prepare("SELECT COUNT(*) AS c FROM edges").get() as { c: number }).c;
    const files = (db.prepare("SELECT COUNT(*) AS c FROM files").get() as { c: number }).c;
    return { integrity, nodes, edges, files };
  } finally {
    db.close();
  }
}

const pristine = counts(fixture.pristineDbPath);
copyPristine();
const updatedRun = await runChild(
  ["update", fixture.dbPath, fixture.hubPath, "--json"],
  { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
  30_000,
);
const updated = counts(fixture.dbPath);
const updatedHash = sha256Of(fixture.dbPath);
log("pristine", JSON.stringify(pristine), "updated", JSON.stringify(updated), "exit", updatedRun.exitCode);

interface Row {
  signal: string;
  delayMs: number;
  sent: string;
  exit: number | null;
  sidecarsBefore: string[];
  integrity: string;
  nodes: number;
  edges: number;
  files: number;
  state: "pristine" | "updated" | "partial-other" | "missing";
  leftoverStageDirs: number;
}

const rows: Row[] = [];
const trials: Array<{ signal: "SIGKILL" | "SIGTERM"; delayMs: number }> = [];
for (const delayMs of [200, 250, 280, 300, 320, 340, 360, 380, 400, 420]) {
  trials.push({ signal: "SIGKILL", delayMs });
}
for (const delayMs of [280, 320, 360, 400]) {
  trials.push({ signal: "SIGTERM", delayMs });
}

for (const trial of trials) {
  copyPristine();
  const run = await runChildSignalled(
    ["update", fixture.dbPath, fixture.hubPath, "--json"],
    { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
    trial.delayMs,
    trial.signal,
    5_000,
  );
  const before = sidecars(fixture.dbPath);
  let state: Row["state"] = "missing";
  let integrity = "missing";
  let next = { nodes: -1, edges: -1, files: -1 };
  let hash = "";
  if (existsSync(fixture.dbPath)) {
    hash = sha256Of(fixture.dbPath);
    const c = counts(fixture.dbPath);
    integrity = c.integrity;
    next = { nodes: c.nodes, edges: c.edges, files: c.files };
    if (hash === sha256Of(fixture.pristineDbPath)) state = "pristine";
    else if (hash === updatedHash) state = "updated";
    else state = "partial-other";
  }
  rows.push({
    signal: trial.signal,
    delayMs: trial.delayMs,
    sent: run.sent,
    exit: run.exitCode,
    sidecarsBefore: before,
    integrity,
    nodes: next.nodes,
    edges: next.edges,
    files: next.files,
    state,
    leftoverStageDirs: leftoverStageDirs().length,
  });
  log(trial.signal, trial.delayMs, "sent=", run.sent, "exit=", run.exitCode, "state=", state, "sidecars=", before.join(","), integrity);
}

console.log(JSON.stringify({ probe: "p3b-persist-kill", pristine, updated, updatedHash, rows, leftoverStageDirNames: leftoverStageDirs() }, null, 2));
