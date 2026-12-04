/**
 * Probe p7: hostile values for REPO_GRAPH_UPDATE_MAX_FILES and
 * REPO_GRAPH_MAX_RELATIONSHIP_OWNERS through the real CLI.
 */
import { copyFileSync, existsSync, rmSync } from "fs";
import { makeHubFixture, runChild, sha256Of } from "./lib.ts";

const fixture = await makeHubFixture(64, "p7");

function copyPristine(): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    rmSync(`${fixture.dbPath}${suffix}`, { force: true });
  }
  copyFileSync(fixture.pristineDbPath, fixture.dbPath);
}

interface Row {
  variable: string;
  value: string | undefined;
  exit: number | null;
  stderrTail: string;
  dbUnchanged: boolean;
  sidecars: string[];
  mode: string | null;
}

const rows: Row[] = [];

async function probe(variable: string, value: string | undefined): Promise<void> {
  copyPristine();
  const before = sha256Of(fixture.dbPath);
  const env: Record<string, string> = { REPO_GRAPH_MAX_RSS_MB: "0" };
  if (value !== undefined) env[variable] = value;
  if (variable !== "REPO_GRAPH_MAX_RELATIONSHIP_OWNERS") env.REPO_GRAPH_MAX_RELATIONSHIP_OWNERS = "8";
  const run = await runChild(["update", fixture.dbPath, fixture.hubPath, "--json"], env, 30_000);
  let mode: string | null = null;
  try {
    if (run.stdout.trim() !== "") {
      const parsed = JSON.parse(run.stdout) as { mode?: string; fallbackReason?: string; error?: unknown };
      mode = parsed.mode ?? null;
    }
  } catch {
    mode = null;
  }
  rows.push({
    variable,
    value: value === undefined ? "<unset>" : JSON.stringify(value),
    exit: run.exitCode,
    stderrTail: run.stderr.trim().split("\n").slice(-2).join(" | "),
    dbUnchanged: sha256Of(fixture.dbPath) === before,
    sidecars: ["-journal", "-wal", "-shm"].filter((s) => existsSync(`${fixture.dbPath}${s}`)),
    mode,
  });
}

for (const value of [undefined, "", "1e2", "0x40", " 32 ", "32.0", "-1", "00", "abc", "Infinity", "64", "65", "1000", "0"]) {
  await probe("REPO_GRAPH_UPDATE_MAX_FILES", value);
  console.error("[p7] files", JSON.stringify(value), rows[rows.length - 1].exit, rows[rows.length - 1].mode);
}
for (const value of [undefined, "8", " 8 ", "0", "-1", "1e3", "0x10", "abc", "", "99999999999999999999"]) {
  await probe("REPO_GRAPH_MAX_RELATIONSHIP_OWNERS", value);
  console.error("[p7] owners", JSON.stringify(value), rows[rows.length - 1].exit, rows[rows.length - 1].mode);
}

console.log(JSON.stringify({ probe: "p7-env-ceiling", rows }, null, 2));
