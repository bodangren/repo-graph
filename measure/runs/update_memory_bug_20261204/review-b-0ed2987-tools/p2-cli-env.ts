/**
 * Probe p2: the CLI env-var contract through the real binary.
 *
 * Uses the cheap `version` verb for parse-only values and a small scanned
 * fixture for the stop path. Records exit codes, whether stderr holds a stack
 * trace or a home path, and whether the --json error object parses.
 */
import { makeHubFixture, restoreDb, snapshotDb, hasControlChars, existsSync, readFileSync } from "./lib.ts";

function hasStack(text: string): boolean {
  return /^\s+at\s/m.test(text) || /\bError:\s/.test(text);
}

async function spawnCli(argv: string[], env: Record<string, string>, timeoutMs: number) {
  const child = Bun.spawn([process.execPath, "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts", ...argv], {
    cwd: "/home/daniebo/Desktop/repo-graph",
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = new Response(child.stdout).text();
  const err = new Response(child.stderr).text();
  const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* best effort */ } }, timeoutMs);
  const [stdout, stderr] = await Promise.all([out, err]);
  const exitCode = await child.exited;
  clearTimeout(timer);
  return { exitCode, stdout, stderr };
}

const fixture = await makeHubFixture(8, "p2");
const report: Record<string, unknown> = { probe: "p2-cli-env", cases: [] as unknown[] };
const cases = report.cases as unknown[];

async function versionCase(label: string, value: string | undefined): Promise<void> {
  const env: Record<string, string> = {};
  if (value !== undefined) env.REPO_GRAPH_MAX_RSS_MB = value;
  const run = await spawnCli(["version"], env, 30_000);
  cases.push({
    kind: "version",
    label,
    value: value === undefined ? "<unset>" : JSON.stringify(value),
    exit: run.exitCode,
    stdout: run.stdout.trim(),
    stderrFirstLine: run.stderr.split("\n")[0],
    stderrHasControl: hasControlChars(run.stderr),
    stderrHasStack: hasStack(run.stderr),
    stderrEchoesRaw: value !== undefined && value !== "" && run.stderr.includes(value),
    stderrLen: run.stderr.length,
    stdoutLen: run.stdout.length,
  });
}

await versionCase("unset", undefined);
for (const value of ["0", "off", "  off  ", "abc", "-1", "64.5", "00", "0.0", "1e3", "0x10", "\u001b[31m1", "1\n2", "٤٥", "1".repeat(5000)]) {
  await versionCase(`hostile ${JSON.stringify(value.length > 12 ? value.slice(0, 12) + "..." : value)}`, value);
}

// A real stop: tiny limit on the update path with the fallback forced.
restoreDb(fixture);
const before = snapshotDb(fixture.dbPath);
const stop = await spawnCli(
  ["update", fixture.dbPath, fixture.hubPath, "--json"],
  { REPO_GRAPH_MAX_RSS_MB: "1", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
  60_000,
);
const after = snapshotDb(fixture.dbPath);
let jsonValid = false;
let jsonCode: string | null = null;
try {
  if (stop.stdout.trim() !== "") {
    const parsed = JSON.parse(stop.stdout) as { error?: { code?: string; stage?: string; rssMiB?: number; limitMiB?: number } };
    jsonValid = true;
    jsonCode = parsed.error?.code ?? null;
    report.stopJson = parsed;
  }
} catch {
  jsonValid = false;
}
report.stop = {
  exit: stop.exitCode,
  stdout: stop.stdout.trim(),
  stderr: stop.stderr.trim(),
  jsonValid,
  jsonCode,
  stderrHasControl: hasControlChars(stop.stderr),
  stderrHasStack: hasStack(stop.stderr),
  stderrHasHomePath: stop.stderr.includes("/home/daniebo"),
  dbUnchanged: before.sha256 === after.sha256 && before.mtimeMs === after.mtimeMs,
  sidecars: after.sidecars,
  integrity: after.integrity,
  peakMiB: Math.round(stop.peakMiB),
};

// A disabled guard must still succeed on the same fixture.
restoreDb(fixture);
const disabled = await spawnCli(
  ["update", fixture.dbPath, fixture.hubPath, "--json"],
  { REPO_GRAPH_MAX_RSS_MB: "0", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
  60_000,
);
report.disabled = { exit: disabled.exitCode, stderrHasControl: hasControlChars(disabled.stderr) };

console.log(JSON.stringify(report, null, 2));
