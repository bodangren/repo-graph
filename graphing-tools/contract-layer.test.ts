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
import { updateFiles } from "./update";
import { runAudit } from "./audit";
import { runImpact } from "./impact";
import { ExitCode, IMPACT_TRAVERSAL_EDGE_TYPES } from "./contract";

/**
 * Phase 3 Red tests — contract layer with orphan detection.
 *
 * Role base: 61e4284392cb10427b03bcc4fac625e5938dc716.
 * Phase base: 0aa7d9bff322d9d0bfe8a056de19375a56f42f85.
 *
 * Every fixture below is invented and local. No live request runs. No secret
 * is used. Env fixture lines carry a name and an empty value only; no test
 * reads, stores, logs, or returns an env value. Env assertions name the
 * contract id, the source file, and the line.
 *
 * Contract shapes assumed by these tests (Green must follow):
 *   - Node type "contract"; ids "http:<METHOD> <normalized path>" and
 *     "env:<NAME>". Path segments [id], :id and ${id} normalise to "{}".
 *   - Edge types "provides" (route handler or env write -> contract) and
 *     "consumes" (fetch call site or env read -> contract). Edge metadata is
 *     JSON { file: string; line: number }.
 *   - audit JSON gains a "contractOrphans" object with arrays deadRoutes,
 *     unservedFetches, unreadEnvs, unsetEnvs, each an array of
 *     { kind, contractId, file, line }, plus integer matched and unresolved.
 *   - build-graph.config.json may carry { "contracts": { "allow": [ids] } }.
 */

const HTTP_USERS = "http:GET /api/users/{}";
const HTTP_POST_USERS = "http:POST /api/users";
const HTTP_CRON = "http:GET /api/cron/tick";
const HTTP_MAINTENANCE = "http:GET /api/maintenance/status";
const HTTP_GHOST = "http:GET /api/ghost";
const ENV_DOTENV = "env:DOTENV_LOCAL";
const ENV_UNSET = "env:UNSET_VAR";
const ENV_EXAMPLE = "env:EXAMPLE_VAR";
const CONTRACT_EDGE_TYPES: readonly string[] = ["provides", "consumes"];

interface Fixture {
  root: string;
  db: Database;
  clientFile: string;
  envReadFile: string;
  cronFile: string;
  configFile: string;
}

function writeFixtureFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function freshProject(root: string): Project {
  return new Project({ tsConfigFilePath: path.join(root, "tsconfig.json") });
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

/** Create a fresh invented project. No value is written into any env file. */
function createFixture(allow: string[] = []): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-contract-"));

  writeFixtureFile(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
    },
    include: ["app/**/*.ts", "lib/**/*.ts"],
  }));

  // [id] route form.
  writeFixtureFile(path.join(root, "app", "api", "users", "[id]", "route.ts"),
    'export async function GET() {\n  return new Response("ok");\n}\n');
  // A second method, used to prove method is part of the canonical id.
  writeFixtureFile(path.join(root, "app", "api", "users", "route.ts"),
    'export async function POST() {\n  return new Response("created");\n}\n');
  const cronFile = path.join(root, "app", "api", "cron", "tick", "route.ts");
  writeFixtureFile(cronFile,
    'export async function GET() {\n  return new Response("tick");\n}\n');
  // A second dead route that the allow list will not cover.
  writeFixtureFile(path.join(root, "app", "api", "maintenance", "status", "route.ts"),
    'export async function GET() {\n  return new Response("up");\n}\n');

  // Hono route form: /api/users/:id, the same canonical id as [id].
  writeFixtureFile(path.join(root, "lib", "router.ts"),
    'export const app = {\n  get(_path: string, handler: unknown) { return handler; },\n};\n' +
    'app.get("/api/users/:id", () => "user");\n');

  const clientFile = path.join(root, "lib", "client.ts");
  writeFixtureFile(clientFile, [
    'export function loadUsers(id: string) {',
    '  return fetch(`/api/users/${id}`);',
    '}',
    'export function createUser() {',
    '  return fetch("/api/users", { method: "POST" });',
    '}',
    'export function loadGhost() {',
    '  return fetch("/api/ghost");',
    '}',
    'export function loadDynamic(url: string) {',
    '  return fetch(url);',
    '}',
    '',
  ].join("\n"));

  const envReadFile = path.join(root, "lib", "env-read.ts");
  writeFixtureFile(envReadFile, [
    'export function readDbUrl() {',
    '  return process.env.DOTENV_LOCAL;',
    '}',
    'export function readMissing() {',
    '  return process.env.UNSET_VAR;',
    '}',
    '',
  ].join("\n"));

  // Env writes: name and empty value only. No value is ever asserted.
  writeFixtureFile(path.join(root, ".env"), "DOTENV_LOCAL=\n");
  writeFixtureFile(path.join(root, ".env.example"), "EXAMPLE_VAR=\n");
  writeFixtureFile(path.join(root, ".env.local"), "LOCAL_VAR=\n");
  writeFixtureFile(path.join(root, "turbo.json"), JSON.stringify({
    globalEnv: ["TURBO_GLOBAL"],
    env: ["TURBO_PIPELINE"],
  }));
  writeFixtureFile(path.join(root, "docker-compose.yml"), [
    "services:",
    "  web:",
    "    image: example",
    "    environment:",
    "      - COMPOSE_VAR",
    "",
  ].join("\n"));
  writeFixtureFile(path.join(root, "next.config.js"),
    'module.exports = { env: { NEXT_VAR: "" } };\n');

  const configFile = path.join(root, "build-graph.config.json");
  writeFixtureFile(configFile, JSON.stringify({ contracts: { allow } }));

  const db = new Database(":memory:");
  scanInto(db, root);
  return { root, db, clientFile, envReadFile, cronFile, configFile };
}

