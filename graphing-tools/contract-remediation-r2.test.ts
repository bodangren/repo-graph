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
import { CONTRACT_UNRESOLVED_META_KEY } from "./contracts";

/**
 * Phase 3 Green remediation round 2 tests — Review A (6dad0c9) findings F3
 * and F4.
 *
 * Every fixture below is invented and local. No live request runs. No secret
 * is used. Env fixture lines carry a name and an empty value only; no test
 * reads, stores, logs, or returns an env value.
 *
 * Covered findings:
 *   F3: the complete options property list decides the method. A spread or
 *       an accessor can replace the method property, so such a call counts
 *       as unresolved instead of claiming a GET dependency.
 *   F4: an ordinary next.config env key may use single quotes, and every
 *       turbo.json list entry keeps its own source line.
 */

interface Fixture {
  root: string;
  db: Database;
}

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

function contractIds(db: Database): string[] {
  return (db.prepare("SELECT id FROM nodes WHERE type = 'contract' ORDER BY id").all() as Array<{ id: string }>)
    .map((row) => row.id);
}

function unresolvedByFile(db: Database): Record<string, number> {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(CONTRACT_UNRESOLVED_META_KEY) as
    { value: string } | undefined;
  if (!row) return {};
  return JSON.parse(row.value) as Record<string, number>;
}

interface ProviderLocation {
  file: string;
  line: number;
}

function providerLocations(db: Database, target: string): ProviderLocation[] {
  const rows = db.prepare(
    "SELECT metadata FROM edges WHERE target = ? AND type = 'provides'",
  ).all(target) as Array<{ metadata: string | null }>;
  return rows
    .map((row) => {
      const metadata = JSON.parse(row.metadata ?? "{}") as { file?: string; line?: number };
      return { file: metadata.file ?? "", line: metadata.line ?? 0 };
    })
    .sort((left, right) => left.line - right.line);
}

// ── F3: the complete options property list decides the method ───────────────

function createMethodFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-remed-r2-method-"));
  writeTsconfig(root, ["lib/**/*.ts"]);

  writeFixtureFile(path.join(root, "lib", "methods.ts"), [
    "export function defaultGet() {",
    '  return fetch("/api/r2m1");',
    "}",
    "export function quotedKey() {",
    '  return fetch("/api/r2m2", { "method": "POST" });',
    "}",
    "export function templateMethod() {",
    '  return fetch("/api/r2m3", { method: `PUT` });',
    "}",
    "export function spreadAfterMethod(options: object) {",
    '  return fetch("/api/r2m4", { method: "GET", ...options });',
    "}",
    "export function accessorMethod() {",
    '  return fetch("/api/r2m5", { get method() { return "POST"; } });',
    "}",
    "export function spreadBeforeMethod(options: object) {",
    '  return fetch("/api/r2m6", { ...options, method: "POST" });',
    "}",
    "",
  ].join("\n"));

  const db = new Database(":memory:");
  scanInto(db, root);
  return { root, db };
}

describe("contract remediation r2 — F3 complete options property list", () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = createMethodFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  it("F3: the static method forms still resolve", () => {
    const ids = contractIds(fixture.db);
    expect(ids).toContain("http:GET /api/r2m1");
    expect(ids).toContain("http:POST /api/r2m2");
    expect(ids).toContain("http:PUT /api/r2m3");
  });

  it("F3: a spread after the method property claims no GET dependency", () => {
    const ids = contractIds(fixture.db);
    expect(ids.some((id) => id.endsWith("/api/r2m4"))).toBe(false);
  });

  it("F3: a method accessor claims no GET dependency", () => {
    const ids = contractIds(fixture.db);
    expect(ids.some((id) => id.endsWith("/api/r2m5"))).toBe(false);
  });

  it("F3: a spread before the method property claims no dependency", () => {
    const ids = contractIds(fixture.db);
    expect(ids.some((id) => id.endsWith("/api/r2m6"))).toBe(false);
  });

  it("F3: every ambiguous method counts as unresolved in its own file", () => {
    const unresolved = unresolvedByFile(fixture.db);
    const entry = Object.entries(unresolved).find(([file]) => file.endsWith(path.join("lib", "methods.ts")));
    expect(entry?.[1]).toBe(3);
  });
});

// ── F4: quoted next config keys and turbo list entry locations ──────────────

function createEnvFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-remed-r2-env-"));
  writeTsconfig(root, ["lib/**/*.ts"]);

  writeFixtureFile(path.join(root, "lib", "read.ts"), [
    "export function readName() {",
    "  return process.env.SINGLE_QUOTED;",
    "}",
    "",
  ].join("\n"));

  writeFixtureFile(path.join(root, "next.config.ts"), [
    'import type { NextConfig } from "next";',
    "",
    "const nextConfig: NextConfig = {",
    "  env: {",
    "    'SINGLE_QUOTED': '',",
    '    "DOUBLE_QUOTED": "",',
    "    BARE_NAME: 'https://example.com',",
    "  },",
    "};",
    "",
    "export default nextConfig;",
    "",
  ].join("\n"));

  writeFixtureFile(path.join(root, "turbo.json"), [
    "{",
    '  "globalEnv": ["REPEATED_NAME"],',
    '  "tasks": {',
    '    "build": {',
    '      "env": ["REPEATED_NAME", "TASK_ONLY_NAME"]',
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"));

  const db = new Database(":memory:");
  scanInto(db, root);
  return { root, db };
}

describe("contract remediation r2 — F4 quoted config keys and list locations", () => {
  let fixture: Fixture;

  beforeEach(() => {
    fixture = createEnvFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  it("F4: bare, single-quoted, and double-quoted config keys provide names", () => {
    const ids = contractIds(fixture.db);
    expect(ids).toContain("env:SINGLE_QUOTED");
    expect(ids).toContain("env:DOUBLE_QUOTED");
    expect(ids).toContain("env:BARE_NAME");
  });

  it("F4: a config value never provides a contract", () => {
    expect(contractIds(fixture.db)).not.toContain("env:https");
  });

  it("F4: a next config provider carries its own source line", () => {
    const locations = providerLocations(fixture.db, "env:SINGLE_QUOTED");
    expect(locations).toHaveLength(1);
    expect(locations[0].file.endsWith("next.config.ts")).toBe(true);
    expect(locations[0].line).toBe(5);
  });

  it("F4: a name declared in two turbo lists keeps one location per list", () => {
    const locations = providerLocations(fixture.db, "env:REPEATED_NAME");
    expect(locations).toHaveLength(2);
    expect(locations.map((location) => location.line)).toEqual([2, 5]);
  });

  it("F4: a task-only turbo name keeps its own line", () => {
    const locations = providerLocations(fixture.db, "env:TASK_ONLY_NAME");
    expect(locations).toHaveLength(1);
    expect(locations[0].line).toBe(5);
  });

  it("F4: env provider metadata stores names and locations only", () => {
    for (const target of ["env:SINGLE_QUOTED", "env:REPEATED_NAME", "env:TASK_ONLY_NAME"]) {
      const rows = fixture.db.prepare(
        "SELECT metadata FROM edges WHERE target = ? AND type = 'provides'",
      ).all(target) as Array<{ metadata: string | null }>;
      for (const row of rows) {
        const metadata = JSON.parse(row.metadata ?? "{}") as Record<string, unknown>;
        expect(Object.keys(metadata).sort()).toEqual(["file", "line"]);
      }
    }
  });
});
