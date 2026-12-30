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
import type { GraphSnapshot } from "./persistence";
import type { CustomEdgeDef } from "./contract";

/**
 * Green round 3 tests for the Review A finding F5 on track
 * incremental_edge_loss_20261129.
 *
 * A configured custom edge whose source file lies outside the bounded scan is
 * regenerated from the persisted nodes. The stored row must survive once, and a
 * regenerated row without a stored row must be inserted. A stored row that the
 * configuration no longer generates must be removed.
 */

const SCRATCH = path.join(os.homedir(), ".cache", "repo-graph-scratch");
if (!fs.existsSync(SCRATCH)) fs.mkdirSync(SCRATCH, { recursive: true });
process.env.TMPDIR = SCRATCH;

const ALL_SCOPE: CustomEdgeDef[] = [
  {
    type: "linked_by",
    sourceType: "function",
    targetType: "function",
    pattern: { targetName: "newTarget" },
    scope: "all",
  },
];

const IMPORTED_SCOPE: CustomEdgeDef[] = [
  {
    type: "linked_by",
    sourceType: "function",
    targetType: "function",
    pattern: { targetName: "f3" },
    scope: "imported",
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

/** Scan the tree the way the CLI scan command does, with the configured custom edges. */
function scanWithCustomEdges(root: string, defs: CustomEdgeDef[]): Database {
  const project = freshProject(root);
  const snapshot = scanProject(project) as GraphSnapshot;
  snapshot.edges.push(...applyCustomEdges(
    snapshot.nodes,
    defs,
    snapshot.edges.filter((edge) => edge.type === "imports"),
  ));
  const db = new Database(":memory:");
  createSchema(db);
  persistGraph(db, snapshot, project, { projectRoot: root });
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

/** Source for n{index}: it imports and calls n{index - 1}, so arrows point toward n0. */
function chainSource(index: number): string {
  const imp = index === 0 ? "" : `import { f${index - 1} } from "./n${index - 1}";\n`;
  const call = index === 0 ? "1" : `f${index - 1}() + 1`;
  return `${imp}export function f${index}(): number { return ${call}; }\n`;
}

interface CustomCase {
  /** The configured custom edges. */
  defs: CustomEdgeDef[];
  /** The configured custom edges of one round; the default is the first set. */
  defsForRound?: (round: number) => CustomEdgeDef[];
  /** The initial source files, keyed by their name below `src`. */
  files: Record<string, string>;
  /** The file that every round changes. */
  changedFile: string;
  /** The number of updates. */
  rounds: number;
  /** The change of one round. */
  mutate: (root: string, round: number) => void;
}

function runCustomCase(options: CustomCase): void {
  const root = fs.mkdtempSync(path.join(SCRATCH, "partial-edge-r3-"));
  let db: Database | undefined;
  try {
    writeTsConfig(root);
    for (const [name, content] of Object.entries(options.files)) {
      writeFile(path.join(root, "src", name), content);
    }
    writeFile(
      path.join(root, "build-graph.config.json"),
      JSON.stringify({ customEdges: options.defs }),
    );
    db = scanWithCustomEdges(root, options.defs);
    for (let round = 0; round < options.rounds; round++) {
      options.mutate(root, round);
      const defs = options.defsForRound ? options.defsForRound(round) : options.defs;
      writeFile(
        path.join(root, "build-graph.config.json"),
        JSON.stringify({ customEdges: defs }),
      );
      const result = runUpdate(db, freshProject(root), [path.join(root, "src", options.changedFile)], {
        projectRoot: root,
        customEdgeDefs: defs,
      });
      expect(result.mode).toBe("incremental");
      expect(result.fallbackToFullScan).toBe(false);
      const cleanDb = scanWithCustomEdges(root, defs);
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
}

describe("F5 — configured custom edges of files outside the scan", () => {
  it("F5a: inserts the custom edge of a new target for an unscanned source", () => {
    runCustomCase({
      defs: ALL_SCOPE,
      files: {
        "a.ts": "export function alpha(): number { return 1; }\n",
        "b.ts": "export function beta(): number { return 2; }\n",
      },
      changedFile: "a.ts",
      rounds: 5,
      mutate: (root, round) => {
        const target = path.join(root, "src", "a.ts");
        const addition = round === 0
          ? "\nexport function newTarget(): number { return 3; }\n"
          : "";
        fs.appendFileSync(target, `${addition}\nexport const marker${round} = ${round};\n`);
      },
    });
  }, 120_000);

  it("F5b: keeps the custom edge multiset of the seven-file chain equal to a clean scan", () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 7; index++) files[`n${index}.ts`] = chainSource(index);
    runCustomCase({
      defs: [{
        type: "linked_by",
        sourceType: "function",
        targetType: "function",
        pattern: { targetName: "f3" },
        scope: "all",
      }],
      files,
      changedFile: "n0.ts",
      rounds: 5,
      mutate: (root, round) => {
        fs.appendFileSync(path.join(root, "src", "n0.ts"), `\nexport const marker${round} = ${round};\n`);
      },
    });
  }, 120_000);

  it("F5c: inserts the custom edges of a new target in the seven-file chain", () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 7; index++) files[`n${index}.ts`] = chainSource(index);
    runCustomCase({
      defs: [{
        type: "linked_by",
        sourceType: "function",
        targetType: "function",
        pattern: { targetName: "g*" },
        scope: "all",
      }],
      files,
      changedFile: "n0.ts",
      rounds: 5,
      mutate: (root, round) => {
        const target = path.join(root, "src", "n0.ts");
        const addition = round === 0 ? "\nexport function g0(): number { return 5; }\n" : "";
        fs.appendFileSync(target, `${addition}\nexport const marker${round} = ${round};\n`);
      },
    });
  }, 120_000);

  it("F5d: replaces the obsolete custom rows when the definition changes", () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 7; index++) files[`n${index}.ts`] = chainSource(index);
    const toF3: CustomEdgeDef[] = [{
      type: "linked_by",
      sourceType: "function",
      targetType: "function",
      pattern: { targetName: "f3" },
      scope: "all",
    }];
    const toF0: CustomEdgeDef[] = [{
      type: "linked_by",
      sourceType: "function",
      targetType: "function",
      pattern: { targetName: "f0" },
      scope: "all",
    }];
    runCustomCase({
      defs: toF3,
      defsForRound: (round) => (round === 0 ? toF3 : toF0),
      files,
      changedFile: "n0.ts",
      rounds: 5,
      mutate: (root, round) => {
        fs.appendFileSync(path.join(root, "src", "n0.ts"), `\nexport const marker${round} = ${round};\n`);
      },
    });
  }, 120_000);

  it("F5e: removes the custom rows of a removed target", () => {
    runCustomCase({
      defs: [{
        type: "linked_by",
        sourceType: "function",
        targetType: "function",
        pattern: { targetName: "alpha" },
        scope: "all",
      }],
      files: {
        "a.ts": "export function alpha(): number { return 1; }\nexport function other(): number { return 2; }\n",
        "b.ts": "export function beta(): number { return 3; }\n",
      },
      changedFile: "a.ts",
      rounds: 5,
      mutate: (root, round) => {
        if (round === 0) {
          fs.writeFileSync(
            path.join(root, "src", "a.ts"),
            "export function other(): number { return 2; }\n",
          );
          return;
        }
        fs.appendFileSync(path.join(root, "src", "a.ts"), `\nexport const marker${round} = ${round};\n`);
      },
    });
  }, 120_000);

  it("F5f: holds the same rule for a scope-limited custom edge", () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 7; index++) files[`n${index}.ts`] = chainSource(index);
    runCustomCase({
      defs: IMPORTED_SCOPE,
      files,
      changedFile: "n0.ts",
      rounds: 5,
      mutate: (root, round) => {
        fs.appendFileSync(path.join(root, "src", "n0.ts"), `\nexport const marker${round} = ${round};\n`);
      },
    });
  }, 120_000);
});
