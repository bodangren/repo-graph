import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "fs";
import type { ExportSelectOptions, ExportSelection } from "./contract";
import {
  EMPTY_NOTE,
  buildG1,
  buildG2,
  byteCompare,
  cleanupDir,
  droppedNoteText,
  importModule,
  isByteSorted,
  makeBareDb,
  makeChainDb,
  makeScratchDir,
  makeSyntheticDb,
  makeTinyScanProject,
  oracleEdgeCounts,
  parseDroppedNote,
  placeholderIds,
  stripComments,
  type ExportTriple,
  type G1Fixture,
  type G2Fixture,
  type TinyScanFixture,
} from "./export-fixtures.test";

/**
 * Phase 1 Red — failing tests for the shared export filter engine (EF-0
 * to EF-14).
 *
 * Track: graph_visualization_export_20260528. Strategy: test-strategy.md
 * section 8. Every test except EF-0 fails at Red because
 * `graphing-tools/export-filter.ts` does not exist yet: the dynamic import
 * throws `Cannot find module`, and `loadEngine` rethrows it with the Red
 * reason. EF-0 passes at Red by design: it checks the fixture (real
 * SQLite, `createSchema` plus inserts) without touching the engine.
 *
 * Contract names Green must follow (strategy section 6.2):
 *   `selectExportGraph(db, options)` never prints, never exits, and never
 *   throws for no match, ambiguity, or an empty result. It returns
 *   `{ kind: "ok"; graph; notes }`, `{ kind: "none"; query }`, or
 *   `{ kind: "ambiguous"; query; candidates }` with `filePath`
 *   project-relative. Notes run in order: the depth note, then
 *   `Dropped edges: dangling=<n>, filtered=<m>`, then the empty note.
 *   Counts come from labeled parses (A3), never a bare digit search.
 *   Ordering checks use the UTF-8 byte comparator, never a default sort.
 *
 * Dynamic imports use a non-literal specifier, so `bun run typecheck`
 * stays green at Red (strategy section 7.3).
 */

/** Typed `selectExportGraph` behind the missing module. */
type SelectExportGraph = (db: Database, options: ExportSelectOptions) => ExportSelection;

/**
 * Load the engine or fail for the stated Red reason.
 *
 * @returns The typed `selectExportGraph` function.
 */
