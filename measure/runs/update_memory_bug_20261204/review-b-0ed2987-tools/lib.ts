import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

export const REPO_ROOT = "/home/daniebo/Desktop/repo-graph";
export const CLI = join(REPO_ROOT, "graphing-tools/repo-graph.ts");

export interface ChildResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
  peakMiB: number;
  killed: string | null;
  signal: string | null;
}

/**
 * Spawn the real CLI with a VmHWM sampler and a hard wall-clock timeout.
 *
 * @param argv CLI arguments after the script path.
 * @param env Extra environment entries merged over process.env.
 * @param timeoutMs Wall-clock cap; the child is SIGKILLed when it is reached.
 * @param ceilingMb Optional VmHWM ceiling; the child is SIGKILLed above it.
 * @returns Exit code, streams, elapsed time, and sampled peak RSS.
 */
export async function runChild(
  argv: string[],
  env: Record<string, string>,
  timeoutMs = 120_000,
  ceilingMb = 4096,
): Promise<ChildResult> {
  const child = Bun.spawn([process.execPath, CLI, ...argv], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const outText = new Response(child.stdout).text();
  const errText = new Response(child.stderr).text();
  const start = Date.now();
  let peakMiB = 0;
  let killed: string | null = null;
  let signal: string | null = null;
  for (;;) {
    if (child.exitCode !== null) break;
    const elapsedMs = Date.now() - start;
    let mib = 0;
    try {
      const status = readFileSync(`/proc/${child.pid}/status`, "utf8");
      const match = /VmHWM:\s*(\d+)\s*kB/.exec(status);
      if (match?.[1] !== undefined) mib = Number(match[1]) / 1024;
    } catch {
      mib = 0;
    }
    if (mib > peakMiB) peakMiB = mib;
    if (elapsedMs >= timeoutMs || mib >= ceilingMb) {
      killed = elapsedMs >= timeoutMs ? "timeout" : "ceiling";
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
  if (exitCode !== 0 && exitCode !== null) signal = signalFromExit(exitCode);
  return { exitCode, stdout, stderr, elapsedMs: Date.now() - start, peakMiB, killed, signal };
}

/**
 * Spawn a child and send one signal after a fixed delay.
 *
 * @param argv CLI arguments after the script path.
 * @param env Extra environment entries merged over process.env.
 * @param delayMs Delay before the signal is sent.
 * @param signame Signal name, for example SIGTERM or SIGKILL.
 * @param timeoutMs Wall-clock cap.
 * @returns Exit code, streams, elapsed time, peak RSS, and the signal sent.
 */
export async function runChildSignalled(
  argv: string[],
  env: Record<string, string>,
  delayMs: number,
  signame: "SIGTERM" | "SIGKILL" | "SIGINT",
  timeoutMs = 120_000,
): Promise<ChildResult & { sent: string }> {
  const child = Bun.spawn([process.execPath, CLI, ...argv], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const outText = new Response(child.stdout).text();
  const errText = new Response(child.stderr).text();
  const exitPromise = child.exited;
  let exited = false;
  void exitPromise.then(() => { exited = true; });
  const start = Date.now();
  let peakMiB = 0;
  let sent = "none";
  for (;;) {
    if (exited) break;
    const elapsedMs = Date.now() - start;
    let mib = 0;
    try {
      const status = readFileSync(`/proc/${child.pid}/status`, "utf8");
      const match = /VmHWM:\s*(\d+)\s*kB/.exec(status);
      if (match?.[1] !== undefined) mib = Number(match[1]) / 1024;
    } catch {
      mib = 0;
    }
    if (mib > peakMiB) peakMiB = mib;
    if (elapsedMs >= delayMs && sent === "none") {
      try {
        child.kill(signame);
        sent = signame;
      } catch {
        sent = `${signame}+failed`;
      }
    }
    if (elapsedMs >= timeoutMs) {
      try { child.kill("SIGKILL"); } catch { /* best effort */ }
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const [stdout, stderr] = await Promise.all([outText, errText]);
  const exitCode = await exitPromise;
  return {
    exitCode,
    stdout,
    stderr,
    elapsedMs: Date.now() - start,
    peakMiB,
    killed: null,
    signal: signalFromExit(exitCode),
    sent,
  };
}

function signalFromExit(code: number | null): string | null {
  if (code === null) return null;
  if (code >= 128) return `signal:${code - 128}`;
  return null;
}

export interface Fixture {
  base: string;
  root: string;
  dbPath: string;
  pristineDbPath: string;
  hubPath: string;
  leaves: string[];
}

/**
 * Write a hub plus `count` leaf files and scan them into a database.
 *
 * @param count Number of leaf files that all import the hub.
 * @param tag Short tag used in the temporary directory name.
 * @returns Paths of the fixture.
 */
export async function makeHubFixture(count: number, tag: string): Promise<Fixture> {
  const base = mkdtempSync(join(tmpdir(), `rg-rb-${tag}-`));
  const root = join(base, "repo");
  mkdirSync(root, { recursive: true });
  const hubPath = join(root, "hub.ts");
  writeFileSync(
    hubPath,
    "/** Hub module shared by every leaf. */\nexport function hub(): number {\n  return 1;\n}\n",
  );
  const leaves: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const leaf = join(root, `leaf${i}.ts`);
    leaves.push(leaf);
    writeFileSync(
      leaf,
      `import { hub } from "./hub";\n/** Leaf ${i}. */\nexport const leaf${i}: number = hub();\n`,
    );
  }
  const dbPath = join(base, "graph.db");
  const scanned = await runChild(["scan", root, dbPath], {}, 120_000);
  if (scanned.exitCode !== 0) {
    throw new Error(`fixture scan failed (${tag}) code=${scanned.exitCode}: ${scanned.stderr}`);
  }
  const pristineDbPath = join(base, "graph-pristine.db");
  copyFileSync(dbPath, pristineDbPath);
  return { base, root, dbPath, pristineDbPath, hubPath, leaves };
}

export function restoreDb(fixture: Fixture): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    rmSync(`${fixture.dbPath}${suffix}`, { force: true });
  }
  copyFileSync(fixture.pristineDbPath, fixture.dbPath);
}

export interface DbSnapshot {
  sha256: string;
  mtimeMs: number;
  sizeBytes: number;
  fileRows: number;
  integrity: string;
  sidecars: string[];
}

export function snapshotDb(dbPath: string): DbSnapshot {
  const sha256 = createHash("sha256").update(readFileSync(dbPath)).digest("hex");
  const stat = statSync(dbPath);
  const db = new Database(dbPath, { readonly: true });
  let fileRows = 0;
  let integrity = "unknown";
  try {
    fileRows = (db.prepare("SELECT COUNT(*) AS c FROM files").get() as { c: number }).c;
    integrity = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
  } finally {
    db.close();
  }
  const sidecars = ["-journal", "-wal", "-shm"].filter((s) =>
    existsSync(`${dbPath}${s}`),
  );
  return { sha256, mtimeMs: stat.mtimeMs, sizeBytes: stat.size, fileRows, integrity, sidecars };
}

/** Count leftover repo-graph batch stage directories under the process TMPDIR. */
export function leftoverStageDirs(): string[] {
  const dir = tmpdir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.startsWith("repo-graph-batch-snapshot-"));
}

/** Does a string contain C0 control characters other than tab and newline? */
export function hasControlChars(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 && ch !== "\n" && ch !== "\t") return true;
    if (code === 0x7f) return true;
  }
  return false;
}

export function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, resolve, join, Database };
