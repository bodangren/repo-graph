import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { createSchema } from "./schema";
import { persistGraphFromFiles, persistPartialGraph } from "./persistence";
import type { GraphEdge, GraphNode } from "./contract";

/**
 * Green tests for the bounded reconciliation of edges that point into a
 * reconciled node.
 *
 * A bounded scan cannot see the files beyond the reverse-depth budget. The
 * stored edge of such a file stays, because its source file still owns the
 * edge and the reconciled node id does not change. A scanned source file makes
 * the snapshot authoritative, so its stored edge is replaced by the snapshot.
 */

const ROOT = "/edge";

function fileNode(name: string): GraphNode {
  return { id: `file:${ROOT}/${name}`, type: "file", name, filePath: `${ROOT}/${name}` };
}

function symbolNode(name: string, symbol: string): GraphNode {
  return {
    id: `function:${ROOT}/${name}:${symbol}`,
    type: "function",
    name: symbol,
    filePath: `${ROOT}/${name}`,
  };
}

function edge(source: GraphNode, target: GraphNode, type: GraphEdge["type"] = "imports"): GraphEdge {
  return { source: source.id, target: target.id, type, direction: "forward", weight: 1 };
}

function openSeeded(nodes: GraphNode[], edges: GraphEdge[]): Database {
  const db = new Database(":memory:");
  createSchema(db);
  persistGraphFromFiles(db, { nodes, edges }, []);
  return db;
}

function edgeRows(db: Database): string[] {
  return (db.prepare(
    "SELECT source, target, type, direction FROM edges ORDER BY source, target, type, direction",
  ).all() as Array<Record<string, unknown>>).map((row) => JSON.stringify(row));
}

describe("bounded reconciliation of edges into reconciled nodes", () => {
  it("keeps the edge of a source file that the bounded scan did not scan", () => {
    const target = fileNode("target.ts");
    const source = fileNode("source.ts");
    const db = openSeeded([target, source], [edge(source, target)]);
    try {
      persistPartialGraph(db, { nodes: [target], edges: [] }, {
        reconcileFilePaths: [`${ROOT}/target.ts`],
        changedFilePaths: [],
      });
      expect(edgeRows(db)).toEqual([
        JSON.stringify({
          source: source.id,
          target: target.id,
          type: "imports",
          direction: "forward",
        }),
      ]);
    } finally {
      db.close();
    }
  });

  it("replaces the edge of a source file that the bounded scan did scan", () => {
    const target = fileNode("target.ts");
    const source = fileNode("source.ts");
    const db = openSeeded([target, source], [edge(source, target)]);
    try {
      persistPartialGraph(db, { nodes: [target, source], edges: [] }, {
        reconcileFilePaths: [`${ROOT}/target.ts`],
        changedFilePaths: [],
      });
      expect(edgeRows(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("stores the scanned edge once when the snapshot keeps it", () => {
    const target = fileNode("target.ts");
    const source = fileNode("source.ts");
    const db = openSeeded([target, source], [edge(source, target)]);
    try {
      persistPartialGraph(db, { nodes: [target, source], edges: [edge(source, target)] }, {
        reconcileFilePaths: [`${ROOT}/target.ts`],
        changedFilePaths: [],
      });
      expect(edgeRows(db)).toEqual([
        JSON.stringify({
          source: source.id,
          target: target.id,
          type: "imports",
          direction: "forward",
        }),
      ]);
    } finally {
      db.close();
    }
  });

  it("drops the edges that point into a reconciled symbol that no longer exists", () => {
    const target = fileNode("target.ts");
    const symbol = symbolNode("target.ts", "gone");
    const source = fileNode("source.ts");
    const db = openSeeded([target, symbol, source], [
      edge(source, target),
      edge(source, symbol, "calls"),
    ]);
    try {
      persistPartialGraph(db, { nodes: [target], edges: [] }, {
        reconcileFilePaths: [`${ROOT}/target.ts`],
        changedFilePaths: [],
      });
      expect(edgeRows(db)).toEqual([
        JSON.stringify({
          source: source.id,
          target: target.id,
          type: "imports",
          direction: "forward",
        }),
      ]);
    } finally {
      db.close();
    }
  });
});