async function loadEngine(): Promise<SelectExportGraph> {
  let mod: Record<string, unknown>;
  try {
    mod = await importModule("export-filter");
  } catch (err) {
    throw new Error(
      `Red: graphing-tools/export-filter.ts is absent: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (typeof mod["selectExportGraph"] !== "function") {
    throw new Error("Red: graphing-tools/export-filter.ts has no selectExportGraph export");
  }
  return mod["selectExportGraph"] as SelectExportGraph;
}

/** Byte-order key of one edge triple. */
function tripleKey(t: ExportTriple): string {
  return `${t.source}\n${t.target}\n${t.type}`;
}

/** Assert one triple list runs in (source, target, type) byte order. */
function expectTripleOrder(edges: ExportTriple[]): void {
  const keys = edges.map(tripleKey);
  expect(keys).toEqual([...keys].sort(byteCompare));
}

/** Assert one triple list holds exactly the expected set. */
function expectTripleSet(edges: ExportTriple[], expected: ExportTriple[]): void {
  expect(new Set(edges.map(tripleKey))).toEqual(new Set(expected.map(tripleKey)));
}

let g1: G1Fixture;
let g1NoRoot: G1Fixture;
let g2: G2Fixture;
let chainPath: string;
let barePath: string;
let synthPath: string;
let tiny: TinyScanFixture;
const scratchDirs: string[] = [];

beforeAll(async () => {
  const d1 = makeScratchDir();
  scratchDirs.push(d1);
  g1 = buildG1(d1);
  const d2 = makeScratchDir();
  scratchDirs.push(d2);
  g1NoRoot = buildG1(d2, false);
  const d3 = makeScratchDir();
  scratchDirs.push(d3);
  g2 = buildG2(d3);
  const d4 = makeScratchDir();
  scratchDirs.push(d4);
  chainPath = makeChainDb(d4);
  const d5 = makeScratchDir();
  scratchDirs.push(d5);
  barePath = makeBareDb(d5);
  const d6 = makeScratchDir();
  scratchDirs.push(d6);
  synthPath = makeSyntheticDb(d6, { nodes: 10000, edges: 13000 });
  tiny = await makeTinyScanProject();
  scratchDirs.push(tiny.base);
}, 120_000);

afterAll(() => {
  while (scratchDirs.length > 0) cleanupDir(scratchDirs.pop() as string);
});

/** Open a fixture database read-only. */
function openDb(path: string): Database {
  return new Database(path, { readonly: true });
}

describe("EF-0 fixture control", () => {
  it("EF-0 G1 holds 15 nodes and 13 edge rows", () => {
    const db = openDb(g1.dbPath);
    try {
      const nodes = (db.query("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c;
      const rows = (db.query("SELECT COUNT(*) AS c FROM edges").get() as { c: number }).c;
      expect(nodes).toBe(15);
      expect(rows).toBe(13);
    } finally {
      db.close();
    }
  });

  it("EF-0 three nodes carry the unresolved tag", () => {
    const db = openDb(g1.dbPath);
    try {
      expect(placeholderIds(db)).toEqual(new Set([g1.ids["P1"], g1.ids["P2"], g1.ids["P3"]]));
    } finally {
      db.close();
    }
  });

  it("EF-0 e1 has two rows and the imports targets have no node row", () => {
    const db = openDb(g1.dbPath);
    try {
      const e1 = (
        db
          .query("SELECT COUNT(*) AS c FROM edges WHERE source = ? AND target = ? AND type = 'calls'")
          .get(g1.ids["N2"], g1.ids["N3"]) as { c: number }
      ).c;
      expect(e1).toBe(2);
      const danglingImports = (
        db
          .query(
            "SELECT COUNT(*) AS c FROM edges e LEFT JOIN nodes n ON n.id = e.target WHERE e.source = ? AND e.type = 'imports' AND n.id IS NULL",
          )
          .get(g1.ids["N1"]) as { c: number }
      ).c;
      expect(danglingImports).toBe(2);
    } finally {
      db.close();
    }
  });

  it("EF-0 e8 stores direction backward", () => {
    const db = openDb(g1.dbPath);
    try {
      const row = db
        .query("SELECT direction AS d FROM edges WHERE source = ? AND target = ?")
        .get(g1.ids["N6"], g1.ids["N7"]) as { d: string };
      expect(row.d).toBe("backward");
    } finally {
      db.close();
    }
  });

  it("EF-0 the helper builds G2, the chain, and the bare database", () => {
    const db2 = openDb(g2.dbPath);
    try {
      expect((db2.query("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c).toBe(2);
      expect((db2.query("SELECT COUNT(*) AS c FROM edges").get() as { c: number }).c).toBe(0);
    } finally {
      db2.close();
    }
    const chain = openDb(chainPath);
    try {
      expect((chain.query("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c).toBe(13);
      expect((chain.query("SELECT COUNT(*) AS c FROM edges").get() as { c: number }).c).toBe(12);
    } finally {
      chain.close();
    }
    const bare = openDb(barePath);
    try {
      expect((bare.query("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c).toBe(0);
      expect(bare.query("SELECT value AS v FROM meta WHERE key = 'project_root'").get()).toBeNull();
    } finally {
      bare.close();
    }
  });
});

describe("EF-1 default selection", () => {
  it("EF-1 {} keeps N1 to N12 in byte order with relative paths and the dropped-edge note", async () => {
    const db = openDb(g1.dbPath);
    try {
      const pre = new Set(
        (db.query("SELECT id AS id FROM nodes").all() as Array<{ id: string }>)
          .map((row) => row.id)
          .filter((id) => !placeholderIds(db).has(id)),
      );
      expect(pre.size).toBe(12);
      const select = await loadEngine();
      const sel = select(db, {});
      if (sel.kind !== "ok") throw new Error(`EF-1: expected ok, got ${sel.kind}`);
      const ids = sel.graph.nodes.map((n) => n.id);
      expect(new Set(ids)).toEqual(pre);
      expect(ids).toEqual([...ids].sort(byteCompare));
      expect(isByteSorted(ids)).toBe(true);
      for (const n of sel.graph.nodes) expect(placeholderIds(db).has(n.id)).toBe(false);
      const byId = new Map(sel.graph.nodes.map((n) => [n.id, n]));
      expect(byId.get(g1.ids["N2"])?.file_path).toBe("./src/a.ts");
      expect(byId.get(g1.ids["N11"])?.file_path).toBe("./misc.ts");
      const T = g1.triples;
      expectTripleSet(sel.graph.edges, [T["e1"], T["e2"], T["e3"], T["e4"], T["e5"], T["e6"], T["e7"], T["e8"]]);
      expectTripleOrder(sel.graph.edges);
      expect(sel.graph.edges.find((e) => e.type === "references")).toEqual(T["e8"]);
      expect(sel.notes).toEqual([droppedNoteText(2, 2)]);
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: 2, filtered: 2 });
      const oracle = oracleEdgeCounts(db, pre, undefined);
      expectTripleSet(oracle.kept, sel.graph.edges);
      expect({ dangling: oracle.dangling, filtered: oracle.filtered }).toEqual({ dangling: 2, filtered: 2 });
    } finally {
      db.close();
    }
  });
});

describe("EF-2 packages filter", () => {
  it("EF-2 [root] keeps the ten root nodes and drops the NULL package", async () => {
    const db = openDb(g1.dbPath);
    try {
      const select = await loadEngine();
      const sel = select(db, { packages: ["root"] });
      if (sel.kind !== "ok") throw new Error(`EF-2: expected ok, got ${sel.kind}`);
      const ids = sel.graph.nodes.map((n) => n.id);
      const G = g1.ids;
      expect(new Set(ids)).toEqual(
        new Set([G["N1"], G["N2"], G["N3"], G["N4"], G["N5"], G["N6"], G["N7"], G["N9"], G["N10"], G["N12"]]),
      );
      expect(ids).toEqual([...ids].sort(byteCompare));
      expect(ids.includes(G["N11"])).toBe(false);
      const T = g1.triples;
      expectTripleSet(sel.graph.edges, [T["e1"], T["e2"], T["e3"], T["e5"], T["e6"], T["e7"], T["e8"]]);
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: 2, filtered: 3 });
      const oracle = oracleEdgeCounts(db, new Set(ids), undefined);
      expectTripleSet(oracle.kept, sel.graph.edges);
      expect({ dangling: oracle.dangling, filtered: oracle.filtered }).toEqual({ dangling: 2, filtered: 3 });
    } finally {
      db.close();
    }
  });

  it("EF-2 [web, root] adds N8 and e4", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { packages: ["web", "root"] });
      if (sel.kind !== "ok") throw new Error(`EF-2: expected ok, got ${sel.kind}`);
      const ids = new Set(sel.graph.nodes.map((n) => n.id));
      expect(ids.has(g1.ids["N8"])).toBe(true);
      expect(ids.size).toBe(11);
      expect(sel.graph.edges.find((e) => e.source === g1.ids["N5"] && e.target === g1.ids["N8"])).toEqual(
        g1.triples["e4"],
      );
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: 2, filtered: 2 });
    } finally {
      db.close();
    }
  });

  it("EF-2 [nosuch] gives the empty result", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { packages: ["nosuch"] });
      if (sel.kind !== "ok") throw new Error(`EF-2: expected ok, got ${sel.kind}`);
      expect(sel.graph.nodes).toEqual([]);
      expect(sel.graph.edges).toEqual([]);
      expect(sel.notes).toEqual([EMPTY_NOTE]);
    } finally {
      db.close();
    }
  });
});

describe("EF-3 nodeTypes filter", () => {
  it("EF-3 [function] keeps only functions with e1 and e4", async () => {
    const db = openDb(g1.dbPath);
    try {
      const select = await loadEngine();
      const sel = select(db, { nodeTypes: ["function"] });
      if (sel.kind !== "ok") throw new Error(`EF-3: expected ok, got ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(
        new Set([G["N2"], G["N3"], G["N5"], G["N8"], G["N9"], G["N10"], G["N11"]]),
      );
      for (const n of sel.graph.nodes) expect(n.type).toBe("function");
      expectTripleSet(sel.graph.edges, [g1.triples["e1"], g1.triples["e4"]]);
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: 0, filtered: 6 });
      const oracle = oracleEdgeCounts(
        db,
        new Set([G["N2"], G["N3"], G["N5"], G["N8"], G["N9"], G["N10"], G["N11"]]),
        undefined,
      );
      expectTripleSet(oracle.kept, sel.graph.edges);
      expect({ dangling: oracle.dangling, filtered: oracle.filtered }).toEqual({ dangling: 0, filtered: 6 });
    } finally {
      db.close();
    }
  });

  it("EF-3 [function, class] adds N4 with e2 and e3", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { nodeTypes: ["function", "class"] });
      if (sel.kind !== "ok") throw new Error(`EF-3: expected ok, got ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(
        new Set([G["N2"], G["N3"], G["N4"], G["N5"], G["N8"], G["N9"], G["N10"], G["N11"]]),
      );
      const T = g1.triples;
      expectTripleSet(sel.graph.edges, [T["e1"], T["e2"], T["e3"], T["e4"]]);
      const oracle = oracleEdgeCounts(db, new Set(sel.graph.nodes.map((n) => n.id)), undefined);
      expectTripleSet(oracle.kept, sel.graph.edges);
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: oracle.dangling, filtered: oracle.filtered });
    } finally {
      db.close();
    }
  });

  it("EF-3 [widget] gives the empty result with the empty note only", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { nodeTypes: ["widget"] });
      if (sel.kind !== "ok") throw new Error(`EF-3: expected ok, got ${sel.kind}`);
      expect(sel.graph.nodes).toEqual([]);
      expect(sel.graph.edges).toEqual([]);
      expect(sel.notes).toEqual([EMPTY_NOTE]);
    } finally {
      db.close();
    }
  });
});

describe("EF-4 unresolved pseudo-type", () => {
  it("EF-4 [unresolved] keeps exactly the placeholders with no edge", async () => {
    const db = openDb(g1.dbPath);
    try {
      const select = await loadEngine();
      const sel = select(db, { nodeTypes: ["unresolved"] });
      if (sel.kind !== "ok") throw new Error(`EF-4: expected ok, got ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(new Set([G["P1"], G["P2"], G["P3"]]));
      expect(sel.graph.edges).toEqual([]);
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: 0, filtered: 2 });
    } finally {
      db.close();
    }
  });

  it("EF-4 [function, unresolved] keeps functions plus all placeholders", async () => {
    const db = openDb(g1.dbPath);
    try {
      const select = await loadEngine();
      const sel = select(db, { nodeTypes: ["function", "unresolved"] });
      if (sel.kind !== "ok") throw new Error(`EF-4: expected ok, got ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(
        new Set([G["N2"], G["N3"], G["N5"], G["N8"], G["N9"], G["N10"], G["N11"], G["P1"], G["P2"], G["P3"]]),
      );
      const T = g1.triples;
      expectTripleSet(sel.graph.edges, [T["e1"], T["e4"], T["e9"], T["e10"]]);
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: 0, filtered: 4 });
    } finally {
      db.close();
    }
  });

  it("EF-4 plain [function] leaves out P1 and P2 but keeps the bad-JSON and other tags", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { nodeTypes: ["function"] });
      if (sel.kind !== "ok") throw new Error(`EF-4: expected ok, got ${sel.kind}`);
      const ids = new Set(sel.graph.nodes.map((n) => n.id));
      expect(ids.has(g1.ids["P1"])).toBe(false);
      expect(ids.has(g1.ids["P2"])).toBe(false);
      expect(ids.has(g1.ids["N10"])).toBe(true);
      expect(ids.has(g1.ids["N11"])).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe("EF-5 edgeTypes filter", () => {
  it("EF-5 [calls] keeps the five connected nodes and drops the imports counts", async () => {
    const db = openDb(g1.dbPath);
    try {
      const select = await loadEngine();
      const sel = select(db, { edgeTypes: ["calls"] });
      if (sel.kind !== "ok") throw new Error(`EF-5: expected ok, got ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(
        new Set([G["N2"], G["N3"], G["N4"], G["N5"], G["N8"]]),
      );
      const T = g1.triples;
      expectTripleSet(sel.graph.edges, [T["e1"], T["e2"], T["e3"], T["e4"]]);
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: 0, filtered: 2 });
      const pre7 = new Set(
        (db.query("SELECT id AS id FROM nodes").all() as Array<{ id: string }>)
          .map((row) => row.id)
          .filter((id) => !placeholderIds(db).has(id)),
      );
      const oracle = oracleEdgeCounts(db, pre7, ["calls"]);
      expectTripleSet(oracle.kept, sel.graph.edges);
      expect({ dangling: oracle.dangling, filtered: oracle.filtered }).toEqual({ dangling: 0, filtered: 2 });
    } finally {
      db.close();
    }
  });

  it("EF-5 [imports] gives the empty result with the dangling note and the empty note", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { edgeTypes: ["imports"] });
      if (sel.kind !== "ok") throw new Error(`EF-5: expected ok, got ${sel.kind}`);
      expect(sel.graph.nodes).toEqual([]);
      expect(sel.graph.edges).toEqual([]);
      expect(sel.notes).toEqual([droppedNoteText(2, 0), EMPTY_NOTE]);
    } finally {
      db.close();
    }
  });

  it("EF-5 [calls, implements] adds e7 with N6", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { edgeTypes: ["calls", "implements"] });
      if (sel.kind !== "ok") throw new Error(`EF-5: expected ok, got ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(
        new Set([G["N2"], G["N3"], G["N4"], G["N5"], G["N6"], G["N8"]]),
      );
      const T = g1.triples;
      expectTripleSet(sel.graph.edges, [T["e1"], T["e2"], T["e3"], T["e4"], T["e7"]]);
    } finally {
      db.close();
    }
  });

  it("EF-5 [nosuchtype] gives the empty result", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { edgeTypes: ["nosuchtype"] });
      if (sel.kind !== "ok") throw new Error(`EF-5: expected ok, got ${sel.kind}`);
      expect(sel.graph.nodes).toEqual([]);
      expect(sel.graph.edges).toEqual([]);
      expect(sel.notes).toEqual([EMPTY_NOTE]);
    } finally {
      db.close();
    }
  });
});

describe("EF-6 combined nodeTypes and edgeTypes", () => {
  it("EF-6 [function] plus [calls] keeps N2, N3, N5, N8 with e1 and e4", async () => {
    const db = openDb(g1.dbPath);
    try {
      const select = await loadEngine();
      const sel = select(db, { nodeTypes: ["function"], edgeTypes: ["calls"] });
      if (sel.kind !== "ok") throw new Error(`EF-6: expected ok, got ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(new Set([G["N2"], G["N3"], G["N5"], G["N8"]]));
      expectTripleSet(sel.graph.edges, [g1.triples["e1"], g1.triples["e4"]]);
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: 0, filtered: 4 });
      const pre7 = new Set([G["N2"], G["N3"], G["N5"], G["N8"], G["N9"], G["N10"], G["N11"]]);
      const oracle = oracleEdgeCounts(db, pre7, ["calls"]);
      expectTripleSet(oracle.kept, sel.graph.edges);
      expect({ dangling: oracle.dangling, filtered: oracle.filtered }).toEqual({ dangling: 0, filtered: 4 });
    } finally {
      db.close();
    }
  });

  it("EF-6 [function] plus [implements] gives the empty result with no dropped note", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { nodeTypes: ["function"], edgeTypes: ["implements"] });
      if (sel.kind !== "ok") throw new Error(`EF-6: expected ok, got ${sel.kind}`);
      expect(sel.graph.nodes).toEqual([]);
      expect(sel.graph.edges).toEqual([]);
      expect(sel.notes).toEqual([EMPTY_NOTE]);
    } finally {
      db.close();
    }
  });
});

