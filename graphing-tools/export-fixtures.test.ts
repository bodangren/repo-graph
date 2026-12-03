import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createSchema } from "./schema";
import { setMeta } from "./meta";
import { main } from "./repo-graph";

/**
 * Shared fixtures for the graph-visualization-export Phase 1 Red tests.
 *
 * Track: graph_visualization_export_20260528. Strategy: test-strategy.md
 * sections 6 to 8 (fixtures in section 7, engine pins in section 8).
 * Every fixture builds its database under `tmpdir()` (never `/tmp`) with
 * `createSchema` plus SQL inserts, or with one real `scan`. No stub and no
 * mock. The caller removes each fixture in `afterAll`.
 *
 * This file registers no test on import: it holds exports only, so Bun runs
 * it as `Ran 0 tests` with exit `0` (strategy section 7.4). The Phase 1
 * filter tests import it; later phases import the synthetic builder for
 * receipts.
 *
 * Contract names Green must follow (strategy section 6.1 and 6.2):
 *   `graphing-tools/export-filter.ts` exports
 *   `selectExportGraph(db, options): ExportSelection`. Synchronous. It never
 *   prints, never exits, and never throws for no match, ambiguity, or an
 *   empty result. `ExportSelection` is
 *   `{ kind: "ok"; graph: ExportGraph; notes: string[] }`,
 *   `{ kind: "none"; query: string }`, or
 *   `{ kind: "ambiguous"; query: string; candidates: SearchResult[] }`
 *   with `filePath` project-relative. The engine reuses `resolveNode`,
 *   `toRelativePath`, and the unresolved-tag parse, and opens nothing: the
 *   caller passes an open database. Red reaches the engine through
 *   `importModule("export-filter")`: the non-literal specifier keeps
 *   `bun run typecheck` green while the module is absent.
 */

/** Fixed project root of the synthetic fixtures. No file lives on disk. */
export const EXPORT_ROOT = "/rg-fixture";

/** Exact empty-result note of section 6.2 rule 9. */
export const EMPTY_NOTE = "Note: the selection is empty; the document holds no nodes and no edges";

/** One distinct edge triple of the selection shape. */
export interface ExportTriple {
  source: string;
  target: string;
  type: string;
}

/** G1 node ids by fixture label (strategy section 7.1). */
export function g1Ids(): Record<string, string> {
  const R = EXPORT_ROOT;
  return {
    N1: `file:${R}/src/a.ts`,
    N2: `function:${R}/src/a.ts:alpha`,
    N3: `function:${R}/src/a.ts:beta`,
    N4: `class:${R}/src/b.ts:Box`,
    N5: `function:${R}/src/b.ts:gamma`,
    N6: `interface:${R}/src/b.ts:Shape`,
    N7: `type_alias:${R}/src/b.ts:Id`,
    N8: `function:${R}/web/c.ts:delta`,
    N9: `function:${R}/src/d.ts:dup`,
    N10: `function:${R}/src/lone.ts:lonely`,
    N11: `function:${R}/misc.ts:nopkg`,
    N12: `param:${R}/src/a.ts:x`,
    P1: "unresolved:P1",
    P2: "unresolved:P2",
    P3: "unresolved:P3",
  };
}

/** G1 edge triples by fixture label (strategy section 7.1). */
export function g1Triples(): Record<string, ExportTriple> {
  const G = g1Ids();
  return {
    e1: { source: G["N2"], target: G["N3"], type: "calls" },
    e2: { source: G["N2"], target: G["N4"], type: "calls" },
    e3: { source: G["N4"], target: G["N5"], type: "calls" },
    e4: { source: G["N5"], target: G["N8"], type: "calls" },
    e5: { source: G["N1"], target: G["N2"], type: "contains" },
    e6: { source: G["N1"], target: G["N3"], type: "contains" },
    e7: { source: G["N4"], target: G["N6"], type: "implements" },
    e8: { source: G["N6"], target: G["N7"], type: "references" },
    e9: { source: G["N2"], target: G["P2"], type: "calls" },
    e10: { source: G["N2"], target: G["P1"], type: "calls" },
    e11: { source: G["N1"], target: "external-module:fs", type: "imports" },
    e12: { source: G["N1"], target: "external-module:path", type: "imports" },
  };
}

