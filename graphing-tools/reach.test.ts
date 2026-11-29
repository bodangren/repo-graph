import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { Project } from "ts-morph";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createSchema } from "./schema";
import { createIndexes } from "./indexes";
import { setMeta } from "./meta";
import { persistGraph } from "./persistence";
import { scanProject } from "./scanner";
import { updateFiles, runUpdate } from "./update";
import { runAffected } from "./affected";
import { runImpact } from "./impact";
import { runQuery, formatTable, formatJson } from "./query";
import { runAudit } from "./audit";
import { ExitCode, IMPACT_TRAVERSAL_EDGE_TYPES } from "./contract";

/**
 * Phase 1 Red tests — precomputed depth-3 reach table.
 *
 * Role base / phase base: e819ab39202ba2b0484ccc486d6beb06b6b6db99 (e819ab3).
 * The orchestrator supplied one baseline SHA for both roles. At the start of
 * the phase the role base and the phase base are the same commit, and both
 * resolve in git. HEAD at authoring time equals that SHA.
 *
 * Chosen API names for Green (new module `graphing-tools/reach.ts`):
 *   - `export const REACH_MAX_DEPTH = 3`
 *   - `export function buildReachTable(db: Database): number`
 * This module is imported dynamically so a missing implementation fails the
 * affected test at runtime rather than breaking the whole test file at load.
 *
 * Direction rule: a row `reach(source, target, depth)` means `source` depends
 * on `target` at `depth` hops over IMPACT_TRAVERSAL_EDGE_TYPES. `runAffected`
 * answers by target; `runImpact` answers backward by target and forward by
 * source. One row exists per (source, target) pair, at the minimum depth.
 *
 * Tests are grouped A (scan), B (update), C (read path + fallback),
 * D (schema + audit), E (equivalence with the pre-change BFS).
 */

const MAX_DEPTH = 3;

// ── Reference BFS over current edges ───────────────────────────────────────

function keyOf(source: string, target: string): string {
  return `${source}\u0000${target}`;
}

/** Reverse BFS matching affected.ts: source depends on target. */
function referenceReach(db: Database): Map<string, number> {
  const placeholders = IMPACT_TRAVERSAL_EDGE_TYPES.map(() => "?").join(",");
  const edgeRows = db
    .prepare(`SELECT source, target FROM edges WHERE type IN (${placeholders})`)
    .all(...IMPACT_TRAVERSAL_EDGE_TYPES) as Array<{ source: string; target: string }>;

  const reverse = new Map<string, Set<string>>();
  for (const row of edgeRows) {
    let dependers = reverse.get(row.target);
    if (!dependers) {
      dependers = new Set<string>();
      reverse.set(row.target, dependers);
    }
    dependers.add(row.source);
  }

  const result = new Map<string, number>();
  for (const target of reverse.keys()) {
    const visited = new Set<string>([target]);
    let frontier = [target];
    for (let depth = 1; depth <= MAX_DEPTH; depth++) {
      const next: string[] = [];
      for (const current of frontier) {
        for (const source of reverse.get(current) ?? []) {
          if (visited.has(source)) continue;
          visited.add(source);
          next.push(source);
          const key = keyOf(source, target);
          const prior = result.get(key);
          if (prior === undefined || depth < prior) result.set(key, depth);
        }
      }
      frontier = next;
    }
  }
  return result;
}

function reachRowMap(db: Database): Map<string, number> {
  const rows = db.prepare("SELECT source, target, depth FROM reach").all() as Array<{
    source: string;
    target: string;
    depth: number;
  }>;
  const result = new Map<string, number>();
  for (const row of rows) {
    const key = keyOf(row.source, row.target);
    if (result.has(key)) throw new Error(`duplicate reach pair: ${row.source} -> ${row.target}`);
    result.set(key, row.depth);
  }
  return result;
}

