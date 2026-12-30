import { describe, it, expect } from "bun:test";
import * as os from "node:os";
import { Database } from "bun:sqlite";
import { Project } from "ts-morph";
import * as fs from "fs";
import * as path from "path";
import { createSchema } from "./schema";
import { persistGraph } from "./persistence";
import { scanProject } from "./scanner";
import { runUpdate } from "./update";

/**
 * Red tests for the bounded-update edge loss recorded in tech-debt.md row G2.
 *
 * A bounded runUpdate reconciles the changed file and its reverse owners.
 * persistPartialGraph deletes every edge whose source or target is a node in
 * a reconciled file, then reinserts only edges the bounded scan sees. An
 * importer beyond the reverse-depth budget is not scanned, so its edge into a
 * reconciled node is deleted and never restored.
 *
 * Every fixture lives on disk under the mandated scratch directory. The
 * reference database is always an independent clean scan of the same tree.
 * No production source is edited by this file.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const SCRATCH = path.join(os.homedir(), ".cache", "repo-graph-scratch");
if (!fs.existsSync(SCRATCH)) fs.mkdirSync(SCRATCH, { recursive: true });
process.env.TMPDIR = SCRATCH;

interface ChainFixture {
  root: string;
  db: Database;
  files: string[];
}

interface BuildOptions {
  extraImportAt?: number;
  extraImportName?: string;
}

interface UpdateContext {
  db: Database;
  cleanDb: Database;
  result: ReturnType<typeof runUpdate>;
}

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

/** Source for n{index}: it imports and calls n{index - 1}, so arrows point toward n0. */
function chainSource(index: number, extraImport?: string): string {
  const imp = index === 0 ? "" : `import { f${index - 1} } from "./n${index - 1}";\n`;
  const call = index === 0 ? "1" : `f${index - 1}() + 1`;
  return `${imp}${extraImport ?? ""}export function f${index}(): number { return ${call}; }\n`;
}

function freshProject(root: string): Project {
  return new Project({ tsConfigFilePath: path.join(root, "tsconfig.json") });
}

function createCleanGraph(root: string): Database {
  const project = freshProject(root);
  const db = new Database(":memory:");
  createSchema(db);
  persistGraph(db, scanProject(project), project, { projectRoot: root });
  return db;
}

function buildChainFixture(count: number, options: BuildOptions = {}): ChainFixture {
  const root = fs.mkdtempSync(path.join(SCRATCH, `edge-loss-chain-${count}-`));
  writeTsConfig(root);
  const files: string[] = [];
  for (let index = 0; index < count; index++) {
    const file = path.join(root, "src", `n${index}.ts`);
    const extra = options.extraImportAt === index
      ? `import { ${options.extraImportName} } from "./${options.extraImportName}";\n`
      : undefined;
    writeFile(file, chainSource(index, extra));
    files.push(file);
  }
  if (options.extraImportAt !== undefined) {
    writeFile(
      path.join(root, "src", `${options.extraImportName}.ts`),
      `export const ${options.extraImportName} = 1;\n`,
    );
  }
  const project = freshProject(root);
  const db = new Database(":memory:");
  createSchema(db);
  persistGraph(db, scanProject(project), project, { projectRoot: root });
  return { root, db, files };
}

/** Reuse the generator shape from synthetic-arch-benchmark.ts, at a smaller size. */
function writeGroupChains(root: string, groups: number, perGroup: number): string {
  const tag = (group: number): string => String(group).padStart(3, "0");
  for (let group = 0; group < groups; group++) {
    for (let index = 0; index < perGroup; index++) {
      const imp = index === 0
        ? ""
        : `import { v${index - 1} } from "./g${tag(group)}-f${index - 1}";\n`;
      const body = `${imp}export const v${index} = ${index};\nexport function use${index}(): number { return v${index}; }\n`;
      writeFile(path.join(root, "src", `g${tag(group)}-f${index}.ts`), body);
    }
  }
  return path.join(root, "src", "g000-f0.ts");
}

function edgeRows(db: Database): string[] {
  return (db.prepare(
    "SELECT source, target, type, direction FROM edges ORDER BY source, target, type, direction",
  ).all() as Array<Record<string, unknown>>).map((row) => JSON.stringify(row));
}

