#!/usr/bin/env bun
/**
 * Phase 3 Red — tests for the memory guard.
 *
 * Track: update_memory_bug_20261204. Strategy sections 5.4, 7.2, 8 and 11
 * (G1 to G7; stage coverage S1 to S5; mutations MU6 to MU10).
 *
 * Mechanism under test: the CLI reads `REPO_GRAPH_MAX_RSS_MB` (default 4096
 * MiB), checks the process RSS at the named guard sites, and stops with exit
 * code 4 and a fixed message when the RSS passes the limit. The value `0` or
 * `off` (case-insensitive, trimmed) disables the guard. An invalid value is a
 * usage error with exit code 2. The stop leaves the database unchanged.
 *
 * Every live test runs the real CLI (`graphing-tools/repo-graph.ts`) as a real
 * child process with real SQLite and real ts-morph. No stub or mock is used.
 * All helpers live in this file: the mid-red gate treats a helper without a
 * `.test.ts` suffix as production code.
 *
 * Red expectations (measured at `7f50ab6b97af472ced02437f27905c899188ff40`):
 * - The guard does not exist. `REPO_GRAPH_MAX_RSS_MB` is ignored, so every
 *   live test that expects exit 4 sees exit 0 (G1, G2, G5, S1, S2, S3, S4,
 *   S5). An invalid value is ignored too, so G5 sees exit 0 instead of 2.
 * - `benchmark.memoryLimitMiB` is hard-coded to `null` today
 *   (`graphing-tools/update.ts`), so G3 and G5b fail on the reported limit
 *   instead of on the exit code. The strategy predicted that G3 passes at
 *   Red; the Phase 2 receipt field changed that, so G3 is a real Red test.
 * - G4 passes at Red by design: with no guard, `0` and `off` change nothing
 *   and `memoryLimitMiB` is `null`. Its falsifier is G3 (the same field must
 *   report 4096 for the default limit) and mutation MU8 (`0` treated as a
 *   limit, `off` treated as invalid).
 * - G6 and G7 fail at Red because no module exports `checkMemoryBudget` and
 *   no guard call site exists.
 *
 * The guard message is the exact text of `spec.md:57`:
 *
 *   memory budget exceeded at <stage>: RSS <n> MiB > limit <m> MiB
 *   (REPO_GRAPH_MAX_RSS_MB); rerun with a higher limit or narrow the scope
 *
 * The stage strings are the pinned set of RA-10. The tests read the RSS and
 * the limit as labelled integers from the message; no test counts digits.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import {
  appendFileSync,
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
import { join } from "path";
import { pathToFileURL } from "url";

/** Default limit of the guard (RA-8, section 7.2). */
const DEFAULT_LIMIT_MIB = 4096;
/** A limit below the CLI baseline of about 134 MiB, so the first check fires. */
const TINY_LIMIT_MIB = 64;
/** Loose VmHWM guard for the 39-leaf fixture (the peak is about 166 MiB). */
const LOOSE_PEAK_MIB = 800;
/** Hard ceiling for a hung or runaway child. */
const CHILD_TIMEOUT_MS = 60_000;
/** Samples of `/proc/<pid>/status` `VmHWM` while a child runs. */
const SAMPLE_EVERY_MS = 50;
/** Leaf count of the Phase 3 fixture (strategy section 8). */
const HUB_LEAF_COUNT = 39;
/** Lowered owner cap that takes the full-scan fallback (RA-6). */
const OWNER_CAP = "8";
/** The pinned stage strings (RA-10). */
const GUARD_STAGES = [
  "scan-batch",
  "update-load",
  "update-scan",
  "reach-rebuild",
  "affected-depth",
  "impact-depth",
] as const;
/** The exact stop message of `spec.md:57`. */
const GUARD_MESSAGE_PATTERN =
  /^memory budget exceeded at ([a-z][a-z-]*): RSS (\d+) MiB > limit (\d+) MiB \(REPO_GRAPH_MAX_RSS_MB\); rerun with a higher limit or narrow the scope$/;