async function loadReachApi(): Promise<{
  REACH_MAX_DEPTH: number;
  buildReachTable(db: Database): number;
}> {
  return (await import("./reach")) as {
    REACH_MAX_DEPTH: number;
    buildReachTable(db: Database): number;
  };
}

// ── Scanned temp-project fixture ───────────────────────────────────────────

interface ReachFixture {
  root: string;
  db: Database;
  project: Project;
  files: {
    base: string;
    mid: string;
    top: string;
    iso: string;
    iso2: string;
  };
}

function writeFixtureFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function createReachFixture(): ReachFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-reach-"));
  const files = {
    base: path.join(root, "src", "base.ts"),
    mid: path.join(root, "src", "mid.ts"),
    top: path.join(root, "src", "top.ts"),
    iso: path.join(root, "other", "iso.ts"),
    iso2: path.join(root, "other", "iso2.ts"),
  };
  writeFixtureFile(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
    },
    include: ["src/**/*.ts", "other/**/*.ts"],
  }));
  writeFixtureFile(files.base, "export function base(): number { return 1; }\n");
  writeFixtureFile(files.mid, 'import { base } from "./base";\nexport function mid(): number { return base() + 1; }\n');
  writeFixtureFile(files.top, 'import { mid } from "./mid";\nexport function top(): number { return mid() + 1; }\n');
  writeFixtureFile(files.iso, "export function iso(): number { return 2; }\n");
  writeFixtureFile(files.iso2, 'import { iso } from "./iso";\nexport function iso2(): number { return iso() + 2; }\n');

  const project = new Project({ tsConfigFilePath: path.join(root, "tsconfig.json") });
  const db = new Database(":memory:");
  createSchema(db);
  persistGraph(db, scanProject(project), project, { projectRoot: root });
  return { root, db, project, files };
}

function freshProject(root: string): Project {
  return new Project({ tsConfigFilePath: path.join(root, "tsconfig.json") });
}

function createCleanGraph(root: string): Database {
  const cleanProject = freshProject(root);
  const cleanDb = new Database(":memory:");
  createSchema(cleanDb);
  persistGraph(cleanDb, scanProject(cleanProject), cleanProject, { projectRoot: root });
  return cleanDb;
}

