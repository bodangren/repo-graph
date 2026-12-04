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
  appendFileSync,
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

describe("update memory — fix-round equivalence with a fresh scan (r2: E1-E3)", () => {
  /**
   * R2 equivalence fixtures for Review A B1. Each test builds a project in
   * a temp dir (never in the repo), scans it to base.db, changes the hub,
   * runs the real CLI `update` with REPO_GRAPH_MAX_RELATIONSHIP_OWNERS=8 so
   * the over-budget closure takes the full-scan fallback, then runs a FRESH
   * `scan` of the same tree into fresh.db and compares the four tables as
   * sorted sets of stable columns.
   *
   * Ignored volatile columns (read from schema.ts): edges.id
   * (AUTOINCREMENT, insertion order), edges.weight and edges.metadata
   * (derived payload), nodes.summary/documentation/tags/complexity/
   * language_notes/layer_id/package_id (derived text), files.modified_at and
   * files.indexed_at (wall clock), files.errors (nullable diagnostics).
   * Compared stable columns: nodes(id,type,name,file_path,line_start,
   * line_end); edges(source,target,type,direction); files(path,content_hash,
   * size,node_count); reach(source,target,depth,extra_paths).
   *
   * Contract Green must provide: the fallback resolver must resolve an
   * import to the same target the fresh scan writes, even when the target
   * file is outside the closure (library declaration files, project files
   * outside the closure). No new production option is required; the fix is
   * in `scanSourceFilesInBatches`/`createModuleResolver` (batched-scan.ts).
   */

  interface EqProject {
    base: string;
    root: string;
    baseDb: string;
    hubPath: string;
  }

  function hubSource(extra = ""): string {
    return `/** Hub module shared by every leaf. */\nexport function hub(): number {\n  return 1;\n}\n${extra}`;
  }

  function readEdges(dbPath: string): string[] {
    const db = new Database(dbPath, { readonly: true });
    try {
      const rows = db
        .prepare("SELECT source, target, type, direction FROM edges ORDER BY source, target, type, direction")
        .all() as Array<{ source: string; target: string; type: string; direction: string }>;
      return rows.map((r) => `${r.source}\u0000${r.target}\u0000${r.type}\u0000${r.direction}`);
    } finally {
      db.close();
    }
  }

  function readNodes(dbPath: string): string[] {
    const db = new Database(dbPath, { readonly: true });
    try {
      const rows = db
        .prepare("SELECT id, type, name, file_path, line_start, line_end FROM nodes ORDER BY id")
        .all() as Array<Record<string, unknown>>;
      return rows.map((r) => JSON.stringify(r));
    } finally {
      db.close();
    }
  }

  function readFiles(dbPath: string): string[] {
    const db = new Database(dbPath, { readonly: true });
    try {
      const rows = db
        .prepare("SELECT path, content_hash, size, node_count FROM files ORDER BY path")
        .all() as Array<Record<string, unknown>>;
      return rows.map((r) => JSON.stringify(r));
    } finally {
      db.close();
    }
  }

  function readReach(dbPath: string): string[] {
    const db = new Database(dbPath, { readonly: true });
    try {
      const rows = db
        .prepare("SELECT source, target, depth, extra_paths FROM reach ORDER BY source, target, depth")
        .all() as Array<Record<string, unknown>>;
      return rows.map((r) => JSON.stringify(r));
    } finally {
      db.close();
    }
  }

  function diffSets(updated: string[], fresh: string[]): { onlyUpdated: string[]; onlyFresh: string[] } {
    const freshSet = new Set(fresh);
    const updatedSet = new Set(updated);
    return {
      onlyUpdated: updated.filter((k) => !freshSet.has(k)),
      onlyFresh: fresh.filter((k) => !updatedSet.has(k)),
    };
  }

  /**
   * Build the B1 repro: a root-tsconfig project with src/hub.ts imported
   * by 40 leaves and src/main.ts importing the external package `dep`
   * from node_modules/dep (a local package with index.d.ts).
   */
  async function makeDepFixture(tag: string): Promise<EqProject> {
    const base = mkdtempSync(join(tmpdir(), "rg-update-eq-"));
    fixtureBases.push(base);
    const root = join(base, "repo");
    const src = join(root, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: { target: "es2020", module: "commonjs", strict: true, moduleResolution: "node" },
          include: ["src/**/*"],
        },
        null,
        2,
      ),
    );
    const depDir = join(root, "node_modules", "dep");
    mkdirSync(depDir, { recursive: true });
    writeFileSync(
      join(depDir, "package.json"),
      JSON.stringify({ name: "dep", version: "1.0.0", main: "index.js", types: "index.d.ts" }, null, 2),
    );
    writeFileSync(join(depDir, "index.js"), "/** Dep stub. */\nmodule.exports.dep = function dep() {\n  return 1;\n};\n");
    writeFileSync(join(depDir, "index.d.ts"), "/** Dep declaration. */\nexport declare function dep(): number;\n");
    const hubPath = join(src, "hub.ts");
    writeFileSync(hubPath, hubSource());
    for (let i = 0; i < 40; i += 1) {
      // Leaf 0 also imports the external package, so it joins the
      // over-budget closure and its `dep` edge is re-resolved by the
      // fallback. A leaf that imports only `dep` would sit outside the
      // closure and keep its stored rows untouched.
      const depImport = i === 0 ? `import { dep } from "dep";\n` : "";
      const depUse = i === 0 ? `\n/** Leaf 0 dep use. */\nexport const leafDep: number = dep();` : "";
      writeFileSync(
        join(src, `leaf${i}.ts`),
        `${depImport}import { hub } from "./hub";\n/** Leaf ${i}. */\nexport const leaf${i}: number = hub();${depUse}\n`,
      );
    }
    writeFileSync(
      join(src, "main.ts"),
      `import { dep } from "dep";\n/** Main entry. */\nexport const main: number = dep();\n`,
    );
    const baseDb = join(base, "base.db");
    const scanned = await runChild(["scan", root, baseDb], {}, CHILD_TIMEOUT_MS);
    if (scanned.exitCode !== 0) throw new Error(`dep fixture scan failed: ${scanned.stderr}`);
    return { base, root, baseDb, hubPath };
  }

  it("E1: fallback update matches a fresh scan on a project with an external dependency", async () => {
    const fx = await makeDepFixture("dep");
    appendFileSync(fx.hubPath, "/** Probe export added after the base scan. */\nexport function hubProbe(): number {\n  return 2;\n}\n");
    const run = await runChild(
      ["update", fx.baseDb, fx.hubPath, "--json"],
      { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(0);
    const report = parseUpdateJson(run.stdout);
    // The lowered owner cap must take the over-budget fallback path.
    expect(report["mode"]).toBe("full-rescan");
    const benchmark = report["benchmark"] as Record<string, unknown>;
    expect(typeof benchmark["batches"]).toBe("number");
    expect(benchmark["batches"] as number).toBeGreaterThanOrEqual(2);
    const freshDb = join(fx.base, "fresh.db");
    const fresh = await runChild(["scan", fx.root, freshDb], {}, CHILD_TIMEOUT_MS);
    if (fresh.exitCode !== 0) throw new Error(`fresh scan failed: ${fresh.stderr}`);
    const updatedEdges = readEdges(fx.baseDb);
    const freshEdges = readEdges(freshDb);
    const edgeDiff = diffSets(updatedEdges, freshEdges);
    // Falsifier at HEAD: the update writes the leaf0.ts dep edge as
    // `external-module:dep` while the fresh scan writes the real file
    // target `file:.../node_modules/dep/index.d.ts`.
    expect(
      `edge diff onlyUpdated=${JSON.stringify(edgeDiff.onlyUpdated.slice(0, 4))} onlyFresh=${JSON.stringify(edgeDiff.onlyFresh.slice(0, 4))}`,
    ).toBe("edge diff onlyUpdated=[] onlyFresh=[]");
    // The leaf0.ts edge must carry the real declaration-file target in BOTH.
    // Edge rows are NUL-joined source/target/type/direction: read the TARGET
    // column, never match on the whole formatted string.
    const leafTargets = (rows: string[]): string[] =>
      rows
        .filter((k) => k.includes("leaf0.ts"))
        .map((k) => k.split(String.fromCharCode(0))[1]);
    const updatedLeaf = leafTargets(updatedEdges);
    const freshLeaf = leafTargets(freshEdges);
    expect(updatedLeaf.some((t) => t.endsWith("node_modules/dep/index.d.ts"))).toBe(true);
    expect(freshLeaf.some((t) => t.endsWith("node_modules/dep/index.d.ts"))).toBe(true);
    expect(updatedLeaf.some((t) => t === "external-module:dep")).toBe(false);
    expect(`nodes diff=${JSON.stringify(diffSets(readNodes(fx.baseDb), readNodes(freshDb)))}`).toBe(
      `nodes diff=${JSON.stringify({ onlyUpdated: [], onlyFresh: [] })}`,
    );
    expect(`files diff=${JSON.stringify(diffSets(readFiles(fx.baseDb), readFiles(freshDb)))}`).toBe(
      `files diff=${JSON.stringify({ onlyUpdated: [], onlyFresh: [] })}`,
    );
    expect(`reach diff=${JSON.stringify(diffSets(readReach(fx.baseDb), readReach(freshDb)))}`).toBe(
      `reach diff=${JSON.stringify({ onlyUpdated: [], onlyFresh: [] })}`,
    );
  }, CHILD_TIMEOUT_MS * 3);

  it("E2: a project file outside the closure keeps its real file target", async () => {
    // b.ts imports nothing and is never changed; c.ts (leaf0) imports both
    // the hub (so it joins the over-budget closure) and b.ts. After the
    // fallback update the c.ts -> b.ts edge must equal the fresh scan's
    // `file:b.ts` target instead of `external-module`.
    const base = mkdtempSync(join(tmpdir(), "rg-update-eq-"));
    fixtureBases.push(base);
    const root = join(base, "repo");
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: { target: "es2020", module: "commonjs", strict: true, moduleResolution: "node" },
          include: ["*.ts"],
        },
        null,
        2,
      ),
    );
    const hubPath = join(root, "hub.ts");
    writeFileSync(hubPath, hubSource());
    writeFileSync(join(root, "b.ts"), "/** Shared helper outside the closure. */\nexport function helper(): number {\n  return 7;\n}\n");
    for (let i = 0; i < 40; i += 1) {
      const extra = i === 0 ? `import { helper } from "./b";\n/** Leaf 0 helper use. */\nexport const helperUse: number = helper();\n` : "";
      writeFileSync(
        join(root, `leaf${i}.ts`),
        `import { hub } from "./hub";\n${extra}/** Leaf ${i}. */\nexport const leaf${i}: number = hub();\n`,
      );
    }
    const baseDb = join(base, "base.db");
    const scanned = await runChild(["scan", root, baseDb], {}, CHILD_TIMEOUT_MS);
    if (scanned.exitCode !== 0) throw new Error(`E2 fixture scan failed: ${scanned.stderr}`);
    appendFileSync(hubPath, "/** Probe export added after the base scan. */\nexport function hubProbe(): number {\n  return 2;\n}\n");
    const run = await runChild(
      ["update", baseDb, hubPath, "--json"],
      { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(0);
    const report = parseUpdateJson(run.stdout);
    expect(report["mode"]).toBe("full-rescan");
    const freshDb = join(base, "fresh.db");
    const fresh = await runChild(["scan", root, freshDb], {}, CHILD_TIMEOUT_MS);
    if (fresh.exitCode !== 0) throw new Error(`E2 fresh scan failed: ${fresh.stderr}`);
    const updatedEdges = readEdges(baseDb);
    const freshEdges = readEdges(freshDb);
    const leafEdge = (rows: string[]): string[] =>
      rows.filter((k) => k.includes("leaf0.ts") && k.includes("b.ts"));
    const updatedLeaf = leafEdge(updatedEdges);
    const freshLeaf = leafEdge(freshEdges);
    // Control note: when the resolver already keeps this project-file
    // target, both lists hold the same `file:b.ts` row and this passes at
    // HEAD. E1 remains the failing falsifier for B1.
    expect(`leaf0->b diff updated=${JSON.stringify(updatedLeaf)} fresh=${JSON.stringify(freshLeaf)}`).toBe(
      `leaf0->b diff updated=${JSON.stringify(freshLeaf)} fresh=${JSON.stringify(freshLeaf)}`,
    );
    const edgeDiff = diffSets(updatedEdges, freshEdges);
    expect(
      `edge diff onlyUpdated=${JSON.stringify(edgeDiff.onlyUpdated.slice(0, 4))} onlyFresh=${JSON.stringify(edgeDiff.onlyFresh.slice(0, 4))}`,
    ).toBe("edge diff onlyUpdated=[] onlyFresh=[]");
  }, CHILD_TIMEOUT_MS * 3);

  it("E3: fallback update matches a fresh scan on a root-less two-package layout", async () => {
    // No root tsconfig: pkg-a and pkg-b each hold a tsconfig. The hub in
    // pkg-a is imported by 40 leaves, so the lowered owner cap takes the
    // fallback. This is cheap (43 files) and covers the per-group chunking.
    const base = mkdtempSync(join(tmpdir(), "rg-update-eq-"));
    fixtureBases.push(base);
    const root = join(base, "repo");
    const pkgA = join(root, "pkg-a");
    const pkgB = join(root, "pkg-b");
    mkdirSync(pkgA, { recursive: true });
    mkdirSync(pkgB, { recursive: true });
    for (const pkg of [pkgA, pkgB]) {
      writeFileSync(
        join(pkg, "tsconfig.json"),
        JSON.stringify(
          { compilerOptions: { target: "es2020", module: "commonjs", strict: true }, include: ["*.ts"] },
          null,
          2,
        ),
      );
    }
    const hubPath = join(pkgA, "hub.ts");
    writeFileSync(hubPath, hubSource());
    for (let i = 0; i < 40; i += 1) {
      writeFileSync(
        join(pkgA, `leaf${i}.ts`),
        `import { hub } from "./hub";\n/** Leaf ${i}. */\nexport const leaf${i}: number = hub();\n`,
      );
    }
    writeFileSync(join(pkgB, "app.ts"), "/** Standalone package entry. */\nexport const app: number = 1;\n");
    const baseDb = join(base, "base.db");
    const scanned = await runChild(["scan", root, baseDb], {}, CHILD_TIMEOUT_MS);
    if (scanned.exitCode !== 0) throw new Error(`E3 fixture scan failed: ${scanned.stderr}`);
    appendFileSync(hubPath, "/** Probe export added after the base scan. */\nexport function hubProbe(): number {\n  return 2;\n}\n");
    const run = await runChild(
      ["update", baseDb, hubPath, "--json"],
      { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
      CHILD_TIMEOUT_MS,
    );
    expect(run.killed).toBeNull();
    expect(run.exitCode).toBe(0);
    const report = parseUpdateJson(run.stdout);
    expect(report["mode"]).toBe("full-rescan");
    const freshDb = join(base, "fresh.db");
    const fresh = await runChild(["scan", root, freshDb], {}, CHILD_TIMEOUT_MS);
    if (fresh.exitCode !== 0) throw new Error(`E3 fresh scan failed: ${fresh.stderr}`);
    const edgeDiff = diffSets(readEdges(baseDb), readEdges(freshDb));
    expect(
      `edge diff onlyUpdated=${JSON.stringify(edgeDiff.onlyUpdated.slice(0, 4))} onlyFresh=${JSON.stringify(edgeDiff.onlyFresh.slice(0, 4))}`,
    ).toBe("edge diff onlyUpdated=[] onlyFresh=[]");
    expect(`reach diff=${JSON.stringify(diffSets(readReach(baseDb), readReach(freshDb)))}`).toBe(
      `reach diff=${JSON.stringify({ onlyUpdated: [], onlyFresh: [] })}`,
    );
  }, CHILD_TIMEOUT_MS * 3);
});
