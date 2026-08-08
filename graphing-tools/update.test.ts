import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { Project } from "ts-morph";
import { runUpdate, updateFiles } from "./update";
import { createSchema } from "./schema";
import { persistGraph } from "./persistence";
import { scanProject } from "./scanner";

describe("updateFiles", () => {
  let db: Database;
  let project: Project;

  beforeEach(() => {
    db = new Database(":memory:");
    createSchema(db);
    project = new Project({
      tsConfigFilePath: "./graphing-tools/fixtures/sample-project/tsconfig.json",
    });
  });

  afterEach(() => {
    db.close();
  });

  it("deletes and re-inserts nodes for changed files", () => {
    const filePath = project.getSourceFiles()[0].getFilePath();

    // Pre-populate with old data
    db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES ('old', 'file', 'old.ts', '${filePath}')`);
    db.exec(`INSERT INTO edges (source, target, type, direction) VALUES ('old', 'x', 'contains', 'forward')`);

    const stats = updateFiles(db, project, [filePath]);

    expect(stats.filesUpdated).toBe(1);
    expect(stats.nodesDeleted).toBe(1);
    expect(stats.nodesInserted).toBeGreaterThan(0);
    expect(stats.edgesDeleted).toBe(1);
    expect(stats.edgesInserted).toBeGreaterThan(0);

    // Verify old node is gone
    const oldNode = db.query("SELECT * FROM nodes WHERE id = 'old'").get();
    expect(oldNode).toBeNull();
  }, 15000);

  it("handles placeholder nodes shared across files", () => {
    const filePath = project.getSourceFiles()[0].getFilePath();

    // Pre-populate with a placeholder node (filePath="") that would be
    // recreated by scanning this file — e.g. an unresolved hook reference.
    db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES ('function:*:useState', 'function', 'useState', '')`);

    const stats = updateFiles(db, project, [filePath]);

    expect(stats.filesUpdated).toBe(1);
    expect(stats.nodesInserted).toBeGreaterThan(0);

    // Placeholder should still exist
    const placeholder = db.query("SELECT * FROM nodes WHERE id = 'function:*:useState'").get();
    expect(placeholder).not.toBeNull();
  }, 15000);

  it("handles relative paths when DB stores absolute paths", () => {
    const filePath = project.getSourceFiles()[0].getFilePath();
    const relativePath = filePath.replace(process.cwd() + "/", "");

    // Pre-populate with a node using the absolute path
    db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES ('old', 'file', 'old.ts', '${filePath}')`);
    db.exec(`INSERT INTO edges (source, target, type, direction) VALUES ('old', 'x', 'contains', 'forward')`);

    // Pass a relative path — this should resolve to the same absolute path in the DB
    const stats = updateFiles(db, project, [relativePath]);

    expect(stats.filesUpdated).toBe(1);
    expect(stats.nodesDeleted).toBe(1);
    expect(stats.nodesInserted).toBeGreaterThan(0);
    expect(stats.edgesDeleted).toBe(1);
    expect(stats.edgesInserted).toBeGreaterThan(0);

    // Verify old node is gone
    const oldNode = db.query("SELECT * FROM nodes WHERE id = 'old'").get();
    expect(oldNode).toBeNull();
  }, 15000);
});

// ── Phase 2 Red — Incremental update behavior (runUpdate) ───────────────────

import * as fs from "fs";
import * as os from "os";
import * as path from "path";

describe("runUpdate — incremental update behavior", () => {
  let db: import("bun:sqlite").Database;
  let project: import("ts-morph").Project;
  let tmpDir: string;
  let tmpFile: string;
  let warnings: string[];
  let origWarn: typeof console.warn;

  beforeEach(async () => {
    db = new (await import("bun:sqlite")).Database(":memory:");
    (await import("./schema")).createSchema(db);
    project = new (await import("ts-morph")).Project({
      tsConfigFilePath: "./graphing-tools/fixtures/sample-project/tsconfig.json",
    });
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "runUpdate-"));
    tmpFile = path.join(tmpDir, "test-file.ts");
    fs.writeFileSync(tmpFile, "export const x = 1;\n");
    warnings = [];
    origWarn = console.warn;
    console.warn = (msg: unknown) => { warnings.push(String(msg)); };
  });

  afterEach(() => {
    console.warn = origWarn;
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // U1: runUpdate with a single file updates the commit_sha in metadata
  it("U1: runUpdate with a single file updates the commit_sha in metadata", async () => {
    const { runUpdate } = await import("./update");
    const result = await runUpdate(db, project, [tmpFile], { commitSha: "abc1234" });

    expect(result).toBeDefined();
    expect(typeof result.mode).toBe("string");

    const { getMetadata } = await import("./meta");
    const meta = getMetadata(db);
    expect(meta).toBeDefined();
    expect(meta!.commitSha).toBe("abc1234");
  }, 15000);

  // U2: runUpdate with an empty file list triggers a full-scan fallback
  it("U2: runUpdate with an empty file list triggers a full-scan fallback", async () => {
    const { runUpdate } = await import("./update");
    const result = await runUpdate(db, project, [], {});

    expect(result).toBeDefined();
    expect(result.mode).toBe("full-rescan");

    const nodeCount = (db.prepare("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c;
    expect(nodeCount).toBeGreaterThan(0);
  }, 15000);

  // U3: runUpdate with a deleted file path removes all nodes and dependent edges
  it("U3: runUpdate with a deleted file removes all nodes for that path", async () => {
    const absTmp = path.resolve(tmpFile);

    db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
      ('file:${absTmp}', 'file', 'test-file.ts', '${absTmp}'),
      ('function:${absTmp}:x', 'function', 'x', '${absTmp}')`);
    db.exec(`INSERT INTO edges (source, target, type, direction) VALUES
      ('file:${absTmp}', 'function:${absTmp}:x', 'contains', 'forward')`);

    // Delete the file from disk
    fs.unlinkSync(tmpFile);

    const { runUpdate } = await import("./update");
    const result = await runUpdate(db, project, [tmpFile], { commitSha: "def5678" });

    expect(result.filesDeleted).toBeGreaterThanOrEqual(1);

    const remaining = db.prepare("SELECT * FROM nodes WHERE file_path = ?").all(absTmp);
    expect(remaining).toEqual([]);

    const edgesLeft = db.prepare(
      "SELECT COUNT(*) AS c FROM edges WHERE source = ? OR target = ?"
    ).get("file:" + absTmp, "file:" + absTmp) as { c: number };
    expect(edgesLeft.c).toBe(0);
  }, 15000);

  // U4: runUpdate with a renamed file path (old + new) is treated as remove-old + add-new
  it("U4: runUpdate with renamed file path treats as remove-old + add-new", async () => {
    const oldPath = path.join(tmpDir, "old-name.ts");
    const newPath = tmpFile;

    db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
      ('file:${oldPath}', 'file', 'old-name.ts', '${oldPath}'),
      ('function:${oldPath}:x', 'function', 'x', '${oldPath}')`);
    db.exec(`INSERT INTO edges (source, target, type, direction) VALUES
      ('file:${oldPath}', 'function:${oldPath}:x', 'contains', 'forward')`);

    const { runUpdate } = await import("./update");
    const result = await runUpdate(db, project, [oldPath, newPath], { commitSha: "ghi9012" });

    expect(result.filesDeleted).toBeGreaterThanOrEqual(1);
    expect(result.filesUpdated).toBeGreaterThanOrEqual(1);

    const oldNodes = db.prepare("SELECT * FROM nodes WHERE file_path = ?").all(oldPath);
    expect(oldNodes).toEqual([]);

    const newNodes = db.prepare("SELECT * FROM nodes WHERE file_path = ?").all(path.resolve(newPath));
    expect(newNodes.length).toBeGreaterThan(0);
  }, 15000);

  // U5: runUpdate writes commit_sha to metadata after success
  it("U5: runUpdate writes commit_sha to metadata after success", async () => {
    const { runUpdate } = await import("./update");
    await runUpdate(db, project, [tmpFile], { commitSha: "sha-deadbeef" });

    const { getMetadata } = await import("./meta");
    const meta = getMetadata(db);
    expect(meta).toBeDefined();
    expect(typeof meta!.commitSha).toBe("string");
    expect(meta!.commitSha!.length).toBeGreaterThan(0);
    expect(meta!.commitSha).toBe("sha-deadbeef");
  }, 15000);

  // U6: runUpdate detects schema-version mismatch and falls back to full scan
  it("U6: runUpdate detects schema-version mismatch and falls back to full scan", async () => {
    const { setMetadata } = await import("./meta");
    setMetadata(db, { schemaVersion: "v0-bogus", commitSha: null });

    const { runUpdate } = await import("./update");
    const result = await runUpdate(db, project, [tmpFile], {
      commitSha: "test123",
      currentVersion: "v1",
    });

    expect(result.mode).toBe("full-rescan");
    expect(result.conflict).toBe(true);

    const divergedWarning = warnings.find((w) => w.includes("Graph state diverged"));
    expect(divergedWarning).toBeDefined();
  }, 15000);

  // U7: runUpdate detects a missing meta table and falls back to full scan
  it("U7: runUpdate detects missing meta table and falls back to full scan", async () => {
    db.exec("DROP TABLE meta");

    const { runUpdate } = await import("./update");
    const result = await runUpdate(db, project, [tmpFile], {
      commitSha: "test456",
      currentVersion: "v1",
    });

    expect(result.mode).toBe("full-rescan");
    expect(result.conflict).toBe(true);

    const divergedWarning = warnings.find((w) => w.includes("Graph state diverged"));
    expect(divergedWarning).toBeDefined();
  }, 15000);

  // U8: runUpdate on-disk fallback re-creates the DB when conflict is triggered
  it("U8: runUpdate on-disk fallback re-creates DB when conflict is triggered", async () => {
    db.close();
    const dbPath = path.join(tmpDir, "test-graph.db");

    const { Database } = await import("bun:sqlite");
    const { createSchema } = await import("./schema");
    const { setMetadata } = await import("./meta");

    let diskDb = new Database(dbPath);
    createSchema(diskDb);
    setMetadata(diskDb, { schemaVersion: "v0-bogus", commitSha: null });
    diskDb.close();

    const mtimeBefore = fs.statSync(dbPath).mtimeMs;

    const { runUpdate } = await import("./update");
    const result = await runUpdate(dbPath, project, [tmpFile], {
      commitSha: "on-disk-test",
      currentVersion: "v1",
    });

    expect(result.mode).toBe("full-rescan");
    expect(result.conflict).toBe(true);

    const divergedWarning = warnings.find((w) => w.includes("Graph state diverged"));
    expect(divergedWarning).toBeDefined();

    const mtimeAfter = fs.statSync(dbPath).mtimeMs;
    expect(mtimeAfter).toBeGreaterThanOrEqual(mtimeBefore);

    const { getMetadata } = await import("./meta");
    const newDb = new Database(dbPath);
    const meta = getMetadata(newDb);
    expect(meta).toBeDefined();
    expect(meta!.schemaVersion).toBe("v1");
    newDb.close();
  }, 15000);
});

// ── Phase 2 Red — bounded incremental reconciliation ──────────────────────

interface IncrementalFixture {
  root: string;
  db: Database;
  project: Project;
  files: {
    shared: string;
    importA: string;
    importB: string;
    consumer: string;
    schema: string;
    route: string;
  };
}

function writeFixtureFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function createCleanGraph(root: string): Database {
  const cleanProject = new Project({
    tsConfigFilePath: path.join(root, "tsconfig.json"),
  });
  const cleanDb = new Database(":memory:");
  createSchema(cleanDb);
  persistGraph(cleanDb, scanProject(cleanProject), cleanProject, {
    projectRoot: root,
  });
  return cleanDb;
}

function createIncrementalFixture(): IncrementalFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-incremental-"));
  const files = {
    shared: path.join(root, "src", "shared.ts"),
    importA: path.join(root, "src", "import-a.ts"),
    importB: path.join(root, "src", "import-b.ts"),
    consumer: path.join(root, "src", "consumer.ts"),
    schema: path.join(root, "src", "schema.ts"),
    route: path.join(root, "app", "users", "route.ts"),
  };
  writeFixtureFile(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
    },
    include: ["src/**/*.ts", "app/**/*.ts"],
  }));
  writeFixtureFile(files.shared, `
    /** Returns the original greeting. */
    export function greeting(): string { return "before"; }
    export function first(): number { return 1; }
    export function second(): number { return 2; }
  `);
  writeFixtureFile(files.importA, "export const imported = 'a';\n");
  writeFixtureFile(files.importB, "export const imported = 'b';\n");
  writeFixtureFile(files.consumer, `
    import { imported } from "./import-a";
    import { first } from "./shared";
    export function consume(): string { return imported + first(); }
  `);
  writeFixtureFile(files.schema, `
    import { z } from "zod";
    export const UserSchema = z.object({ name: z.string(), age: z.number() });
  `);
  writeFixtureFile(files.route, `
    export async function GET(): Promise<Response> {
      return new Response("users");
    }
  `);

  const project = new Project({
    tsConfigFilePath: path.join(root, "tsconfig.json"),
  });
  const db = new Database(":memory:");
  createSchema(db);
  persistGraph(db, scanProject(project), project, { projectRoot: root });
  return { root, db, project, files };
}

function destroyFixture(fixture: IncrementalFixture): void {
  fixture.db.close();
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

function normalizedGraph(db: Database): Record<string, unknown> {
  const ftsRows = (() => {
    try {
      return db.prepare(`
        SELECT id, name, file_path, summary, documentation, tags
        FROM nodes_fts
        ORDER BY id
      `).all();
    } catch {
      return [];
    }
  })();
  return {
    nodes: db.prepare(`
      SELECT id, type, name, file_path, line_start, line_end, summary,
             documentation, tags, complexity, language_notes, layer_id, package_id
      FROM nodes
      ORDER BY id
    `).all(),
    edges: db.prepare(`
      SELECT source, target, type, direction, weight, metadata
      FROM edges
      ORDER BY source, target, type, direction, weight, metadata
    `).all(),
    files: db.prepare(`
      SELECT path, content_hash, size, modified_at, node_count, errors
      FROM files
      ORDER BY path
    `).all(),
    ftsRows,
  };
}

type MutationCase = {
  name: string;
  mutate: (fixture: IncrementalFixture) => string[];
};

const mutationCases: MutationCase[] = [
  {
    name: "add",
    mutate: (fixture) => {
      const added = path.join(fixture.root, "src", "added.ts");
      writeFixtureFile(added, "export const added = true;\n");
      return [added];
    },
  },
  {
    name: "edit",
    mutate: (fixture) => {
      writeFixtureFile(fixture.files.shared, `
        /** Returns the revised greeting. */
        export function revisedGreeting(): string { return "after"; }
        export function first(): number { return 1; }
        export function second(): number { return 2; }
      `);
      return [fixture.files.shared];
    },
  },
  {
    name: "documentation-only edit",
    mutate: (fixture) => {
      writeFixtureFile(fixture.files.shared, `
        /** A deliberately changed public documentation contract. */
        export function greeting(): string { return "before"; }
        export function first(): number { return 1; }
        export function second(): number { return 2; }
      `);
      return [fixture.files.shared];
    },
  },
  {
    name: "rename",
    mutate: (fixture) => {
      const renamed = path.join(fixture.root, "src", "renamed-shared.ts");
      fs.renameSync(fixture.files.shared, renamed);
      return [fixture.files.shared, renamed];
    },
  },
  {
    name: "delete",
    mutate: (fixture) => {
      fs.unlinkSync(fixture.files.shared);
      return [fixture.files.shared];
    },
  },
  {
    name: "import change",
    mutate: (fixture) => {
      writeFixtureFile(fixture.files.consumer, `
        import { imported } from "./import-b";
        import { first } from "./shared";
        export function consume(): string { return imported + first(); }
      `);
      return [fixture.files.consumer];
    },
  },
  {
    name: "call change",
    mutate: (fixture) => {
      writeFixtureFile(fixture.files.consumer, `
        import { imported } from "./import-a";
        import { second } from "./shared";
        export function consume(): string { return imported + second(); }
      `);
      return [fixture.files.consumer];
    },
  },
  {
    name: "schema change",
    mutate: (fixture) => {
      writeFixtureFile(fixture.files.schema, `
        import { z } from "zod";
        export const UserSchema = z.object({
          name: z.string(),
          age: z.number(),
          email: z.string(),
        });
      `);
      return [fixture.files.schema];
    },
  },
  {
    name: "route change",
    mutate: (fixture) => {
      writeFixtureFile(fixture.files.route, `
        export async function POST(): Promise<Response> {
          return new Response("created");
        }
      `);
      return [fixture.files.route];
    },
  },
];

describe("Phase 2 Red — bounded incremental reconciliation", () => {
  for (const mutation of mutationCases) {
    it(`matches an independent clean scan after a ${mutation.name}`, () => {
      const fixture = createIncrementalFixture();
      let cleanDb: Database | undefined;
      try {
        const changedFiles = mutation.mutate(fixture);
        const result = runUpdate(fixture.db, fixture.project, changedFiles, {
          projectRoot: fixture.root,
        });
        cleanDb = createCleanGraph(fixture.root);

        expect(result.mode).toBe("incremental");
        expect(normalizedGraph(fixture.db)).toEqual(normalizedGraph(cleanDb));
      } finally {
        cleanDb?.close();
        destroyFixture(fixture);
      }
    }, 30_000);
  }

  it("scans and persists only the changed/affected closure for a one-file update", () => {
    const fixture = createIncrementalFixture();
    const originalGetSourceFiles = fixture.project.getSourceFiles.bind(fixture.project);
    const allSourceFileCount = originalGetSourceFiles().length;
    const layerBatches: number[] = [];
    const projectWithMutableMethods = fixture.project as unknown as {
      getSourceFiles: typeof fixture.project.getSourceFiles;
    };
    projectWithMutableMethods.getSourceFiles = () => {
      const files = originalGetSourceFiles();
      const stack = new Error().stack ?? "";
      if (stack.includes("scanner-core") || stack.includes("persistence")) {
        layerBatches.push(files.length);
      }
      return files;
    };

    try {
      writeFixtureFile(fixture.files.consumer, `
        import { imported } from "./import-a";
        import { second } from "./shared";
        export function consume(): string { return imported + second(); }
      `);
      runUpdate(fixture.db, fixture.project, [fixture.files.consumer], {
        projectRoot: fixture.root,
      });

      expect(layerBatches.length).toBeGreaterThan(0);
      expect(layerBatches.every((fileCount) => fileCount < allSourceFileCount)).toBe(true);
    } finally {
      projectWithMutableMethods.getSourceFiles = originalGetSourceFiles;
      destroyFixture(fixture);
    }
  }, 30_000);

  it("counts multiple relationship edges from one owner once against the closure budget", () => {
    const fixture = createIncrementalFixture();
    let cleanDb: Database | undefined;
    try {
      // Build the persisted baseline with two edges from the same function in
      // consumer.ts into shared.ts. They must consume one owner slot, not two.
      writeFixtureFile(fixture.files.consumer, `
        import { first, second } from "./shared";
        export function consume(): number { return first() + second(); }
      `);
      fixture.db.close();
      fixture.db = createCleanGraph(fixture.root);

      writeFixtureFile(fixture.files.shared, `
        /** Returns the revised greeting. */
        export function greeting(): string { return "after"; }
        export function first(): number { return 10; }
        export function second(): number { return 20; }
      `);

      const result = runUpdate(fixture.db, fixture.project, [fixture.files.shared], {
        projectRoot: fixture.root,
        closureBudget: {
          maxFiles: 8,
          maxDepth: 3,
          maxRelationshipOwners: 1,
        },
      });
      cleanDb = createCleanGraph(fixture.root);

      expect(result).toMatchObject({
        mode: "incremental",
        fallbackToFullScan: false,
        affectedFileCount: 2,
      });
      expect(result).not.toHaveProperty("fallback");
      expect(result).not.toHaveProperty("fallbackReason");
      expect(result.affectedFiles).toEqual([
        path.resolve(fixture.files.consumer),
        path.resolve(fixture.files.shared),
      ].sort());
      expect(normalizedGraph(fixture.db)).toEqual(normalizedGraph(cleanDb));
    } finally {
      cleanDb?.close();
      destroyFixture(fixture);
    }
  }, 30_000);

  it("adds a newly discovered live import as bounded context without rewriting unrelated freshness", () => {
    const fixture = createIncrementalFixture();
    let cleanDb: Database | undefined;
    try {
      const lateDependency = path.join(fixture.root, "src", "late-dependency.ts");
      fixture.db.prepare("UPDATE files SET indexed_at = ? WHERE path = ?")
        .run(1, fixture.files.shared);
      writeFixtureFile(lateDependency, "export const lateDependency = 'late';\n");
      writeFixtureFile(fixture.files.consumer, `
        import { lateDependency } from "./late-dependency";
        export function consume(): string { return lateDependency; }
      `);

      const result = runUpdate(fixture.db, fixture.project, [fixture.files.consumer], {
        projectRoot: fixture.root,
      });
      cleanDb = createCleanGraph(fixture.root);

      const lateFileId = `file:${path.resolve(lateDependency)}`;
      const importRow = fixture.db.prepare(`
        SELECT metadata
        FROM edges
        WHERE source = ? AND target = ? AND type = 'imports'
      `).get(`file:${path.resolve(fixture.files.consumer)}`, lateFileId) as { metadata: string } | undefined;

      expect(result).toMatchObject({
        mode: "incremental",
        fallbackToFullScan: false,
      });
      expect(result.scannedFiles).toContain(path.resolve(lateDependency));
      expect(result.affectedFiles).not.toContain(path.resolve(lateDependency));
      expect(JSON.parse(importRow?.metadata ?? "{}"))
        .toMatchObject({
          resolution: "resolved-internal",
          actionability: "non-actionable",
          specifier: "./late-dependency",
          targetPath: path.resolve(lateDependency),
        });
      expect(fixture.db.prepare("SELECT id FROM nodes WHERE id = ?").get(lateFileId))
        .toEqual({ id: lateFileId });
      expect(fixture.db.prepare("SELECT id FROM nodes_fts WHERE id = ?").get(lateFileId))
        .toEqual({ id: lateFileId });
      expect(fixture.db.prepare("SELECT path FROM files WHERE path = ?").get(path.resolve(lateDependency)))
        .toEqual({ path: path.resolve(lateDependency) });
      expect(fixture.db.prepare("SELECT indexed_at FROM files WHERE path = ?").get(fixture.files.shared))
        .toEqual({ indexed_at: 1 });
      expect(normalizedGraph(fixture.db)).toEqual(normalizedGraph(cleanDb));
    } finally {
      cleanDb?.close();
      destroyFixture(fixture);
    }
  }, 30_000);

  it("does not retain unresolved placeholders emitted only by read-only bounded context", () => {
    const fixture = createIncrementalFixture();
    let cleanDb: Database | undefined;
    try {
      const context = path.join(fixture.root, "src", "context.ts");
      const global = path.join(fixture.root, "src", "global.ts");
      writeFixtureFile(global, `
        export function globalValue(): string { return "global"; }
      `);
      writeFixtureFile(context, `
        import { globalValue } from "./global";
        export function contextValue(): string { return globalValue(); }
      `);
      writeFixtureFile(fixture.files.consumer, `
        import { contextValue } from "./context";
        export function consume(): string { return contextValue(); }
      `);
      fixture.db.close();
      fixture.db = createCleanGraph(fixture.root);

      // Only consumer.ts is explicit. At depth one, context.ts is read-only
      // scan context while global.ts remains outside the bounded scan.
      writeFixtureFile(fixture.files.consumer, `
        import { contextValue } from "./context";
        /** Changed without changing the context dependency. */
        export function consume(): string { return contextValue(); }
      `);
      const result = runUpdate(fixture.db, fixture.project, [fixture.files.consumer], {
        projectRoot: fixture.root,
        closureBudget: {
          maxFiles: 16,
          maxDepth: 1,
          maxRelationshipOwners: 16,
        },
      });
      cleanDb = createCleanGraph(fixture.root);

      const boundedSnapshot = scanProject(fixture.project);
      const localPlaceholder = boundedSnapshot.nodes.find((node) =>
        node.filePath === ""
        && node.name === "globalValue"
        && node.tags?.includes("unresolved"),
      );
      expect(result).toMatchObject({ mode: "incremental", fallbackToFullScan: false });
      expect(result.scannedFiles).toEqual(expect.arrayContaining([
        path.resolve(fixture.files.consumer),
        path.resolve(context),
      ]));
      expect(result.scannedFiles).not.toContain(path.resolve(global));
      expect(localPlaceholder).toBeDefined();
      if (!localPlaceholder) {
        throw new Error("bounded scan did not emit the expected unresolved placeholder");
      }
      expect(boundedSnapshot.edges).toContainEqual(expect.objectContaining({
        source: `function:${path.resolve(context)}:contextValue`,
        target: localPlaceholder.id,
        type: "calls",
      }));

      expect(fixture.db.prepare("SELECT id FROM nodes WHERE id = ?").get(localPlaceholder.id))
        .toBeNull();
      expect(fixture.db.prepare("SELECT COUNT(*) AS c FROM edges WHERE target = ?").get(localPlaceholder.id))
        .toEqual({ c: 0 });
      expect(normalizedGraph(fixture.db)).toEqual(normalizedGraph(cleanDb));
    } finally {
      cleanDb?.close();
      destroyFixture(fixture);
    }
  }, 30_000);

  it("does not rewrite the freshness row for an unchanged file", () => {
    const fixture = createIncrementalFixture();
    try {
      fixture.db.prepare("UPDATE files SET indexed_at = ? WHERE path = ?")
        .run(1, fixture.files.shared);
      writeFixtureFile(fixture.files.consumer, `
        import { imported } from "./import-a";
        import { second } from "./shared";
        export function consume(): string { return imported + second(); }
      `);

      runUpdate(fixture.db, fixture.project, [fixture.files.consumer], {
        projectRoot: fixture.root,
      });

      expect(
        fixture.db.prepare("SELECT indexed_at FROM files WHERE path = ?")
          .get(fixture.files.shared),
      ).toEqual({ indexed_at: 1 });
    } finally {
      destroyFixture(fixture);
    }
  }, 30_000);

  it("emits a deterministic bounded-work benchmark receipt", () => {
    const fixture = createIncrementalFixture();
    try {
      const sourceFileCount = fixture.project.getSourceFiles().length;
      const result = runUpdate(fixture.db, fixture.project, [fixture.files.consumer], {
        projectRoot: fixture.root,
      });
      const receipt = result as unknown as {
        fallback?: unknown;
        fallbackReason?: string;
        changedFiles?: string[];
        scannedFiles?: string[];
        affectedFiles?: string[];
        benchmark?: {
          repositoryFileCount?: number;
          graphFileCount?: number;
          changedFileCount?: number;
          affectedFileCount?: number;
          elapsedMs?: number;
          peakRssBytes?: number;
          rowCounts?: Record<string, number>;
          fallback?: boolean;
        };
      };

      expect(receipt).not.toHaveProperty("fallback");
      expect(receipt).not.toHaveProperty("fallbackReason");
      expect(receipt.changedFiles).toEqual([path.resolve(fixture.files.consumer)]);
      expect(receipt.scannedFiles).toEqual(expect.arrayContaining([
        path.resolve(fixture.files.consumer),
      ]));
      expect(receipt.affectedFiles).toEqual(expect.arrayContaining([
        path.resolve(fixture.files.consumer),
      ]));
      expect(receipt.benchmark).toMatchObject({
        repositoryFileCount: sourceFileCount,
        graphFileCount: sourceFileCount,
        changedFileCount: 1,
        fallback: false,
      });
      expect(receipt.benchmark?.affectedFileCount).toBeGreaterThanOrEqual(1);
      expect(receipt.benchmark?.affectedFileCount).toBeLessThan(sourceFileCount);
      expect(receipt.benchmark?.elapsedMs).toBeGreaterThanOrEqual(0);
      expect(receipt.benchmark?.peakRssBytes).toBeGreaterThan(0);
      expect(receipt.benchmark?.rowCounts).toEqual(expect.objectContaining({
        nodes: expect.any(Number),
        edges: expect.any(Number),
      }));
    } finally {
      destroyFixture(fixture);
    }
  }, 30_000);

  it.each([
    {
      name: "empty input",
      prepare: (_fixture: IncrementalFixture) => [] as string[],
      reason: "empty-input",
    },
    {
      name: "missing metadata",
      prepare: (fixture: IncrementalFixture) => {
        fixture.db.exec("DROP TABLE meta");
        return [fixture.files.consumer];
      },
      reason: "missing-required-metadata",
    },
    {
      name: "incompatible schema metadata",
      prepare: (fixture: IncrementalFixture) => {
        fixture.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)")
          .run("graph", JSON.stringify({ schemaVersion: "incompatible", commitSha: null }));
        return [fixture.files.consumer];
      },
      reason: "incompatible-schema",
    },
  ])("reports a stable fallback reason for $name", ({ prepare, reason }) => {
    const fixture = createIncrementalFixture();
    try {
      const result = runUpdate(fixture.db, fixture.project, prepare(fixture), {
        projectRoot: fixture.root,
      });
      expect(result.fallbackToFullScan).toBe(true);
      expect(result).toMatchObject({ fallbackReason: reason });
    } finally {
      destroyFixture(fixture);
    }
  }, 30_000);

  it.each([
    ["before node reconciliation", "nodes"],
    ["during edge reconciliation", "edges"],
    ["after FTS reconciliation while recording files", "files"],
  ])("rolls back every table when persistence fails %s", (_stage, table) => {
    const fixture = createIncrementalFixture();
    try {
      const before = normalizedGraph(fixture.db);
      fixture.db.exec(`
        CREATE TRIGGER injected_${table}_failure
        BEFORE INSERT ON ${table}
        BEGIN
          SELECT RAISE(ABORT, 'injected ${table} persistence failure');
        END;
      `);
      writeFixtureFile(fixture.files.consumer, `
        import { imported } from "./import-a";
        import { second } from "./shared";
        export function consume(): string { return imported + second(); }
      `);

      expect(() => runUpdate(fixture.db, fixture.project, [fixture.files.consumer], {
        projectRoot: fixture.root,
      })).toThrow(`injected ${table} persistence failure`);
      expect(normalizedGraph(fixture.db)).toEqual(before);
    } finally {
      destroyFixture(fixture);
    }
  }, 30_000);
});
