import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { runPath } from "./commands";
import { createIndexes } from "./indexes";
import { main } from "./repo-graph";
import { createSchema } from "./schema";

/**
 * Adversarial tests for the path tie rule: among the shortest routes, the route with the
 * lowest id-chain text (UTF-8 byte order, the SQLite BINARY collation) wins. The output must
 * not depend on edge insertion order, the edge index set, planner statistics, or scan order.
 * The oracle enumerates every simple route by brute force and shares no code with the product.
 */

const SEP = " → ";
const EDGE_INDEXES = [
  "idx_edges_source",
  "idx_edges_source_target",
  "idx_edges_target",
  "idx_edges_type",
  "idx_edges_source_type",
  "idx_edges_target_type",
];

type Edge = [source: string, target: string, type?: string];
type Shape = { name: string; nodes: string[]; edges: Edge[]; from: string; to: string };
type Variant = { name: string; keep: string[]; analyze?: boolean; reverseScan?: boolean };

const without = (...drop: string[]): string[] => EDGE_INDEXES.filter((name) => !drop.includes(name));
const variants: Variant[] = [
  { name: "all edge indexes", keep: EDGE_INDEXES },
  { name: "legacy: no source-target", keep: without("idx_edges_source_target") },
  { name: "no source", keep: without("idx_edges_source") },
  { name: "no source and no source-target", keep: without("idx_edges_source", "idx_edges_source_target") },
  { name: "no typed edge indexes", keep: without("idx_edges_source_type", "idx_edges_target_type") },
  { name: "only source-target", keep: ["idx_edges_source_target"] },
  { name: "no edge index", keep: [] },
  { name: "all edge indexes, analyzed", keep: EDGE_INDEXES, analyze: true },
  { name: "all edge indexes, reversed scan order", keep: EDGE_INDEXES, reverseScan: true },
  { name: "no edge index, reversed scan order", keep: [], reverseScan: true },
];

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildDatabase(dir: string, shape: Shape, edgeOrder: "given" | "reversed"): string {
  const file = join(dir, "base.db");
  const db = new Database(file);
  try {
    createSchema(db);
    createIndexes(db);
    const insertNode = db.prepare("INSERT INTO nodes (id, type, name, file_path) VALUES (?, 'file', ?, ?)");
    for (const id of shape.nodes) insertNode.run(id, id, id);
    const insertEdge = db.prepare("INSERT INTO edges (source, target, type, direction) VALUES (?, ?, ?, 'forward')");
    const edges = edgeOrder === "given" ? shape.edges : [...shape.edges].reverse();
    for (const [source, target, type] of edges) insertEdge.run(source, target, type ?? "imports");
  } finally {
    db.close();
  }
  return file;
}

function applyVariant(base: string, dir: string, variant: Variant, index: number): string {
  const file = join(dir, `variant-${index}.db`);
  copyFileSync(base, file);
  const db = new Database(file);
  try {
    for (const name of EDGE_INDEXES) if (!variant.keep.includes(name)) db.exec(`DROP INDEX IF EXISTS ${name}`);
    if (variant.analyze) db.exec("ANALYZE");
  } finally {
    db.close();
  }
  return file;
}

type PathRun = { textOutput: string; textCode: number; jsonOutput: string; jsonCode: number };

function readPath(file: string, variant: Variant, from: string, to: string): PathRun {
  const db = new Database(file);
  const originalError = console.error;
  console.error = () => {};
  try {
    if (variant.reverseScan) db.exec("PRAGMA reverse_unordered_selects = ON");
    const text = runPath(db, from, to);
    const json = runPath(db, from, to, { json: true });
    return { textOutput: text.output, textCode: text.exitCode, jsonOutput: json.output, jsonCode: json.exitCode };
  } finally {
    console.error = originalError;
    db.close();
  }
}