describe("EF-7 from resolution", () => {
  it("EF-7 id, exact, case-insensitive, and partial names resolve to the single node", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      for (const from of [g1.ids["N2"], "alpha", "ALPHA", "alph"]) {
        const sel = select(db, { from });
        if (sel.kind !== "ok") throw new Error(`EF-7: from ${from} gave ${sel.kind}`);
        expect(sel.graph.nodes.map((n) => n.id).includes(g1.ids["N2"])).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it("EF-7 the file id and the basename resolve to the file node", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      for (const from of [g1.ids["N1"], "a.ts"]) {
        const sel = select(db, { from });
        if (sel.kind !== "ok") throw new Error(`EF-7: from ${from} gave ${sel.kind}`);
        expect(sel.graph.nodes.map((n) => n.id).includes(g1.ids["N1"])).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it("EF-7 an absolute path and an unknown name give none", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      for (const from of ["/rg-fixture/src/a.ts", "nosuch"]) {
        const sel = select(db, { from });
        if (sel.kind !== "none") throw new Error(`EF-7: from ${from} gave ${sel.kind}`);
        expect(sel.query).toBe(from);
      }
    } finally {
      db.close();
    }
  });

  it("EF-7 dup is ambiguous with the file node and the placeholder", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { from: "dup" });
      if (sel.kind !== "ambiguous") throw new Error(`EF-7: dup gave ${sel.kind}`);
      expect(sel.query).toBe("dup");
      const byId = new Map(sel.candidates.map((c) => [c.id, c]));
      expect(new Set(byId.keys())).toEqual(new Set([g1.ids["N9"], g1.ids["P1"]]));
      expect(byId.get(g1.ids["N9"])?.filePath).toBe("./src/d.ts");
      expect(byId.get(g1.ids["P1"])?.filePath).toBe("");
    } finally {
      db.close();
    }
  });

  it("EF-7 a short partial name is ambiguous over the SQL oracle set", async () => {
    const db = openDb(g1.dbPath);
    let expected: Set<string>;
    try {
      expected = new Set(
        (db.query("SELECT id AS id FROM nodes WHERE LOWER(name) LIKE '%a%'").all() as Array<{ id: string }>).map(
          (row) => row.id,
        ),
      );
      expect(expected.size).toBeGreaterThanOrEqual(2);
    } finally {
      db.close();
    }
    const select = await loadEngine();
    const again = openDb(g1.dbPath);
    try {
      const sel = select(again, { from: "a" });
      if (sel.kind !== "ambiguous") throw new Error(`EF-7: a gave ${sel.kind}`);
      expect(new Set(sel.candidates.map((c) => c.id))).toEqual(expected);
      expect(sel.candidates.find((c) => c.id === g1.ids["N1"])?.filePath).toBe("./src/a.ts");
    } finally {
      again.close();
    }
  });

  it("EF-7 placeholder roots are no match unless unresolved is given", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      for (const from of ["missing", "Ghost"]) {
        const sel = select(db, { from });
        if (sel.kind !== "none") throw new Error(`EF-7: from ${from} gave ${sel.kind}`);
      }
      for (const from of ["missing", "Ghost"]) {
        const sel = select(db, { from, nodeTypes: ["unresolved"] });
        if (sel.kind !== "ok") throw new Error(`EF-7: from ${from} with unresolved gave ${sel.kind}`);
      }
    } finally {
      db.close();
    }
  });

  it("EF-7 wildcards and SQL text give none and leave the tables intact", async () => {
    const db = openDb(g1.dbPath);
    try {
      const before = (db.query("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c;
      const select = await loadEngine();
      for (const from of ["%", "_", "'; DROP TABLE nodes; --"]) {
        const sel = select(db, { from });
        if (sel.kind !== "none") throw new Error(`EF-7: from ${from} gave ${sel.kind}`);
      }
      const after = (db.query("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c;
      expect(after).toBe(before);
    } finally {
      db.close();
    }
  });
});

describe("EF-8 closure depths", () => {
  it("EF-8 default and depth 1 from alpha reach N1 to N4 in both directions", async () => {
    const db = openDb(g1.dbPath);
    try {
      const select = await loadEngine();
      const G = g1.ids;
      const T = g1.triples;
      for (const options of [{ from: "alpha" }, { from: "alpha", depth: 1 }]) {
        const sel = select(db, options);
        if (sel.kind !== "ok") throw new Error(`EF-8: gave ${sel.kind}`);
        expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(new Set([G["N1"], G["N2"], G["N3"], G["N4"]]));
        expectTripleSet(sel.graph.edges, [T["e1"], T["e2"], T["e5"], T["e6"]]);
        expect(parseDroppedNote(sel.notes)).toEqual({ dangling: 2, filtered: 4 });
      }
    } finally {
      db.close();
    }
  });

  it("EF-8 depth 2 reaches N1 to N6", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { from: "alpha", depth: 2 });
      if (sel.kind !== "ok") throw new Error(`EF-8: gave ${sel.kind}`);
      const G = g1.ids;
      const T = g1.triples;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(
        new Set([G["N1"], G["N2"], G["N3"], G["N4"], G["N5"], G["N6"]]),
      );
      expectTripleSet(sel.graph.edges, [T["e1"], T["e2"], T["e3"], T["e5"], T["e6"], T["e7"]]);
      expect(sel.notes.length).toBe(1);
      const oracle = oracleEdgeCounts(
        db,
        new Set([G["N1"], G["N2"], G["N3"], G["N4"], G["N5"], G["N6"]]),
        undefined,
      );
      expect(parseDroppedNote(sel.notes)).toEqual({ dangling: oracle.dangling, filtered: oracle.filtered });
    } finally {
      db.close();
    }
  });

  it("EF-8 depth 3 reaches N1 to N8 and depth 4 adds nothing", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const G = g1.ids;
      const T = g1.triples;
      const sel = select(db, { from: "alpha", depth: 3 });
      if (sel.kind !== "ok") throw new Error(`EF-8: gave ${sel.kind}`);
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(
        new Set([G["N1"], G["N2"], G["N3"], G["N4"], G["N5"], G["N6"], G["N7"], G["N8"]]),
      );
      expectTripleSet(sel.graph.edges, [T["e1"], T["e2"], T["e3"], T["e4"], T["e5"], T["e6"], T["e7"], T["e8"]]);
      const sel4 = select(db, { from: "alpha", depth: 4 });
      if (sel4.kind !== "ok") throw new Error(`EF-8: gave ${sel4.kind}`);
      expect(new Set(sel4.graph.nodes.map((n) => n.id))).toEqual(new Set(sel.graph.nodes.map((n) => n.id)));
      expectTripleSet(sel4.graph.edges, sel.graph.edges);
    } finally {
      db.close();
    }
  });

  it("EF-8 gamma walks both directions and delta walks incoming only", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const G = g1.ids;
      const T = g1.triples;
      const fromGamma = select(db, { from: "gamma", depth: 1 });
      if (fromGamma.kind !== "ok") throw new Error(`EF-8: gave ${fromGamma.kind}`);
      expect(new Set(fromGamma.graph.nodes.map((n) => n.id))).toEqual(new Set([G["N4"], G["N5"], G["N8"]]));
      expectTripleSet(fromGamma.graph.edges, [T["e3"], T["e4"]]);
      const fromDelta = select(db, { from: "delta", depth: 2 });
      if (fromDelta.kind !== "ok") throw new Error(`EF-8: gave ${fromDelta.kind}`);
      expect(new Set(fromDelta.graph.nodes.map((n) => n.id))).toEqual(new Set([G["N4"], G["N5"], G["N8"]]));
      expectTripleSet(fromDelta.graph.edges, [T["e3"], T["e4"]]);
      const walked = new Set([...fromGamma.graph.nodes, ...fromDelta.graph.nodes].map((n) => n.id));
      for (const absent of [G["P1"], G["P2"], G["P3"], "external-module:fs", "external-module:path"]) {
        expect(walked.has(absent)).toBe(false);
      }
    } finally {
      db.close();
    }
  });
});

