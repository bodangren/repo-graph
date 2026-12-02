import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Project } from "ts-morph";
import { main } from "./repo-graph";
import { createIndexes } from "./indexes";
import { runUpdate } from "./update";

/**
 * Phase 1 Red — failing tests for the edge source-target index.
 *
 * Track: query_performance_benchmarks_20260528. Strategy: section 6.
 * The tests use real temp databases, the real `main` dispatch, and the real
 * `runUpdate` entry point. They run on invented copies of the sample project.
 *
 * Failing at Red (the index `idx_edges_source_target` does not exist yet):
 *   IDX-1, IDX-2, IDX-3, IDX-4, IDX-5, IDX-6, IDX-8.
 * Passing guard at Red by design:
 *   IDX-7 (the read verbs stay read-only). Its positive control is IDX-6.
 *
 * Green follows these names and does not edit an assertion.
 */

const NEW_INDEX = "idx_edges_source_target";

/** The 13 index names of a scanned database before this track (sql IS NOT NULL). */
const BASELINE_INDEXES = [
  "idx_edges_source",
  "idx_edges_source_type",
  "idx_edges_target",
  "idx_edges_target_type",
  "idx_edges_type",
  "idx_files_modified_at",
  "idx_files_path",
  "idx_nodes_file_path",
  "idx_nodes_layer_id",
  "idx_nodes_name",
  "idx_nodes_type",
  "idx_reach_source_depth",
  "idx_reach_target_depth",
];

const FIXTURE = join(import.meta.dir, "fixtures", "sample-project");
const argv = (...args: string[]): string[] => ["bun", "repo-graph", ...args];

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** Make a temp directory under the scratch TMPDIR that the test run removes. */
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rg-idx-test-"));
  tempDirs.push(dir);
  return dir;
}

/** Run a `main` call with console output captured and return its exit code. */
async function runMain(...args: string[]): Promise<number> {
  const originals = { log: console.log, error: console.error, warn: console.warn };
  console.log = () => {};
  console.error = () => {};
  console.warn = () => {};
  try {
    return await main(argv(...args));
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
  }
}

/** Copy the sample project (fixture F-A) into a fresh temp directory. */
function copyProject(): { dir: string; project: string } {
  const dir = makeTempDir();
  const project = join(dir, "project");
  cpSync(FIXTURE, project, { recursive: true });
  return { dir, project };
}

/** Scan a copy of fixture F-A with the real `scan` verb. */
async function scanFixture(): Promise<{ dir: string; project: string; dbPath: string }> {
  const { dir, project } = copyProject();
  const dbPath = join(dir, "graph.db");
  expect(await runMain("scan", project, dbPath)).toBe(0);
  return { dir, project, dbPath };
}

/** Return the sorted names of every explicit index (sql IS NOT NULL) in the database. */
function indexNames(dbPath: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name")
      .all() as { name: string }[];
    return rows.map((row) => row.name);
  } finally {
    db.close();
  }
}

/** Return the ordered column names of one index. */
function indexColumns(dbPath: string, index: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare(`PRAGMA index_info(${index})`).all() as { seqno: number; name: string }[];
    return rows.sort((a, b) => a.seqno - b.seqno).map((row) => row.name);
  } finally {
    db.close();
  }
}

/** Return the unique flag of one index on `edges`, or undefined when the index is absent. */
function indexUniqueFlag(dbPath: string, index: string): number | undefined {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare("PRAGMA index_list(edges)").all() as { name: string; unique: number }[];
    return rows.find((row) => row.name === index)?.unique;
  } finally {
    db.close();
  }
}

/** Count rows of one table. */
function countRows(dbPath: string, table: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
  } finally {
    db.close();
  }
}

/** Fixture F-C: drop the new index, if present, and compact the file. */
function makeLegacy(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.exec(`DROP INDEX IF EXISTS ${NEW_INDEX}`);
    db.exec("VACUUM");
  } finally {
    db.close();
  }
}