/** Brute force: every simple route up to 20 hops; fewest hops, then lowest UTF-8 byte text. */
function oracle(edges: Edge[], from: string, to: string): string[] | undefined {
  const next = new Map<string, string[]>();
  for (const [source, target] of edges) next.set(source, [...(next.get(source) ?? []), target]);
  let frontier: string[][] = (next.get(from) ?? []).map((target) => [from, target]);
  for (let hops = 1; hops <= 20 && frontier.length > 0; hops++) {
    const found = frontier.filter((route) => route.at(-1) === to);
    if (found.length > 0) {
      found.sort((left, right) => Buffer.compare(Buffer.from(left.join(SEP), "utf8"), Buffer.from(right.join(SEP), "utf8")));
      return found[0];
    }
    frontier = frontier.flatMap((route) => (next.get(route.at(-1) ?? "") ?? []).filter((id) => !route.includes(id)).map((id) => [...route, id]));
  }
  return undefined;
}

const diamond = (name: string, left: string, right: string): Shape => ({
  name,
  nodes: ["s", left, right, "t"],
  edges: [["s", left], ["s", right], [left, "t"], [right, "t"]],
  from: "s",
  to: "t",
});

function parallelChains(length: number): Shape {
  const upper = Array.from({ length: length - 1 }, (_, i) => `a${i}`);
  const lower = Array.from({ length: length - 1 }, (_, i) => `B${i}`);
  const edges: Edge[] = [];
  for (const chain of [lower, upper]) {
    let previous = "s";
    for (const id of chain) {
      edges.push([previous, id]);
      previous = id;
    }
    edges.push([previous, "t"]);
  }
  return { name: `two parallel chains of ${length} hops`, nodes: ["s", ...upper, ...lower, "t"], edges, from: "s", to: "t" };
}

function ladder(layers: number): Shape {
  const rungs: string[][] = [["s"]];
  for (let layer = 1; layer < layers; layer++) rungs.push([`l${layer}y`, `l${layer}X`]);
  rungs.push(["t"]);
  const edges: Edge[] = [];
  for (let layer = 0; layer + 1 < rungs.length; layer++) {
    for (const source of rungs[layer]) for (const target of rungs[layer + 1]) edges.push([source, target]);
  }
  return { name: `ladder of ${layers} hops`, nodes: rungs.flat(), edges, from: "s", to: "t" };
}

const fanOut = Array.from({ length: 50 }, (_, i) => (i % 3 === 0 ? `M${(i * 37) % 50}x` : `m${(i * 11) % 50}-${i}`));

const shapes: Shape[] = [
  diamond("two routes with upper-case and lower-case middles", "a", "B"),
  diamond("middle ids where one is a prefix of the other, text order differs from tuple order", "a", "a b"),
  diamond("middle ids with punctuation and spaces", "a-b", "a_b"),
  diamond("middle ids with accents", "é", "e"),
  diamond("middle ids where UTF-8 byte order differs from UTF-16 order", "😀", "Ａ"),
  diamond("middle ids that are numbers", "m10", "m2"),
  { name: "three routes, edges listed against text order", nodes: ["s", "c", "a", "b", "t"], edges: [["s", "c"], ["s", "a"], ["s", "b"], ["c", "t"], ["a", "t"], ["b", "t"]], from: "s", to: "t" },
  {
    name: "fifty equal routes",
    nodes: ["s", ...fanOut, "t"],
    edges: [...fanOut.map((id): Edge => ["s", id]), ...fanOut.map((id): Edge => [id, "t"])],
    from: "s",
    to: "t",
  },
  parallelChains(2),
  parallelChains(3),
  parallelChains(5),
  ladder(5),
  {
    name: "a shorter route with a higher text beats a longer route with a lower text",
    nodes: ["s", "a", "b", "z", "t"],
    edges: [["s", "a"], ["a", "b"], ["b", "t"], ["s", "z"], ["z", "t"]],
    from: "s",
    to: "t",
  },
  {
    name: "a self-loop on the source and on a middle node",
    nodes: ["s", "a", "b", "t"],
    edges: [["s", "s"], ["s", "a"], ["a", "a"], ["s", "b"], ["b", "b"], ["a", "t"], ["b", "t"]],
    from: "s",
    to: "t",
  },
  {
    name: "a cycle with an equal-length alternative",
    nodes: ["s", "a", "b", "t"],
    edges: [["s", "a"], ["a", "b"], ["b", "a"], ["a", "t"], ["b", "t"], ["s", "b"]],
    from: "s",
    to: "t",
  },
  {
    name: "duplicate edges of several types between the same nodes",
    nodes: ["s", "a", "b", "t"],
    edges: [["s", "b"], ["s", "b", "calls"], ["s", "a", "calls"], ["a", "t"], ["b", "t", "depends_on"], ["b", "t"]],
    from: "s",
    to: "t",
  },
  { name: "no route", nodes: ["s", "a", "t"], edges: [["s", "a"]], from: "s", to: "t" },
];