function destroyFixture(fixture: ReachFixture): void {
  fixture.db.close();
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

// ── Hand-seeded graph for deterministic traversal assertions ───────────────

function seedHandGraph(db: Database, chainLength = 3, kind: "function" | "file" = "function"): string[] {
  const ids = Array.from({ length: chainLength }, (_, i) => kind === "file"
    ? `file:/hand/n${i + 1}.ts`
    : `function:/hand/n${i + 1}.ts:n${i + 1}`);
  const values = ids.map((id, i) => `('${id}', '${kind}', 'n${i + 1}', '/hand/n${i + 1}.ts')`).join(",\n");
  db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES\n${values}`);
  const edgeType = kind === "file" ? "imports" : "calls";
  for (let i = 1; i < chainLength; i++) {
    db.exec(
      `INSERT INTO edges (source, target, type, direction, weight) VALUES ('${ids[i]}', '${ids[i - 1]}', '${edgeType}', 'forward', 1)`,
    );
  }
  return ids;
}

function insertReach(db: Database, source: string, target: string, depth: number): void {
  db.prepare("INSERT INTO reach (source, target, depth) VALUES (?, ?, ?)").run(source, target, depth);
}

function nodeIdForFile(db: Database, filePath: string, type: string): string {
  const row = db
    .prepare("SELECT id FROM nodes WHERE file_path = ? AND type = ? ORDER BY id LIMIT 1")
    .get(filePath, type) as { id: string } | undefined;
  if (!row) throw new Error(`no ${type} node for ${filePath}`);
  return row.id;
}

// ── Group A: scan creates the table and rows equal the BFS ─────────────────

describe("Phase 1 Red A — reach table written by scan", () => {
  let fixture: ReachFixture;

  beforeEach(() => {
    fixture = createReachFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  it("A1: a full scan creates a reach table with source, target, depth columns", () => {
    const columns = fixture.db.prepare("PRAGMA table_info(reach)").all() as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).toEqual(
      expect.arrayContaining(["source", "target", "depth"]),
    );
  });

  it("A2: reach rows equal the reverse BFS over IMPACT_TRAVERSAL_EDGE_TYPES at depth <= 3", () => {
    expect(reachRowMap(fixture.db)).toEqual(referenceReach(fixture.db));
  });

  it("A3: buildReachTable stores one row per pair at the minimum depth and caps depth at 3", async () => {
    const db = new Database(":memory:");
    try {
      createSchema(db);
      // Diamond A -> B -> D and A -> C -> D, then D -> E -> F.
      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('A', 'function', 'A', '/diamond/A.ts'),
        ('B', 'function', 'B', '/diamond/B.ts'),
        ('C', 'function', 'C', '/diamond/C.ts'),
        ('D', 'function', 'D', '/diamond/D.ts'),
        ('E', 'function', 'E', '/diamond/E.ts'),
        ('F', 'function', 'F', '/diamond/F.ts')`);
      db.exec(`INSERT INTO edges (source, target, type, direction) VALUES
        ('A', 'B', 'imports', 'forward'),
        ('A', 'C', 'imports', 'forward'),
        ('B', 'D', 'imports', 'forward'),
        ('C', 'D', 'imports', 'forward'),
        ('D', 'E', 'imports', 'forward'),
        ('E', 'F', 'imports', 'forward')`);

      const api = await loadReachApi();
      expect(api.REACH_MAX_DEPTH).toBe(3);
      api.buildReachTable(db);

      const rows = db.prepare("SELECT source, target, depth FROM reach ORDER BY source, target").all() as Array<{
        source: string; target: string; depth: number;
      }>;
      const diamond = rows.filter((row) => row.source === "A" && row.target === "D");
      expect(diamond).toEqual([{ source: "A", target: "D", depth: 2 }]);
      expect(Math.max(...rows.map((row) => row.depth))).toBe(3);
      expect(rows.some((row) => row.depth > MAX_DEPTH)).toBe(false);
      expect(rows.some((row) => row.source === "A" && row.target === "F")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("A4: non-traversal edge types (contains, has_field) are not written to reach", async () => {
    const db = new Database(":memory:");
    try {
      createSchema(db);
      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('file:X', 'file', 'X.ts', '/hand/X.ts'),
        ('symbol:S', 'function', 'S', '/hand/X.ts'),
        ('file:Y', 'file', 'Y.ts', '/hand/Y.ts')`);
      db.exec(`INSERT INTO edges (source, target, type, direction) VALUES
        ('file:X', 'symbol:S', 'contains', 'forward'),
        ('file:Y', 'file:X', 'imports', 'forward')`);
      const api = await loadReachApi();
      api.buildReachTable(db);
      const rows = reachRowMap(db);
      expect(rows.has(keyOf("file:X", "symbol:S"))).toBe(false);
      expect(rows.get(keyOf("file:Y", "file:X"))).toBe(1);
    } finally {
      db.close();
    }
  });
});

// ── Group B: update keeps reach current ────────────────────────────────────

describe("Phase 1 Red B — reach maintained by update", () => {
  let fixture: ReachFixture;

  beforeEach(() => {
    fixture = createReachFixture();
  });

  afterEach(() => {
    destroyFixture(fixture);
  });

  it("B1: updateFiles matches a clean full scan after an edge is added", () => {
    const extra = path.join(fixture.root, "src", "extra.ts");
    writeFixtureFile(extra, 'import { base } from "./base";\nexport function extra(): number { return base(); }\n');
    const updateProject = freshProject(fixture.root);
    updateFiles(fixture.db, updateProject, [extra], { projectRoot: fixture.root });

    const cleanDb = createCleanGraph(fixture.root);
    try {
      expect(reachRowMap(fixture.db)).toEqual(reachRowMap(cleanDb));
    } finally {
      cleanDb.close();
    }
  }, 30_000);

  it("B2: updateFiles matches a clean full scan after an edge is removed", () => {
    writeFixtureFile(fixture.files.mid, "export function mid(): number { return 41; }\n");
    const updateProject = freshProject(fixture.root);
    updateFiles(fixture.db, updateProject, [fixture.files.mid], { projectRoot: fixture.root });

    const cleanDb = createCleanGraph(fixture.root);
    try {
      expect(reachRowMap(fixture.db)).toEqual(reachRowMap(cleanDb));
    } finally {
      cleanDb.close();
    }
  }, 30_000);

  it("B3: runUpdate does not rewrite reach rows for nodes outside the affected closure", () => {
    fixture.db.exec(`
      CREATE TABLE reach_write_log (rowid_at_write INTEGER, op TEXT);
      CREATE TRIGGER reach_update_guard AFTER UPDATE ON reach
        BEGIN INSERT INTO reach_write_log VALUES (old.rowid, 'update'); END;
      CREATE TRIGGER reach_delete_guard AFTER DELETE ON reach
        BEGIN INSERT INTO reach_write_log VALUES (old.rowid, 'delete'); END;
    `);
    const untouched = fixture.db
      .prepare("SELECT rowid AS rid FROM reach WHERE source LIKE '%/other/%' OR target LIKE '%/other/%'")
      .all() as Array<{ rid: number }>;
    const untouchedIds = untouched.map((row) => row.rid);
    expect(untouchedIds.length).toBeGreaterThan(0);

    writeFixtureFile(fixture.files.mid, 'import { base } from "./base";\nexport function mid(): number { return base() + 7; }\n');
    const updateProject = freshProject(fixture.root);
    const result = runUpdate(fixture.db, updateProject, [fixture.files.mid], {
      projectRoot: fixture.root,
    });
    expect(result.mode).toBe("incremental");

    const touched = (fixture.db.prepare("SELECT rowid_at_write FROM reach_write_log").all() as Array<{
      rowid_at_write: number;
    }>).map((row) => row.rowid_at_write);
    for (const id of untouchedIds) {
      expect(touched).not.toContain(id);
    }
  }, 30_000);
});

// ── Group C: read path from reach, plus BFS fallbacks ──────────────────────

describe("Phase 1 Red C — reach read path and fallbacks", () => {
  it("C1: runAffected still answers after all edges are deleted", () => {
    const fixture = createReachFixture();
    try {
      const options = { json: true, projectRoot: fixture.root };
      const before = JSON.parse(runAffected(fixture.db, [fixture.files.base], options).output);
      expect(before.affected.length).toBeGreaterThan(0);

      fixture.db.exec("DELETE FROM edges");
      const after = JSON.parse(runAffected(fixture.db, [fixture.files.base], options).output);
      expect(after).toEqual(before);
    } finally {
      destroyFixture(fixture);
    }
  }, 30_000);

  // Amended in remediation r4 (Review A F5). The original C2 required runImpact to
  // answer from reach rows after every edge was deleted. That output was fabricated
  // (`depends_on` edges no row in `edges` backs) and contradicted the persisted-edge
  // contract. C2 now proves the table read for runAffected only and pins that
  // runImpact never invents a relationship.
  it("C2: runAffected answers from the reach table after edge deletion; runImpact never invents edges", async () => {
    const db = new Database(":memory:");
    try {
      createSchema(db);
      setMeta(db, "project_root", "/hand");
      seedHandGraph(db, 3, "file");
      const api = await loadReachApi();
      api.buildReachTable(db);

      const affectedOptions = { json: true, projectRoot: "/hand", depth: 3 };
      const before = JSON.parse(runAffected(db, ["/hand/n1.ts"], affectedOptions).output);
      expect(before.affected.map((row: { path: string }) => row.path).sort()).toEqual(["./n2.ts", "./n3.ts"]);

      const impactOptions = { json: true, projectRoot: "/hand", depth: 3 };
      const impactBefore = JSON.parse(runImpact(db, "/hand/n1.ts", impactOptions).output);
      expect(impactBefore.relationships.length).toBeGreaterThan(0);

      db.exec("DELETE FROM edges");
      const after = JSON.parse(runAffected(db, ["/hand/n1.ts"], affectedOptions).output);
      expect(after).toEqual(before);

      const impactAfter = runImpact(db, "/hand/n1.ts", impactOptions);
      expect(impactAfter.exitCode).toBe(ExitCode.Success);
      expect(JSON.parse(impactAfter.output).relationships).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("C3: an old graph.db without reach falls back to BFS and buildReachTable upgrades it", async () => {
    const db = new Database(":memory:");
    try {
      createSchema(db);
      // Simulate an old graph.db: no reach table at all.
      db.exec("DROP TABLE IF EXISTS reach");
      setMeta(db, "project_root", "/hand");
      seedHandGraph(db, 3, "file");
      const options = { json: true, projectRoot: "/hand" };
      const before = runAffected(db, ["/hand/n1.ts"], options).output;
      expect(JSON.parse(before).affected.length).toBeGreaterThan(0);

      const api = await loadReachApi();
      api.buildReachTable(db);
      const after = runAffected(db, ["/hand/n1.ts"], options).output;
      expect(after).toEqual(before);
    } finally {
      db.close();
    }
  });

  it("C4: reach caps at depth 3 and a deeper request falls back to BFS", () => {
    const db = new Database(":memory:");
    try {
      createSchema(db);
      setMeta(db, "project_root", "/hand");
      const ids = seedHandGraph(db, 5, "file");
      for (let sourceIndex = 1; sourceIndex < 5; sourceIndex++) {
        insertReach(db, ids[sourceIndex], ids[sourceIndex - 1], 1);
        if (sourceIndex >= 2) insertReach(db, ids[sourceIndex], ids[sourceIndex - 2], 2);
        if (sourceIndex >= 3) insertReach(db, ids[sourceIndex], ids[sourceIndex - 3], 3);
      }

      const maximum = (db.prepare("SELECT MAX(depth) AS m FROM reach").get() as { m: number | null }).m;
      expect(maximum).toBe(3);

      const shallow = runAffected(db, ["/hand/n1.ts"], {
        json: true, projectRoot: "/hand", depth: 3,
      });
      const shallowPaths = (JSON.parse(shallow.output).affected as Array<{ path: string }>).map((row) => row.path);
      expect(shallowPaths).not.toContain("./n5.ts");

      const result = runAffected(db, ["/hand/n1.ts"], {
        json: true, projectRoot: "/hand", depth: 5,
      });
      expect(result.exitCode).toBe(ExitCode.Success);
      const affected = (JSON.parse(result.output).affected as Array<{ path: string }>).map((row) => row.path);
      expect(affected).toContain("./n5.ts");
    } finally {
      db.close();
    }
  });
});

// ── Group D: schema idempotence and audit ──────────────────────────────────

describe("Phase 1 Red D — schema and audit integration", () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(":memory:");
  });

  afterEach(() => {
    db.close();
  });

  it("D1: createSchema is idempotent with the reach table present", () => {
    createSchema(db);
    insertReach(db, "source:sentinel", "target:sentinel", 2);
    createSchema(db);
    const row = db
      .prepare("SELECT source, target, depth FROM reach WHERE source = ?")
      .get("source:sentinel") as { source: string; target: string; depth: number } | undefined;
    expect(row).toEqual({ source: "source:sentinel", target: "target:sentinel", depth: 2 });
  });

  it("D2: audit does not report reach rows as orphan edges", () => {
    createSchema(db);
    setMeta(db, "project_root", "/hand");
    insertReach(db, "ghost:missing-a", "ghost:missing-b", 1);
    const result = runAudit(db, { json: true });
    expect(result.exitCode).toBe(ExitCode.Success);
    expect(JSON.parse(result.output).orphanEdges).toEqual([]);
  });
});

// ── Group E: equivalence with the pre-change BFS output ───────────────────

/** Copy of the fixture in affected.test.ts, used for output equivalence. */
function seedAffectedFixture(db: Database): void {
  const ROOT = "/project";
  db.exec(`INSERT INTO nodes (id, type, name, file_path, package_id) VALUES
    ('file:${ROOT}/src/auth.ts', 'file', 'auth.ts', '${ROOT}/src/auth.ts', 'src'),
    ('file:${ROOT}/src/userService.ts', 'file', 'userService.ts', '${ROOT}/src/userService.ts', 'src'),
    ('file:${ROOT}/src/UserProfile.tsx', 'file', 'UserProfile.tsx', '${ROOT}/src/UserProfile.tsx', 'src'),
    ('function:${ROOT}/src/auth.ts:authenticate', 'function', 'authenticate', '${ROOT}/src/auth.ts', 'src'),
    ('function:${ROOT}/src/userService.ts:getUser', 'function', 'getUser', '${ROOT}/src/userService.ts', 'src'),
    ('function:${ROOT}/src/UserProfile.tsx:UserProfile', 'function', 'UserProfile', '${ROOT}/src/UserProfile.tsx', 'src')`);
  db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
    ('file:${ROOT}/src/userService.ts', 'file:${ROOT}/src/auth.ts', 'imports', 'forward', 1),
    ('file:${ROOT}/src/UserProfile.tsx', 'file:${ROOT}/src/userService.ts', 'imports', 'forward', 1),
    ('function:${ROOT}/src/userService.ts:getUser', 'function:${ROOT}/src/auth.ts:authenticate', 'calls', 'forward', 1),
    ('function:${ROOT}/src/UserProfile.tsx:UserProfile', 'function:${ROOT}/src/userService.ts:getUser', 'uses_hook', 'forward', 1)`);
}

describe("Phase 1 Red E — equivalence with the old BFS on existing fixtures", () => {
  it("E1: runAffected keeps exit code and JSON shape on the affected.test.ts fixture", () => {
    const db = new Database(":memory:");
    try {
      createSchema(db);
      createIndexes(db);
      setMeta(db, "project_root", "/project");
      seedAffectedFixture(db);
      const result = runAffected(db, ["/project/src/auth.ts"], {
        json: true,
        projectRoot: "/project",
      });
      expect(result.exitCode).toBe(ExitCode.Success);
      const parsed = JSON.parse(result.output);
      expect(Object.keys(parsed).sort()).toEqual(
        ["affected", "changedFiles", "testsOnly", "truncated"],
      );
      expect(parsed.changedFiles).toEqual(["./src/auth.ts"]);
      expect(parsed.affected.map((entry: { path: string }) => entry.path)).toEqual([
        "./src/UserProfile.tsx",
        "./src/userService.ts",
      ]);
    } finally {
      db.close();
    }
  });

  it("E2: query helpers keep their output on the query.test.ts fixture", () => {
    const db = new Database(":memory:");
    try {
      createSchema(db);
      db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
        ('n1', 'file', 'a.ts', '/src/a.ts'),
        ('n2', 'function', 'foo', '/src/a.ts')`);
      const result = runQuery(db, "SELECT id, name FROM nodes WHERE type = 'file'");
      expect(result).toEqual({ columns: ["id", "name"], rows: [["n1", "a.ts"]] });
      expect(formatTable(["id", "name"], [["n1", "a.ts"]])).toContain("n1 | a.ts");
      expect(JSON.parse(formatJson(["id"], [["n1"]]))).toEqual([{ id: "n1" }]);
    } finally {
      db.close();
    }
  });
});
