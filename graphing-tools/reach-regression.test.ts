import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { createSchema } from "./schema";
import { setMeta } from "./meta";
import { buildReachTable } from "./reach";
import { runAffected } from "./affected";
import { runImpact } from "./impact";
import { ExitCode } from "./contract";

/**
 * Green remediation regression tests — reach path output must equal the
 * BFS output byte for byte on a fresh database.
 *
 * Each test builds the same hand-seeded graph twice: once with the reach
 * table (read path under test) and once with the table dropped (reference
 * BFS). The fixtures pin the two classes that diverged on the
 * reading-advantage-monorepo graph: multi-route pairs (one entry with
 * several provenance paths) and relationship truncation order. They fail
 * on the pre-fix behavior, which reported one deterministic path per
 * pair and visited impact currents in reach order.
 *
 * Only APIs that predate the fix are used, so the file also runs (and
 * fails on assertions) against the unfixed implementation.
 */

const ROOT = "/hand";

function seedFile(db: Database, name: string): string {
  const id = `file:${ROOT}/${name}`;
  db.exec(
    `INSERT INTO nodes (id, type, name, file_path) VALUES ('${id}', 'file', '${name}', '${ROOT}/${name}')`
  );
  return id;
}

function seedEdge(db: Database, source: string, target: string, type = "imports"): void {
  db.exec(
    `INSERT INTO edges (source, target, type, direction, weight) VALUES ('${source}', '${target}', '${type}', 'forward', 1)`
  );
}

function openSeeded(): Database {
  const db = new Database(":memory:");
  createSchema(db);
  setMeta(db, "project_root", ROOT);
  return db;
}

/** Clone a hand-seeded database without the reach table (reference BFS). */
function withoutReach(db: Database): Database {
  const clone = new Database(":memory:");
  const dump = {
    nodes: db.prepare("SELECT id, type, name, file_path FROM nodes").all(),
    edges: db.prepare("SELECT source, target, type, direction, weight FROM edges").all(),
  };
  createSchema(clone);
  setMeta(clone, "project_root", ROOT);
  const insertNode = clone.prepare(
    "INSERT INTO nodes (id, type, name, file_path) VALUES (?, ?, ?, ?)"
  );
  for (const row of dump.nodes as Array<{ id: string; type: string; name: string; file_path: string }>) {
    insertNode.run(row.id, row.type, row.name, row.file_path);
  }
  const insertEdge = clone.prepare(
    "INSERT INTO edges (source, target, type, direction, weight) VALUES (?, ?, ?, ?, ?)"
  );
  for (const row of dump.edges as Array<{ source: string; target: string; type: string; direction: string; weight: number }>) {
    insertEdge.run(row.source, row.target, row.type, row.direction, row.weight);
  }
  clone.exec("DROP TABLE IF EXISTS reach");
  return clone;
}

function affectedJson(db: Database, files: string[]): string {
  const result = runAffected(db, files, { json: true, projectRoot: ROOT });
  expect(result.exitCode).toBe(ExitCode.Success);
  const parsed = JSON.parse(result.output) as { freshness?: { checkedAt?: number } };
  delete parsed.freshness?.checkedAt;
  return JSON.stringify(parsed);
}