/** Built G1 database with its labels. */
export interface G1Fixture {
  /** Scratch directory that holds the database. Removed by `cleanupDir`. */
  dir: string;
  /** Path of the G1 database. */
  dbPath: string;
  /** Node ids by fixture label. */
  ids: Record<string, string>;
  /** Edge triples by fixture label. */
  triples: Record<string, ExportTriple>;
}

interface NodeRow {
  id: string;
  type: string;
  name: string;
  file: string;
  pkg: string | null;
  tags: string | null;
}

/**
 * Build the G1 synthetic graph (strategy section 7.1): 15 nodes, 13 edge
 * rows with `e1` inserted twice, three `unresolved` placeholders, dangling
 * targets of `e11` and `e12`, and `e8` stored with direction `backward`.
 *
 * @param dir Scratch directory that receives `g1.db`.
 * @param withProjectRoot Whether to store `project_root` (EF-11 omits it).
 * @returns The database path with its node and edge labels.
 */
export function buildG1(dir: string, withProjectRoot = true): G1Fixture {
  const R = EXPORT_ROOT;
  const ids = g1Ids();
  const triples = g1Triples();
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, withProjectRoot ? "g1.db" : "g1-noroot.db");
  const db = new Database(dbPath);
  try {
    createSchema(db);
    if (withProjectRoot) setMeta(db, "project_root", R);
    const insertNode = db.prepare(
      "INSERT INTO nodes (id, type, name, file_path, package_id, tags) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const rows: NodeRow[] = [
      { id: ids["N1"], type: "file", name: "a.ts", file: `${R}/src/a.ts`, pkg: "root", tags: null },
      { id: ids["N2"], type: "function", name: "alpha", file: `${R}/src/a.ts`, pkg: "root", tags: null },
      { id: ids["N3"], type: "function", name: "beta", file: `${R}/src/a.ts`, pkg: "root", tags: null },
      { id: ids["N4"], type: "class", name: "Box", file: `${R}/src/b.ts`, pkg: "root", tags: null },
      { id: ids["N5"], type: "function", name: "gamma", file: `${R}/src/b.ts`, pkg: "root", tags: null },
      { id: ids["N6"], type: "interface", name: "Shape", file: `${R}/src/b.ts`, pkg: "root", tags: null },
      { id: ids["N7"], type: "type_alias", name: "Id", file: `${R}/src/b.ts`, pkg: "root", tags: null },
      { id: ids["N8"], type: "function", name: "delta", file: `${R}/web/c.ts`, pkg: "web", tags: null },
      { id: ids["N9"], type: "function", name: "dup", file: `${R}/src/d.ts`, pkg: "root", tags: null },
      { id: ids["N10"], type: "function", name: "lonely", file: `${R}/src/lone.ts`, pkg: "root", tags: "not-json" },
      { id: ids["N11"], type: "function", name: "nopkg", file: `${R}/misc.ts`, pkg: null, tags: '["route"]' },
      { id: ids["N12"], type: "param", name: "x", file: `${R}/src/a.ts`, pkg: "root", tags: null },
      { id: ids["P1"], type: "function", name: "dup", file: "", pkg: null, tags: '["unresolved"]' },
      { id: ids["P2"], type: "function", name: "missing", file: "", pkg: null, tags: '["unresolved","dynamic"]' },
      { id: ids["P3"], type: "class", name: "Ghost", file: "", pkg: null, tags: '["unresolved"]' },
    ];
    for (const row of rows) insertNode.run(row.id, row.type, row.name, row.file, row.pkg, row.tags);
    const insertEdge = db.prepare("INSERT INTO edges (source, target, type, direction) VALUES (?, ?, ?, ?)");
    const fwd = "forward";
    const edgeRows: Array<[string, string, string, string]> = [
      [triples["e1"].source, triples["e1"].target, "calls", fwd],
      [triples["e1"].source, triples["e1"].target, "calls", fwd],
      [triples["e2"].source, triples["e2"].target, "calls", fwd],
      [triples["e3"].source, triples["e3"].target, "calls", fwd],
      [triples["e4"].source, triples["e4"].target, "calls", fwd],
      [triples["e5"].source, triples["e5"].target, "contains", fwd],
      [triples["e6"].source, triples["e6"].target, "contains", fwd],
      [triples["e7"].source, triples["e7"].target, "implements", fwd],
      [triples["e8"].source, triples["e8"].target, "references", "backward"],
      [triples["e9"].source, triples["e9"].target, "calls", fwd],
      [triples["e10"].source, triples["e10"].target, "calls", fwd],
      [triples["e11"].source, triples["e11"].target, "imports", fwd],
      [triples["e12"].source, triples["e12"].target, "imports", fwd],
    ];
    for (const row of edgeRows) insertEdge.run(row[0], row[1], row[2], row[3]);
  } finally {
    db.close();
  }
  return { dir, dbPath, ids, triples };
}

