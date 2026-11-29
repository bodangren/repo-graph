import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Project } from "ts-morph";
import { createSchema } from "./schema";
import { createIndexes } from "./indexes";
import { setMeta } from "./meta";
import { persistGraph } from "./persistence";
import { scanProject } from "./scanner";
import { runUpdate } from "./update";
import { runAudit } from "./audit";
import { CONTRACT_LAYER_META_KEY, CONTRACT_UNRESOLVED_META_KEY } from "./contracts";

/**
 * Phase 3 Green remediation tests — Review A (192fb07) findings F1-F5 plus
 * the F7 test-gap items.
 *
 * Every fixture below is invented and local. No live request runs. No secret
 * is used. Env fixture lines carry a name and an empty value only; no test
 * reads, stores, logs, or returns an env value. Env assertions name the
 * contract id, the source file, and the line.
 *
 * Covered findings:
 *   F1: a literal fetch segment matches a parameter route segment with the
 *       same method and segment count (audit-time pattern matching).
 *   F2: exported arrow route handlers provide HTTP contracts; exported
 *       non-handlers do not.
 *   F3: static method forms (quoted key, literal template) resolve; unknown
 *       methods count as unresolved instead of claiming GET.
 *   F4: turbo.json task env lists and next.config.ts provide env contracts.
 *   F5: a graph without the contract-layer marker reports an incomplete
 *       diagnostic instead of partial orphan results.
 *   F7: bounded runUpdate contract parity and a nonempty reach assertion.
 */

interface Fixture {
  root: string;
  db: Database;
}

function writeFixtureFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function freshProject(root: string): Project {
  return new Project({ tsConfigFilePath: path.join(root, "tsconfig.json") });
}

function writeTsconfig(root: string, include: string[]): void {
  writeFixtureFile(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
    },
    include,
  }));
}

function scanInto(db: Database, root: string): void {
  const project = freshProject(root);
  createSchema(db);
  createIndexes(db);
  setMeta(db, "project_root", root);
  persistGraph(db, scanProject(project), project, { projectRoot: root });
}

function createCleanDb(root: string): Database {
  const db = new Database(":memory:");
  scanInto(db, root);
  return db;
}

