import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Project } from "ts-morph";
import { createSchema } from "./schema";
import { createIndexes } from "./indexes";
import { setMeta } from "./meta";
import { runAudit } from "./audit";
import { ExitCode } from "./contract";
import { persistGraphFromFiles } from "./persistence";
import { scanProject } from "./scanner";

describe("runAudit", () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(":memory:");
    createSchema(db);
    createIndexes(db);
    setMeta(db, "project_root", "/project");
  });

  afterEach(() => {
    db.close();
  });

  describe("missing files", () => {
    it("reports file nodes whose paths no longer exist", () => {
      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('file:/project/src/a.ts', 'file', 'a.ts', '/project/src/a.ts'),
        ('file:/project/src/missing.ts', 'file', 'missing.ts', '/project/src/missing.ts')`);

      const { output, exitCode } = runAudit(db);
      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("missing.ts");
      expect(output).toContain("missing_files");
    });

    it("returns clean when all files exist (via temp files)", () => {
      const tmpDir = "/tmp/audit_test_" + Date.now();
      const fs = require("fs");
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const x = 1;");

      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('file:${tmpDir}/a.ts', 'file', 'a.ts', '${tmpDir}/a.ts')`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("missing_files");
    });

    it("returns JSON with missing file details", () => {
      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('file:/project/src/missing.ts', 'file', 'missing.ts', '/project/src/missing.ts')`);

      const { output, exitCode } = runAudit(db, { json: true });
      expect(exitCode).toBe(ExitCode.NotFound);
      const parsed = JSON.parse(output);
      expect(parsed.missingFiles.length).toBe(1);
      expect(parsed.missingFiles[0].name).toBe("missing.ts");
    });
  });

  describe("orphan edges", () => {
    it("reports edges with missing source node", () => {
      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('file:/project/src/a.ts', 'file', 'a.ts', '/project/src/a.ts')`);
      db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
        ('file:/project/src/b.ts', 'file:/project/src/a.ts', 'imports', 'forward', 1)`);

      const { output, exitCode } = runAudit(db);
      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("orphan_edges");
    });

    it("reports edges with missing target node", () => {
      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('file:/project/src/a.ts', 'file', 'a.ts', '/project/src/a.ts')`);
      db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
        ('file:/project/src/a.ts', 'file:/project/src/b.ts', 'imports', 'forward', 1)`);

      const { output, exitCode } = runAudit(db);
      expect(exitCode).toBe(ExitCode.NotFound);
    });

    it("reports edges with both source and target missing", () => {
      db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
        ('file:/project/src/a.ts', 'file:/project/src/b.ts', 'imports', 'forward', 1)`);

      const { output, exitCode } = runAudit(db);
      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("orphan_edges");
      expect(output).toContain("both");
    });

    it("does not report valid edges", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_edges_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const x = 1;");
      fs.writeFileSync(tmpDir + "/b.ts", "export const y = 2;");

      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('file:${tmpDir}/a.ts', 'file', 'a.ts', '${tmpDir}/a.ts'),
        ('file:${tmpDir}/b.ts', 'file', 'b.ts', '${tmpDir}/b.ts')`);
      db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
        ('file:${tmpDir}/a.ts', 'file:${tmpDir}/b.ts', 'imports', 'forward', 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("orphan_edges");
    });
  });

  describe("stale symbols", () => {
    it("reports function nodes that no longer exist in source", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_stale_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const x = 1;");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('function:${tmpDir}/a.ts:oldFunc', 'function', 'oldFunc', '${tmpDir}/a.ts', 1, 5)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("stale_symbols");
      expect(output).toContain("oldFunc");
    });

    it("does not report symbols that still exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_fresh_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export function existingFunc() { return 1; }\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('function:${tmpDir}/a.ts:existingFunc', 'function', 'existingFunc', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("stale_symbols");
    });

    it("reports class nodes that no longer exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_stale_class_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const x = 1;");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('class:${tmpDir}/a.ts:OldClass', 'class', 'OldClass', '${tmpDir}/a.ts', 1, 5)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("OldClass");
    });

    it("does not report arrow-function variables that still exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_arrow_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const myArrow = () => 1;\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('function:${tmpDir}/a.ts:myArrow', 'function', 'myArrow', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("stale_symbols");
    });

    it("does not report line-disambiguated class methods that still exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_disambiguated_method_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export class NextResponse { static json() { return 1; } }\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('function:${tmpDir}/a.ts:NextResponse.json@1', 'function', 'NextResponse.json@1', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("stale_symbols");
    });

    it("reports interface nodes that no longer exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_stale_iface_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const x = 1;");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('interface:${tmpDir}/a.ts:OldIface', 'interface', 'OldIface', '${tmpDir}/a.ts', 1, 5)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("OldIface");
    });

    it("does not report interface nodes that still exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_fresh_iface_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export interface MyIface { x: number }\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('interface:${tmpDir}/a.ts:MyIface', 'interface', 'MyIface', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("stale_symbols");
    });

    it("reports all symbols in a missing file as stale", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_missing_file_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export function foo() {}\nexport class Bar {}\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('function:${tmpDir}/a.ts:foo', 'function', 'foo', '${tmpDir}/a.ts', 1, 1),
        ('class:${tmpDir}/a.ts:Bar', 'class', 'Bar', '${tmpDir}/a.ts', 2, 2)`);

      fs.rmSync(tmpDir + "/a.ts");

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("foo");
      expect(output).toContain("Bar");
    });

    it("returns JSON with stale symbol details", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_stale_json_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const x = 1;");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('function:${tmpDir}/a.ts:oldFunc', 'function', 'oldFunc', '${tmpDir}/a.ts', 1, 5)`);

      const { output, exitCode } = runAudit(db, { json: true });
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      const parsed = JSON.parse(output);
      expect(parsed.staleSymbols.length).toBe(1);
      expect(parsed.staleSymbols[0].name).toBe("oldFunc");
    });
  });

  describe("param nodes", () => {
    it("does not report param nodes that still exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_param_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export function foo(arg: number) { return arg; }\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('param:${tmpDir}/a.ts:foo:arg', 'param', 'arg', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("stale_symbols");
    });

    it("reports param nodes that no longer exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_stale_param_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export function foo() { return 1; }\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('param:${tmpDir}/a.ts:foo:arg', 'param', 'arg', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("stale_symbols");
      expect(output).toContain("arg");
    });
  });

  describe("schema nodes", () => {
    it("does not report schema nodes from defineTable that still exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_schema_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const users = defineTable({ name: v.string() });\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('schema:${tmpDir}/a.ts:users', 'schema', 'users', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("stale_symbols");
    });

    it("does not report schema nodes from exported const object literals that still exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_schema_const_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const config = { host: 'localhost', port: 3000 };\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('schema:${tmpDir}/a.ts:config', 'schema', 'config', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("stale_symbols");
    });

    it("reports schema nodes that no longer exist", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_stale_schema_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const x = 1;");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('schema:${tmpDir}/a.ts:OldSchema', 'schema', 'OldSchema', '${tmpDir}/a.ts', 1, 5)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("OldSchema");
    });
  });

  describe("unaudited node types", () => {
    it("retains human reporting for genuinely unsupported future node forms", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_unaudited_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const x = 1;");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('variable:${tmpDir}/a.ts:x', 'variable', 'x', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("unaudited_symbols");
      expect(output).toContain("variable");
    });

    it("includes genuinely unsupported future node forms in JSON output", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_unaudited_json_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export const x = 1;");

      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('variable:${tmpDir}/a.ts:x', 'variable', 'x', '${tmpDir}/a.ts', 1, 1)`);

      const { output, exitCode } = runAudit(db, { json: true });
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      const parsed = JSON.parse(output);
      expect(parsed.unauditedSymbols.length).toBe(1);
      expect(parsed.unauditedSymbols[0].type).toBe("variable");
    });
  });

  describe("live field and route reconstruction", () => {
    it("audits scanner-supported fields and route declarations cleanly without a rescan", () => {
      const root = mkdtempSync(join(tmpdir(), "repo-graph-audit-live-"));
      const schemaPath = join(root, "convex", "schema.ts");
      const nextRoutePath = join(root, "app", "api", "people", "route.ts");
      const honoPath = join(root, "src", "server.ts");
      const trpcPath = join(root, "src", "router.ts");
      const schemaSource = [
        'import { defineTable } from "convex/server";',
        'import { v } from "convex/values";',
        'import { z } from "zod";',
        "export const settings = { enabled: true, retries: 3 };",
        "export const profile = z.object({ handle: z.string(), active: z.boolean() });",
        "export const tables = { people: defineTable({ name: v.string(), age: v.number() }) };",
      ].join("\n");
      const nextRouteSource = "export async function GET() { return Response.json({ people: [] }); }\n";
      const honoSource = "const app = {} as any; app.get('/health', (c: any) => c.json({ ok: true }));\n";
      const trpcSource = "const router = {} as any; export const appRouter = router({ people: { get: router.query(() => ({ ok: true })) } });\n";

      try {
        mkdirSync(join(root, "convex"), { recursive: true });
        mkdirSync(join(root, "app", "api", "people"), { recursive: true });
        mkdirSync(join(root, "src"), { recursive: true });
        writeFileSync(schemaPath, schemaSource);
        writeFileSync(nextRoutePath, nextRouteSource);
        writeFileSync(honoPath, honoSource);
        writeFileSync(trpcPath, trpcSource);

        const project = new Project({ useInMemoryFileSystem: true });
        project.createSourceFile(schemaPath, schemaSource);
        project.createSourceFile(nextRoutePath, nextRouteSource);
        project.createSourceFile(honoPath, honoSource);
        project.createSourceFile(trpcPath, trpcSource);
        const snapshot = scanProject(project);
        const derivedNodes = snapshot.nodes.filter((node) => node.type === "field" || node.type === "route");
        expect(derivedNodes.map((node) => node.name).sort()).toEqual([
          "GET /api/people",
          "GET /health",
          "QUERY people.get",
          "people.age",
          "people.name",
          "profile.active",
          "profile.handle",
          "settings.enabled",
          "settings.retries",
          "tables.people",
        ].sort());

        persistGraphFromFiles(db, { nodes: derivedNodes, edges: [] }, [schemaPath, nextRoutePath, honoPath, trpcPath], { projectRoot: root });

        const { output, exitCode } = runAudit(db, { json: true });
        const parsed = JSON.parse(output);
        expect(exitCode).toBe(ExitCode.Success);
        expect(parsed.staleSymbols).toEqual([]);
        expect(parsed.unauditedSymbols).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000);

    it("reports removed or renamed supported fields and routes as stale in JSON and human output", () => {
      const root = mkdtempSync(join(tmpdir(), "repo-graph-audit-stale-derived-"));
      const schemaPath = join(root, "convex", "schema.ts");
      const nextRoutePath = join(root, "app", "api", "people", "route.ts");
      const honoPath = join(root, "src", "server.ts");
      const trpcPath = join(root, "src", "router.ts");
      const original = {
        schema: "export const tables = { people: defineTable({ name: v.string() }) };\nexport const profile = z.object({ handle: z.string() });\nexport const settings = { enabled: true };\n",
        nextRoute: "export async function GET() { return Response.json({ people: [] }); }\n",
        hono: "const app = {} as any; app.get('/health', (c: any) => c.json({ ok: true }));\n",
        trpc: "const router = {} as any; export const appRouter = router({ people: { get: router.query(() => ({ ok: true })) } });\n",
      };

      try {
        mkdirSync(join(root, "convex"), { recursive: true });
        mkdirSync(join(root, "app", "api", "people"), { recursive: true });
        mkdirSync(join(root, "src"), { recursive: true });
        writeFileSync(schemaPath, original.schema);
        writeFileSync(nextRoutePath, original.nextRoute);
        writeFileSync(honoPath, original.hono);
        writeFileSync(trpcPath, original.trpc);

        const project = new Project({ useInMemoryFileSystem: true });
        project.createSourceFile(schemaPath, original.schema);
        project.createSourceFile(nextRoutePath, original.nextRoute);
        project.createSourceFile(honoPath, original.hono);
        project.createSourceFile(trpcPath, original.trpc);
        const originalDerivedNodes = scanProject(project).nodes.filter((node) => node.type === "field" || node.type === "route");
        persistGraphFromFiles(db, { nodes: originalDerivedNodes, edges: [] }, [schemaPath, nextRoutePath, honoPath, trpcPath], { projectRoot: root });

        writeFileSync(schemaPath, "export const tables = { people: defineTable({ label: v.string() }) };\nexport const profile = z.object({ nickname: z.string() });\nexport const settings = { active: true };\n");
        writeFileSync(nextRoutePath, "export async function POST() { return Response.json({ created: true }); }\n");
        writeFileSync(honoPath, "const app = {} as any; app.post('/ready', (c: any) => c.json({ ok: true }));\n");
        writeFileSync(trpcPath, "const router = {} as any; export const appRouter = router({ people: { get: router.mutation(() => ({ ok: true })) } });\n");

        const jsonResult = runAudit(db, { json: true });
        const parsed = JSON.parse(jsonResult.output);
        const staleNames = parsed.staleSymbols.map((node: { name: string }) => node.name).sort();
        expect(jsonResult.exitCode).toBe(ExitCode.NotFound);
        expect(staleNames).toEqual([
          "GET /api/people",
          "GET /health",
          "QUERY people.get",
          "people.name",
          "profile.handle",
          "settings.enabled",
        ].sort());
        expect(parsed.unauditedSymbols).toEqual([]);

        const humanResult = runAudit(db);
        expect(humanResult.output).toContain("stale_symbols");
        for (const staleName of staleNames) expect(humanResult.output).toContain(staleName);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000);
  });

  describe("documentation audit", () => {
    it("accepts complete public JSDoc and reports missing JSDoc", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_docs_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      const filePath = `${tmpDir}/a.ts`;
      fs.writeFileSync(filePath, `/** Add a value.\n * @param value Input value.\n * @returns The incremented value.\n */\nexport function add(value: number): number { return value + 1; }\n`);
      const documentation = JSON.stringify({
        version: 1,
        hasJsDoc: true,
        description: "Add a value.",
        params: [{ name: "value", description: "Input value." }],
        returns: "The incremented value.",
        tags: [
          { name: "param", text: "Input value.", subject: "value" },
          { name: "returns", text: "The incremented value." },
        ],
        declarationForm: "function",
      });
      db.prepare("INSERT INTO nodes (id, type, name, file_path, line_start, line_end, documentation, tags) VALUES (?, 'function', 'add', ?, 5, 5, ?, ?)").run(
        `function:${filePath}:add`, filePath, documentation, JSON.stringify(["exported"]),
      );

      const clean = runAudit(db, { json: true, docs: true });
      expect(clean.exitCode).toBe(ExitCode.Success);
      expect(JSON.parse(clean.output).documentationIssues).toEqual([]);

      db.prepare("UPDATE nodes SET documentation = NULL WHERE name = 'add'").run();
      const missing = runAudit(db, { json: true, docs: true });
      expect(missing.exitCode).toBe(ExitCode.NotFound);
      expect(JSON.parse(missing.output).documentationIssues[0].category).toBe("missing_jsdoc");
      fs.rmSync(tmpDir, { recursive: true });
    });
  });

  describe("full audit integration", () => {
    it("reports all issue types in a single run", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_full_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export function foo() {}\nexport class Bar {}\n");
      fs.writeFileSync(tmpDir + "/b.ts", "export const x = 1;\n");

      // Missing file
      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('file:${tmpDir}/missing.ts', 'file', 'missing.ts', '${tmpDir}/missing.ts')`);

      // Stale symbol
      db.exec(`INSERT INTO nodes (id, type, name, file_path, line_start, line_end) VALUES
        ('function:${tmpDir}/a.ts:oldFunc', 'function', 'oldFunc', '${tmpDir}/a.ts', 1, 5)`);

      // Orphan edge
      db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
        ('file:${tmpDir}/missing.ts', 'file:${tmpDir}/a.ts', 'imports', 'forward', 1)`);

      // Duplicate node
      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('function:${tmpDir}/a.ts:foo', 'function', 'foo', '${tmpDir}/a.ts'),
        ('function:${tmpDir}/a.ts:foo2', 'function', 'foo', '${tmpDir}/a.ts')`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("missing_files");
      expect(output).toContain("stale_symbols");
      expect(output).toContain("orphan_edges");
      expect(output).toContain("duplicate_nodes");
    });

    it("returns JSON with all issue types", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_json_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export function foo() {}\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('file:${tmpDir}/missing.ts', 'file', 'missing.ts', '${tmpDir}/missing.ts')`);

      const { output, exitCode } = runAudit(db, { json: true });
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      const parsed = JSON.parse(output);
      expect(Array.isArray(parsed.missingFiles)).toBe(true);
      expect(Array.isArray(parsed.staleSymbols)).toBe(true);
      expect(Array.isArray(parsed.orphanEdges)).toBe(true);
      expect(Array.isArray(parsed.duplicateNodes)).toBe(true);
      expect(Array.isArray(parsed.unauditedSymbols)).toBe(true);
    });
  });

  describe("duplicate nodes", () => {
    it("reports nodes with same name, type, and file_path", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_dup2_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export function foo() {}\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('function:${tmpDir}/a.ts:foo', 'function', 'foo', '${tmpDir}/a.ts'),
        ('function:${tmpDir}/a.ts:foo2', 'function', 'foo', '${tmpDir}/a.ts')`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.NotFound);
      expect(output).toContain("duplicate_nodes");
    });

    it("does not report unique nodes", () => {
      const fs = require("fs");
      const tmpDir = "/tmp/audit_test_dup_" + Date.now();
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(tmpDir + "/a.ts", "export function foo() {}\nexport function bar() {}\n");

      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('function:${tmpDir}/a.ts:foo', 'function', 'foo', '${tmpDir}/a.ts'),
        ('function:${tmpDir}/a.ts:bar', 'function', 'bar', '${tmpDir}/a.ts')`);

      const { output, exitCode } = runAudit(db);
      fs.rmSync(tmpDir, { recursive: true });

      expect(exitCode).toBe(ExitCode.Success);
      expect(output).not.toContain("duplicate_nodes");
    });
  });
});