/** Built G2 database (strategy section 7.2). */
export interface G2Fixture {
  /** Scratch directory that holds the database. Removed by `cleanupDir`. */
  dir: string;
  /** Path of the G2 database. */
  dbPath: string;
  /** Id of the node inside the project root. */
  insideId: string;
  /** Id of the node outside the project root. */
  outsideId: string;
}

/**
 * Build the G2 two-node database: one node inside the root, one outside,
 * no edge.
 *
 * @param dir Scratch directory that receives `g2.db`.
 * @returns The database path with both node ids.
 */
export function buildG2(dir: string): G2Fixture {
  const insideId = `function:${EXPORT_ROOT}/src/i.ts:inside`;
  const outsideId = "function:/elsewhere/o.ts:outside";
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "g2.db");
  const db = new Database(dbPath);
  try {
    createSchema(db);
    setMeta(db, "project_root", EXPORT_ROOT);
    const insertNode = db.prepare("INSERT INTO nodes (id, type, name, file_path, package_id) VALUES (?, ?, ?, ?, ?)");
    insertNode.run(insideId, "function", "inside", `${EXPORT_ROOT}/src/i.ts`, "root");
    insertNode.run(outsideId, "function", "outside", "/elsewhere/o.ts", "root");
  } finally {
    db.close();
  }
  return { dir, dbPath, insideId, outsideId };
}

/**
 * Build the chain database: nodes `c0` to `c<n - 1>` with one `calls`
 * edge from each node to the next.
 *
 * @param dir Scratch directory that receives `chain.db`.
 * @param n Node count (default 13: `c0` to `c12`).
 * @returns Path of the chain database.
 */
export function makeChainDb(dir: string, n = 13): string {
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "chain.db");
  const db = new Database(dbPath);
  try {
    createSchema(db);
    setMeta(db, "project_root", EXPORT_ROOT);
    const insertNode = db.prepare("INSERT INTO nodes (id, type, name, file_path, package_id) VALUES (?, ?, ?, ?, ?)");
    const insertEdge = db.prepare("INSERT INTO edges (source, target, type, direction) VALUES (?, ?, ?, ?)");
    const idOf = (i: number): string => `function:${EXPORT_ROOT}/src/chain.ts:c${i}`;
    for (let i = 0; i < n; i++) insertNode.run(idOf(i), "function", `c${i}`, `${EXPORT_ROOT}/src/chain.ts`, "root");
    for (let i = 0; i < n - 1; i++) insertEdge.run(idOf(i), idOf(i + 1), "calls", "forward");
  } finally {
    db.close();
  }
  return dbPath;
}

/** Options of the synthetic scale database. */
export interface SyntheticOptions {
  /** Node count. */
  nodes: number;
  /** Edge row count. */
  edges: number;
  /** Name length with `x` padding (the pipe test uses 200). */
  nameLength?: number;
}

/**
 * Build the synthetic scale database (strategy section 7.2). Node `i`
 * has id `function:ROOT/src/f<i % 200>.ts:n<i>` and package `root`. Edge
 * `j` runs from `n<j % nodes>` to `n<(j * 31 + 17) % nodes>` (a self loop
 * moves to the next node) with type `calls`. No randomness.
 *
 * @param dir Scratch directory that receives `synthetic-<nodes>.db`.
 * @param options Node and edge counts.
 * @returns Path of the synthetic database.
 */
