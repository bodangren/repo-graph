import { describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { scanProject } from "./scanner";
import { planProjectBatches } from "./batched-scan";
import {
  createProject,
  getPackageIdForFile,
  main,
  scanProjectBatches,
} from "./repo-graph";
import { createSchema } from "./schema";
import type { GraphSnapshot } from "./persistence";

function packageMapFor(paths: string[], tsConfigPaths: string[]): Map<string, string> {
  return new Map(paths.map((path) => [path, getPackageIdForFile(path, tsConfigPaths)]));
}

function snapshotNodeIds(snapshot: GraphSnapshot): string[] {
  return snapshot.nodes.map((node) => node.id).sort();
}

function snapshotEdgeKeys(snapshot: GraphSnapshot): string[] {
  return snapshot.edges
    .map((edge) => [edge.source, edge.target, edge.type, edge.metadata ?? ""].join("\u0000"))
    .sort();
}

function persistedGraph(dbPath: string): { nodeIds: string[]; edgeKeys: string[] } {
  const db = new Database(dbPath);
  try {
    const nodeIds = (db.prepare("SELECT id FROM nodes").all() as Array<{ id: string }>)
      .map((row) => row.id)
      .sort();
    const edgeKeys = (db
      .prepare("SELECT source, target, type, metadata FROM edges")
      .all() as Array<{ source: string; target: string; type: string; metadata: string | null }>)
      .map((row) => [row.source, row.target, row.type, row.metadata ?? ""].join("\u0000"))
      .sort();
    return { nodeIds, edgeKeys };
  } finally {
    db.close();
  }
}

function persistedFilePaths(dbPath: string): string[] {
  const db = new Database(dbPath);
  try {
    return (db
      .prepare("SELECT file_path FROM nodes WHERE type = 'file' AND file_path != ''")
      .all() as Array<{ file_path: string }>)
      .map((row) => row.file_path)
      .sort();
  } finally {
    db.close();
  }
}

interface RootConfigFixture {
  root: string;
  rootConfig: string;
  nestedConfig: string;
  nestedOnlyFile: string;
}

function createRootConfigFixture(): RootConfigFixture {
  const root = mkdtempSync(join(tmpdir(), "repo-graph-root-config-"));
  const rootConfig = join(root, "tsconfig.json");
  const nestedConfig = join(root, "nested/tsconfig.json");
  const nestedOnlyFile = join(root, "nested/extra/only-nested.ts");
  for (const directory of [
    join(root, "src/app/users"),
    join(root, "src/filler"),
    join(root, "src/lib"),
    join(root, "nested/extra"),
    join(root, "shared"),
  ]) {
    mkdirSync(directory, { recursive: true });
  }
  writeFileSync(rootConfig, JSON.stringify({
    compilerOptions: {
      target: "ES2020",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      skipLibCheck: true,
      baseUrl: ".",
      paths: { "@lib/*": ["src/lib/*"] },
    },
    include: ["src/**/*"],
  }));
  writeFileSync(nestedConfig, JSON.stringify({
    compilerOptions: {
      target: "ES2020",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      skipLibCheck: true,
    },
    include: ["extra/**/*"],
  }));
  writeFileSync(nestedOnlyFile, "export const nestedOnly = 1;\n");

  const files: Record<string, string> = {
    "src/a-base.ts": [
      "export class Base {",
      "  greet(): string { return \"base\"; }",
      "}",
    ].join("\n") + "\n",
    "src/a-reexport.ts": [
      'export { thing } from "./z-thing";',
      'export type { Profile } from "./a-types";',
    ].join("\n") + "\n",
    "src/a-schema.ts": [
      "export const userSchema = z.object({",
      "  name: z.string(),",
      '  friendId: v.id("users"),',
      "});",
    ].join("\n") + "\n",
    "src/a-types.ts": [
      "export interface Profile {",
      "  id: string;",
      "  name: string;",
      "}",
      "",
      'export type ProfileId = Profile["id"];',
    ].join("\n") + "\n",
    "src/app/users/route.ts": [
      "export async function GET(): Promise<Response> {",
      '  return new Response("ok");',
      "}",
    ].join("\n") + "\n",
    "src/b-consumer.ts": [
      'import { Base } from "./a-base";',
      'import { thing } from "./a-reexport";',
      'import { value } from "@lib/value";',
      'import type { Profile } from "./a-types";',
      'import { helper } from "../shared/helper";',
      "",
      "export function consume(profile: Profile): string {",
      "  const base = new Base();",
      "  return base.greet() + thing() + value() + helper() + profile.name;",
      "}",
    ].join("\n") + "\n",
    "shared/helper.ts": "export function helper(): number { return 1; }\n",
    "src/lib/value.ts": "export function value(): number { return 7; }\n",
    "src/z-derived.ts": [
      'import { Base } from "./a-base";',
      'import type { Profile } from "./a-types";',
      "",
      "export class Derived extends Base {",
      "  profile?: Profile;",
      "  read(): number {",
      "    return this.greet().length;",
      "  }",
      "}",
    ].join("\n") + "\n",
    "src/z-thing.ts": "export function thing(): string { return \"thing\"; }\n",
    "src/z-type-consumer.ts": [
      'import type { Profile } from "./a-types";',
      "",
      "export interface Extended extends Profile {",
      "  role: string;",
      "}",
      "",
      "export function describe(profile: Extended): string {",
      "  return profile.name + profile.role;",
      "}",
    ].join("\n") + "\n",
  };
  for (let index = 0; index < 70; index++) {
    const name = `f-${index.toString().padStart(3, "0")}`;
    files[`src/filler/${name}.ts`] = `export const ${name.replaceAll("-", "_")} = ${index};\n`;
  }
  for (const [relativePath, content] of Object.entries(files)) {
    writeFileSync(join(root, relativePath), content);
  }
  return { root, rootConfig, nestedConfig, nestedOnlyFile };
}

function captureStderr(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...args) => {
    lines.push(args.map(String).join(" "));
  });
  return { lines, restore: () => spy.mockRestore() };
}