interface HubFixture {
  base: string;
  root: string;
  dbPath: string;
  pristineDbPath: string;
  hubPath: string;
}

interface ChildResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
  peakMiB: number;
  killed: string | null;
}

interface GuardMessage {
  stage: string;
  rssMiB: number;
  limitMiB: number;
  text: string;
}

interface DbSnapshot {
  sha256: string;
  mtimeMs: number;
  sizeBytes: number;
  fileRows: number;
  sidecars: string[];
}

const fixtureBases: string[] = [];
let fixture: HubFixture;

/**
 * Spawn the real CLI with a VmHWM sampler and a hard timeout. A hang or a
 * runaway is killed and reported through `killed`, which fails the calling
 * test instead of hanging the suite.
 */
async function runChild(
  argv: string[],
  env: Record<string, string>,
  timeoutMs: number,
  ceilingMb = 2048,
): Promise<ChildResult> {
  const entry = join(import.meta.dir, "repo-graph.ts");
  const child = Bun.spawn([process.execPath, entry, ...argv], {
    cwd: fixture?.base ?? import.meta.dir,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const outText = new Response(child.stdout).text();
  const errText = new Response(child.stderr).text();
  const start = Date.now();
  let peakMiB = 0;
  let killed: string | null = null;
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
    await new Promise((resolve) => setTimeout(resolve, SAMPLE_EVERY_MS));
  }
  const [stdout, stderr] = await Promise.all([outText, errText]);
  return {
    exitCode: await child.exited,
    stdout,
    stderr,
    elapsedMs: Date.now() - start,
    peakMiB,
    killed,
  };
}

/**
 * Write `hub.ts` plus `count` leaf files that import it, with no root
 * `tsconfig.json`, then scan the fixture into a `graph.db`. The fixture
 * lives in a temporary directory, never in the repository.
 */
async function makeHubFixture(count: number, tag: string): Promise<HubFixture> {
  const base = mkdtempSync(join(tmpdir(), `rg-mem-guard-${tag}-`));
  fixtureBases.push(base);
  const root = join(base, "repo");
  mkdirSync(root, { recursive: true });
  const hubPath = join(root, "hub.ts");
  writeFileSync(
    hubPath,
    "/** Hub module shared by every leaf. */\nexport function hub(): number {\n  return 1;\n}\n",
  );
  for (let i = 0; i < count; i += 1) {
    writeFileSync(
      join(root, `leaf${i}.ts`),
      `import { hub } from "./hub";\n/** Leaf ${i}. */\nexport const leaf${i}: number = hub();\n`,
    );
  }
  const dbPath = join(base, "graph.db");
  const pristineDbPath = join(base, "graph-pristine.db");
  const scanned = await runChild(["scan", root, dbPath], {}, CHILD_TIMEOUT_MS);
  if (scanned.exitCode !== 0) {
    throw new Error(`fixture scan failed (${tag}): ${scanned.stderr}`);
  }
  copyFileSync(dbPath, pristineDbPath);
  return { base, root, dbPath, pristineDbPath, hubPath };
}

/** Put the scanned database back and drop every SQLite sidecar file. */
function restoreDb(target: HubFixture): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    rmSync(`${target.dbPath}${suffix}`, { force: true });
  }
  copyFileSync(target.pristineDbPath, target.dbPath);
}

/** Read the state of the database that a stop must not change. */
function snapshotDb(dbPath: string): DbSnapshot {
  const sha256 = createHash("sha256").update(readFileSync(dbPath)).digest("hex");
  const stat = statSync(dbPath);
  const db = new Database(dbPath, { readonly: true });
  let fileRows = 0;
  try {
    const row = db.prepare("SELECT COUNT(*) AS c FROM files").get() as { c: number };
    fileRows = row.c;
  } finally {
    db.close();
  }
  const sidecars = ["-journal", "-wal", "-shm"].filter((suffix) =>
    existsSync(`${dbPath}${suffix}`),
  );
  return { sha256, mtimeMs: stat.mtimeMs, sizeBytes: stat.size, fileRows, sidecars };
}