/** SHA-256 of the database file. */
function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Sorted directory listing, used to detect `-wal`, `-shm`, and `-journal` files. */
function listing(dir: string): string[] {
  return readdirSync(dir).sort();
}

/** Run `PRAGMA integrity_check` and return its first result. */
function integrityCheck(dbPath: string): string {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    return row.integrity_check;
  } finally {
    db.close();
  }
}

/** Make a real change to a project file so `update` has work to do. */
function touchFile(file: string, marker: string): void {
  appendFileSync(file, `\nexport const ${marker} = "${marker}";\n`);
}

describe("index set — fresh databases", () => {
  it("IDX-1 init on a new path creates idx_edges_source_target on (source, target), not unique", async () => {
    const dir = makeTempDir();
    const dbPath = join(dir, "graph.db");

    expect(await runMain("init", dbPath)).toBe(0);

    expect(indexNames(dbPath)).toContain(NEW_INDEX);
    expect(indexColumns(dbPath, NEW_INDEX)).toEqual(["source", "target"]);
    expect(indexUniqueFlag(dbPath, NEW_INDEX)).toBe(0);
  });

  it("IDX-2 scan creates idx_edges_source_target with the same shape", async () => {
    const { dbPath } = await scanFixture();

    expect(indexNames(dbPath)).toContain(NEW_INDEX);
    expect(indexColumns(dbPath, NEW_INDEX)).toEqual(["source", "target"]);
    expect(indexUniqueFlag(dbPath, NEW_INDEX)).toBe(0);
  });

  it("IDX-3 a scanned database holds the 13 baseline indexes plus idx_edges_source_target and nothing else", async () => {
    const { dbPath } = await scanFixture();

    expect(indexNames(dbPath)).toEqual([...BASELINE_INDEXES, NEW_INDEX].sort());
  });
});

describe("index set — migration of an existing database", () => {
  it("IDX-4 update adds the index to a legacy database and a second update keeps it", async () => {
    const { dir, project, dbPath } = await scanFixture();
    makeLegacy(dbPath);
    expect(indexNames(dbPath)).not.toContain(NEW_INDEX);
    expect(indexNames(dbPath)).toEqual(BASELINE_INDEXES);

    const file = join(project, "src", "utils.ts");
    touchFile(file, "idxMarkerOne");
    expect(await runMain("update", dbPath, file)).toBe(0);

    const afterFirst = indexNames(dbPath);
    expect(afterFirst).toContain(NEW_INDEX);

    touchFile(file, "idxMarkerTwo");
    expect(await runMain("update", dbPath, file)).toBe(0);

    expect(indexNames(dbPath)).toEqual(afterFirst);
    expect(integrityCheck(dbPath)).toBe("ok");
    expect(listing(dir)).toEqual(["graph.db", "project"]);
  });

  it("IDX-5 the full-scan fallback of runUpdate adds the index to a legacy database", async () => {
    const { project, dbPath } = await scanFixture();
    makeLegacy(dbPath);
    expect(indexNames(dbPath)).not.toContain(NEW_INDEX);

    const file = join(project, "src", "utils.ts");
    touchFile(file, "idxFallbackMarker");
    const result = runUpdate(
      dbPath,
      new Project({ tsConfigFilePath: join(project, "tsconfig.json") }),
      [file],
      { fullScan: true, projectRoot: project },
    );

    expect(result.fallbackToFullScan).toBe(true);
    expect(indexNames(dbPath)).toContain(NEW_INDEX);
    expect(integrityCheck(dbPath)).toBe("ok");
  });

  it("IDX-6 init on a legacy database adds the index and changes the list and the file bytes", async () => {
    const { dbPath } = await scanFixture();
    makeLegacy(dbPath);
    const namesBefore = indexNames(dbPath);
    const hashBefore = sha256(dbPath);
    expect(namesBefore).not.toContain(NEW_INDEX);

    expect(await runMain("init", dbPath)).toBe(0);

    const namesAfter = indexNames(dbPath);
    expect(namesAfter).toContain(NEW_INDEX);
    expect(namesAfter).not.toEqual(namesBefore);
    expect(sha256(dbPath)).not.toBe(hashBefore);
  });
});

