#!/usr/bin/env bun
/**
 * Phase 2 Red — regression tests for the unbounded `update` fallback.
 *
 * Track: update_memory_bug_20261204. Strategy sections 8 and 10
 * (FX-M1, M1 to M6; mutations MU1 to MU6).
 *
 * Mechanism under test: a hub file whose reverse-importer fan-in exceeds the
 * owner cap (`maxRelationshipOwners` 256) takes the full-scan fallback in
 * `runFullScanUpdate` (`graphing-tools/update.ts`). Pre-fix the fallback
 * builds one monolithic type-checking Project over every `**\/*.ts` file
 * (`ensureFullProject`) and emits no `benchmark.batches` field. Post-fix the
 * fallback scans the closure in bounded batches of 32 and reports
 * `benchmark.batches`, `benchmark.maxActiveProjects`, and
 * `benchmark.memoryLimitMiB`.
 *
 * Every live test runs the real CLI (`graphing-tools/repo-graph.ts`) as a
 * real child process with real SQLite and real ts-morph. No stub or mock is
 * used. All helpers live in this file: the mid-red gate treats a helper
 * without a `.test.ts` suffix as production code.
 *
 * Red expectations: FX-M1 passes at Red (fixture control); M3 passes at Red
 * (loose 800 MiB guard; pre-fix peak is about 288 MiB on the 302-file
 * fixture). M1, M2, M4, M5, and M6 fail at Red for the reason named in each
 * test. All derived values below were confirmed with real pre-fix runs
 * (see the mid-red log): 301 incoming `imports` edges into the hub,
 * closure `withinBudget: false` with 257 affected files, fallback
 * `mode: "full-rescan"`, `fallbackReason: "affected-closure-too-large"`,
 * `scannedFileCount: 302`, no `batches` key, 288 MiB peak.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import {
  createHash,
} from "crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { discoverIncrementalClosure, normalizeChangedFiles } from "./incremental";
import { DEFAULT_RECONCILIATION_CLOSURE_BUDGET } from "./contract";

/** Batch shape the bounded fallback must use (scanner batch shape). */
const BOUND_BATCH_SIZE = 32;
/** Loose VmHWM guard for the 302-file fixture (pre-fix peaks near 288 MiB). */
const LOOSE_PEAK_MIB = 800;
/** Hard ceiling for a hung or runaway child. */
const CHILD_TIMEOUT_MS = 60_000;
/** Samples of `/proc/<pid>/status` `VmHWM` while a child runs. */
const SAMPLE_EVERY_MS = 50;

interface HubFixture {
  base: string;
  root: string;
  dbPath: string;
  hubPath: string;
}

const fixtureBases: string[] = [];
let big: HubFixture;
let small: HubFixture;

interface ChildResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
  peakMiB: number;
  killed: string | null;
}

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
 * `tsconfig.json` so the pre-fix glob path runs, then scan the fixture into
 * a `graph.db`. Files are tiny, so the fixture builds in about 1 s.
 */
async function makeHubFixture(count: number, tag: string): Promise<HubFixture> {
  const base = mkdtempSync(join(tmpdir(), `rg-update-mem-${tag}-`));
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
  const scanned = await runChild(["scan", root, dbPath], {}, CHILD_TIMEOUT_MS);
  if (scanned.exitCode !== 0) {
    throw new Error(`fixture scan failed (${tag}): ${scanned.stderr}`);
  }
  return { base, root, dbPath, hubPath };
}

