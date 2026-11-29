import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { Project } from "ts-morph";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createSchema } from "./schema";
import { setMeta, getMeta } from "./meta";
import { buildReachTable, canUseReachTable } from "./reach";
import { persistGraph, persistGraphFromFiles, persistPartialGraph } from "./persistence";
import { scanProject } from "./scanner";
import { runUpdate } from "./update";
import { runAffected } from "./affected";
import { runImpact } from "./impact";
import { deleteFileData } from "./files";
import { ExitCode } from "./contract";
import type { GraphEdge, GraphNode } from "./contract";

/**
 * Exactness tests for the reach table (Phase 1 remediation r4).
 *
 * Contract: a reach answer equals the BFS answer over the persisted
 * edges, or the code answers from the BFS. Every test compares the full
 * normalized JSON output of the reach path with the output of a clone
 * whose reach table is dropped (the reference BFS), never names only.
 *
 * Only APIs that exist before the fix are imported, so the file also
 * loads and fails on assertions against the unfixed implementation.
 */

const ROOT = "/hand";
const REACH_STATE_KEY = "reach_state";

// ── Helpers ────────────────────────────────────────────────────────────────

function openSeeded(): Database {
  const db = new Database(":memory:");
  createSchema(db);
  setMeta(db, "project_root", ROOT);
  return db;
}

function seedFile(db: Database, name: string): string {
  const id = `file:${ROOT}/${name}`;
  db.prepare("INSERT INTO nodes (id, type, name, file_path) VALUES (?, 'file', ?, ?)")
    .run(id, name, `${ROOT}/${name}`);
  return id;
}

function seedEdge(db: Database, source: string, target: string, type = "imports"): void {
  db.prepare("INSERT INTO edges (source, target, type, direction, weight) VALUES (?, ?, ?, 'forward', 1)")
    .run(source, target, type);
}

/** Clone nodes and edges into a database without the reach table (reference BFS). */
function cloneWithoutReach(db: Database): Database {
  const clone = new Database(":memory:");
  createSchema(clone);
  const root = getMeta(db, "project_root");
  if (root) setMeta(clone, "project_root", root);
  for (const row of db.prepare("SELECT id, type, name, file_path FROM nodes").all() as Array<{
    id: string; type: string; name: string; file_path: string;
  }>) {
    clone.prepare("INSERT INTO nodes (id, type, name, file_path) VALUES (?, ?, ?, ?)")
      .run(row.id, row.type, row.name, row.file_path);
  }
  for (const row of db.prepare("SELECT id, source, target, type, direction, weight FROM edges ORDER BY id").all() as Array<{
    id: number; source: string; target: string; type: string; direction: string; weight: number;
  }>) {
    clone.prepare("INSERT INTO edges (id, source, target, type, direction, weight) VALUES (?, ?, ?, ?, ?, ?)")
      .run(row.id, row.source, row.target, row.type, row.direction, row.weight);
  }
  clone.exec("DROP TABLE IF EXISTS reach");
  return clone;
}

function normalize(output: string): string {
  const parsed = JSON.parse(output) as { freshness?: { checkedAt?: number } };
  delete parsed.freshness?.checkedAt;
  return JSON.stringify(parsed);
}

function affectedOutput(db: Database, files: string[], depth: number, projectRoot = ROOT): string {
  const result = runAffected(db, files, { json: true, projectRoot, depth });
  expect(result.exitCode).toBe(ExitCode.Success);
  return normalize(result.output);
}

function impactOutput(db: Database, target: string, depth: number, projectRoot = ROOT): string {
  const result = runImpact(db, target, { json: true, projectRoot, depth });
  expect(result.exitCode).toBe(ExitCode.Success);
  return normalize(result.output);
}

function fileNodePaths(db: Database): string[] {
  return (db.prepare("SELECT file_path FROM nodes WHERE type = 'file' ORDER BY file_path").all() as Array<{
    file_path: string;
  }>).map((row) => row.file_path);
}

/**
 * Compare the full affected output of `db` with its BFS clone for every
 * file seed at depths 1, 2 and 3, one file and all files together.
 */