describe("index set — read verbs stay read-only", () => {
  const readVerbs: { verb: string; args: string[] }[] = [
    { verb: "query", args: ["query", "DB", "SELECT COUNT(*) AS count FROM nodes"] },
    { verb: "search", args: ["search", "DB", "formatName"] },
    { verb: "deps", args: ["deps", "DB", "utils.ts"] },
    { verb: "callers", args: ["callers", "DB", "super"] },
    { verb: "path", args: ["path", "DB", "auth.ts", "utils.ts"] },
    { verb: "stats", args: ["stats", "DB"] },
    { verb: "files", args: ["files", "DB"] },
    { verb: "inspect", args: ["inspect", "DB", "formatName"] },
    { verb: "audit", args: ["audit", "DB"] },
    { verb: "explore", args: ["explore", "DB", "formatName"] },
    { verb: "affected", args: ["affected", "DB", "auth.ts"] },
    { verb: "impact", args: ["impact", "DB", "formatName"] },
    { verb: "verify", args: ["verify", "DB", "formatName"] },
  ];

  it.each(readVerbs)("IDX-7 $verb leaves the database bytes, the index list, and the directory unchanged", async ({ verb, args }) => {
    const { dir, dbPath } = await scanFixture();
    makeLegacy(dbPath);
    // Move the legacy database into its own directory so the listing shows only its sidecar files.
    const readDir = join(dir, `read-${verb}`);
    mkdirSync(readDir);
    const readDb = join(readDir, "graph.db");
    copyFileSync(dbPath, readDb);

    const hashBefore = sha256(readDb);
    const namesBefore = indexNames(readDb);
    const listingBefore = listing(readDir);
    expect(namesBefore).not.toContain(NEW_INDEX);
    expect(listingBefore).toEqual(["graph.db"]);

    const exitCode = await runMain(...args.map((arg) => (arg === "DB" ? readDb : arg)));

    expect(exitCode).toBe(0);
    expect(sha256(readDb)).toBe(hashBefore);
    expect(indexNames(readDb)).toEqual(namesBefore);
    expect(listing(readDir)).toEqual(listingBefore);
  });
});

describe("index set — size mechanism", () => {
  it("IDX-8 the new index grows a scanned database by more than 0 and at most 30 percent", async () => {
    const { dir, dbPath } = await scanFixture();
    expect(countRows(dbPath, "edges")).toBeGreaterThanOrEqual(1);
    expect(countRows(dbPath, "reach")).toBeGreaterThanOrEqual(1);

    const withoutIndexPath = join(dir, "without.db");
    copyFileSync(dbPath, withoutIndexPath);
    const manualPath = join(dir, "manual.db");
    copyFileSync(dbPath, manualPath);

    // beforeBytes: the same schema without the new index, compacted.
    makeLegacy(withoutIndexPath);
    const beforeBytes = statSync(withoutIndexPath).size;

    // afterBytes: the helper under test adds the index, then the file is compacted.
    const helperDb = new Database(withoutIndexPath);
    try {
      createIndexes(helperDb);
      helperDb.exec("VACUUM");
    } finally {
      helperDb.close();
    }
    const afterBytes = statSync(withoutIndexPath).size;

    expect(Number.isInteger(beforeBytes)).toBe(true);
    expect(Number.isInteger(afterBytes)).toBe(true);
    expect(afterBytes).toBeGreaterThan(beforeBytes);
    expect(afterBytes - beforeBytes).toBeLessThanOrEqual(0.3 * beforeBytes);

    // The helper index costs the same bytes as the manual DDL of the contract.
    makeLegacy(manualPath);
    const manualDb = new Database(manualPath);
    try {
      manualDb.exec(`CREATE INDEX ${NEW_INDEX} ON edges(source, target)`);
      manualDb.exec("VACUUM");
    } finally {
      manualDb.close();
    }
    expect(statSync(manualPath).size).toBe(afterBytes);
  });
});