/** Parse the single stdout JSON document of an `update --json` run. */
function parseUpdateJson(stdout: string): Record<string, unknown> {
  return JSON.parse(stdout) as Record<string, unknown>;
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

beforeAll(async () => {
  big = await makeHubFixture(301, "big");
  small = await makeHubFixture(64, "small");
}, CHILD_TIMEOUT_MS * 4);

afterAll(() => {
  while (fixtureBases.length > 0) rmSync(fixtureBases.pop() as string, { recursive: true, force: true });
});

describe("update memory — bounded fallback (Phase 2 Red)", () => {
  it("FX-M1: the 301-leaf fixture triggers the over-budget fallback", () => {
    const db = new Database(big.dbPath, { readonly: true });
    try {
      const hubId = `file:${big.hubPath}`;
      const hubRow = db
        .prepare("SELECT id FROM nodes WHERE id = ?")
        .get(hubId) as { id: string } | undefined;
      expect(hubRow?.id).toBe(hubId);
      const incoming = db
        .prepare("SELECT COUNT(*) AS c FROM edges WHERE type = 'imports' AND target = ?")
        .get(hubId) as { c: number };
      // Labeled integer read from the stored graph, not a digit search.
      const incomingImports: number = incoming.c;
      expect(incomingImports).toBe(301);
      const changes = normalizeChangedFiles(db, [big.hubPath]);
      const closure = discoverIncrementalClosure(
        db,
        changes,
        DEFAULT_RECONCILIATION_CLOSURE_BUDGET,
        big.root,
      );
      expect(closure.withinBudget).toBe(false);
      // The natural owner cap is 256; the hub plus its importers exceed it.
      expect(closure.affectedFiles.length).toBeGreaterThan(256);
    } finally {
      db.close();
    }
  }, CHILD_TIMEOUT_MS);

  it("M1: the hub update takes the bounded fallback with batch receipts", async () => {
    const run = await runChild(
      ["update", big.dbPath, big.hubPath, "--json"],
      {},
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(0);
    const report = parseUpdateJson(run.stdout);
    expect(report["mode"]).toBe("full-rescan");
    expect(report["fallbackReason"]).toBe("affected-closure-too-large");
    const benchmark = report["benchmark"] as Record<string, unknown>;
    // Pre-fix the fallback emits no `batches` field: this fails at Red.
    expect(typeof benchmark["batches"]).toBe("number");
    const batches = benchmark["batches"] as number;
    const maxActiveProjects = benchmark["maxActiveProjects"] as number;
    const scannedFileCount = benchmark["scannedFileCount"] as number;
    expect(batches).toBeGreaterThanOrEqual(2);
    expect(maxActiveProjects).toBe(1);
    expect(scannedFileCount).toBeGreaterThanOrEqual(302);
  }, CHILD_TIMEOUT_MS);

  it("M2: the fallback batch count matches the 32-file chunking", async () => {
    const run = await runChild(
      ["update", big.dbPath, big.hubPath, "--json"],
      {},
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(0);
    const report = parseUpdateJson(run.stdout);
    const benchmark = report["benchmark"] as Record<string, unknown>;
    // Pre-fix `batches` is absent, so the labeled-integer read fails at Red.
    expect(typeof benchmark["batches"]).toBe("number");
    const batches = benchmark["batches"] as number;
    expect(typeof benchmark["scannedFileCount"]).toBe("number");
    const scannedFileCount = benchmark["scannedFileCount"] as number;
    expect(batches).toBe(Math.ceil(scannedFileCount / BOUND_BATCH_SIZE));
    expect(batches).toBeLessThanOrEqual(scannedFileCount);
  }, CHILD_TIMEOUT_MS);

  it("M3: the hub update peaks below 800 MiB (loose guard)", async () => {
    const run = await runChild(
      ["update", big.dbPath, big.hubPath, "--json"],
      {},
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(0);
    // Loose second assertion: the pre-fix peak is near 288 MiB, so this
    // passes at Red by design. The monorepo receipts carry the memory proof.
    expect(run.peakMiB).toBeLessThan(LOOSE_PEAK_MIB);
  }, CHILD_TIMEOUT_MS);

  it("M4: a 1-file bounded update reports one batch", async () => {
    const leaf = join(big.root, "leaf0.ts");
    const run = await runChild(
      ["update", big.dbPath, leaf, "--json"],
      {},
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(0);
    const report = parseUpdateJson(run.stdout);
    expect(report["mode"]).toBe("incremental");
    const benchmark = report["benchmark"] as Record<string, unknown>;
    // Pre-fix the bounded path emits no `batches` field: fails at Red.
    expect(typeof benchmark["batches"]).toBe("number");
    expect(benchmark["batches"]).toBe(1);
    expect(benchmark["maxActiveProjects"]).toBe(1);
  }, CHILD_TIMEOUT_MS);

  it("M5: updateFiles stays and the fallback builds no monolithic Project", async () => {
    const source = readFileSync(join(import.meta.dir, "update.ts"), "utf8");
    const stripped = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/.*$/gm, "$1");
    // RA-3: updateFiles is imported by update.test.ts, contract-layer.test.ts,
    // and reach.test.ts, so D5 keeps it.
    expect(stripped).toContain("export function updateFiles");
    const fallbackStart = stripped.indexOf("function runFullScanUpdate");
    expect(fallbackStart).toBeGreaterThanOrEqual(0);
    const nextFunction = stripped.indexOf("\nfunction addRequestedSourceFiles(");
    expect(nextFunction).toBeGreaterThan(fallbackStart);
    const fallbackBody = stripped.slice(fallbackStart, nextFunction);
    // Pre-fix the fallback calls ensureFullProject: fails at Red.
    expect(fallbackBody).not.toContain("ensureFullProject");
    expect(fallbackBody).not.toContain("addSourceFilesAtPaths");
  }, CHILD_TIMEOUT_MS);

  it("M6: the file ceiling stops an over-ceiling closure with exit 4", async () => {
    const before = sha256Of(small.dbPath);
    const run = await runChild(
      ["update", small.dbPath, small.hubPath, "--json"],
      { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8", REPO_GRAPH_UPDATE_MAX_FILES: "32" },
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    // Pre-fix both variables are ignored and the update exits 0: fails at Red.
    expect(run.exitCode).toBe(4);
    expect(run.stderr).toContain("REPO_GRAPH_UPDATE_MAX_FILES");
    expect(run.stderr).toContain("repo-graph scan");
    expect(sha256Of(small.dbPath)).toBe(before);
  }, CHILD_TIMEOUT_MS);
});