function expectAffectedParity(db: Database, projectRoot = ROOT): void {
  const reference = cloneWithoutReach(db);
  try {
    const files = fileNodePaths(db);
    for (let depth = 1; depth <= 3; depth++) {
      for (const file of files) {
        expect(affectedOutput(db, [file], depth, projectRoot)).toBe(
          affectedOutput(reference, [file], depth, projectRoot),
        );
      }
      expect(affectedOutput(db, files, depth, projectRoot)).toBe(
        affectedOutput(reference, files, depth, projectRoot),
      );
    }
  } finally {
    reference.close();
  }
}

/** Compare the full impact output of `db` with its BFS clone for every file at depths 1-3. */
function expectImpactParity(db: Database, projectRoot = ROOT): void {
  const reference = cloneWithoutReach(db);
  try {
    for (let depth = 1; depth <= 3; depth++) {
      for (const file of fileNodePaths(db)) {
        expect(impactOutput(db, file, depth, projectRoot)).toBe(
          impactOutput(reference, file, depth, projectRoot),
        );
      }
    }
  } finally {
    reference.close();
  }
}

function reachDump(db: Database): string {
  return JSON.stringify(
    db.prepare("SELECT source, target, depth, extra_paths FROM reach ORDER BY source, target").all(),
  );
}