function nodeRows(db: Database): string[] {
  return (db.prepare(
    "SELECT id, type, name, file_path FROM nodes ORDER BY id",
  ).all() as Array<Record<string, unknown>>).map((row) => JSON.stringify(row));
}

/** Ordered reach rows including extra_paths, as in reach-exactness.test.ts. */
function reachRows(db: Database): string[] {
  return (db.prepare(
    "SELECT source, target, depth, extra_paths FROM reach ORDER BY source, target, depth, extra_paths",
  ).all() as Array<Record<string, unknown>>).map((row) => JSON.stringify(row));
}

function count(db: Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function withUpdatedChain(
  countFiles: number,
  updateIndex: number,
  edit: (target: string, root: string) => void,
  assertions: (ctx: UpdateContext) => void,
  buildOptions: BuildOptions = {},
): void {
  const fixture = buildChainFixture(countFiles, buildOptions);
  let cleanDb: Database | undefined;
  try {
    const target = fixture.files[updateIndex];
    edit(target, fixture.root);
    const result = runUpdate(fixture.db, freshProject(fixture.root), [target], {
      projectRoot: fixture.root,
    });
    cleanDb = createCleanGraph(fixture.root);
    assertions({ db: fixture.db, cleanDb, result });
  } finally {
    cleanDb?.close();
    fixture.db.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
}

function appendMarker(target: string): void {
  fs.appendFileSync(target, "\nexport const edited = true;\n");
}

function withGroupedGraph(
  groups: number,
  perGroup: number,
  assertions: (ctx: UpdateContext) => void,
): void {
  const root = fs.mkdtempSync(path.join(SCRATCH, `edge-loss-groups-${groups}-`));
  let db: Database | undefined;
  let cleanDb: Database | undefined;
  try {
    writeTsConfig(root);
    const changed = writeGroupChains(root, groups, perGroup);
    const project = freshProject(root);
    db = new Database(":memory:");
    createSchema(db);
    persistGraph(db, scanProject(project), project, { projectRoot: root });
    fs.appendFileSync(changed, "\n// grouped-graph edit\n");
    const result = runUpdate(db, freshProject(root), [changed], { projectRoot: root });
    cleanDb = createCleanGraph(root);
    assertions({ db: db!, cleanDb, result });
  } finally {
    cleanDb?.close();
    db?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("A — seven-file chain updated at n0", () => {
  it("A1: edge count matches the clean scan (17 after update, 19 expected)", () => {
    withUpdatedChain(7, 0, appendMarker, ({ db, cleanDb, result }) => {
      expect(result.mode).toBe("incremental");
      expect(result.fallbackToFullScan).toBe(false);
      expect(count(cleanDb, "edges")).toBe(19);
      expect(count(db, "edges")).toBe(count(cleanDb, "edges"));
    });
  }, 30_000);

  it("A2: edge set (source, target, type, direction) equals the clean scan", () => {
    withUpdatedChain(7, 0, appendMarker, ({ db, cleanDb }) => {
      expect({ count: edgeRows(db).length, rows: edgeRows(db) })
        .toEqual({ count: edgeRows(cleanDb).length, rows: edgeRows(cleanDb) });
    });
  }, 30_000);

  it("A3: node set equals the clean scan", () => {
    withUpdatedChain(7, 0, appendMarker, ({ db, cleanDb }) => {
      expect(nodeRows(db)).toEqual(nodeRows(cleanDb));
    });
  }, 30_000);

  it("A4: ordered reach rows incl. extra_paths equal the clean scan", () => {
    withUpdatedChain(7, 0, appendMarker, ({ db, cleanDb }) => {
      expect({ count: reachRows(db).length, rows: reachRows(db) })
        .toEqual({ count: reachRows(cleanDb).length, rows: reachRows(cleanDb) });
    });
  }, 30_000);
});

describe("B — twelve-file chain updated at middle and last file", () => {
  it("B1: updating n6 keeps the edge set equal to a clean scan", () => {
    withUpdatedChain(12, 6, appendMarker, ({ db, cleanDb }) => {
      expect({ count: edgeRows(db).length, rows: edgeRows(db) })
        .toEqual({ count: edgeRows(cleanDb).length, rows: edgeRows(cleanDb) });
    });
  }, 30_000);

  it("B2: updating the last file n11 keeps the edge set equal to a clean scan", () => {
    withUpdatedChain(12, 11, appendMarker, ({ db, cleanDb }) => {
      expect(edgeRows(db)).toEqual(edgeRows(cleanDb));
    });
  }, 30_000);
});

describe("C — import gains and losses", () => {
  it("C1: a file that gains a new import keeps the edge set equal to a clean scan", () => {
    withUpdatedChain(10, 3, (target, root) => {
      writeFile(path.join(root, "src", "spare.ts"), "export const spare = 1;\n");
      fs.writeFileSync(target, `import { spare } from "./spare";\n${fs.readFileSync(target, "utf8")}`);
    }, ({ db, cleanDb }) => {
      expect({ count: edgeRows(db).length, rows: edgeRows(db) })
        .toEqual({ count: edgeRows(cleanDb).length, rows: edgeRows(cleanDb) });
    });
  }, 30_000);

  it("C2: a file that loses an import keeps the edge set equal to a clean scan", () => {
    withUpdatedChain(10, 3, (target) => {
      fs.writeFileSync(target, chainSource(3));
    }, ({ db, cleanDb }) => {
      expect({ count: edgeRows(db).length, rows: edgeRows(db) })
        .toEqual({ count: edgeRows(cleanDb).length, rows: edgeRows(cleanDb) });
    }, { extraImportAt: 3, extraImportName: "retired" });
  }, 30_000);
});

describe("D — synthetic grouped graph beyond the reverse-depth budget", () => {
  it("D1: edge set equals a clean scan after updating g000-f0", () => {
    withGroupedGraph(16, 5, ({ db, cleanDb, result }) => {
      expect(result.mode).toBe("incremental");
      expect(result.fallbackToFullScan).toBe(false);
      expect({ count: edgeRows(db).length, rows: edgeRows(db) })
        .toEqual({ count: edgeRows(cleanDb).length, rows: edgeRows(cleanDb) });
    });
  }, 60_000);

  it("D2: node set equals a clean scan after updating g000-f0", () => {
    withGroupedGraph(16, 5, ({ db, cleanDb }) => {
      expect(nodeRows(db)).toEqual(nodeRows(cleanDb));
    });
  }, 60_000);

  it("D3: reach rows equal a clean scan after updating g000-f0", () => {
    withGroupedGraph(16, 5, ({ db, cleanDb }) => {
      expect({ count: reachRows(db).length, rows: reachRows(db) })
        .toEqual({ count: reachRows(cleanDb).length, rows: reachRows(cleanDb) });
    });
  }, 60_000);
});

describe("E — guards that pass at HEAD", () => {
  it("E1: updating a leaf importer with no incoming edges keeps full parity", () => {
    withUpdatedChain(7, 6, appendMarker, ({ db, cleanDb }) => {
      expect(edgeRows(db)).toEqual(edgeRows(cleanDb));
      expect(nodeRows(db)).toEqual(nodeRows(cleanDb));
      expect(reachRows(db)).toEqual(reachRows(cleanDb));
    });
  }, 30_000);

  it("E2: reach, contract and verify test files are not touched", () => {
    const paths = [
      "graphing-tools/reach.test.ts",
      "graphing-tools/reach-exactness.test.ts",
      "graphing-tools/reach-regression.test.ts",
      "graphing-tools/contract.test.ts",
      "graphing-tools/contract-layer.test.ts",
      "graphing-tools/contract-remediation.test.ts",
      "graphing-tools/contract-remediation-r2.test.ts",
      "graphing-tools/contract-remediation-r3.test.ts",
      "graphing-tools/verify.test.ts",
      "graphing-tools/verify-remediation.test.ts",
      "graphing-tools/verify-type-coverage.test.ts",
    ];
    const proc = Bun.spawnSync(["git", "status", "--porcelain", "--", ...paths], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    expect(new TextDecoder().decode(proc.stdout).trim()).toBe("");
  });
});