describe("EF-9 closure with filters", () => {
  it("EF-9a the class N4 carries the closure to N5 through the function filter", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { from: "alpha", depth: 2, nodeTypes: ["function"] });
      if (sel.kind !== "ok") throw new Error(`EF-9a: gave ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(new Set([G["N2"], G["N3"], G["N5"]]));
      expectTripleSet(sel.graph.edges, [g1.triples["e1"]]);
      expect(sel.notes.length).toBe(1);
    } finally {
      db.close();
    }
  });

  it("EF-9b the root Box stays under the function filter with e2 and e3", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { from: "Box", nodeTypes: ["function"] });
      if (sel.kind !== "ok") throw new Error(`EF-9b: gave ${sel.kind}`);
      const G = g1.ids;
      const T = g1.triples;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(new Set([G["N2"], G["N4"], G["N5"]]));
      expectTripleSet(sel.graph.edges, [T["e2"], T["e3"]]);
    } finally {
      db.close();
    }
  });

  it("EF-9c only the root stays under a package that misses the closure", async () => {
    const db = openDb(g1.dbPath);
    try {
      const select = await loadEngine();
      const sel = select(db, { from: "alpha", packages: ["web"] });
      if (sel.kind !== "ok") throw new Error(`EF-9c: gave ${sel.kind}`);
      expect(sel.graph.nodes.map((n) => n.id)).toEqual([g1.ids["N2"]]);
      expect(sel.graph.edges).toEqual([]);
      const oracle = oracleEdgeCounts(db, new Set([g1.ids["N2"]]), undefined);
      expect(sel.notes).toEqual([droppedNoteText(oracle.dangling, oracle.filtered)]);
      expect(oracle.dangling).toBe(0);
    } finally {
      db.close();
    }
  });

  it("EF-9d the implements filter keeps N2, N4, N6 with e7", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { from: "alpha", depth: 2, edgeTypes: ["implements"] });
      if (sel.kind !== "ok") throw new Error(`EF-9d: gave ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(new Set([G["N2"], G["N4"], G["N6"]]));
      expectTripleSet(sel.graph.edges, [g1.triples["e7"]]);
    } finally {
      db.close();
    }
  });

  it("EF-9e the lonely root stays alone with no empty note", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { from: "lonely", edgeTypes: ["calls"] });
      if (sel.kind !== "ok") throw new Error(`EF-9e: gave ${sel.kind}`);
      expect(sel.graph.nodes.map((n) => n.id)).toEqual([g1.ids["N10"]]);
      expect(sel.graph.edges).toEqual([]);
      expect(sel.notes).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("EF-9f unresolved walks the placeholders from alpha with e9 and e10", async () => {
    const select = await loadEngine();
    const db = openDb(g1.dbPath);
    try {
      const sel = select(db, { from: "alpha", nodeTypes: ["unresolved"] });
      if (sel.kind !== "ok") throw new Error(`EF-9f: gave ${sel.kind}`);
      const G = g1.ids;
      expect(new Set(sel.graph.nodes.map((n) => n.id))).toEqual(new Set([G["N2"], G["P1"], G["P2"]]));
      const T = g1.triples;
      expectTripleSet(sel.graph.edges, [T["e9"], T["e10"]]);
      const oracle = oracleEdgeCounts(db, new Set([G["N2"], G["P1"], G["P2"]]), undefined);
      expect(sel.notes).toEqual([droppedNoteText(oracle.dangling, oracle.filtered)]);
    } finally {
      db.close();
    }
  });
});