describe("path tie rule — brute-force oracle across edge-index variants", () => {
  for (const shape of shapes) {
    for (const edgeOrder of ["given", "reversed"] as const) {
      it(`${shape.name} (edges ${edgeOrder}) returns the lowest-text shortest route on every index variant`, () => {
        const dir = tempDir("rg-index-set-adv-");
        const base = buildDatabase(dir, shape, edgeOrder);
        const expected = oracle(shape.edges, shape.from, shape.to);
        const runs = variants.map((variant, index) => readPath(applyVariant(base, dir, variant, index), variant, shape.from, shape.to));

        for (const [index, run] of runs.entries()) {
          expect({ variant: variants[index].name, run }).toEqual({ variant: variants[index].name, run: runs[0] });
        }
        if (expected === undefined) {
          expect(runs[0].textCode).toBe(1);
          expect(runs[0].textOutput).toBe("(no path found)");
          expect(JSON.parse(runs[0].jsonOutput)).toEqual({ found: false });
          return;
        }
        expect(runs[0].textCode).toBe(0);
        expect(runs[0].textOutput).toBe(expected.map((id) => `file:${id}`).join(SEP));
        const json = JSON.parse(runs[0].jsonOutput) as { found: boolean; hops: number; path: { id: string }[] };
        expect(json.found).toBe(true);
        expect(json.hops).toBe(expected.length - 1);
        expect(json.path.map((node) => node.id)).toEqual(expected);
      });
    }
  }
});