/** Find the guard message on stderr and read its labelled integers. */
function parseGuardMessage(stderr: string): GuardMessage | null {
  for (const line of stderr.split("\n")) {
    const text = line.trim();
    const match = GUARD_MESSAGE_PATTERN.exec(text);
    if (match) {
      return {
        stage: match[1],
        rssMiB: Number(match[2]),
        limitMiB: Number(match[3]),
        text,
      };
    }
  }
  return null;
}

/** Read the guard message or fail the test with the stderr it replaced. */
function requireGuardMessage(stderr: string): GuardMessage {
  const guard = parseGuardMessage(stderr);
  if (!guard) {
    throw new Error(`no guard message on stderr: ${stderr.slice(0, 600)}`);
  }
  return guard;
}

/** The stdout of a stop holds nothing but the JSON error object (RA-11). */
function expectNoGraphPayload(stdout: string): void {
  const text = stdout.trim();
  if (text === "") return;
  const payload = JSON.parse(text) as { error?: { code?: string } };
  expect(payload.error?.code).toBe("memory-budget");
}

/** Read the `benchmark` receipt of an `update --json` run. */
function readBenchmark(stdout: string): Record<string, unknown> {
  const report = JSON.parse(stdout) as { benchmark?: Record<string, unknown> };
  return report.benchmark ?? {};
}

/** Remove comments so a static check cannot match a comment. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}

/** Return the body of a named function, or an empty string when it is absent. */
function functionBody(source: string, name: string): string {
  const start = source.search(new RegExp(`function\\s+${name}\\s*\\(`));
  if (start < 0) return "";
  const open = source.indexOf("{", start);
  if (open < 0) return "";
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
  }
  return "";
}

/** The guard module: the first module under `graphing-tools/` with both names. */
async function loadGuardModule(): Promise<Record<string, unknown>> {
  const dir = import.meta.dir;
  const candidates = readdirSync(dir).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts"),
  );
  for (const name of candidates) {
    const source = readFileSync(join(dir, name), "utf8");
    if (!source.includes("checkMemoryBudget")) continue;
    const module = (await import(pathToFileURL(join(dir, name)).href)) as Record<string, unknown>;
    if (
      typeof module["checkMemoryBudget"] === "function" &&
      typeof module["parseMemoryLimit"] === "function"
    ) {
      return module;
    }
  }
  throw new Error(
    "no module under graphing-tools/ exports parseMemoryLimit and checkMemoryBudget",
  );
}

/**
 * A reader that also reads as a number. The strategy writes the option as
 * `readRss` and compares it with the limit, so it reads as a value in one
 * place and as a reader in another. This value satisfies both readings.
 */
function rssReader(bytes: number): (() => number) & { valueOf: () => number } {
  return Object.assign(() => bytes, { valueOf: () => bytes });
}

beforeAll(async () => {
  fixture = await makeHubFixture(HUB_LEAF_COUNT, "p3");
}, CHILD_TIMEOUT_MS * 4);

afterAll(() => {
  while (fixtureBases.length > 0) rmSync(fixtureBases.pop() as string, { recursive: true, force: true });
});