describe("package-batched full scanning", () => {
  it("matches the monolithic snapshot for the committed monorepo fixture", async () => {
    const root = resolve("./graphing-tools/fixtures/monorepo");
    const { project, tsConfigPaths } = await createProject(root);
    const paths = project.getSourceFiles().map((sourceFile) => sourceFile.getFilePath());
    const expected = scanProject(project, packageMapFor(paths, tsConfigPaths));

    const actual = await scanProjectBatches(root);

    expect(actual.tsConfigPaths).toHaveLength(2);
    expect(actual.filePaths).toEqual([...paths].sort());
    expect(actual.snapshot.nodes).toEqual(expected.nodes);
    expect(actual.snapshot.edges).toEqual(expected.edges);
  }, 120_000);

  it("preserves a resolved call across package boundaries", async () => {
    const root = mkdtempSync(join(tmpdir(), "repo-graph-batched-"));
    try {
      const lib = join(root, "packages/lib");
      const app = join(root, "apps/app");
      mkdirSync(join(lib, "src"), { recursive: true });
      mkdirSync(join(app, "src"), { recursive: true });
      writeFileSync(join(lib, "tsconfig.json"), JSON.stringify({
        compilerOptions: {
          target: "ES2020",
          module: "ESNext",
          moduleResolution: "bundler",
          strict: true,
        },
        include: ["src/**/*"],
      }));
      writeFileSync(join(app, "tsconfig.json"), JSON.stringify({
        compilerOptions: {
          target: "ES2020",
          module: "ESNext",
          moduleResolution: "bundler",
          strict: true,
        },
        include: ["src/**/*"],
      }));
      writeFileSync(
        join(lib, "src/value.ts"),
        "export function value(): number { return 7; }\n",
      );
      writeFileSync(
        join(app, "src/main.ts"),
        [
          'import { value } from "../../../packages/lib/src/value";',
          "export function read(): number { return value(); }",
        ].join("\n"),
      );

      const { project, tsConfigPaths } = await createProject(root);
      const paths = project.getSourceFiles().map((sourceFile) => sourceFile.getFilePath());
      const expected = scanProject(project, packageMapFor(paths, tsConfigPaths));
      const actual = await scanProjectBatches(root);

      expect(actual.snapshot.nodes).toEqual(expected.nodes);
      expect(actual.snapshot.edges).toEqual(expected.edges);
      expect(actual.snapshot.edges).toContainEqual(expect.objectContaining({
        source: expect.stringContaining("/apps/app/src/main.ts:read"),
        target: expect.stringContaining("/packages/lib/src/value.ts:value"),
        type: "calls",
      }));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("leaves an existing database untouched when a discovered config cannot parse", async () => {
    const root = mkdtempSync(join(tmpdir(), "repo-graph-batched-failure-"));
    const dbPath = join(root, "graph.db");
    try {
      const valid = join(root, "a-valid");
      const invalid = join(root, "z-invalid");
      mkdirSync(join(valid, "src"), { recursive: true });
      mkdirSync(invalid, { recursive: true });
      writeFileSync(join(valid, "tsconfig.json"), JSON.stringify({
        compilerOptions: { target: "ES2020" },
        include: ["src/**/*"],
      }));
      writeFileSync(join(valid, "src/index.ts"), "export const ready = true;\n");
      writeFileSync(join(invalid, "tsconfig.json"), "{ this is not valid json");

      const existing = new Database(dbPath);
      createSchema(existing);
      existing.exec(
        "INSERT INTO nodes (id, type, name, file_path) VALUES ('sentinel', 'file', 'sentinel.ts', '/sentinel.ts')",
      );
      existing.close();

      await expect(main(["bun", "repo-graph", "scan", root, dbPath])).rejects.toThrow(
        "Could not parse TypeScript configuration",
      );

      const preserved = new Database(dbPath);
      expect(preserved.prepare("SELECT name FROM nodes WHERE id = 'sentinel'").get())
        .toEqual({ name: "sentinel.ts" });
      preserved.close();
      expect(readdirSync(root).filter((name) => name.includes(".tmp."))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("writes complete stage diagnostics to stderr without changing stdout", async () => {
    const root = mkdtempSync(join(tmpdir(), "repo-graph-batched-diagnostics-"));
    const dbPath = join(root, "graph.db");
    const stderr: string[] = [];
    const stdout: string[] = [];
    const errorSpy = spyOn(console, "error").mockImplementation((...args) => {
      stderr.push(args.map(String).join(" "));
    });
    const logSpy = spyOn(console, "log").mockImplementation((...args) => {
      stdout.push(args.map(String).join(" "));
    });
    try {
      for (const name of ["alpha", "beta"]) {
        const packageRoot = join(root, "packages", name);
        mkdirSync(join(packageRoot, "src"), { recursive: true });
        writeFileSync(join(packageRoot, "tsconfig.json"), JSON.stringify({
          compilerOptions: { target: "ES2020" },
          include: ["src/**/*"],
        }));
        writeFileSync(
          join(packageRoot, "src/index.ts"),
          `export function ${name}(): string { return "${name}"; }\n`,
        );
      }

      await main(["bun", "repo-graph", "scan", root, dbPath]);

      for (const stage of [
        "project_discovery",
        "primary_extraction",
        "schema_pass",
        "framework_pass",
        "string_literal_pass",
        "param_flow_pass",
        "route_pass",
        "call_resolution",
        "deduplication",
        "persistence",
      ]) {
        expect(stderr.some((line) => line.includes(`Stage ${stage}`))).toBe(true);
      }
      expect(stderr.every((line) =>
        !line.startsWith("Stage ")
        || (/\d+ms; RSS \d+ MiB/.test(line))
      )).toBe(true);
      expect(stdout).toEqual([]);
      expect(readdirSync(root).filter((name) => name.includes(".tmp."))).toEqual([]);
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("splits an oversized TypeScript configuration into bounded deterministic sub-batches", () => {
    const root = mkdtempSync(join(tmpdir(), "repo-graph-batched-oversized-"));
    try {
      const sourceRoot = join(root, "src");
      mkdirSync(sourceRoot, { recursive: true });
      const tsConfigPath = join(root, "tsconfig.json");
      writeFileSync(tsConfigPath, JSON.stringify({
        compilerOptions: { target: "ES2020" },
        include: ["src/**/*"],
      }));
      for (let index = 0; index < 193; index++) {
        writeFileSync(
          join(sourceRoot, `file-${index.toString().padStart(3, "0")}.ts`),
          `export const value${index} = ${index};\n`,
        );
      }

      const plan = planProjectBatches(root);
      const batches = plan.batches.filter(
        (batch) => batch.tsConfigPath === tsConfigPath,
      );
      expect(batches.map((batch) => batch.filePaths.length)).toEqual([
        32, 32, 32, 32, 32, 32, 1,
      ]);
      expect(batches.flatMap((batch) => batch.filePaths)).toEqual(plan.filePaths);
      expect(new Set(batches.flatMap((batch) => batch.filePaths)).size).toBe(193);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("batches a root-tsconfig project with more than 64 files and one active Project", async () => {
    const root = mkdtempSync(join(tmpdir(), "repo-graph-root-batched-"));
    const dbPath = join(root, "graph.db");
    const captured = captureStderr();
    try {
      const sourceRoot = join(root, "src");
      mkdirSync(sourceRoot, { recursive: true });
      writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
        compilerOptions: { target: "ES2020" },
        include: ["src/**/*"],
      }));
      for (let index = 0; index < 70; index++) {
        writeFileSync(
          join(sourceRoot, `file-${index.toString().padStart(3, "0")}.ts`),
          `export const value${index} = ${index};\n`,
        );
      }

      const batchOptions = { tsConfigPaths: [join(root, "tsconfig.json")] };
      const direct = await scanProjectBatches(root, batchOptions);
      expect(direct.maxActiveProjects).toBe(1);
      expect(direct.diagnostics.length).toBeGreaterThan(1);

      await main(["bun", "repo-graph", "scan", root, dbPath]);
      expect(captured.lines.some((line) => /^Batch 2\/\d+:/.test(line))).toBe(true);
      expect(captured.lines.some((line) => line.includes("at most 1 active Project"))).toBe(true);
    } finally {
      captured.restore();
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("matches the monolithic graph for a root tsconfig project with cross-batch imports", async () => {
    const fixture = createRootConfigFixture();
    try {
      const { project, tsConfigPaths } = await createProject(fixture.root);
      const paths = project.getSourceFiles().map((sourceFile) => sourceFile.getFilePath()).sort();
      const expected = scanProject(project, packageMapFor(paths, tsConfigPaths));

      expect(expected.nodes.some((node) => node.type === "route")).toBe(true);
      expect(expected.nodes.some((node) => node.type === "schema")).toBe(true);
      expect(expected.edges.some((edge) => edge.type === "references")).toBe(true);
      expect(expected.edges.some((edge) =>
        edge.type === "extends" && edge.source.includes("/z-derived.ts:Derived")
      )).toBe(true);
      expect(expected.edges.some((edge) =>
        edge.type === "calls"
        && edge.source.includes("/b-consumer.ts:consume")
        && edge.target.includes("/lib/value.ts:value")
      )).toBe(true);
      expect(expected.edges.some((edge) =>
        edge.type === "imports"
        && edge.source.includes("/b-consumer.ts")
        && edge.target.includes("/a-reexport.ts")
      )).toBe(true);
      expect(expected.nodes.some((node) => node.filePath.includes("/a-reexport.ts"))).toBe(true);

      const batchOptions = { tsConfigPaths: [fixture.rootConfig] };
      const actual = await scanProjectBatches(fixture.root, batchOptions);

      expect(actual.filePaths).toEqual(paths);
      expect(actual.diagnostics.length).toBeGreaterThan(1);
      expect(actual.diagnostics.every((diagnostic) => diagnostic.fileCount <= 32)).toBe(true);
      expect(snapshotNodeIds(actual.snapshot)).toEqual(snapshotNodeIds(expected));
      expect(snapshotEdgeKeys(actual.snapshot)).toEqual(snapshotEdgeKeys(expected));
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps the root tsconfig file scope when a nested tsconfig also matches", async () => {
    const fixture = createRootConfigFixture();
    const dbPath = join(fixture.root, "graph.db");
    try {
      await main(["bun", "repo-graph", "scan", fixture.root, dbPath]);

      const { project } = await createProject(fixture.root);
      const expected = project.getSourceFiles()
        .map((sourceFile) => sourceFile.getFilePath())
        .sort();
      const scanned = persistedFilePaths(dbPath);

      expect(scanned).toEqual(expected);
      expect(scanned).toContain(join(fixture.root, "shared/helper.ts"));
      expect(scanned).not.toContain(fixture.nestedOnlyFile);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps the empty-include scan result on the single-Project path", async () => {
    const root = resolve("./graphing-tools/fixtures/empty-include");
    const tempDir = mkdtempSync(join(tmpdir(), "repo-graph-empty-include-"));
    const dbPath = join(tempDir, "graph.db");
    const captured = captureStderr();
    try {
      await main(["bun", "repo-graph", "scan", root, dbPath]);
      expect(captured.lines.some((line) => line.startsWith("Batch "))).toBe(false);

      const { project, tsConfigPaths } = await createProject(root);
      const paths = project.getSourceFiles().map((sourceFile) => sourceFile.getFilePath()).sort();
      const expected = scanProject(project, packageMapFor(paths, tsConfigPaths));
      const persisted = persistedGraph(dbPath);

      expect(persisted.nodeIds).toEqual(snapshotNodeIds(expected));
      expect(persisted.edgeKeys).toEqual(snapshotEdgeKeys(expected));
    } finally {
      captured.restore();
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps the no-tsconfig scan result from the glob fallback", async () => {
    const root = mkdtempSync(join(tmpdir(), "repo-graph-no-config-"));
    const dbPath = join(root, "graph.db");
    const captured = captureStderr();
    try {
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(
        join(root, "src/one.ts"),
        'import { two } from "./two";\nexport function one(): number { return two(); }\n',
      );
      writeFileSync(join(root, "src/two.ts"), "export function two(): number { return 2; }\n");

      await main(["bun", "repo-graph", "scan", root, dbPath]);
      expect(captured.lines.some((line) => line.startsWith("Batch "))).toBe(false);

      const { project, tsConfigPaths } = await createProject(root);
      const paths = project.getSourceFiles().map((sourceFile) => sourceFile.getFilePath()).sort();
      const expected = scanProject(project, packageMapFor(paths, tsConfigPaths));
      const persisted = persistedGraph(dbPath);

      expect(persisted.nodeIds).toEqual(snapshotNodeIds(expected));
      expect(persisted.edgeKeys).toEqual(snapshotEdgeKeys(expected));
    } finally {
      captured.restore();
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

});