function destroyFixture(fixture: Fixture): void {
  fixture.db.close();
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

function contractIds(db: Database): string[] {
  return (db.prepare("SELECT id FROM nodes WHERE type = 'contract' ORDER BY id").all() as Array<{ id: string }>)
    .map((row) => row.id);
}

interface ContractOrphan {
  kind: string;
  contractId: string;
  file: string;
  line: number;
}

interface ContractReport {
  initialized: boolean;
  diagnostic?: string;
  matched: number;
  unresolved: number;
  deadRoutes: ContractOrphan[];
  unservedFetches: ContractOrphan[];
  unreadEnvs: ContractOrphan[];
  unsetEnvs: ContractOrphan[];
}

function contractReport(db: Database): ContractReport {
  const { output } = runAudit(db, { json: true });
  const parsed = JSON.parse(output) as Record<string, unknown>;
  const report = parsed.contractOrphans as ContractReport | undefined;
  if (!report) throw new Error("audit JSON is missing the contractOrphans key");
  return report;
}

interface ProviderRow {
  source: string;
  nodeType: string;
  name: string;
  filePath: string;
  lineStart: number | null;
  metadata: string | null;
}

function providerRows(db: Database, target: string): ProviderRow[] {
  return db.prepare(`
    SELECT e.source AS source, n.type AS nodeType, n.name AS name, n.file_path AS filePath,
           n.line_start AS lineStart, e.metadata AS metadata
    FROM edges e JOIN nodes n ON n.id = e.source
    WHERE e.target = ? AND e.type = 'provides'
    ORDER BY e.source
  `).all(target) as ProviderRow[];
}

function unresolvedByFile(db: Database): Record<string, number> {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(CONTRACT_UNRESOLVED_META_KEY) as
    { value: string } | undefined;
  if (!row) return {};
  return JSON.parse(row.value) as Record<string, number>;
}

interface ContractRows {
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
}

function contractRows(db: Database): ContractRows {
  const nodes = db.prepare(`
    SELECT id, type, name, file_path AS filePath FROM nodes
    WHERE type = 'contract' ORDER BY id
  `).all() as Array<Record<string, unknown>>;
  const edges = db.prepare(`
    SELECT source, target, type, metadata FROM edges
    WHERE type IN ('provides', 'consumes') ORDER BY source, target, type
  `).all() as Array<Record<string, unknown>>;
  return { nodes, edges };
}

function reachRows(db: Database): Array<{ source: string; target: string; depth: number }> {
  return db.prepare("SELECT source, target, depth FROM reach ORDER BY source, target, depth").all() as Array<{
    source: string;
    target: string;
    depth: number;
  }>;
}

// ── F1 + F2 + F3: HTTP matching, arrow handlers, method forms ───────────────

function createHttpFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-remed-http-"));
  writeTsconfig(root, ["app/**/*.ts", "lib/**/*.ts"]);

  writeFixtureFile(path.join(root, "app", "api", "items", "[id]", "route.ts"), [
    "export async function GET() {",
    '  return new Response("item");',
    "}",
    "export async function POST() {",
    '  return new Response("created");',
    "}",
    "",
  ].join("\n"));

  // F2: an exported arrow handler provides; exported non-handlers do not.
  writeFixtureFile(path.join(root, "app", "api", "list", "route.ts"), [
    'export const GET = () => new Response("list");',
    'export const runtime = "edge";',
    "export const helper = () => 42;",
    "",
  ].join("\n"));

  writeFixtureFile(path.join(root, "lib", "client.ts"), [
    "export function loadItem(id: string) {",
    "  return fetch(`/api/items/${id}`);",
    "}",
    "export function loadOther() {",
    '  return fetch("/api/items/other", { method: "POST" });',
    "}",
    "export function loadList() {",
    '  return fetch("/api/list");',
    "}",
    "export function loadGhost() {",
    '  return fetch("/api/ghost");',
    "}",
    "export function loadDelete() {",
    '  return fetch("/api/items/other", { method: "DELETE" });',
    "}",
    "export function loadDeep() {",
    '  return fetch("/api/items/other/extra", { method: "POST" });',
    "}",
    "export function loadDynamic(url: string) {",
    "  return fetch(url);",
    "}",
    "",
  ].join("\n"));

  // F3: static method forms resolve; unknown forms count as unresolved.
  writeFixtureFile(path.join(root, "lib", "methods.ts"), [
    'const method = "POST";',
    "export function defaultGet() {",
    '  return fetch("/api/m1");',
    "}",
    "export function quotedKey() {",
    '  return fetch("/api/m2", { "method": "POST" });',
    "}",
    "export function templateMethod() {",
    "  return fetch(\"/api/m3\", { method: `PUT` });",
    "}",
    "export function plainMethod() {",
    '  return fetch("/api/m4", { method: "PATCH" });',
    "}",
    "export function shorthandMethod() {",
    '  return fetch("/api/m5", { method });',
    "}",
    "export function variableOptions(options: object) {",
    '  return fetch("/api/m6", options);',
    "}",
    "export function spreadOptions() {",
    '  return fetch("/api/m7", { ...{} });',
    "}",
    "export function dynamicTemplate() {",
    '  return fetch("/api/m8", { method: `PO${"ST"}` });',
    "}",
    "",
  ].join("\n"));

  const db = new Database(":memory:");
  scanInto(db, root);
  return { root, db };
}

describe("contract remediation — F1 literal segments match parameter routes", () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = createHttpFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  it("F1: a literal fetch segment matches a parameter route with the same method", () => {
    const report = contractReport(fixture.db);
    const unserved = report.unservedFetches.map((orphan) => orphan.contractId);
    const dead = report.deadRoutes.map((orphan) => orphan.contractId);
    expect(unserved).not.toContain("http:POST /api/items/other");
    expect(dead).not.toContain("http:POST /api/items/{}");
  });

  it("F1: pattern-matched pairs count as matched", () => {
    const report = contractReport(fixture.db);
    // GET /api/items/{} (exact), POST /api/items/{} (pattern provider),
    // POST /api/items/other (pattern consumer), GET /api/list (exact).
    expect(report.matched).toBe(4);
    expect(report.deadRoutes).toEqual([]);
  });

  it("F1: a different method does not pattern-match", () => {
    const report = contractReport(fixture.db);
    const unserved = report.unservedFetches.map((orphan) => orphan.contractId);
    expect(unserved).toContain("http:DELETE /api/items/other");
  });

  it("F1: a different segment count does not pattern-match", () => {
    const report = contractReport(fixture.db);
    const unserved = report.unservedFetches.map((orphan) => orphan.contractId);
    expect(unserved).toContain("http:POST /api/items/other/extra");
  });

  it("F1: an unrelated path stays unserved and exact static matches are preserved", () => {
    const report = contractReport(fixture.db);
    const unserved = report.unservedFetches.map((orphan) => orphan.contractId);
    expect(unserved).toContain("http:GET /api/ghost");
    // The template fetch exact-matches the parameter route; it is never unserved.
    expect(unserved).not.toContain("http:GET /api/items/{}");
  });
});

