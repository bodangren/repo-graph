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
import {
  computeContractOrphans,
  extractEnvFileContracts,
  type ContractOrphansReport,
} from "./contracts";

/**
 * F8 bounded escalation — Red round 1.
 *
 * F8 blocker (review-a-correctness-4e621fc.json): collectNextConfig matches
 * keys inside string values, so a JSON-like value such as
 * `RV_CFG: '{"alpha":1,"beta":2}'` emits phantom providers `env:alpha` and
 * `env:beta` beside the real key. A comma plus identifier colon in a value,
 * a template literal value, and a URL value do the same. A phantom provider
 * either adds a false unread-env orphan or masks a real unset-env orphan.
 *
 * Every fixture below is invented and local. No live request runs. No secret
 * is used. Env fixture lines carry a name and an empty or dummy value only;
 * no test reads, stores, logs, or returns an env value. The value text is a
 * literal in the fixture source, never a real environment variable.
 *
 * Guards G1-G4 already pass at HEAD. Tests F1-F6 fail at HEAD for the F8
 * reason: providers created from value text rather than from declared keys.
 */

interface Fixture {
  root: string;
  db: Database;
}

/** Real env object keys. Quoting varies: double, single, and bare. */
const REAL_IDS = ["env:RV_BARE", "env:RV_CFG", "env:RV_DOUBLE", "env:RV_SINGLE"] as const;

/** Names that occur only inside value text and are never read in code. */
const VALUE_ONLY_IDS = ["env:beta", "env:delta", "env:gamma"] as const;

/** Every phantom name the current value-text pattern can emit. */
const PHANTOM_PROVIDER_IDS = ["env:alpha", "env:beta", "env:delta", "env:gamma"] as const;

/**
 * next.config.ts under test. Line numbers are part of the contract:
 * RV_DOUBLE=5, RV_SINGLE=6, RV_BARE=7, RV_CFG=8. No closing `}` appears
 * before the last key, so every real key is inside the first env block even
 * at HEAD, where the block reader stops at the JSON value's `}`.
 */
const NEXT_CONFIG_LINES = [
  'import type { NextConfig } from "next";',
  "",
  "const nextConfig: NextConfig = {",
  "  env: {",
  '    "RV_DOUBLE": "a, beta: 1",',
  "    'RV_SINGLE': `prefix,{gamma: 1`,",
  "    RV_BARE: 'https://example.test/p,{delta: 1',",
  "    RV_CFG: '{\"alpha\":1,\"beta\":2}',",
  "  },",
  "};",
  "",
  "export default nextConfig;",
  "",
];

/** Reads: alpha is only in value text; RV_CFG is a real declared key. */
const READS_LINES = [
  "export function readValueTextName() {",
  "  return process.env.alpha;",
  "}",
  "export function readDeclaredKey() {",
  "  return process.env.RV_CFG;",
  "}",
  "",
];

function writeFixtureFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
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
  const project = new Project({ tsConfigFilePath: path.join(root, "tsconfig.json") });
  createSchema(db);
  createIndexes(db);
  setMeta(db, "project_root", root);
  persistGraph(db, scanProject(project), project, { projectRoot: root });
}

function destroyFixture(fixture: Fixture): void {
  fixture.db.close();
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

function createFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-remed-r3-f8-"));
  writeTsconfig(root, ["lib/**/*.ts"]);
  writeFixtureFile(path.join(root, "lib", "reads.ts"), READS_LINES.join("\n"));
  writeFixtureFile(path.join(root, "next.config.ts"), NEXT_CONFIG_LINES.join("\n"));
  const db = new Database(":memory:");
  scanInto(db, root);
  return { root, db };
}

function extractionIds(root: string): string[] {
  const { nodes } = extractEnvFileContracts(root);
  return nodes
    .filter((node) => node.type === "contract")
    .map((node) => node.id)
    .sort();
}

function extractionProviderLines(root: string, target: string): number[] {
  const { edges } = extractEnvFileContracts(root);
  return edges
    .filter((edge) => edge.type === "provides" && edge.target === target)
    .map((edge) => (JSON.parse(edge.metadata ?? "{}") as { line?: number }).line ?? 0)
    .sort((left, right) => left - right);
}