describe("reach regression — output equals the BFS", () => {
  it("reports every provenance path of a multi-route pair in BFS order", () => {
    const db = openSeeded();
    try {
      const a = seedFile(db, "A.ts");
      const b = seedFile(db, "B.ts");
      const c = seedFile(db, "C.ts");
      const d = seedFile(db, "D.ts");
      seedEdge(db, b, a);
      seedEdge(db, c, a);
      seedEdge(db, d, b);
      seedEdge(db, d, c);
      buildReachTable(db);

      const bfs = withoutReach(db);
      try {
        const reachOutput = affectedJson(db, [`${ROOT}/A.ts`]);
        const bfsOutput = affectedJson(bfs, [`${ROOT}/A.ts`]);
        expect(reachOutput).toBe(bfsOutput);
        const parsed = JSON.parse(reachOutput) as {
          affected: Array<{ path: string; paths: string[][] }>;
        };
        const entry = parsed.affected.find((row) => row.path === "./D.ts");
        expect(entry).toBeDefined();
        expect(entry?.paths.length).toBe(2);
      } finally {
        bfs.close();
      }
    } finally {
      db.close();
    }
  });

  it("reports a changed file that reaches itself through a cycle", () => {
    const db = openSeeded();
    try {
      const x = seedFile(db, "X.ts");
      const y = seedFile(db, "Y.ts");
      seedEdge(db, x, y);
      seedEdge(db, y, x);
      buildReachTable(db);

      const bfs = withoutReach(db);
      try {
        const reachOutput = affectedJson(db, [`${ROOT}/X.ts`]);
        const bfsOutput = affectedJson(bfs, [`${ROOT}/X.ts`]);
        expect(reachOutput).toBe(bfsOutput);
        const parsed = JSON.parse(reachOutput) as {
          affected: Array<{ path: string; paths: string[][] }>;
        };
        const self = parsed.affected.find((row) => row.path === "./X.ts");
        expect(self).toBeDefined();
        expect(self?.paths).toContainEqual([`file:${ROOT}/X.ts`, `file:${ROOT}/Y.ts`, `file:${ROOT}/X.ts`]);
      } finally {
        bfs.close();
      }
    } finally {
      db.close();
    }
  });

  it("keeps impact relationship order under the fanout cap", () => {
    const db = openSeeded();
    try {
      const root = seedFile(db, "R.ts");
      for (let i = 0; i < 60; i++) {
        const f = seedFile(db, `F${i}.ts`);
        seedEdge(db, f, root, i % 2 === 0 ? "imports" : "calls");
      }
      buildReachTable(db);

      const bfs = withoutReach(db);
      try {
        const options = { json: true, projectRoot: ROOT };
        const reachResult = runImpact(db, `${ROOT}/R.ts`, options);
        const bfsResult = runImpact(bfs, `${ROOT}/R.ts`, options);
        expect(reachResult.exitCode).toBe(ExitCode.Success);
        const strip = (output: string): string => {
          const parsed = JSON.parse(output) as { freshness?: { checkedAt?: number } };
          delete parsed.freshness?.checkedAt;
          return JSON.stringify(parsed);
        };
        expect(strip(reachResult.output)).toBe(strip(bfsResult.output));
        const parsed = JSON.parse(reachResult.output) as {
          relationships: unknown[];
          truncated: boolean;
        };
        expect(parsed.relationships.length).toBe(50);
        expect(parsed.truncated).toBe(true);
      } finally {
        bfs.close();
      }
    } finally {
      db.close();
    }
  });

  it("never reads a reach table that predates extra_paths and matches the BFS before and after migration", () => {
    const db = openSeeded();
    try {
      const a = seedFile(db, "A.ts");
      const b = seedFile(db, "B.ts");
      const c = seedFile(db, "C.ts");
      const d = seedFile(db, "D.ts");
      seedEdge(db, b, a);
      seedEdge(db, c, a);
      seedEdge(db, d, b);
      seedEdge(db, d, c);
      // Simulate an old database: reach rows without the extra_paths column.
      db.exec("DROP TABLE IF EXISTS reach");
      db.exec(
        "CREATE TABLE reach (source TEXT NOT NULL, target TEXT NOT NULL, depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 3), PRIMARY KEY (source, target))"
      );
      db.exec(
        "INSERT INTO reach (source, target, depth) VALUES " +
          `('${b}', '${a}', 1), ('${c}', '${a}', 1), ('${d}', '${b}', 1), ('${d}', '${c}', 1), ('${d}', '${a}', 2)`
      );

      // A table without the validity marker is never read, so the answer is already
      // the BFS answer before the migration: two provenance paths for D.ts.
      const bfsBefore = withoutReach(db);
      try {
        const before = affectedJson(db, [`${ROOT}/A.ts`]);
        expect(before).toBe(affectedJson(bfsBefore, [`${ROOT}/A.ts`]));
        const beforeEntry = (JSON.parse(before) as {
          affected: Array<{ path: string; paths: string[][] }>;
        }).affected.find((row) => row.path === "./D.ts");
        expect(beforeEntry?.paths.length).toBe(2);
      } finally {
        bfsBefore.close();
      }

      buildReachTable(db);
      const columns = db.prepare("PRAGMA table_info(reach)").all() as Array<{ name: string }>;
      expect(columns.some((column) => column.name === "extra_paths")).toBe(true);

      const bfs = withoutReach(db);
      try {
        expect(affectedJson(db, [`${ROOT}/A.ts`])).toBe(affectedJson(bfs, [`${ROOT}/A.ts`]));
      } finally {
        bfs.close();
      }
    } finally {
      db.close();
    }
  });
});