describe("contract remediation — F2 exported arrow route handlers", () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = createHttpFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  it("F2: an exported arrow handler provides its HTTP contract with file and line", () => {
    const providers = providerRows(fixture.db, "http:GET /api/list");
    expect(providers).toHaveLength(1);
    expect(providers[0].nodeType).toBe("route");
    expect(providers[0].name).toBe("GET /api/list");
    expect(providers[0].filePath.endsWith(path.join("app", "api", "list", "route.ts"))).toBe(true);
    const metadata = JSON.parse(providers[0].metadata ?? "{}") as { file?: string; line?: number };
    expect(metadata.file).toBe(providers[0].filePath);
    expect(metadata.line).toBe(1);
  });

  it("F2: the scanner materializes the arrow route node consistently", () => {
    const route = fixture.db.prepare(
      "SELECT id, name, file_path AS filePath, line_start AS lineStart FROM nodes WHERE type = 'route' AND name = 'GET /api/list'",
    ).get() as { id: string; name: string; filePath: string; lineStart: number } | undefined;
    expect(route).toBeDefined();
    expect(route!.filePath.endsWith(path.join("app", "api", "list", "route.ts"))).toBe(true);
    expect(route!.lineStart).toBe(1);
  });

  it("F2: exported non-handlers produce no route or contract", () => {
    expect(contractIds(fixture.db).some((id) => id.includes("helper") || id.includes("runtime"))).toBe(false);
    const routes = fixture.db.prepare(
      "SELECT name FROM nodes WHERE type = 'route' AND file_path LIKE '%api/list%'",
    ).all() as Array<{ name: string }>;
    expect(routes.map((row) => row.name)).toEqual(["GET /api/list"]);
  });

  it("F2: a fetch to an arrow-served route is matched, not unserved", () => {
    const report = contractReport(fixture.db);
    expect(report.unservedFetches.map((orphan) => orphan.contractId)).not.toContain("http:GET /api/list");
    expect(report.deadRoutes.map((orphan) => orphan.contractId)).not.toContain("http:GET /api/list");
  });
});

describe("contract remediation — F3 static method forms", () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = createHttpFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  it("F3: default GET, literal methods, quoted keys, and static templates resolve", () => {
    const ids = contractIds(fixture.db);
    expect(ids).toContain("http:GET /api/m1");
    expect(ids).toContain("http:POST /api/m2");
    expect(ids).toContain("http:PUT /api/m3");
    expect(ids).toContain("http:PATCH /api/m4");
  });

  it("F3: unknown method forms produce no contract id", () => {
    const ids = contractIds(fixture.db);
    for (const suffix of ["/api/m5", "/api/m6", "/api/m7", "/api/m8"]) {
      expect(ids.some((id) => id.endsWith(suffix))).toBe(false);
    }
  });

  it("F3: unknown method forms count as unresolved per file", () => {
    const unresolved = unresolvedByFile(fixture.db);
    const methodsEntry = Object.entries(unresolved).find(([file]) => file.endsWith(path.join("lib", "methods.ts")));
    const clientEntry = Object.entries(unresolved).find(([file]) => file.endsWith(path.join("lib", "client.ts")));
    expect(methodsEntry?.[1]).toBe(4);
    expect(clientEntry?.[1]).toBe(1);
    expect(contractReport(fixture.db).unresolved).toBe(5);
  });
});

// ── F4: turbo task env and TypeScript next.config ────────────────────────────

function createEnvFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-remed-env-"));
  writeTsconfig(root, ["lib/**/*.ts"]);

  writeFixtureFile(path.join(root, "lib", "read.ts"), [
    "export function readTask() {",
    "  return process.env.TASK_NAME;",
    "}",
    "",
  ].join("\n"));

  writeFixtureFile(path.join(root, ".env"), "EXAMPLE_NAME=\n");
  writeFixtureFile(path.join(root, "turbo.json"), JSON.stringify({
    globalEnv: ["GLOBAL_NAME"],
    env: ["TOP_NAME"],
    tasks: {
      build: { env: ["TASK_NAME"] },
      test: { env: ["TASK_TWO"] },
    },
    pipeline: {
      legacy: { env: ["LEGACY_NAME"] },
    },
  }));
  writeFixtureFile(path.join(root, "next.config.ts"), [
    'import type { NextConfig } from "next";',
    "",
    "const nextConfig: NextConfig = {",
    "  env: {",
    '    NEXT_NAME: "",',
    "  },",
    "};",
    "",
    "export default nextConfig;",
    "",
  ].join("\n"));

  const db = new Database(":memory:");
  scanInto(db, root);
  return { root, db };
}