describe("EF-10 depth clamp", () => {
  it("EF-10 depth 10 reaches c0 to c10 with no depth note", async () => {
    const select = await loadEngine();
    const db = openDb(chainPath);
    try {
      const sel = select(db, { from: "c0", depth: 10 });
      if (sel.kind !== "ok") throw new Error(`EF-10: gave ${sel.kind}`);
      const names = sel.graph.nodes.map((n) => n.id.split(":").pop());
      expect(new Set(names)).toEqual(new Set(Array.from({ length: 11 }, (_, i) => `c${i}`)));
      expect(sel.notes.filter((note) => /depth/i.test(note)).length).toBe(0);
    } finally {
      db.close();
    }
  });

  it("EF-10 depth 11 and 100 clamp to the same nodes with one depth note", async () => {
    const select = await loadEngine();
    const db = openDb(chainPath);
    try {
      for (const depth of [11, 100]) {
        const sel = select(db, { from: "c0", depth });
        if (sel.kind !== "ok") throw new Error(`EF-10: gave ${sel.kind}`);
        const names = sel.graph.nodes.map((n) => n.id.split(":").pop());
        expect(new Set(names)).toEqual(new Set(Array.from({ length: 11 }, (_, i) => `c${i}`)));
        const depthNotes = sel.notes.filter((note) => /depth/i.test(note));
        expect(depthNotes.length).toBe(1);
        expect(/depth/i.test(depthNotes[0] as string)).toBe(true);
        expect((depthNotes[0] as string).includes("clamped to 10")).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it("EF-10 depth 5 has no depth note", async () => {
    const select = await loadEngine();
    const db = openDb(chainPath);
    try {
      const sel = select(db, { from: "c0", depth: 5 });
      if (sel.kind !== "ok") throw new Error(`EF-10: gave ${sel.kind}`);
      const names = sel.graph.nodes.map((n) => n.id.split(":").pop());
      expect(new Set(names)).toEqual(new Set(Array.from({ length: 6 }, (_, i) => `c${i}`)));
      expect(sel.notes.filter((note) => /depth/i.test(note))).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("EF-10 depth 1 from c5 reaches c4, c5, c6", async () => {
    const select = await loadEngine();
    const db = openDb(chainPath);
    try {
      const sel = select(db, { from: "c5", depth: 1 });
      if (sel.kind !== "ok") throw new Error(`EF-10: gave ${sel.kind}`);
      const names = new Set(sel.graph.nodes.map((n) => n.id.split(":").pop()));
      expect(names).toEqual(new Set(["c4", "c5", "c6"]));
      expect(sel.notes.filter((note) => /depth/i.test(note))).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("EF-11 bare database, G2 paths, missing project root", () => {
  it("EF-11 the bare database gives the empty result with the empty note only", async () => {
    const select = await loadEngine();
    const db = openDb(barePath);
    try {
      const sel = select(db, {});
      if (sel.kind !== "ok") throw new Error(`EF-11: gave ${sel.kind}`);
      expect(sel.graph.nodes).toEqual([]);
      expect(sel.graph.edges).toEqual([]);
      expect(sel.notes).toEqual([EMPTY_NOTE]);
    } finally {
      db.close();
    }
  });

  it("EF-11 G2 relativizes the inside path and keeps the outside path", async () => {
    const select = await loadEngine();
    const db = openDb(g2.dbPath);
    try {
      const sel = select(db, {});
      if (sel.kind !== "ok") throw new Error(`EF-11: gave ${sel.kind}`);
      const byId = new Map(sel.graph.nodes.map((n) => [n.id, n]));
      expect(byId.get(g2.insideId)?.file_path).toBe("./src/i.ts");
      expect(byId.get(g2.outsideId)?.file_path).toBe("/elsewhere/o.ts");
      expect(sel.graph.edges).toEqual([]);
      expect(sel.notes).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("EF-11 G1 without a project root keeps the stored absolute path", async () => {
    const db = openDb(g1NoRoot.dbPath);
    try {
      expect(db.query("SELECT value AS v FROM meta WHERE key = 'project_root'").get()).toBeNull();
      const select = await loadEngine();
      const sel = select(db, {});
      if (sel.kind !== "ok") throw new Error(`EF-11: gave ${sel.kind}`);
      const byId = new Map(sel.graph.nodes.map((n) => [n.id, n]));
      expect(byId.get(g1.ids["N2"])?.file_path).toBe("/rg-fixture/src/a.ts");
    } finally {
      db.close();
    }
  });
});

describe("EF-12 scale", () => {
  it(
    "EF-12 the 10k database selects 10k nodes with the oracle edge count in byte order and few queries",
    async () => {
      const plain = openDb(synthPath);
      let distinct: number;
      try {
        distinct = (
          plain.query("SELECT COUNT(*) AS c FROM (SELECT DISTINCT source, target, type FROM edges)").get() as {
            c: number;
          }
        ).c;
        expect(distinct).toBeGreaterThanOrEqual(10000);
        expect((plain.query("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c).toBe(10000);
      } finally {
        plain.close();
      }
      const select = await loadEngine();
      const watched = openDb(synthPath);
      let calls = 0;
      const target = watched as unknown as Record<string, (...args: Array<string | number>) => unknown>;
      const origPrepare = target["prepare"] as (...args: Array<string | number>) => unknown;
      const origQuery = target["query"] as (...args: Array<string | number>) => unknown;
      target["prepare"] = (...args) => {
        calls += 1;
        return origPrepare.apply(watched, args);
      };
      target["query"] = (...args) => {
        calls += 1;
        return origQuery.apply(watched, args);
      };
      try {
        calls = 0;
        watched.prepare("SELECT 1 AS v").get();
        expect(calls).toBeGreaterThanOrEqual(1);
        calls = 0;
        const sel = select(watched, {});
        if (sel.kind !== "ok") throw new Error(`EF-12: gave ${sel.kind}`);
        expect(calls).toBeLessThanOrEqual(16);
        expect(calls).toBeGreaterThanOrEqual(1);
        expect(sel.graph.nodes.length).toBe(10000);
        const ids = sel.graph.nodes.map((n) => n.id);
        expect(ids).toEqual([...ids].sort(byteCompare));
        expect(sel.graph.edges.length).toBe(distinct);
        expectTripleOrder(sel.graph.edges);
        calls = 0;
        const fromSel = select(watched, { from: "n0", depth: 4 });
        if (fromSel.kind !== "ok") throw new Error(`EF-12: from gave ${fromSel.kind}`);
        expect(calls).toBeLessThanOrEqual(16);
        expect(fromSel.graph.nodes.map((n) => n.id).includes(`function:/rg-fixture/src/f0.ts:n0`)).toBe(true);
      } finally {
        watched.close();
      }
    },
    120_000,
  );
});

describe("EF-13 real scan", () => {
  it("EF-13 the tiny scan holds placeholders and dangling targets outside the default selection", async () => {
    const db = openDb(tiny.dbPath);
    let oracleDangling: number;
    try {
      const tags = placeholderIds(db);
      expect(tags.size).toBeGreaterThanOrEqual(1);
      const danglingTargets = (
        db.query("SELECT DISTINCT target AS t FROM edges e LEFT JOIN nodes n ON n.id = e.target WHERE n.id IS NULL").all() as Array<{
          t: string;
        }>
      ).map((row) => row.t);
      expect(danglingTargets.length).toBeGreaterThanOrEqual(1);
      const packages = (
        db.query("SELECT DISTINCT package_id AS p FROM nodes WHERE package_id IS NOT NULL").all() as Array<{ p: string }>
      ).map((row) => row.p);
      expect(packages).toEqual(["root"]);
      oracleDangling = (
        db.query(
          "SELECT COUNT(*) AS c FROM (SELECT DISTINCT e.source AS s, e.target AS t, e.type AS ty FROM edges e JOIN nodes s ON s.id = e.source LEFT JOIN nodes n ON n.id = e.target WHERE n.id IS NULL AND NOT EXISTS (SELECT 1 FROM json_each(s.tags) WHERE value = 'unresolved'))",
        ).get() as { c: number }
      ).c;
      const select = await loadEngine();
      const sel = select(db, {});
      if (sel.kind !== "ok") throw new Error(`EF-13: gave ${sel.kind}`);
      expect(sel.graph.nodes.length).toBeGreaterThanOrEqual(1);
      for (const n of sel.graph.nodes) expect(tags.has(n.id)).toBe(false);
      expect(parseDroppedNote(sel.notes)?.dangling).toBe(oracleDangling);
    } finally {
      db.close();
    }
  });
});

describe("EF-14 engine static shape", () => {
  it("EF-14 export-filter.ts exports selectExportGraph with no I/O and reuses resolve, paths, meta", () => {
    const path = `${import.meta.dir}/export-filter.ts`;
    if (!existsSync(path)) throw new Error("Red: graphing-tools/export-filter.ts is absent");
    const code = stripComments(readFileSync(path, "utf8"));
    expect(/export\s+(async\s+)?function\s+selectExportGraph/.test(code) || /export\s+const\s+selectExportGraph/.test(code)).toBe(
      true,
    );
    expect(code.includes("console.")).toBe(false);
    expect(code.includes("process.")).toBe(false);
    expect(/\b(INSERT|UPDATE|DELETE|DROP|CREATE|ALTER)\b/.test(code)).toBe(false);
    expect(/from\s+["']\.\/resolve["']/.test(code)).toBe(true);
    expect(/from\s+["']\.\/paths["']/.test(code)).toBe(true);
    expect(/from\s+["']\.\/meta["']/.test(code)).toBe(true);
  });
});
