import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { runQuery, formatTable, formatJson } from "./query";
import { createSchema } from "./schema";
import { setMeta } from "./meta";
import { buildReachTable } from "./reach";

describe("runQuery", () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(":memory:");
    createSchema(db);
    db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
      ('n1', 'file', 'a.ts', '/src/a.ts'),
      ('n2', 'function', 'foo', '/src/a.ts')`);
  });

  afterEach(() => {
    db.close();
  });

  it("executes valid SQL and returns columns + rows", () => {
    const result = runQuery(db, "SELECT id, name FROM nodes WHERE type = 'file'");
    expect(result.columns).toEqual(["id", "name"]);
    expect(result.rows).toEqual([["n1", "a.ts"]]);
  });

  it("returns empty result for no matches", () => {
    const result = runQuery(db, "SELECT * FROM nodes WHERE name = 'nonexistent'");
    expect(result.columns).toEqual([]);
    expect(result.rows).toEqual([]);
  });

  it("handles multiple rows", () => {
    const result = runQuery(db, "SELECT id FROM nodes ORDER BY id");
    expect(result.rows.length).toBe(2);
  });
});

describe("formatTable", () => {
  it("formats results as a table", () => {
    const output = formatTable(
      ["id", "name"],
      [
        ["n1", "a.ts"],
        ["n2", "b.ts"],
      ]
    );
    expect(output).toContain("id | name");
    expect(output).toContain("n1 | a.ts");
    expect(output).toContain("n2 | b.ts");
  });

  it("handles empty results", () => {
    expect(formatTable([], [])).toBe("(no results)");
  });

  it("displays NULL for null values", () => {
    const output = formatTable(["name", "summary"], [["foo", null]]);
    expect(output).toContain("foo");
    expect(output).toContain("NULL");
  });
});

describe("formatJson", () => {
  it("formats results as JSON", () => {
    const output = formatJson(
      ["id", "name"],
      [["n1", "a.ts"]]
    );
    const parsed = JSON.parse(output);
    expect(parsed).toEqual([{ id: "n1", name: "a.ts" }]);
  });
});

describe("query CLI", () => {
  it("rejects SQL writes and leaves the edges and reach_state unchanged", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-query-cli-"));
    const dbPath = path.join(dir, "graph.db");
    let edgesBefore = 0;
    let markerBefore: string | undefined;

    try {
      const db = new Database(dbPath);
      try {
        createSchema(db);
        setMeta(db, "project_root", dir);
        db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
          ('file:a.ts', 'file', 'a.ts', '/src/a.ts'),
          ('file:b.ts', 'file', 'b.ts', '/src/b.ts'),
          ('file:c.ts', 'file', 'c.ts', '/src/c.ts')`);
        db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
          ('file:b.ts', 'file:a.ts', 'imports', 'forward', 1),
          ('file:c.ts', 'file:b.ts', 'imports', 'forward', 1)`);
        buildReachTable(db);
        edgesBefore = (db.query("SELECT COUNT(*) AS n FROM edges").get() as { n: number }).n;
        markerBefore = (db.query("SELECT value FROM meta WHERE key = 'reach_state'").get() as { value: string } | undefined)?.value;
      } finally {
        db.close();
      }
      expect(edgesBefore).toBe(2);
      expect(markerBefore).toBeDefined();

      const proc = Bun.spawn(
        ["bun", "graphing-tools/repo-graph.ts", "query", dbPath, "DELETE FROM edges"],
        { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" }
      );
      const stderr = await new Response(proc.stderr).text();
      const exitCode = await proc.exited;
      expect(exitCode).not.toBe(0);
      expect(stderr.toLowerCase()).toContain("readonly");

      const verify = new Database(dbPath, { readonly: true });
      try {
        const edgesAfter = (verify.query("SELECT COUNT(*) AS n FROM edges").get() as { n: number }).n;
        const markerAfter = (verify.query("SELECT value FROM meta WHERE key = 'reach_state'").get() as { value: string } | undefined)?.value;
        expect(edgesAfter).toBe(edgesBefore);
        expect(markerAfter).toBe(markerBefore);
      } finally {
        verify.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