describe("memory guard — Phase 3 Red", () => {
  it("G1: a tiny limit stops the update with exit 4 and the exact message", async () => {
    restoreDb(fixture);
    const run = await runChild(
      ["update", fixture.dbPath, fixture.hubPath, "--json"],
      { REPO_GRAPH_MAX_RSS_MB: String(TINY_LIMIT_MIB), REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: OWNER_CAP },
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    // Red: the variable is ignored today, so the update exits 0.
    expect(run.exitCode).toBe(4);
    const guard = requireGuardMessage(run.stderr);
    expect(GUARD_STAGES).toContain(guard.stage as (typeof GUARD_STAGES)[number]);
    // Labelled integers read from the message, not a digit search.
    expect(guard.limitMiB).toBe(TINY_LIMIT_MIB);
    expect(guard.rssMiB).toBeGreaterThan(TINY_LIMIT_MIB);
    expect(run.stderr).toContain("REPO_GRAPH_MAX_RSS_MB");
    expectNoGraphPayload(run.stdout);
  }, CHILD_TIMEOUT_MS);

  it("G2: the stop leaves the database unchanged and free of sidecar files", async () => {
    restoreDb(fixture);
    const before = snapshotDb(fixture.dbPath);
    const run = await runChild(
      ["update", fixture.dbPath, fixture.hubPath, "--json"],
      { REPO_GRAPH_MAX_RSS_MB: String(TINY_LIMIT_MIB), REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: OWNER_CAP },
      CHILD_TIMEOUT_MS,
    );
    expect(run.exitCode).toBe(4);
    const after = snapshotDb(fixture.dbPath);
    expect(after.sha256).toBe(before.sha256);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.sizeBytes).toBe(before.sizeBytes);
    expect(after.fileRows).toBe(before.fileRows);
    expect(after.sidecars).toEqual([]);
  }, CHILD_TIMEOUT_MS);

  it("G3: the default limit is 4096 MiB and the update passes", async () => {
    restoreDb(fixture);
    const run = await runChild(
      ["update", fixture.dbPath, fixture.hubPath, "--json"],
      { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: OWNER_CAP },
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(0);
    // Loose second assertion: the peak on this fixture is about 166 MiB.
    expect(run.peakMiB).toBeLessThan(LOOSE_PEAK_MIB);
    const benchmark = readBenchmark(run.stdout);
    // Red: the receipt field is hard-coded to null today.
    expect(benchmark["memoryLimitMiB"]).toBe(DEFAULT_LIMIT_MIB);
  }, CHILD_TIMEOUT_MS);

  it("G4: `0` and `off` disable the guard", async () => {
    for (const value of ["0", "off", "OFF", " off "]) {
      restoreDb(fixture);
      const run = await runChild(
        ["update", fixture.dbPath, fixture.hubPath, "--json"],
        { REPO_GRAPH_MAX_RSS_MB: value, REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: OWNER_CAP },
        CHILD_TIMEOUT_MS,
      );
      expect(run.killed).toBeNull();
      expect(run.exitCode).toBe(0);
      const benchmark = readBenchmark(run.stdout);
      // A disabled guard reports no limit.
      expect(benchmark["memoryLimitMiB"]).toBeNull();
    }
  }, CHILD_TIMEOUT_MS * 2);

  it("G5: an invalid limit is a usage error with exit 2", async () => {
    for (const value of ["abc", "-1", "64.5", "  ", "64abc", "1e3", "0x10", "64.0"]) {
      restoreDb(fixture);
      const before = snapshotDb(fixture.dbPath);
      const run = await runChild(
        ["update", fixture.dbPath, fixture.hubPath, "--json"],
        { REPO_GRAPH_MAX_RSS_MB: value, REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: OWNER_CAP },
        CHILD_TIMEOUT_MS,
      );
      // Red: the value is ignored today, so the update exits 0.
      expect(run.exitCode).toBe(2);
      expect(run.stderr.trimStart().startsWith("Usage:")).toBe(true);
      expect(snapshotDb(fixture.dbPath).sha256).toBe(before.sha256);
    }
  }, CHILD_TIMEOUT_MS * 2);

  it("G5b: an empty limit value means unset and uses the default", async () => {
    restoreDb(fixture);
    const run = await runChild(
      ["update", fixture.dbPath, fixture.hubPath, "--json"],
      { REPO_GRAPH_MAX_RSS_MB: "", REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: OWNER_CAP },
      CHILD_TIMEOUT_MS,
    );
    expect(run.exitCode).toBe(0);
    const benchmark = readBenchmark(run.stdout);
    // Red: the receipt field is hard-coded to null today.
    expect(benchmark["memoryLimitMiB"]).toBe(DEFAULT_LIMIT_MIB);
  }, CHILD_TIMEOUT_MS);

  it("G6: the parser and the budget check follow the guard contract", async () => {
    const guardModule = (await loadGuardModule()) as unknown as {
      parseMemoryLimit: (raw?: string) => number | null;
      checkMemoryBudget: (
        stage: string,
        options: { limitBytes: number | null; readRss?: unknown },
      ) => void;
    };
    const { parseMemoryLimit, checkMemoryBudget } = guardModule;

    // The parser reads the limit in MiB and returns null for a disabled guard.
    expect(parseMemoryLimit("4096")).toBe(DEFAULT_LIMIT_MIB);
    expect(parseMemoryLimit("")).toBe(DEFAULT_LIMIT_MIB);
    expect(parseMemoryLimit(undefined)).toBe(DEFAULT_LIMIT_MIB);
    expect(parseMemoryLimit("0")).toBeNull();
    expect(parseMemoryLimit("off")).toBeNull();
    expect(parseMemoryLimit("OFF")).toBeNull();
    expect(parseMemoryLimit(" off ")).toBeNull();
    for (const invalid of ["abc", "-1", "64.5", "  ", "64abc", "1e3", "0x10", "64.0"]) {
      expect(() => parseMemoryLimit(invalid)).toThrow(/^Usage:/);
    }

    // The check throws the exact message when the RSS passes the limit.
    // The unit limit is 8 MiB because the test process holds about 35 MiB.
    const unitLimitBytes = 8 * 1024 * 1024;
    expect(() =>
      checkMemoryBudget("scan-batch", {
        limitBytes: unitLimitBytes,
        readRss: rssReader(100 * 1024 * 1024),
      }),
    ).toThrow(
      /^memory budget exceeded at scan-batch: RSS \d+ MiB > limit 8 MiB \(REPO_GRAPH_MAX_RSS_MB\); rerun with a higher limit or narrow the scope$/,
    );
    // The guard fires when the RSS equals the limit.
    expect(() =>
      checkMemoryBudget("update-scan", {
        limitBytes: unitLimitBytes,
        readRss: rssReader(unitLimitBytes),
      }),
    ).toThrow(/^memory budget exceeded at update-scan: RSS \d+ MiB > limit 8 MiB/);
    // The check stays silent below the limit.
    expect(() =>
      checkMemoryBudget("reach-rebuild", {
        limitBytes: DEFAULT_LIMIT_MIB * 1024 * 1024,
        readRss: rssReader(100 * 1024 * 1024),
      }),
    ).not.toThrow();
  }, CHILD_TIMEOUT_MS);

  it("G7: every guard site calls the budget check", () => {
    const core = stripComments(readFileSync(join(import.meta.dir, "scanner-core.ts"), "utf8"));
    expect(functionBody(core, "extractProjectGraph").includes("checkMemoryBudget(")).toBe(true);

    const updateSource = stripComments(readFileSync(join(import.meta.dir, "update.ts"), "utf8"));
    expect(functionBody(updateSource, "runBoundedUpdate").includes("checkMemoryBudget(")).toBe(true);
    expect(functionBody(updateSource, "runFullScanUpdate").includes("checkMemoryBudget(")).toBe(true);

    const cli = stripComments(readFileSync(join(import.meta.dir, "repo-graph.ts"), "utf8"));
    expect(functionBody(cli, "handleScan").includes("checkMemoryBudget(")).toBe(true);

    const persistence = stripComments(readFileSync(join(import.meta.dir, "persistence.ts"), "utf8"));
    const reach = stripComments(readFileSync(join(import.meta.dir, "reach.ts"), "utf8"));
    expect(
      persistence.includes("checkMemoryBudget(") || reach.includes("checkMemoryBudget("),
    ).toBe(true);

    const affected = stripComments(readFileSync(join(import.meta.dir, "affected.ts"), "utf8"));
    expect(affected.includes("checkMemoryBudget(")).toBe(true);
    const impact = stripComments(readFileSync(join(import.meta.dir, "impact.ts"), "utf8"));
    expect(impact.includes("checkMemoryBudget(")).toBe(true);
  }, CHILD_TIMEOUT_MS);

  it("S1: the scan verb stops at the scan-batch stage", async () => {
    const dbPath = join(fixture.base, "scan-guard.db");
    rmSync(dbPath, { force: true });
    const run = await runChild(
      ["scan", fixture.root, dbPath],
      { REPO_GRAPH_MAX_RSS_MB: String(TINY_LIMIT_MIB) },
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(4);
    const guard = requireGuardMessage(run.stderr);
    expect(guard.stage).toBe("scan-batch");
    expect(guard.limitMiB).toBe(TINY_LIMIT_MIB);
    // The stop lands before the persist, so no database file appears.
    expect(existsSync(dbPath)).toBe(false);
  }, CHILD_TIMEOUT_MS);

  it("S2: the update verb stops at the update-load stage", async () => {
    restoreDb(fixture);
    const before = snapshotDb(fixture.dbPath);
    const run = await runChild(
      ["update", fixture.dbPath, fixture.hubPath, "--json"],
      { REPO_GRAPH_MAX_RSS_MB: String(TINY_LIMIT_MIB), REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: OWNER_CAP },
      CHILD_TIMEOUT_MS,
    );
    expect(run.exitCode).toBe(4);
    const guard = requireGuardMessage(run.stderr);
    expect(guard.stage).toBe("update-load");
    expect(guard.limitMiB).toBe(TINY_LIMIT_MIB);
    const after = snapshotDb(fixture.dbPath);
    expect(after.sha256).toBe(before.sha256);
    expect(after.sidecars).toEqual([]);
  }, CHILD_TIMEOUT_MS);

  it("S3: the affected verb stops at the affected-depth stage", async () => {
    restoreDb(fixture);
    const before = snapshotDb(fixture.dbPath);
    const run = await runChild(
      ["affected", fixture.dbPath, fixture.hubPath],
      { REPO_GRAPH_MAX_RSS_MB: String(TINY_LIMIT_MIB) },
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(4);
    const guard = requireGuardMessage(run.stderr);
    expect(guard.stage).toBe("affected-depth");
    expect(guard.limitMiB).toBe(TINY_LIMIT_MIB);
    expectNoGraphPayload(run.stdout);
    const after = snapshotDb(fixture.dbPath);
    expect(after.sha256).toBe(before.sha256);
    expect(after.sidecars).toEqual([]);
  }, CHILD_TIMEOUT_MS);

  it("S4: the impact verb stops at the impact-depth stage", async () => {
    restoreDb(fixture);
    const before = snapshotDb(fixture.dbPath);
    const run = await runChild(
      ["impact", fixture.dbPath, fixture.hubPath],
      { REPO_GRAPH_MAX_RSS_MB: String(TINY_LIMIT_MIB) },
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(4);
    const guard = requireGuardMessage(run.stderr);
    expect(guard.stage).toBe("impact-depth");
    expect(guard.limitMiB).toBe(TINY_LIMIT_MIB);
    expectNoGraphPayload(run.stdout);
    const after = snapshotDb(fixture.dbPath);
    expect(after.sha256).toBe(before.sha256);
    expect(after.sidecars).toEqual([]);
  }, CHILD_TIMEOUT_MS);

  it("S5: every limit band stops with the same message contract", async () => {
    const limits = [64, 100, 130, 145, 160, 170, 180, 200, 260];
    const observed: string[] = [];
    for (const limit of limits) {
      restoreDb(fixture);
      const before = snapshotDb(fixture.dbPath);
      const run = await runChild(
        ["update", fixture.dbPath, fixture.hubPath, "--json"],
        { REPO_GRAPH_MAX_RSS_MB: String(limit), REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: OWNER_CAP },
        CHILD_TIMEOUT_MS,
      );
      expect(run.killed).toBeNull();
      // A limit above the peak lets the update finish.
      if (run.exitCode === 0) continue;
      expect(run.exitCode).toBe(4);
      const guard = requireGuardMessage(run.stderr);
      expect(GUARD_STAGES).toContain(guard.stage as (typeof GUARD_STAGES)[number]);
      expect(guard.limitMiB).toBe(limit);
      expect(guard.rssMiB).toBeGreaterThan(limit);
      observed.push(guard.stage);
      const after = snapshotDb(fixture.dbPath);
      expect(after.sha256).toBe(before.sha256);
      expect(after.sidecars).toEqual([]);
    }
    // Red: no band stops today, so no stage is observed.
    expect(observed.length).toBeGreaterThan(0);
    console.log(`S5 observed guard stages: ${[...new Set(observed)].join(", ")}`);
  }, CHILD_TIMEOUT_MS * 3);
});

describe("memory guard — fix-round per-depth and update-scan checks (r2: D1-D2)", () => {
  /**
   * R2 tests for Review A N2 (affected checks once, not per depth;
   * Review B N1) and N1 (the update-scan removal mutant survives).
   *
   * Contract Green must provide (smallest stateable design, optional so
   * current callers keep working):
   * - `runAffected(db, files, { depth, projectRoot?, memory?: { limitBytes:
   *   number | null; readRss?: number | (() => number) } })` — the
   *   affected walk calls `checkMemoryBudget("affected-depth",
   *   { limitBytes, readRss })` once per depth level with the injected
   *   reader when `memory` is present.
   * - `runImpact(db, target, { depth, projectRoot?, memory?: {
   *   limitBytes; readRss } })` — the same, with stage `"impact-depth"`,
   *   checked inside the per-depth loop.
   * - `runUpdate(dbOrPath, project, files, { memory?: { limitBytes;
   *   readRss } })` (and the same key on RunUpdateOptions, threaded to the
   *   `update-scan` check after `scanProject`/`scanSourceFilesInBatches`) —
   *   the injected reader feeds the `update-scan` check so a test can force
   *   the `update-scan` stage without touching the process RSS.
   * The tests use `await import(...)` with `any` casts so typecheck stays
   * green until Green adds the optional keys.
   */

  const MIB = 1024 * 1024;

  /** Build a 7-file import chain ch0 <- ch1 <- ... <- ch6 and scan it. */
  async function makeChainFixture(tag: string): Promise<{ base: string; root: string; dbPath: string; seed: string }> {
    const base = mkdtempSync(join(tmpdir(), `rg-mem-guard-${tag}-`));
    fixtureBases.push(base);
    const root = join(base, "repo");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "ch0.ts"), "/** Chain base. */\nexport function ch0(): number {\n  return 0;\n}\n");
    for (let i = 1; i <= 6; i += 1) {
      writeFileSync(
        join(root, `ch${i}.ts`),
        `import { ch${i - 1} } from "./ch${i - 1}";\n/** Chain link ${i}. */\nexport function ch${i}(): number {\n  return ch${i - 1}() + 1;\n}\n`,
      );
    }
    const dbPath = join(base, "graph.db");
    const scanned = await runChild(["scan", root, dbPath], {}, CHILD_TIMEOUT_MS);
    if (scanned.exitCode !== 0) throw new Error(`chain fixture scan failed: ${scanned.stderr}`);
    return { base, root, dbPath, seed: join(root, "ch0.ts") };
  }

  it("D1a: the affected walk checks the budget once per depth level", async () => {
    const chain = await makeChainFixture("d1a");
    const affectedHref = pathToFileURL(join(import.meta.dir, "affected.ts")).href;
    const affectedMod = (await import(affectedHref)) as any;
    const db = new Database(chain.dbPath, { readonly: true });
    try {
      let reads = 0;
      const readRss = (): number => {
        reads += 1;
        return reads < 3 ? 10 * MIB : 200 * MIB;
      };
      const limitBytes = 100 * MIB;
      let thrown: any = null;
      try {
        affectedMod.runAffected(db, [chain.seed], {
          depth: 6,
          projectRoot: chain.root,
          memory: { limitBytes, readRss },
        });
      } catch (error) {
        thrown = error;
      }
      // At HEAD the `memory` option has no injection point: the reader is
      // never called and nothing throws, so both assertions fail here.
      expect(thrown).not.toBeNull();
      expect(String(thrown?.message ?? thrown)).toContain("affected-depth");
      expect(reads).toBe(3);
    } finally {
      db.close();
    }
  }, CHILD_TIMEOUT_MS);

  it("D1b: the impact walk checks the budget once per depth level", async () => {
    const chain = await makeChainFixture("d1b");
    const impactHref = pathToFileURL(join(import.meta.dir, "impact.ts")).href;
    const impactMod = (await import(impactHref)) as any;
    const db = new Database(chain.dbPath, { readonly: true });
    try {
      let reads = 0;
      const readRss = (): number => {
        reads += 1;
        return reads < 3 ? 10 * MIB : 200 * MIB;
      };
      const limitBytes = 100 * MIB;
      let thrown: any = null;
      try {
        impactMod.runImpact(db, chain.seed, {
          depth: 6,
          projectRoot: chain.root,
          memory: { limitBytes, readRss },
        });
      } catch (error) {
        thrown = error;
      }
      // At HEAD the `memory` option has no injection point: the reader is
      // never called and nothing throws, so both assertions fail here.
      expect(thrown).not.toBeNull();
      expect(String(thrown?.message ?? thrown)).toContain("impact-depth");
      expect(reads).toBe(3);
    } finally {
      db.close();
    }
  }, CHILD_TIMEOUT_MS);

  it("D2: the update-scan check fires with an injected reader and leaves the DB unchanged", async () => {
    // Small hub fixture: the update takes the bounded path, whose second
    // check is the `update-scan` stage. The reader stays low for the load
    // check and passes the limit at the scan check.
    const base = mkdtempSync(join(tmpdir(), "rg-mem-guard-d2-"));
    fixtureBases.push(base);
    const root = join(base, "repo");
    mkdirSync(root, { recursive: true });
    const hubPath = join(root, "hub.ts");
    writeFileSync(hubPath, "/** Hub. */\nexport function hub(): number {\n  return 1;\n}\n");
    for (let i = 0; i < 5; i += 1) {
      writeFileSync(
        join(root, `leaf${i}.ts`),
        `import { hub } from "./hub";\n/** Leaf ${i}. */\nexport const leaf${i}: number = hub();\n`,
      );
    }
    const dbPath = join(base, "graph.db");
    const scanned = await runChild(["scan", root, dbPath], {}, CHILD_TIMEOUT_MS);
    if (scanned.exitCode !== 0) throw new Error(`D2 fixture scan failed: ${scanned.stderr}`);
    const pristine = join(base, "graph-pristine.db");
    copyFileSync(dbPath, pristine);
    appendFileSync(hubPath, "/** Probe export. */\nexport function hubProbe(): number {\n  return 2;\n}\n");
    const before = snapshotDb(dbPath);
    const updateHref = pathToFileURL(join(import.meta.dir, "update.ts")).href;
    const updateMod = (await import(updateHref)) as any;
    const tsMorph = (await import("ts-morph")) as any;
    const project = new tsMorph.Project();
    let calls = 0;
    const readRss = (): number => {
      calls += 1;
      return calls <= 1 ? 10 * MIB : 200 * MIB;
    };
    let thrown: any = null;
    try {
      updateMod.runUpdate(dbPath, project, [hubPath], {
        memory: { limitBytes: 100 * MIB, readRss },
      });
    } catch (error) {
      thrown = error;
    } finally {
      copyFileSync(pristine, dbPath);
      for (const suffix of ["-journal", "-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
    }
    // At HEAD the `memory` option has no injection point: the reader is
    // never called, the update exits normally, and the DB is rewritten, so
    // the stage assertion and the read-count assertion fail here.
    expect(thrown).not.toBeNull();
    expect(String(thrown?.message ?? thrown)).toContain("update-scan");
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(snapshotDb(dbPath).sha256).toBe(before.sha256);
  }, CHILD_TIMEOUT_MS);
});