function destroyFixture(fixture: Fixture): void {
  fixture.db.close();
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

function contractIds(db: Database): string[] {
  return (db.prepare("SELECT id FROM nodes WHERE type = 'contract' ORDER BY id").all() as Array<{ id: string }>)
    .map((row) => row.id);
}

interface ContractEdgeSource {
  source: string;
  nodeType: string;
  name: string;
  filePath: string;
}

function contractEdgeSources(db: Database, target: string, type: string): ContractEdgeSource[] {
  return db.prepare(`
    SELECT e.source AS source, n.type AS nodeType, n.name AS name, n.file_path AS filePath
    FROM edges e JOIN nodes n ON n.id = e.source
    WHERE e.target = ? AND e.type = ?
    ORDER BY e.source
  `).all(target, type) as ContractEdgeSource[];
}

interface ContractOrphan {
  kind: string;
  contractId: string;
  file: string;
  line: number;
}

interface ContractReport {
  matched: number;
  unresolved: number;
  deadRoutes: ContractOrphan[];
  unservedFetches: ContractOrphan[];
  unreadEnvs: ContractOrphan[];
  unsetEnvs: ContractOrphan[];
}

function auditJson(db: Database): { parsed: Record<string, unknown>; exitCode: number } {
  const { output, exitCode } = runAudit(db, { json: true });
  return { parsed: JSON.parse(output) as Record<string, unknown>, exitCode };
}

function contractReport(db: Database): ContractReport {
  const { parsed } = auditJson(db);
  const report = parsed.contractOrphans as ContractReport | undefined;
  if (!report) throw new Error("audit JSON is missing the contractOrphans key");
  return report;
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
  const placeholders = CONTRACT_EDGE_TYPES.map(() => "?").join(",");
  const edges = db.prepare(`
    SELECT source, target, type, metadata FROM edges
    WHERE type IN (${placeholders}) ORDER BY source, target, type
  `).all(...CONTRACT_EDGE_TYPES) as Array<Record<string, unknown>>;
  return { nodes, edges };
}

describe("contract layer — Red contract", () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = createFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  // (a) canonical ids and normalisation
  it("A1: scan creates canonical HTTP and env contract nodes", () => {
    const ids = contractIds(fixture.db);
    expect(ids).toContain(HTTP_USERS);      // [id], :id and ${id} collapse here
    expect(ids).toContain(HTTP_POST_USERS); // method is part of the id
    expect(ids).toContain(ENV_DOTENV);      // .env
    expect(ids).toContain("env:EXAMPLE_VAR");    // .env.example
    expect(ids).toContain("env:LOCAL_VAR");      // .env.local
    expect(ids).toContain("env:TURBO_GLOBAL");   // turbo.json globalEnv
    expect(ids).toContain("env:TURBO_PIPELINE"); // turbo.json env
    expect(ids).toContain("env:COMPOSE_VAR");    // docker-compose environment
    expect(ids).toContain("env:NEXT_VAR");       // next.config env
  });

  it("A2: [id], :id and ${id} produce one canonical HTTP node", () => {
    const matches = contractIds(fixture.db).filter((id) => id === HTTP_USERS);
    expect(matches).toHaveLength(1);
    expect(contractIds(fixture.db).some((id) => id.includes("[id]") || id.includes(":id") || id.includes("${"))).toBe(false);
  });

  // (b) provider and consumer edges
  it("A3: route handlers provide their HTTP contract", () => {
    const providers = contractEdgeSources(fixture.db, HTTP_USERS, "provides");
    expect(providers.length).toBeGreaterThanOrEqual(2);
    expect(providers.some((edge) => edge.nodeType === "route" && edge.name === "GET /api/users/:id")).toBe(true);
    expect(providers.some((edge) => edge.filePath.endsWith(path.join("lib", "router.ts")))).toBe(true);
  });

  it("A4: env writes provide env contracts from plain-text sources", () => {
    const providers = contractEdgeSources(fixture.db, "env:EXAMPLE_VAR", "provides");
    expect(providers.length).toBeGreaterThanOrEqual(1);
    expect(providers.some((edge) => edge.filePath.endsWith(".env.example"))).toBe(true);
  });

  it("A5: fetch call sites and process.env reads consume contracts", () => {
    const fetchConsumers = contractEdgeSources(fixture.db, HTTP_USERS, "consumes");
    expect(fetchConsumers.some((edge) => edge.filePath === fixture.clientFile)).toBe(true);
    const envConsumers = contractEdgeSources(fixture.db, ENV_DOTENV, "consumes");
    expect(envConsumers.some((edge) => edge.filePath === fixture.envReadFile)).toBe(true);
  });

  it("A6: the HTTP method separates otherwise equal fetch targets", () => {
    expect(contractEdgeSources(fixture.db, HTTP_POST_USERS, "consumes")
      .some((edge) => edge.filePath === fixture.clientFile)).toBe(true);
    expect(contractIds(fixture.db)).not.toContain("http:GET /api/users");
  });

  // (c) matched
  it("B1: contracts with providers and consumers are matched", () => {
    const report = contractReport(fixture.db);
    expect(report.matched).toBeGreaterThanOrEqual(3);
    expect(report.deadRoutes.map((orphan) => orphan.contractId)).not.toContain(HTTP_USERS);
    expect(report.unservedFetches.map((orphan) => orphan.contractId)).not.toContain(HTTP_USERS);
    expect(report.unsetEnvs.map((orphan) => orphan.contractId)).not.toContain(ENV_DOTENV);
  });

  // (d) orphan rules
  it("C1: a route without a consumer is a dead-route orphan with file and line", () => {
    const orphan = contractReport(fixture.db).deadRoutes.find((row) => row.contractId === HTTP_CRON);
    expect(orphan).toBeDefined();
    expect(orphan!.kind).toBe("dead-route");
    expect(orphan!.file).toBe(fixture.cronFile);
    expect(orphan!.line).toBeGreaterThan(0);
  });

  it("C2: a fetch without a provider is an unserved-fetch orphan with file and line", () => {
    const orphan = contractReport(fixture.db).unservedFetches.find((row) => row.contractId === HTTP_GHOST);
    expect(orphan).toBeDefined();
    expect(orphan!.kind).toBe("unserved-fetch");
    expect(orphan!.file).toBe(fixture.clientFile);
    expect(orphan!.line).toBeGreaterThan(0);
  });

  it("C3: an env write without a reader is an unread-env orphan", () => {
    const orphan = contractReport(fixture.db).unreadEnvs.find((row) => row.contractId === ENV_EXAMPLE);
    expect(orphan).toBeDefined();
    expect(orphan!.kind).toBe("unread-env");
    expect(orphan!.file).toMatch(/\.env\.example$/);
    expect(orphan!.line).toBeGreaterThan(0);
  });

  it("C4: an env read without a write is an unset-env orphan", () => {
    const orphan = contractReport(fixture.db).unsetEnvs.find((row) => row.contractId === ENV_UNSET);
    expect(orphan).toBeDefined();
    expect(orphan!.kind).toBe("unset-env");
    expect(orphan!.file).toBe(fixture.envReadFile);
    expect(orphan!.line).toBeGreaterThan(0);
  });

  it("C5: contracts.allow removes framework-called routes from dead-route orphans", () => {
    fs.writeFileSync(fixture.configFile,
      JSON.stringify({ contracts: { allow: [HTTP_CRON] } }));
    const allowedDb = createCleanDb(fixture.root);
    try {
      const report = contractReport(allowedDb);
      expect(report.deadRoutes.map((orphan) => orphan.contractId)).not.toContain(HTTP_CRON);
      // A route that is not on the allow list stays an orphan.
      expect(report.deadRoutes.map((orphan) => orphan.contractId)).toContain(HTTP_MAINTENANCE);
    } finally {
      allowedDb.close();
    }
  });

  // (e) unresolved dynamic fetch targets
  it("C6: a bare-variable fetch is counted as unresolved, never as an orphan", () => {
    const report = contractReport(fixture.db);
    expect(report.unresolved).toBeGreaterThanOrEqual(1);
    expect(report.unservedFetches).toHaveLength(1);
    expect(report.unservedFetches[0].contractId).toBe(HTTP_GHOST);
  });

  // (g) backwards-compatible audit shape
  it("D1: audit JSON keeps existing keys and adds contractOrphans", () => {
    const { parsed, exitCode } = auditJson(fixture.db);
    for (const key of ["missingFiles", "staleSymbols", "orphanEdges", "duplicateNodes"]) {
      expect(parsed).toHaveProperty(key);
    }
    expect(parsed).toHaveProperty("contractOrphans");
    expect(Array.isArray((parsed.contractOrphans as ContractReport).deadRoutes)).toBe(true);
    expect(exitCode).toBe(ExitCode.NotFound);
  });

  it("D2: text audit output shows the contract_orphans section", () => {
    const { output, exitCode } = runAudit(fixture.db);
    expect(output).toContain("contract_orphans");
    expect(exitCode).toBe(ExitCode.NotFound);
  });

  // (f) incremental parity
  it("E1: updateFiles keeps contract nodes and edges equal to a clean scan", () => {
    const extra = path.join(fixture.root, "lib", "client2.ts");
    writeFixtureFile(extra,
      'export function loadExtra() { return fetch("/api/extra"); }\n');
    const updateProject = freshProject(fixture.root);
    updateFiles(fixture.db, updateProject, [extra], { projectRoot: fixture.root });

    const cleanDb = createCleanDb(fixture.root);
    try {
      const cleanRows = contractRows(cleanDb);
      expect(cleanRows.nodes.length).toBeGreaterThan(0);
      expect(contractRows(fixture.db)).toEqual(cleanRows);
    } finally {
      cleanDb.close();
    }
  }, 30_000);

  // (h) reach and impact isolation
  it("F1: contract nodes exist outside the impact traversal edge types", () => {
    expect(contractIds(fixture.db).length).toBeGreaterThan(0);
    const traversed = new Set<string>(IMPACT_TRAVERSAL_EDGE_TYPES as readonly string[]);
    for (const edgeType of CONTRACT_EDGE_TYPES) {
      expect(traversed.has(edgeType)).toBe(false);
    }
    const result = runImpact(fixture.db, HTTP_USERS, {
      json: true,
      projectRoot: fixture.root,
      includeSource: false,
    });
    expect(JSON.parse(result.output).relationships).toEqual([]);
  });

  it("F2: the reach table excludes contract nodes", () => {
    const ids = contractIds(fixture.db);
    expect(ids.length).toBeGreaterThan(0);
    const contractSet = new Set(ids);
    const rows = dbReachRows(fixture.db);
    expect(rows.some((row) => contractSet.has(row.source) || contractSet.has(row.target))).toBe(false);
  });
});

function dbReachRows(db: Database): Array<{ source: string; target: string; depth: number }> {
  return db.prepare("SELECT source, target, depth FROM reach").all() as Array<{
    source: string;
    target: string;
    depth: number;
  }>;
}