/** Rows a complete rebuild over the persisted edges would store. */
function rebuiltReachDump(db: Database): string {
  const copy = cloneWithoutReach(db);
  try {
    createSchema(copy);
    buildReachTable(copy);
    return reachDump(copy);
  } finally {
    copy.close();
  }
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

interface TsFixture {
  root: string;
  db: Database;
  file: (name: string) => string;
  project: () => Project;
  cleanup: () => void;
}

function createTsFixture(files: Record<string, string>): TsFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-exact-"));
  writeFile(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ESNext", module: "ESNext", moduleResolution: "Bundler", strict: true, skipLibCheck: true,
    },
    include: ["src/**/*.ts"],
  }));
  for (const [name, content] of Object.entries(files)) writeFile(path.join(root, "src", name), content);
  const project = () => new Project({ tsConfigFilePath: path.join(root, "tsconfig.json") });
  const db = new Database(":memory:");
  createSchema(db);
  const initial = project();
  persistGraph(db, scanProject(initial), initial, { projectRoot: root });
  return {
    root,
    db,
    file: (name) => path.join(root, "src", name),
    project,
    cleanup: () => {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Seven-file chain where n(i+1) imports and calls n(i). */
function chainFiles(): Record<string, string> {
  const files: Record<string, string> = { "n0.ts": "export function f0(): number { return 1; }\n" };
  for (let i = 1; i <= 6; i++) {
    files[`n${i}.ts`] =
      `import { f${i - 1} } from "./n${i - 1}";\nexport function f${i}(): number { return f${i - 1}() + 1; }\n`;
  }
  return files;
}

function seedDiamond(db: Database): { a: string; b: string; c: string; d: string } {
  const a = seedFile(db, "A.ts");
  const b = seedFile(db, "B.ts");
  const c = seedFile(db, "C.ts");
  const d = seedFile(db, "D.ts");
  seedEdge(db, b, a);
  seedEdge(db, c, a);
  seedEdge(db, d, b);
  seedEdge(db, d, c);
  return { a, b, c, d };
}

function hasMarker(db: Database): boolean {
  return getMeta(db, REACH_STATE_KEY) !== undefined;
}

// ── F1/F2: exact refresh on update ─────────────────────────────────────────

describe("reach exactness — refresh on update", () => {
  it("F1: a seven-file chain updated at n0 stores the rows a rebuild stores", () => {
    const fixture = createTsFixture(chainFiles());
    try {
      expect(canUseReachTable(fixture.db, 3)).toBe(true);
      writeFile(fixture.file("n0.ts"), "export function f0(): number { return 5; }\n");
      const result = runUpdate(fixture.db, fixture.project(), [fixture.file("n0.ts")], {
        projectRoot: fixture.root,
      });
      expect(result.mode).toBe("incremental");
      expect(reachDump(fixture.db)).toBe(rebuiltReachDump(fixture.db));
      expect(canUseReachTable(fixture.db, 3)).toBe(true);
      expectAffectedParity(fixture.db, fixture.root);
    } finally {
      fixture.cleanup();
    }
  }, 60_000);

  it("F2: removing an import runs incrementally and leaves no stale route", () => {
    const fixture = createTsFixture({
      "a.ts": "export function a(): number { return 1; }\n",
      "b.ts": 'import { a } from "./a";\nexport function b(): number { return a() + 1; }\n',
      "c.ts": 'import { b } from "./b";\nexport function c(): number { return b() + 1; }\n',
      "d.ts": 'import { c } from "./c";\nexport function d(): number { return c() + 1; }\n',
    });
    try {
      writeFile(fixture.file("b.ts"), "export function b(): number { return 2; }\n");
      const result = runUpdate(fixture.db, fixture.project(), [fixture.file("b.ts")], {
        projectRoot: fixture.root,
      });
      expect(result.mode).toBe("incremental");
      expect(reachDump(fixture.db)).toBe(rebuiltReachDump(fixture.db));
      expectAffectedParity(fixture.db, fixture.root);
      const reference = cloneWithoutReach(fixture.db);
      try {
        const out = JSON.parse(affectedOutput(fixture.db, [fixture.file("a.ts")], 3, fixture.root)) as {
          affected: Array<{ path: string }>;
        };
        expect(out.affected.map((entry) => entry.path)).toEqual(
          (JSON.parse(affectedOutput(reference, [fixture.file("a.ts")], 3, fixture.root)) as {
            affected: Array<{ path: string }>;
          }).affected.map((entry) => entry.path),
        );
        expect(out.affected.map((entry) => entry.path)).not.toContain("./c.ts");
        expect(out.affected.map((entry) => entry.path)).not.toContain("./d.ts");
      } finally {
        reference.close();
      }
    } finally {
      fixture.cleanup();
    }
  }, 60_000);

  it("F3: adding an import to a new file runs incrementally and matches a rebuild", () => {
    const fixture = createTsFixture({
      "a.ts": "export function a(): number { return 1; }\n",
      "b.ts": 'import { a } from "./a";\nexport function b(): number { return a() + 1; }\n',
      "c.ts": 'import { b } from "./b";\nexport function c(): number { return b() + 1; }\n',
    });
    try {
      writeFile(fixture.file("e.ts"), "export function e(): number { return 9; }\n");
      writeFile(
        fixture.file("a.ts"),
        'import { e } from "./e";\nexport function a(): number { return e() + 1; }\n',
      );
      const result = runUpdate(fixture.db, fixture.project(), [fixture.file("a.ts"), fixture.file("e.ts")], {
        projectRoot: fixture.root,
      });
      expect(result.mode).toBe("incremental");
      expect(reachDump(fixture.db)).toBe(rebuiltReachDump(fixture.db));
      expectAffectedParity(fixture.db, fixture.root);
    } finally {
      fixture.cleanup();
    }
  }, 60_000);

  it("F4: renaming an exported function matches a rebuild", () => {
    const fixture = createTsFixture({
      "a.ts": "export function a(): number { return 1; }\n",
      "b.ts": 'import { a } from "./a";\nexport function b(): number { return a() + 1; }\n',
      "c.ts": 'import { b } from "./b";\nexport function c(): number { return b() + 1; }\n',
    });
    try {
      writeFile(fixture.file("a.ts"), "export function a2(): number { return 1; }\n");
      const result = runUpdate(fixture.db, fixture.project(), [fixture.file("a.ts")], {
        projectRoot: fixture.root,
      });
      expect(result.mode).toBe("incremental");
      expect(reachDump(fixture.db)).toBe(rebuiltReachDump(fixture.db));
      expectAffectedParity(fixture.db, fixture.root);
    } finally {
      fixture.cleanup();
    }
  }, 60_000);

  /** Persist a hand graph, then reconcile the given file paths with a new snapshot. */
  function reconcileHand(
    nodeIds: string[],
    before: Array<[string, string]>,
    after: Array<[string, string]>,
    reconcile: string[],
    extraNodes: string[] = [],
  ): Database {
    const toNode = (id: string): GraphNode => ({
      id: `file:/h/${id}.ts`, type: "file", name: id, filePath: `/h/${id}.ts`,
    });
    const toEdge = ([source, target]: [string, string]): GraphEdge => ({
      source: `file:/h/${source}.ts`, target: `file:/h/${target}.ts`,
      type: "imports", direction: "forward", weight: 1,
    });
    const db = new Database(":memory:");
    createSchema(db);
    persistGraphFromFiles(db, { nodes: nodeIds.map(toNode), edges: before.map(toEdge) }, []);
    expect(canUseReachTable(db, 3)).toBe(true);
    persistPartialGraph(
      db,
      { nodes: [...nodeIds, ...extraNodes].map(toNode), edges: after.map(toEdge) },
      { reconcileFilePaths: reconcile.map((id) => `/h/${id}.ts`), changedFilePaths: [] },
    );
    return db;
  }

  const chainIds = ["n0", "n1", "n2", "n3", "n4", "n5", "n6"];
  const chainEdges: Array<[string, string]> = chainIds.slice(1).map((id, i) => [id, chainIds[i]]);

  it("F6: removing an edge refreshes unreconciled ancestors (deletion)", () => {
    // d -> c -> b -> a; only b is reconciled and its edge to a disappears.
    const db = reconcileHand(
      ["a", "b", "c", "d"],
      [["b", "a"], ["c", "b"], ["d", "c"]],
      [["c", "b"], ["d", "c"]],
      ["b"],
    );
    try {
      expect(reachDump(db)).toBe(rebuiltReachDump(db));
      expect(canUseReachTable(db, 3)).toBe(true);
      expectAffectedParity(db, "/h");
      const out = JSON.parse(affectedOutput(db, ["/h/a.ts"], 3, "/h")) as { affected: unknown[] };
      expect(out.affected).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("F7: a new edge to a new target reaches unreconciled ancestors (addition)", () => {
    const db = reconcileHand(
      ["a", "b", "c", "d"],
      [["b", "a"], ["c", "b"], ["d", "c"]],
      [["b", "a"], ["c", "b"], ["d", "c"], ["b", "e"]],
      ["b"],
      ["e"],
    );
    try {
      expect(reachDump(db)).toBe(rebuiltReachDump(db));
      expectAffectedParity(db, "/h");
      const out = JSON.parse(affectedOutput(db, ["/h/e.ts"], 3, "/h")) as { affected: Array<{ path: string }> };
      expect(out.affected.map((row) => row.path)).toEqual(["./b.ts", "./c.ts", "./d.ts"]);
    } finally {
      db.close();
    }
  });

  it("F8: a renamed target (edge moves from a to a2) refreshes the ancestors", () => {
    const db = reconcileHand(
      ["a", "b", "c", "d"],
      [["b", "a"], ["c", "b"], ["d", "c"]],
      [["b", "a2"], ["c", "b"], ["d", "c"]],
      ["b"],
      ["a2"],
    );
    try {
      expect(reachDump(db)).toBe(rebuiltReachDump(db));
      expectAffectedParity(db, "/h");
    } finally {
      db.close();
    }
  });

  it("F9: the closure boundary of a seven-file chain updated at n0 equals a full rebuild", () => {
    const db = reconcileHand(chainIds, chainEdges, [...chainEdges, ["n0", "z"]], ["n0"], ["z"]);
    try {
      expect(reachDump(db)).toBe(rebuiltReachDump(db));
      expect(canUseReachTable(db, 3)).toBe(true);
      expectAffectedParity(db, "/h");
      const rows = db.prepare("SELECT source, depth FROM reach WHERE target = 'file:/h/z.ts' ORDER BY source").all() as Array<{
        source: string; depth: number;
      }>;
      expect(rows.map((row) => `${row.source.split("/").pop()}:${row.depth}`)).toEqual([
        "n0.ts:1", "n1.ts:2", "n2.ts:3",
      ]);
    } finally {
      db.close();
    }
  });

  it("F5: randomized bounded updates store the rows a rebuild stores", () => {
    let seed = 20261129;
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const pick = <T,>(items: T[]): T => items[Math.floor(next() * items.length)];
    const types = ["imports", "calls", "references"];
    for (let round = 0; round < 60; round++) {
      const count = 5 + Math.floor(next() * 7);
      const files = Array.from({ length: count }, (_, index) => `/r/f${index}.ts`);
      const nodes: GraphNode[] = files.flatMap((file, index) => {
        const entries: GraphNode[] = [{ id: `file:${file}`, type: "file", name: file, filePath: file }];
        if (next() < 0.5) {
          entries.push({ id: `function:${file}:fn${index}`, type: "function", name: `fn${index}`, filePath: file });
        }
        return entries;
      });
      const randomEdges = (): GraphEdge[] => {
        const seen = new Set<string>();
        const edges: GraphEdge[] = [];
        const total = Math.floor(next() * nodes.length * 1.5);
        for (let i = 0; i < total; i++) {
          const source = pick(nodes);
          const target = pick(nodes);
          if (source.id === target.id && next() < 0.8) continue;
          const type = pick(types) as GraphEdge["type"];
          const key = `${source.id}|${target.id}|${type}`;
          if (seen.has(key)) continue;
          seen.add(key);
          edges.push({ source: source.id, target: target.id, type, direction: "forward", weight: 1 });
        }
        return edges;
      };
      const before = randomEdges();
      const db = new Database(":memory:");
      createSchema(db);
      persistGraphFromFiles(db, { nodes, edges: before }, []);
      const reconcile = new Set(Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(files)));
      const filePathOf = (id: string): string => nodes.find((node) => node.id === id)!.filePath;
      const touches = (edge: GraphEdge): boolean =>
        reconcile.has(filePathOf(edge.source)) || reconcile.has(filePathOf(edge.target));
      const merged = [...before.filter((edge) => !touches(edge)), ...randomEdges().filter(touches)];
      const keys = new Set<string>();
      const after = merged.filter((edge) => {
        const key = `${edge.source}|${edge.target}|${edge.type}`;
        if (keys.has(key)) return false;
        keys.add(key);
        return true;
      });
      persistPartialGraph(db, { nodes, edges: after }, {
        reconcileFilePaths: [...reconcile],
        changedFilePaths: [],
      });
      const reference = new Database(":memory:");
      createSchema(reference);
      persistGraphFromFiles(reference, { nodes, edges: after }, []);
      expect(reachDump(db)).toBe(reachDump(reference));
      expect(canUseReachTable(db, 3)).toBe(canUseReachTable(reference, 3));
      reference.close();
      db.close();
    }
  }, 60_000);
});

// ── F2: depth and self-loop parity ─────────────────────────────────────────

describe("reach exactness — depth, self-loops and diamonds", () => {
  it("G1: a triangle returns only the routes within each requested depth", () => {
    const db = openSeeded();
    try {
      const a = seedFile(db, "A.ts");
      const b = seedFile(db, "B.ts");
      const c = seedFile(db, "C.ts");
      seedEdge(db, c, a);
      seedEdge(db, c, b);
      seedEdge(db, b, a);
      buildReachTable(db);
      expect(canUseReachTable(db, 3)).toBe(true);
      expectAffectedParity(db);
      const depthOne = JSON.parse(affectedOutput(db, [`${ROOT}/A.ts`], 1)) as {
        affected: Array<{ path: string; paths: string[][] }>;
      };
      const entry = depthOne.affected.find((row) => row.path === "./C.ts");
      expect(entry?.paths).toEqual([[a, c]]);
    } finally {
      db.close();
    }
  });

  it("G2: self-loops on files answer from the BFS and match it", () => {
    const db = openSeeded();
    try {
      const a = seedFile(db, "A.ts");
      const b = seedFile(db, "B.ts");
      seedEdge(db, a, a);
      seedEdge(db, b, a);
      buildReachTable(db);
      expectAffectedParity(db);
      expectImpactParity(db);
      const parsed = JSON.parse(affectedOutput(db, [`${ROOT}/A.ts`], 3)) as {
        affected: Array<{ path: string; paths: string[][] }>;
      };
      expect(parsed.affected.map((row) => row.path)).toContain("./A.ts");
      expect(canUseReachTable(db, 3)).toBe(false);
    } finally {
      db.close();
    }
  });

  it("G3: a recursive function self-loop matches the BFS", () => {
    const db = openSeeded();
    try {
      const fileA = seedFile(db, "A.ts");
      const fileB = seedFile(db, "B.ts");
      db.prepare("INSERT INTO nodes (id, type, name, file_path) VALUES (?, 'function', 'rec', ?)")
        .run(`function:${ROOT}/A.ts:rec`, `${ROOT}/A.ts`);
      seedEdge(db, `function:${ROOT}/A.ts:rec`, `function:${ROOT}/A.ts:rec`, "calls");
      seedEdge(db, fileB, `function:${ROOT}/A.ts:rec`, "calls");
      seedEdge(db, fileA, fileB);
      buildReachTable(db);
      // A function self-loop is exact in the table, so the reach path stays active.
      expect(canUseReachTable(db, 3)).toBe(true);
      expectAffectedParity(db);
    } finally {
      db.close();
    }
  });

  it("G4: a diamond and a seven-node chain match the BFS at depths 1 to 3", () => {
    const db = openSeeded();
    try {
      seedDiamond(db);
      const chain = Array.from({ length: 7 }, (_, index) => seedFile(db, `N${index}.ts`));
      for (let i = 1; i < chain.length; i++) seedEdge(db, chain[i], chain[i - 1]);
      buildReachTable(db);
      expectAffectedParity(db);
      expectImpactParity(db);
    } finally {
      db.close();
    }
  });

  it("G5: randomized graphs with cycles and self-loops match the BFS", () => {
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const types = ["imports", "calls", "references", "renders", "uses_hook"];
    let reachRounds = 0;
    for (let round = 0; round < 80; round++) {
      const db = openSeeded();
      try {
        const count = 3 + Math.floor(next() * 5);
        const ids: string[] = [];
        for (let i = 0; i < count; i++) {
          ids.push(seedFile(db, `F${i}.ts`));
          if (next() < 0.6) {
            const fnId = `function:${ROOT}/F${i}.ts:fn${i}`;
            db.prepare("INSERT INTO nodes (id, type, name, file_path) VALUES (?, 'function', ?, ?)")
              .run(fnId, `fn${i}`, `${ROOT}/F${i}.ts`);
            ids.push(fnId);
          }
        }
        const total = Math.floor(next() * ids.length * 2.2);
        for (let i = 0; i < total; i++) {
          const source = ids[Math.floor(next() * ids.length)];
          const target = ids[Math.floor(next() * ids.length)];
          if (source === target && next() < 0.5) continue;
          seedEdge(db, source, target, types[Math.floor(next() * types.length)]);
        }
        buildReachTable(db);
        if (canUseReachTable(db, 3)) reachRounds++;
        expectAffectedParity(db);
      } finally {
        db.close();
      }
    }
    // The comparison must exercise the reach path, not only the BFS fallback.
    expect(reachRounds).toBeGreaterThan(40);
  }, 120_000);
});

// ── F3/F4: trust and migration ─────────────────────────────────────────────

describe("reach exactness — validity marker", () => {
  function legacyDiamond(): { db: Database; d: string } {
    const db = openSeeded();
    const { a, b, c, d } = seedDiamond(db);
    db.exec("DROP TABLE reach");
    db.exec(
      "CREATE TABLE reach (source TEXT NOT NULL, target TEXT NOT NULL, depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 3), PRIMARY KEY (source, target))",
    );
    db.exec(
      "INSERT INTO reach (source, target, depth) VALUES " +
        `('${b}', '${a}', 1), ('${c}', '${a}', 1), ('${d}', '${b}', 1), ('${d}', '${c}', 1), ('${d}', '${a}', 2)`,
    );
    return { db, d };
  }

  it("H1: a legacy table without the marker is never read, and an unrelated update rebuilds it", () => {
    const { db } = legacyDiamond();
    try {
      // Before migration: BFS parity (two provenance paths for D.ts).
      expectAffectedParity(db);
      const before = JSON.parse(affectedOutput(db, [`${ROOT}/A.ts`], 3)) as {
        affected: Array<{ path: string; paths: string[][] }>;
      };
      expect(before.affected.find((row) => row.path === "./D.ts")?.paths.length).toBe(2);

      // createSchema adds the missing column but must not make the table trusted.
      createSchema(db);
      const columns = db.prepare("PRAGMA table_info(reach)").all() as Array<{ name: string }>;
      expect(columns.some((column) => column.name === "extra_paths")).toBe(true);
      expect(canUseReachTable(db, 3)).toBe(false);
      expectAffectedParity(db);

      // An unrelated bounded update rebuilds the complete table once.
      const unrelated = seedFile(db, "Z.ts");
      persistPartialGraph(
        db,
        {
          nodes: [{ id: unrelated, type: "file", name: "Z.ts", filePath: `${ROOT}/Z.ts` }],
          edges: [],
        },
        { reconcileFilePaths: [`${ROOT}/Z.ts`], changedFilePaths: [] },
      );
      expect(canUseReachTable(db, 3)).toBe(true);
      expect(reachDump(db)).toBe(rebuiltReachDump(db));
      expectAffectedParity(db);
    } finally {
      db.close();
    }
  });

  it("H2: a partial table is never read", () => {
    const db = openSeeded();
    try {
      const { d } = seedDiamond(db);
      buildReachTable(db);
      expect(canUseReachTable(db, 3)).toBe(true);
      db.prepare("DELETE FROM reach WHERE source = ?").run(d);
      expect(canUseReachTable(db, 3)).toBe(false);
      expectAffectedParity(db);
      const out = JSON.parse(affectedOutput(db, [`${ROOT}/A.ts`], 3)) as { affected: Array<{ path: string }> };
      expect(out.affected.map((row) => row.path)).toContain("./D.ts");
    } finally {
      db.close();
    }
  });

  it("H3: inconsistent stored routes fall back to the BFS and never invent a path", () => {
    const db = openSeeded();
    try {
      const chain = Array.from({ length: 4 }, (_, index) => seedFile(db, `N${index}.ts`));
      for (let i = 1; i < chain.length; i++) seedEdge(db, chain[i], chain[i - 1]);
      buildReachTable(db);
      // Swap the depth-1 row N1 -> N0 for an unrelated pair. Every total stays the
      // same, so only the missing hop of the stored route N2 -> N1 -> N0 shows it.
      db.prepare("UPDATE reach SET target = ? WHERE source = ? AND target = ? AND depth = 1")
        .run(chain[3], chain[1], chain[0]);
      expect(canUseReachTable(db, 3)).toBe(true);
      const reference = cloneWithoutReach(db);
      try {
        expect(affectedOutput(db, [`${ROOT}/N0.ts`], 3)).toBe(affectedOutput(reference, [`${ROOT}/N0.ts`], 3));
        const out = JSON.parse(affectedOutput(db, [`${ROOT}/N0.ts`], 3)) as {
          affected: Array<{ path: string; paths: string[][] }>;
        };
        const entry = out.affected.find((row) => row.path === "./N2.ts");
        expect(entry?.paths).toEqual([[chain[0], chain[1], chain[2]]]);
      } finally {
        reference.close();
      }
    } finally {
      db.close();
    }
  });

  it("H4: the marker is written by a build and cleared by every mutation that skips a refresh", () => {
    const db = openSeeded();
    try {
      seedDiamond(db);
      expect(hasMarker(db)).toBe(false);
      buildReachTable(db);
      expect(hasMarker(db)).toBe(true);
      expect(canUseReachTable(db, 3)).toBe(true);
      deleteFileData(db, `${ROOT}/D.ts`);
      expect(hasMarker(db)).toBe(false);
      expect(canUseReachTable(db, 3)).toBe(false);
      expectAffectedParity(db);
    } finally {
      db.close();
    }
  });

  it("H5: a marker written by a scan survives a full persist and matches a rebuild", () => {
    const db = new Database(":memory:");
    try {
      createSchema(db);
      const nodes: GraphNode[] = ["a", "b", "c"].map((name) => ({
        id: `file:/p/${name}.ts`, type: "file", name, filePath: `/p/${name}.ts`,
      }));
      const edges: GraphEdge[] = [
        { source: nodes[1].id, target: nodes[0].id, type: "imports", direction: "forward", weight: 1 },
        { source: nodes[2].id, target: nodes[1].id, type: "imports", direction: "forward", weight: 1 },
      ];
      persistGraphFromFiles(db, { nodes, edges }, []);
      expect(hasMarker(db)).toBe(true);
      expect(canUseReachTable(db, 3)).toBe(true);
      expect(reachDump(db)).toBe(rebuiltReachDump(db));
    } finally {
      db.close();
    }
  });
});

// ── F5: impact never fabricates relationships ─────────────────────────────

describe("reach exactness — impact", () => {
  it("I1: impact reports no relationship once the edges are deleted", () => {
    const db = openSeeded();
    try {
      const a = seedFile(db, "A.ts");
      const b = seedFile(db, "B.ts");
      const c = seedFile(db, "C.ts");
      seedEdge(db, b, a);
      seedEdge(db, c, b);
      buildReachTable(db);
      const before = JSON.parse(impactOutput(db, `${ROOT}/C.ts`, 3)) as { relationships: unknown[] };
      expect(before.relationships.length).toBeGreaterThan(0);

      db.exec("DELETE FROM edges");
      const after = JSON.parse(impactOutput(db, `${ROOT}/C.ts`, 3)) as {
        relationships: Array<{ edgeType: string }>;
      };
      expect(after.relationships).toEqual([]);
      for (const relationship of after.relationships) {
        expect(relationship.edgeType).not.toBe("depends_on");
      }
    } finally {
      db.close();
    }
  });

  it("I2: impact output does not depend on the reach table", () => {
    const db = openSeeded();
    try {
      seedDiamond(db);
      const chain = Array.from({ length: 5 }, (_, index) => seedFile(db, `N${index}.ts`));
      for (let i = 1; i < chain.length; i++) seedEdge(db, chain[i], chain[i - 1], i % 2 ? "imports" : "calls");
      buildReachTable(db);
      const withTable = fileNodePaths(db).map((file) => impactOutput(db, file, 3));
      db.exec("DROP TABLE reach");
      const withoutTable = fileNodePaths(db).map((file) => impactOutput(db, file, 3));
      expect(withTable).toEqual(withoutTable);
    } finally {
      db.close();
    }
  });

  it("I3: impact keeps real edge types and directions on a mixed graph", () => {
    const db = openSeeded();
    try {
      const a = seedFile(db, "A.ts");
      const b = seedFile(db, "B.ts");
      const c = seedFile(db, "C.ts");
      seedEdge(db, b, a, "calls");
      seedEdge(db, c, b, "imports");
      seedEdge(db, a, c, "references");
      buildReachTable(db);
      const parsed = JSON.parse(impactOutput(db, `${ROOT}/A.ts`, 3)) as {
        relationships: Array<{ edgeType: string }>;
      };
      expect(parsed.relationships.every((row) => ["calls", "imports", "references"].includes(row.edgeType))).toBe(true);
      expectImpactParity(db);
    } finally {
      db.close();
    }
  });
});

// ── Existing fixtures: full normalized parity ──────────────────────────────

describe("reach exactness — existing fixtures", () => {
  it("J1: the scanned base/mid/top fixture matches the BFS for affected and impact", () => {
    const fixture = createTsFixture({
      "base.ts": "export function base(): number { return 1; }\n",
      "mid.ts": 'import { base } from "./base";\nexport function mid(): number { return base() + 1; }\n',
      "top.ts": 'import { mid } from "./mid";\nexport function top(): number { return mid() + 1; }\n',
      "iso.ts": "export function iso(): number { return 2; }\n",
      "iso2.ts": 'import { iso } from "./iso";\nexport function iso2(): number { return iso() + 2; }\n',
    });
    try {
      expect(canUseReachTable(fixture.db, 3)).toBe(true);
      expectAffectedParity(fixture.db, fixture.root);
      expectImpactParity(fixture.db, fixture.root);
    } finally {
      fixture.cleanup();
    }
  }, 60_000);

  it("J2: the affected.test.ts fixture matches the BFS for affected and impact", () => {
    const db = new Database(":memory:");
    try {
      createSchema(db);
      setMeta(db, "project_root", "/project");
      const project = "/project";
      db.exec(`INSERT INTO nodes (id, type, name, file_path, package_id) VALUES
        ('file:${project}/src/auth.ts', 'file', 'auth.ts', '${project}/src/auth.ts', 'src'),
        ('file:${project}/src/userService.ts', 'file', 'userService.ts', '${project}/src/userService.ts', 'src'),
        ('file:${project}/src/UserProfile.tsx', 'file', 'UserProfile.tsx', '${project}/src/UserProfile.tsx', 'src'),
        ('function:${project}/src/auth.ts:authenticate', 'function', 'authenticate', '${project}/src/auth.ts', 'src'),
        ('function:${project}/src/userService.ts:getUser', 'function', 'getUser', '${project}/src/userService.ts', 'src'),
        ('function:${project}/src/UserProfile.tsx:UserProfile', 'function', 'UserProfile', '${project}/src/UserProfile.tsx', 'src')`);
      db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
        ('file:${project}/src/userService.ts', 'file:${project}/src/auth.ts', 'imports', 'forward', 1),
        ('file:${project}/src/UserProfile.tsx', 'file:${project}/src/userService.ts', 'imports', 'forward', 1),
        ('function:${project}/src/userService.ts:getUser', 'function:${project}/src/auth.ts:authenticate', 'calls', 'forward', 1),
        ('function:${project}/src/UserProfile.tsx:UserProfile', 'function:${project}/src/userService.ts:getUser', 'uses_hook', 'forward', 1)`);
      buildReachTable(db);
      expect(canUseReachTable(db, 3)).toBe(true);
      expectAffectedParity(db, project);
      expectImpactParity(db, project);
    } finally {
      db.close();
    }
  });
});
