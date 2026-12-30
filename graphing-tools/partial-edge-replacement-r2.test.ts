import { describe, it, expect } from "bun:test";
import * as os from "node:os";
import { Database } from "bun:sqlite";
import { Project } from "ts-morph";
import * as fs from "fs";
import * as path from "path";
import { createSchema } from "./schema";
import { applyCustomEdges } from "./config";
import { persistGraph } from "./persistence";
import { scanProject } from "./scanner";
import { runUpdate } from "./update";
import { runAudit } from "./audit";
import type { GraphSnapshot } from "./persistence";
import type { CustomEdgeDef } from "./contract";

/**
 * Green round 2 tests for the bounded reconciliation of Review A findings F1
 * and F2 on track incremental_edge_loss_20261129.
 *
 * F1: a configured custom edge whose source file lies outside the scan was
 * preserved and regenerated, so repeated bounded updates added one duplicate
 * row per unscanned source.
 *
 * F2: a deleted file keeps the import edges of the files that import it. When
 * the closure did not rescan those files, the stored edge kept its old
 * resolution metadata and the audit reported no orphan.
 */

const SCRATCH = path.join(os.homedir(), ".cache", "repo-graph-scratch");
if (!fs.existsSync(SCRATCH)) fs.mkdirSync(SCRATCH, { recursive: true });
process.env.TMPDIR = SCRATCH;

const CUSTOM_EDGES: CustomEdgeDef[] = [
  {
    type: "linked_by",
    sourceType: "function",
    targetType: "function",
    pattern: { targetName: "f3" },
    scope: "all",
  },
];

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function writeTsConfig(root: string): void {
  writeFile(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
    },
    include: ["src/**/*.ts"],
  }));
}

function freshProject(root: string): Project {
  return new Project({ tsConfigFilePath: path.join(root, "tsconfig.json") });
}

/** Source for n{index}: it imports and calls n{index - 1}, so arrows point toward n0. */
function chainSource(index: number): string {
  const imp = index === 0 ? "" : `import { f${index - 1} } from "./n${index - 1}";\n`;
  const call = index === 0 ? "1" : `f${index - 1}() + 1`;
  return `${imp}export function f${index}(): number { return ${call}; }\n`;
}

/** Scan the tree the way the CLI scan command does, with the configured custom edges. */
function scanWithCustomEdges(root: string): Database {
  const project = freshProject(root);
  const snapshot = scanProject(project) as GraphSnapshot;
  snapshot.edges.push(...applyCustomEdges(
    snapshot.nodes,
    CUSTOM_EDGES,
    snapshot.edges.filter((edge) => edge.type === "imports"),
  ));
  const db = new Database(":memory:");
  createSchema(db);
  persistGraph(db, snapshot, project, { projectRoot: root });
  return db;
}

function scanPlain(root: string): Database {
  const project = freshProject(root);
  const db = new Database(":memory:");
  createSchema(db);
  persistGraph(db, scanProject(project), project, { projectRoot: root });
  return db;
}

/** The full edge multiset, including weight and metadata. */
function edgeMultiset(db: Database): string[] {
  return (db.prepare(`
    SELECT source, target, type, direction, weight, metadata
    FROM edges
    ORDER BY source, target, type, direction, weight, metadata
  `).all() as Array<Record<string, unknown>>).map((row) => JSON.stringify(row));
}

describe("F1 — configured custom edges in a bounded update", () => {
  it("keeps the edge multiset equal to a clean scan after three updates", () => {
    const root = fs.mkdtempSync(path.join(SCRATCH, "partial-edge-r2-custom-"));
    let db: Database | undefined;
    try {
      writeTsConfig(root);
      for (let index = 0; index < 7; index++) {
        writeFile(path.join(root, "src", `n${index}.ts`), chainSource(index));
      }
      db = scanWithCustomEdges(root);
      for (let round = 0; round < 3; round++) {
        fs.appendFileSync(path.join(root, "src", "n0.ts"), `\nexport const marker${round} = ${round};\n`);
        const result = runUpdate(db, freshProject(root), [path.join(root, "src", "n0.ts")], {
          projectRoot: root,
          customEdgeDefs: CUSTOM_EDGES,
        });
        expect(result.mode).toBe("incremental");
        expect(result.fallbackToFullScan).toBe(false);
        const cleanDb = scanWithCustomEdges(root);
        try {
          expect({ round, edges: edgeMultiset(db) }).toEqual({
            round,
            edges: edgeMultiset(cleanDb),
          });
        } finally {
          cleanDb.close();
        }
      }
    } finally {
      db?.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("F2 — a deleted file whose importers the closure cannot rescan", () => {
  it("publishes an audit result equal to a clean scan", () => {
    const root = fs.mkdtempSync(path.join(SCRATCH, "partial-edge-r2-delete-"));
    let db: Database | undefined;
    let cleanDb: Database | undefined;
    try {
      writeTsConfig(root);
      writeFile(
        path.join(root, "src", "a.ts"),
        "export function f(x: string): string { return x; }\n",
      );
      writeFile(
        path.join(root, "src", "b.ts"),
        'import { f } from "./a";\nexport function g(x: string): string { return f(x); }\n',
      );
      db = scanPlain(root);
      const deletedFile = path.join(root, "src", "a.ts");
      fs.unlinkSync(deletedFile);

      const result = runUpdate(db, freshProject(root), [deletedFile], {
        projectRoot: root,
        closureBudget: { maxDepth: 0, maxFiles: 512, maxRelationshipOwners: 256 },
      });
      expect(result.mode).toBe("full-rescan");
      expect(result.fallbackToFullScan).toBe(true);
      expect(result.fallbackReason).toBe("unsafe-resolution");

      cleanDb = scanPlain(root);
      const updatedAudit = runAudit(db, { json: true });
      const cleanAudit = runAudit(cleanDb, { json: true });
      expect(updatedAudit.exitCode).toBe(cleanAudit.exitCode);
      expect(JSON.parse(updatedAudit.output).orphanEdges)
        .toEqual(JSON.parse(cleanAudit.output).orphanEdges);
    } finally {
      cleanDb?.close();
      db?.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