function contractIds(db: Database): string[] {
  return (db.prepare("SELECT id FROM nodes WHERE type = 'contract' ORDER BY id").all() as Array<{ id: string }>)
    .map((row) => row.id);
}

function providesTargets(db: Database): string[] {
  return (db.prepare("SELECT target FROM edges WHERE type = 'provides'").all() as Array<{ target: string }>)
    .map((row) => row.target);
}

function consumesTargets(db: Database): string[] {
  return (db.prepare("SELECT target FROM edges WHERE type = 'consumes'").all() as Array<{ target: string }>)
    .map((row) => row.target);
}

type OrphanList = "deadRoutes" | "unservedFetches" | "unreadEnvs" | "unsetEnvs";

function orphanIds(report: ContractOrphansReport, list: OrphanList): string[] {
  return report[list].map((orphan) => orphan.contractId).sort();
}

describe("contract remediation r3 — F8 phantom env providers from value text", () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = createFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  // Guard G1 — a declared key provides with any of the three quoting forms.
  it("G1: bare, single-quoted, and double-quoted declared keys still provide", () => {
    const ids = extractionIds(fixture.root);
    for (const id of REAL_IDS) expect(ids).toContain(id);
  });

  // Guard G2 — a URL value and a leading bare identifier never name a key.
  it("G2: a URL value and a bare identifier in a value never name a key", () => {
    const ids = extractionIds(fixture.root);
    expect(ids).not.toContain("env:https");
    expect(ids).not.toContain("env:a");
  });

  // Guard G3 — each real key keeps its own source line.
  it("G3: every real declared key keeps its own source line", () => {
    expect(extractionProviderLines(fixture.root, "env:RV_DOUBLE")).toEqual([5]);
    expect(extractionProviderLines(fixture.root, "env:RV_SINGLE")).toEqual([6]);
    expect(extractionProviderLines(fixture.root, "env:RV_BARE")).toEqual([7]);
    expect(extractionProviderLines(fixture.root, "env:RV_CFG")).toEqual([8]);
  });

  // Guard G4 — the scan persists real providers and the code reads.
  it("G4: the scan persists real providers and code reads", () => {
    const providers = providesTargets(fixture.db);
    for (const id of REAL_IDS) expect(providers).toContain(id);
    const consumers = consumesTargets(fixture.db);
    expect(consumers).toContain("env:alpha");
    expect(consumers).toContain("env:RV_CFG");
  });

  // F1 — extraction must not emit providers from any value-text form.
  it("F1: extraction emits no provider from JSON, comma-colon, template, or URL value text", () => {
    const ids = extractionIds(fixture.root);
    for (const id of PHANTOM_PROVIDER_IDS) expect(ids).not.toContain(id);
  });

  // F2 — extraction must not create contract nodes for value-text names.
  it("F2: extraction creates no contract node for a value-only name", () => {
    const ids = extractionIds(fixture.root);
    for (const id of VALUE_ONLY_IDS) expect(ids).not.toContain(id);
  });

  // F3 — the scanned graph must not carry value-only contract nodes.
  it("F3: the scanned graph creates no contract node for a value-only name", () => {
    const ids = contractIds(fixture.db);
    for (const id of VALUE_ONLY_IDS) expect(ids).not.toContain(id);
  });

  // F4 — no provides edge may target a name that appears only in value text.
  it("F4: no provides edge targets a phantom env name", () => {
    const providers = providesTargets(fixture.db);
    for (const id of PHANTOM_PROVIDER_IDS) expect(providers).not.toContain(id);
  });

  // F5 — a read of a value-text-only name is a real unset-env orphan.
  it("F5: a name read in code but declared only in value text is unset-env", () => {
    const report = computeContractOrphans(fixture.db);
    expect(orphanIds(report, "unsetEnvs")).toEqual(["env:alpha"]);
  });

  // F6 — real declared keys keep their correct orphan categories.
  it("F6: the declared and read key is matched; declared unread keys are unread-env", () => {
    const report = computeContractOrphans(fixture.db);
    expect(report.matched).toBe(1);
    expect(orphanIds(report, "unreadEnvs")).toEqual([
      "env:RV_BARE",
      "env:RV_DOUBLE",
      "env:RV_SINGLE",
    ]);
    expect(orphanIds(report, "deadRoutes")).toEqual([]);
    expect(orphanIds(report, "unservedFetches")).toEqual([]);
  });
});