describe("contract remediation — F4 turbo task env and next.config.ts", () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = createEnvFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  it("F4: task-level turbo env lists and the TypeScript next config provide names", () => {
    const ids = contractIds(fixture.db);
    expect(ids).toContain("env:TASK_NAME");
    expect(ids).toContain("env:TASK_TWO");
    expect(ids).toContain("env:LEGACY_NAME");
    expect(ids).toContain("env:NEXT_NAME");
    expect(ids).toContain("env:GLOBAL_NAME");
    expect(ids).toContain("env:TOP_NAME");
    expect(ids).toContain("env:EXAMPLE_NAME");
  });

  it("F4: providers carry the source file and line", () => {
    const taskProviders = providerRows(fixture.db, "env:TASK_NAME");
    expect(taskProviders.some((row) => row.filePath.endsWith("turbo.json") && row.lineStart! > 0)).toBe(true);
    const nextProviders = providerRows(fixture.db, "env:NEXT_NAME");
    expect(nextProviders.some((row) => row.filePath.endsWith("next.config.ts") && row.lineStart! > 0)).toBe(true);
  });

  it("F4: env provider metadata stores names and locations only", () => {
    for (const target of ["env:TASK_NAME", "env:NEXT_NAME", "env:EXAMPLE_NAME"]) {
      for (const row of providerRows(fixture.db, target)) {
        const metadata = JSON.parse(row.metadata ?? "{}") as Record<string, unknown>;
        expect(Object.keys(metadata).sort()).toEqual(["file", "line"]);
      }
    }
  });

  it("F4: a task env name with a reader is matched", () => {
    const report = contractReport(fixture.db);
    expect(report.unreadEnvs.map((orphan) => orphan.contractId)).not.toContain("env:TASK_NAME");
  });
});

// ── F5: legacy graph without the contract-layer marker ──────────────────────

function createLegacyFixture(clientSource: string): Fixture & { clientFile: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-remed-legacy-"));
  writeTsconfig(root, ["app/**/*.ts", "lib/**/*.ts"]);

  writeFixtureFile(path.join(root, "app", "api", "items", "route.ts"), [
    "export async function GET() {",
    '  return new Response("item");',
    "}",
    "",
  ].join("\n"));
  const clientFile = path.join(root, "lib", "client.ts");
  writeFixtureFile(clientFile, "export function placeholder() {\n  return 1;\n}\n");

  const db = new Database(":memory:");
  scanInto(db, root);
  // Simulate a pre-contract graph: route nodes exist, contract data and the
  // initialization marker do not.
  db.exec("DELETE FROM edges WHERE type IN ('provides', 'consumes')");
  db.exec("DELETE FROM nodes WHERE type = 'contract'");
  db.prepare("DELETE FROM meta WHERE key IN (?, ?)").run(CONTRACT_LAYER_META_KEY, CONTRACT_UNRESOLVED_META_KEY);

  writeFixtureFile(clientFile, clientSource);
  const result = runUpdate(db, freshProject(root), [clientFile], { projectRoot: root });
  expect(result.mode).toBe("incremental");
  return { root, db, clientFile };
}