export function makeSyntheticDb(dir: string, options: SyntheticOptions): string {
  const { nodes, edges, nameLength } = options;
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, `synthetic-${nodes}.db`);
  const db = new Database(dbPath);
  try {
    createSchema(db);
    setMeta(db, "project_root", EXPORT_ROOT);
    const idOf = (i: number): string => `function:${EXPORT_ROOT}/src/f${i % 200}.ts:n${i}`;
    const nameOf = (i: number): string =>
      nameLength === undefined ? `n${i}` : `n${i}`.padEnd(nameLength, "x");
    const insertNode = db.prepare("INSERT INTO nodes (id, type, name, file_path, package_id) VALUES (?, ?, ?, ?, ?)");
    const insertEdge = db.prepare("INSERT INTO edges (source, target, type, direction) VALUES (?, ?, ?, ?)");
    db.exec("BEGIN;");
    for (let i = 0; i < nodes; i++) insertNode.run(idOf(i), "function", nameOf(i), `${EXPORT_ROOT}/src/f${i % 200}.ts`, "root");
    for (let j = 0; j < edges; j++) {
      const s = j % nodes;
      let t = (j * 31 + 17) % nodes;
      if (t === s) t = (t + 1) % nodes;
      insertEdge.run(idOf(s), idOf(t), "calls", "forward");
    }
    db.exec("COMMIT;");
  } finally {
    db.close();
  }
  return dbPath;
}

/**
 * Create a bare database with `createSchema` and no `project_root` row.
 *
 * @param dir Scratch directory that receives `bare.db`.
 * @returns Path of the bare database.
 */
export function makeBareDb(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "bare.db");
  const db = new Database(dbPath);
  try {
    createSchema(db);
  } finally {
    db.close();
  }
  return dbPath;
}

/** Built tiny real-scan project (strategy section 7.2). */
export interface TinyScanFixture {
  /** Scratch directory that holds the project and the database. */
  base: string;
  /** Project root passed to `scan`. */
  root: string;
  /** Database path of the scan. */
  dbPath: string;
}

/**
 * Build the tiny scan project and scan it with the real `main`: `src/a.ts`
 * imports `readFileSync` from `fs` (`alpha` calls `beta` and uses
 * `readFileSync`; class `Box`) and `src/b.ts` imports `alpha` and calls
 * `console.log`. The project holds no `tsconfig.json`, so the scanner
 * names the package `root` (probe-confirmed derived value).
 *
 * @returns The project root and the scan database path.
 */
export async function makeTinyScanProject(): Promise<TinyScanFixture> {
  const base = mkdtempSync(join(tmpdir(), "rg-export-test-"));
  const root = join(base, "tinyproj");
  const dbPath = join(base, "tiny.db");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "src/a.ts"),
    `import { readFileSync } from "fs";\n\nexport function alpha(): number {\n  return beta(readFileSync("x", "utf8").length);\n}\n\nexport function beta(n: number): number {\n  return n + 1;\n}\n\nexport class Box {\n  v = 1;\n}\n`,
  );
  writeFileSync(
    join(root, "src/b.ts"),
    `import { alpha } from "./a";\n\nexport function run(): number {\n  console.log(alpha());\n  return 0;\n}\n`,
  );
  const exitCode = await main(["bun", "repo-graph", "scan", root, dbPath]);
  if (exitCode !== 0) throw new Error(`tiny scan fixture failed with exit ${exitCode}`);
  return { base, root, dbPath };
}

/**
 * Import a production module by a caller-supplied name. The non-literal
 * specifier keeps `bun run typecheck` green while the module is absent: at
 * Red the import throws `Cannot find module`, which fails the calling test
 * for the stated missing-module reason. Green keeps the module behind the
 * recorded contract name (`export-filter`).
 *
 * @param spec Module name without the `./` prefix.
 * @returns The imported module namespace.
 */
export async function importModule(spec: string): Promise<Record<string, unknown>> {
  return (await import("./" + spec)) as Record<string, unknown>;
}

/**
 * Remove block and line comments so a static source scan sees code only.
 *
 * @param source TypeScript source text.
 * @returns The source without block and line comments.
 */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|:"'`\\])\/\/.*$/gm, "$1");
}

/**
 * Compare two strings in UTF-8 byte order.
 *
 * @param a First string.
 * @param b Second string.
 * @returns A negative, zero, or positive number in byte order.
 */
export function byteCompare(a: string, b: string): number {
  const encoder = new TextEncoder();
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  const n = Math.min(ab.length, bb.length);
  for (let i = 0; i < n; i++) {
    if (ab[i] !== bb[i]) return (ab[i] as number) - (bb[i] as number);
  }
  return ab.length - bb.length;
}