describe("path tie rule — real scans", () => {
  type Fixture = { name: string; files: Record<string, string>; from: string; to: string };

  const importer = (imports: [specifier: string, symbol: string][], fn: string): string =>
    `${imports.map(([specifier, symbol]) => `import { ${symbol} } from "${specifier}";`).join(" ")} export function ${fn}(){ return ${imports.map(([, symbol]) => `${symbol}()`).join("+") || "1"}; }`;
  const leaf = "export function leaf(){ return 1; }";

  const wideNames = Array.from({ length: 50 }, (_, i) => `m${String(i).padStart(2, "0")}`);
  const shuffled = [...wideNames].sort((left, right) => ((left.charCodeAt(2) * 7 + left.charCodeAt(1)) % 13) - ((right.charCodeAt(2) * 7 + right.charCodeAt(1)) % 13) || left.localeCompare(right));
  const wide: Record<string, string> = {
    "entry.ts": importer(shuffled.map((name): [string, string] => [`./${name}`, name]), "entry"),
    "leaf.ts": leaf,
  };
  for (const name of wideNames) wide[`${name}.ts`] = importer([["./leaf", "leaf"]], name);

  const oddNames = ["é", "日本", "A b", "a-b", "a_b", "a.b", "Z", "z", "ÿ", "😀"];
  const odd: Record<string, string> = {
    "entry.ts": importer(oddNames.map((name, i): [string, string] => [`./${name}`, `f${i}`]), "entry"),
    "leaf.ts": leaf,
  };
  oddNames.forEach((name, i) => {
    odd[`${name}.ts`] = importer([["./leaf", "leaf"]], `f${i}`);
  });

  const fixtures: Fixture[] = [
    { name: "fifty equal import routes in shuffled import order", files: wide, from: "entry.ts", to: "leaf.ts" },
    { name: "equal import routes through file names with accents, CJK, emoji, spaces, and punctuation", files: odd, from: "entry.ts", to: "leaf.ts" },
    {
      name: "equal routes of three hops through upper-case and lower-case chains",
      files: {
        "entry.ts": importer([["./a0", "a0"], ["./B0", "B0"]], "entry"),
        "a0.ts": importer([["./a1", "a1"]], "a0"),
        "a1.ts": importer([["./leaf", "leaf"]], "a1"),
        "B0.ts": importer([["./B1", "B1"]], "B0"),
        "B1.ts": importer([["./leaf", "leaf"]], "B1"),
        "leaf.ts": leaf,
      },
      from: "entry.ts",
      to: "leaf.ts",
    },
  ];

  async function invoke(...args: string[]): Promise<{ exitCode: number; output: string }> {
    const output: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...values: unknown[]) => output.push(values.join(" "));
    console.error = (...values: unknown[]) => output.push(values.join(" "));
    try {
      return { exitCode: await main(["bun", "repo-graph", ...args]), output: output.join("\n") };
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
  }

  async function invokeOn(file: string, variant: Variant, fixture: Fixture, json: boolean): Promise<{ exitCode: number; output: string }> {
    if (variant.reverseScan) {
      const db = new Database(file);
      const originalError = console.error;
      console.error = () => {};
      try {
        db.exec("PRAGMA reverse_unordered_selects = ON");
        const result = runPath(db, fixture.from, fixture.to, json ? { json: true } : undefined);
        return { exitCode: result.exitCode, output: result.output };
      } finally {
        console.error = originalError;
        db.close();
      }
    }
    return invoke("path", file, fixture.from, fixture.to, ...(json ? ["--json"] : []));
  }

  for (const fixture of fixtures) {
    it(`${fixture.name} returns the lowest-text route on every index variant`, async () => {
      const root = tempDir("rg-index-set-adv-scan-");
      const project = join(root, "project");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "tsconfig.json"), JSON.stringify({
        compilerOptions: { target: "ES2020", module: "ESNext", moduleResolution: "Bundler" },
        include: ["*.ts"],
      }));
      for (const [name, source] of Object.entries(fixture.files)) writeFileSync(join(project, name), `${source}\n`);
      const base = join(root, "graph.db");
      expect(await invoke("scan", project, base)).toMatchObject({ exitCode: 0 });

      const reader = new Database(base, { readonly: true });
      let expectedIds: string[] | undefined;
      try {
        const edges = (reader.prepare("SELECT source, target FROM edges").all() as { source: string; target: string }[]).map((edge): Edge => [edge.source, edge.target]);
        const idOf = (file: string): string => (reader.prepare("SELECT id FROM nodes WHERE type = 'file' AND file_path LIKE ?").get(`%/${file}`) as { id: string }).id;
        expectedIds = oracle(edges, idOf(fixture.from), idOf(fixture.to));
      } finally {
        reader.close();
      }
      expect(expectedIds).toBeDefined();

      const runs: PathRun[] = [];
      for (const [index, variant] of variants.entries()) {
        const file = applyVariant(base, root, variant, index);
        const text = await invokeOn(file, variant, fixture, false);
        const json = await invokeOn(file, variant, fixture, true);
        runs.push({ textOutput: text.output, textCode: text.exitCode, jsonOutput: json.output, jsonCode: json.exitCode });
      }
      for (const [index, run] of runs.entries()) {
        expect({ variant: variants[index].name, run }).toEqual({ variant: variants[index].name, run: runs[0] });
      }
      const json = JSON.parse(runs[0].jsonOutput) as { found: boolean; path: { id: string }[] };
      expect(json.found).toBe(true);
      expect(json.path.map((node) => node.id)).toEqual(expectedIds ?? []);
    });
  }
});
