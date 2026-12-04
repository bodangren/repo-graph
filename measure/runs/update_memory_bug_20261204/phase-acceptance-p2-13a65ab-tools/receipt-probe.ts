#!/usr/bin/env bun
/**
 * Phase 2 acceptance probe for receipts R1 and R2.
 *
 * Runs the real CLI as a child process, samples `/proc/<pid>/status` VmHWM
 * every 50 ms, and prints a compact result. It copies the source database
 * into the caller's scratch directory; it never writes into the monorepo
 * worktree or the repository.
 *
 * Usage: bun receipt-probe.ts r1 <repo> <source-db> <scratch-dir>
 *        bun receipt-probe.ts r2 <repo> <worktree> <scratch-dir>
 */
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, readFileSync } from "fs";
import { join } from "path";

const WORKTREE = "/home/daniebo/Desktop/rama-worktrees/reading-standard-base";
const INCIDENT_FILES = [
  "apps/reading-advantage/components/user-signin-form.tsx",
  "apps/reading-advantage/lib/env.ts",
  "packages/api/src/routes/auth/index.ts",
  "packages/auth/src/index.ts",
  "packages/db/src/legacy-reading-transform/context.ts",
  "packages/db/src/legacy-reading-transform/runner.ts",
  "packages/db/src/legacy-reading-transform/tables.ts",
];

const mode = process.argv[2];
const repo = process.argv[3];
const source = process.argv[4];
const scratch = process.argv[5];
if (!mode || !repo || !source || !scratch) {
  console.error("usage: receipt-probe.ts r1|r2 <repo> <source> <scratch>");
  process.exit(2);
}

const entry = join(repo, "graphing-tools/repo-graph.ts");
const targetDb = join(scratch, mode === "r1" ? "accept-r1.db" : "accept-r2.db");

let argv: string[];
if (mode === "r1") {
  copyFileSync(source, targetDb);
  const files = INCIDENT_FILES.map((path) => join(WORKTREE, path));
  argv = ["update", targetDb, ...files, "--json"];
} else {
  if (existsSync(targetDb)) {
    console.error(`refusing to overwrite ${targetDb}`);
    process.exit(2);
  }
  argv = ["scan", source, targetDb];
}

const child = Bun.spawn([process.execPath, entry, ...argv], {
  cwd: repo,
  env: { ...process.env },
  stdout: "pipe",
  stderr: "pipe",
});
const outText = new Response(child.stdout).text();
const errText = new Response(child.stderr).text();
const start = Date.now();
let peakMiB = 0;
let killed: string | null = null;
const timeoutMs = mode === "r1" ? 900_000 : 600_000;
const capMiB = 3800;
while (true) {
  if (child.exitCode !== null) break;
  const elapsed = Date.now() - start;
  try {
    const status = readFileSync(`/proc/${child.pid}/status`, "utf8");
    const match = /VmHWM:\s*(\d+)\s*kB/.exec(status);
    if (match?.[1] !== undefined) {
      const mib = Number(match[1]) / 1024;
      if (mib > peakMiB) peakMiB = mib;
    }
  } catch {
    // The child exited between the loop check and the status read.
  }
  if (elapsed >= timeoutMs || peakMiB >= capMiB) {
    killed = elapsed >= timeoutMs ? "timeout" : "ceiling";
    try {
      child.kill("SIGKILL");
    } catch {
      killed = `${killed}+reap-failed`;
    }
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
}
const [stdout, stderr] = await Promise.all([outText, errText]);
const exitCode = await child.exited;
const elapsedMs = Date.now() - start;

let report: Record<string, unknown> = {};
if (mode === "r1") {
  try {
    report = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    report = {};
  }
}
const benchmark = (report["benchmark"] ?? {}) as Record<string, unknown>;
const rowCounts = (benchmark["rowCounts"] ?? {}) as Record<string, unknown>;

let dbState = "";
if (existsSync(targetDb)) {
  const db = new Database(targetDb, { readonly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").get() as Record<string, unknown>;
    const counts = db
      .prepare("SELECT (SELECT COUNT(*) FROM nodes) AS nodes, (SELECT COUNT(*) FROM edges) AS edges, (SELECT COUNT(*) FROM files) AS files")
      .get() as Record<string, unknown>;
    dbState = ` integrity=${JSON.stringify(integrity)} counts=${JSON.stringify(counts)}`;
  } finally {
    db.close();
  }
}

const summary = {
  mode,
  exitCode,
  killed,
  elapsedMs,
  peakMiB: Number(peakMiB.toFixed(1)),
  resultMode: report["mode"],
  fallbackReason: report["fallbackReason"],
  filesScanned: report["filesScanned"],
  affectedFileCount: report["affectedFileCount"],
  batches: benchmark["batches"],
  maxActiveProjects: benchmark["maxActiveProjects"],
  memoryLimitMiB: benchmark["memoryLimitMiB"],
  scannedFileCount: benchmark["scannedFileCount"],
  rowCounts,
  dbState: dbState.trim(),
};
console.log(JSON.stringify(summary, null, 2));
if (stderr.length > 0) {
  const lines = stderr.split("\n").filter((line) => line.trim() !== "");
  console.log(`STDERR_LINES=${lines.length}`);
  for (const line of lines.slice(-8)) console.log(`STDERR: ${line.slice(0, 300)}`);
}
if (exitCode !== 0 || killed) process.exit(1);