/**
 * Check that values already run in UTF-8 byte order.
 *
 * @param values Values in the order under test.
 * @returns True when no later value sorts before an earlier one.
 */
export function isByteSorted(values: string[]): boolean {
  for (let i = 1; i < values.length; i++) {
    if (byteCompare(values[i - 1] as string, values[i] as string) > 0) return false;
  }
  return true;
}

/**
 * Parse the labeled `Dropped edges: dangling=<n>, filtered=<m>` note (A3:
 * labeled integers, never a bare digit search).
 *
 * @param notes Engine notes in order.
 * @returns The labeled counts, or `null` when the note is absent.
 */
export function parseDroppedNote(notes: string[]): { dangling: number; filtered: number } | null {
  const line = notes.find((note) => note.startsWith("Dropped edges: "));
  if (line === undefined) return null;
  const match = /^Dropped edges: dangling=(\d+), filtered=(\d+)$/.exec(line);
  if (match === null) throw new Error(`dropped-edges note has an unexpected shape: ${line}`);
  return { dangling: Number(match[1]), filtered: Number(match[2]) };
}

/**
 * Build the exact dropped-edges note for the expected counts.
 *
 * @param dangling Dangling count.
 * @param filtered Filtered count.
 * @returns The expected note text.
 */
export function droppedNoteText(dangling: number, filtered: number): string {
  return `Dropped edges: dangling=${dangling}, filtered=${filtered}`;
}

/**
 * Oracle for the section 6.2 edge universe, independent of the engine:
 * plain SQL reads the distinct `(source, target, type)` triples, then the
 * caller-supplied selection decides. `kept` holds triples with both
 * endpoints selected whose type passes `edgeTypes`; `dangling` counts
 * passing triples that touch exactly one selected node whose other endpoint
 * has no node row; `filtered` counts those whose other endpoint has a row
 * and is not selected. Triples that fail `edgeTypes` count nowhere.
 *
 * @param db Open read-only database.
 * @param selected Selected node ids (the pre-rule-7 selection).
 * @param edgeTypes Edge type filter, or `undefined` for all types.
 * @returns The oracle kept triples and dropped counts.
 */
export function oracleEdgeCounts(
  db: Database,
  selected: Set<string>,
  edgeTypes: string[] | undefined,
): { kept: ExportTriple[]; dangling: number; filtered: number } {
  const rows = db.query("SELECT DISTINCT source AS s, target AS t, type AS ty FROM edges").all() as Array<{
    s: string;
    t: string;
    ty: string;
  }>;
  const have = new Set(
    (db.query("SELECT id AS id FROM nodes").all() as Array<{ id: string }>).map((row) => row.id),
  );
  const kept: ExportTriple[] = [];
  let dangling = 0;
  let filtered = 0;
  for (const row of rows) {
    if (edgeTypes !== undefined && !edgeTypes.includes(row.ty)) continue;
    const sIn = selected.has(row.s);
    const tIn = selected.has(row.t);
    if (sIn && tIn) {
      kept.push({ source: row.s, target: row.t, type: row.ty });
      continue;
    }
    if (!sIn && !tIn) continue;
    const other = sIn ? row.t : row.s;
    if (have.has(other)) filtered += 1;
    else dangling += 1;
  }
  return { kept, dangling, filtered };
}

/**
 * Oracle for the placeholder rule (RA-6), independent of the engine: a
 * placeholder is a node whose `tags` JSON array holds `unresolved`. Invalid
 * or NULL `tags` is not a placeholder.
 *
 * @param db Open read-only database.
 * @returns Ids of the placeholder nodes.
 */
export function placeholderIds(db: Database): Set<string> {
  const rows = db.query("SELECT id AS id, tags AS tags FROM nodes").all() as Array<{ id: string; tags: string | null }>;
  const out = new Set<string>();
  for (const row of rows) {
    if (row.tags === null) continue;
    try {
      const parsed: unknown = JSON.parse(row.tags);
      if (Array.isArray(parsed) && parsed.includes("unresolved")) out.add(row.id);
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * Remove the scratch directory of a fixture.
 *
 * @param path Scratch directory to remove.
 * @returns Nothing.
 */
export function cleanupDir(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

/** Scratch directory that holds one test database. Removed by `cleanupDir`. */
export function makeScratchDir(): string {
  return mkdtempSync(join(tmpdir(), "rg-export-test-"));
}