describe("contract remediation — F5 legacy graph initialization marker", () => {
  it("F5: a bounded update of a legacy graph reports an incomplete diagnostic, not partial orphans", () => {
    const fixture = createLegacyFixture([
      "export function load() {",
      '  return fetch("/api/items");',
      "}",
      "",
    ].join("\n"));
    try {
      // Partial contract data exists in the graph...
      const consumers = fixture.db.prepare(
        "SELECT COUNT(*) AS c FROM edges WHERE type = 'consumes'",
      ).get() as { c: number };
      expect(consumers.c).toBeGreaterThan(0);
      // ...but the audit must not report it as a complete orphan result.
      const report = contractReport(fixture.db);
      expect(report.initialized).toBe(false);
      expect(report.diagnostic).toBeDefined();
      expect(report.matched).toBe(0);
      expect(report.unresolved).toBe(0);
      expect(report.deadRoutes).toEqual([]);
      expect(report.unservedFetches).toEqual([]);
      expect(report.unreadEnvs).toEqual([]);
      expect(report.unsetEnvs).toEqual([]);
    } finally {
      destroyFixture(fixture);
    }
  }, 30_000);

  it("F5: the diagnostic also holds when the changed file has a dynamic fetch", () => {
    const fixture = createLegacyFixture([
      "export function load(url: string) {",
      "  return fetch(url);",
      "}",
      "",
    ].join("\n"));
    try {
      const report = contractReport(fixture.db);
      expect(report.initialized).toBe(false);
      expect(report.diagnostic).toBeDefined();
      expect(report.unservedFetches).toEqual([]);
      expect(report.unresolved).toBe(0);
    } finally {
      destroyFixture(fixture);
    }
  }, 30_000);

  it("F5: a full scan initializes the contract layer and reports normally", () => {
    const fixture = createLegacyFixture([
      "export function load() {",
      '  return fetch("/api/items");',
      "}",
      "",
    ].join("\n"));
    try {
      scanInto(fixture.db, fixture.root);
      const report = contractReport(fixture.db);
      expect(report.initialized).toBe(true);
      expect(report.diagnostic).toBeUndefined();
      expect(report.matched).toBe(1);
      expect(report.deadRoutes).toEqual([]);
      expect(report.unservedFetches).toEqual([]);
    } finally {
      destroyFixture(fixture);
    }
  }, 30_000);
});

// ── F7: bounded runUpdate parity and nonempty reach ──────────────────────────

function createParityFixture(): Fixture & { clientAFile: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-remed-parity-"));
  writeTsconfig(root, ["app/**/*.ts", "lib/**/*.ts"]);

  writeFixtureFile(path.join(root, "app", "api", "items", "[id]", "route.ts"), [
    "export async function GET() {",
    '  return new Response("item");',
    "}",
    "",
  ].join("\n"));
  const clientAFile = path.join(root, "lib", "clientA.ts");
  writeFixtureFile(clientAFile, [
    "export function loadA(id: string) {",
    "  return fetch(`/api/items/${id}`);",
    "}",
    "export function loadADynamic(url: string) {",
    "  return fetch(url);",
    "}",
    "",
  ].join("\n"));
  writeFixtureFile(path.join(root, "lib", "clientB.ts"), [
    "export function loadB(id: string) {",
    "  return fetch(`/api/items/${id}`);",
    "}",
    "export function loadBDynamic(url: string) {",
    "  return fetch(url);",
    "}",
    "",
  ].join("\n"));
  writeFixtureFile(path.join(root, "lib", "util.ts"), [
    "export function helper(): number {",
    "  return 1;",
    "}",
    "",
  ].join("\n"));
  writeFixtureFile(path.join(root, "lib", "consumer.ts"), [
    'import { helper } from "./util";',
    "export function use(): number {",
    "  return helper();",
    "}",
    "",
  ].join("\n"));

  const db = new Database(":memory:");
  scanInto(db, root);
  return { root, db, clientAFile };
}

describe("contract remediation — F7 bounded update parity and reach", () => {
  it("F7: bounded runUpdate keeps contract rows equal to a clean scan and reach stable", () => {
    const fixture = createParityFixture();
    let cleanDb: Database | undefined;
    try {
      const reachBefore = reachRows(fixture.db);
      expect(reachBefore.length).toBeGreaterThan(0);
      const helper = fixture.db.prepare(
        "SELECT id FROM nodes WHERE type = 'function' AND name = 'helper'",
      ).get() as { id: string } | undefined;
      expect(helper).toBeDefined();
      expect(reachBefore.some((row) => row.target === helper!.id)).toBe(true);

      writeFixtureFile(fixture.clientAFile, [
        "export function loadA(id: string) {",
        '  return fetch("/api/items/fixed");',
        "}",
        "export function loadADynamic(url: string) {",
        "  return fetch(url);",
        "}",
        "",
      ].join("\n"));
      const result = runUpdate(fixture.db, freshProject(fixture.root), [fixture.clientAFile], {
        projectRoot: fixture.root,
      });
      expect(result.mode).toBe("incremental");

      cleanDb = createCleanDb(fixture.root);
      expect(contractRows(fixture.db)).toEqual(contractRows(cleanDb));

      const reachAfter = reachRows(fixture.db);
      expect(reachAfter).toEqual(reachBefore);
    } finally {
      cleanDb?.close();
      destroyFixture(fixture);
    }
  }, 30_000);
});
