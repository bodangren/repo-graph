import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { main } from "./repo-graph";

type Variant = {
  name: string;
  files: Record<string, string>;
  expectedHops: number;
};

const variants: Variant[] = [
  {
    name: "upper-case and lower-case branches",
    files: {
      "entry.ts": 'import { a } from "./a"; import { b } from "./B"; export function entry(){ return a()+b(); }',
      "a.ts": 'import { leaf } from "./leaf"; export function a(){ return leaf(); }',
      "B.ts": 'import { leaf } from "./leaf"; export function b(){ return leaf(); }',
      "leaf.ts": "export function leaf(){ return 1; }",
    },
    expectedHops: 2,
  },
  {
    name: "three equal branches",
    files: {
      "entry.ts": 'import { a } from "./a"; import { b } from "./b"; import { c } from "./c"; export function entry(){ return a()+b()+c(); }',
      "a.ts": 'import { leaf } from "./leaf"; export function a(){ return leaf(); }',
      "b.ts": 'import { leaf } from "./leaf"; export function b(){ return leaf(); }',
      "c.ts": 'import { leaf } from "./leaf"; export function c(){ return leaf(); }',
      "leaf.ts": "export function leaf(){ return 1; }",
    },
    expectedHops: 2,
  },
  {
    name: "equal branches at depth three",
    files: {
      "entry.ts": 'import { a } from "./a"; import { B } from "./B"; export function entry(){ return a()+B(); }',
      "a.ts": 'import { aa } from "./aa"; export function a(){ return aa(); }',
      "B.ts": 'import { bb } from "./bb"; export function B(){ return bb(); }',
      "aa.ts": 'import { leaf } from "./leaf"; export function aa(){ return leaf(); }',
      "bb.ts": 'import { leaf } from "./leaf"; export function bb(){ return leaf(); }',
      "leaf.ts": "export function leaf(){ return 1; }",
    },
    expectedHops: 3,
  },
];

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeFixture(files: Record<string, string>): { project: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), "rg-index-set-r2-"));
  tempDirs.push(root);
  const project = join(root, "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "tsconfig.json"), JSON.stringify({
    compilerOptions: { target: "ES2020", module: "ESNext", moduleResolution: "Bundler" },
    include: ["*.ts"],
  }));
  for (const [name, source] of Object.entries(files)) writeFileSync(join(project, name), `${source}\n`);
  return { project, dbPath: join(root, "graph.db") };
}

async function invoke(...args: string[]): Promise<{ exitCode: number; output: string }> {
  const output: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...values: unknown[]) => output.push(values.join(" "));
  console.error = (...values: unknown[]) => output.push(values.join(" "));
  try {
    return {
      exitCode: await main(["bun", "repo-graph", ...args]),
      output: output.join("\n"),
    };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

function stableExpectedPath(dbPath: string, from: string, to: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const nodes = db.prepare("SELECT id, file_path, type, name FROM nodes").all() as {
      id: number;
      file_path: string;
      type: string;
      name: string;
    }[];
    const fromNode = nodes.find((node) => node.file_path.endsWith(`/${from}`));
    const toNode = nodes.find((node) => node.file_path.endsWith(`/${to}`));
    if (!fromNode || !toNode) throw new Error(`Fixture nodes missing: ${from}, ${to}`);
    const edges = db.prepare("SELECT source, target FROM edges").all() as { source: number; target: number }[];
    const next = new Map<number, number[]>();
    for (const edge of edges) next.set(edge.source, [...(next.get(edge.source) ?? []), edge.target]);
    let paths = [[fromNode.id]];
    for (let hops = 0; hops < 20; hops++) {
      const found = paths.filter((path) => path.at(-1) === toNode.id);
      if (found.length) {
        found.sort((left, right) => {
          const leftPath = left.join(" → ");
          const rightPath = right.join(" → ");
          return leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0;
        });
        return found[0].map((id) => {
          const node = nodes.find((candidate) => candidate.id === id);
          if (!node) throw new Error(`Node missing: ${id}`);
          return `${node.type}:${node.name}`;
        });
      }
      paths = paths.flatMap((path) => (next.get(path.at(-1)!) ?? [])
        .filter((id) => !path.includes(id))
        .map((id) => [...path, id]));
    }
    throw new Error(`No route from ${from} to ${to}`);
  } finally {
    db.close();
  }
}

describe("path index — stable shortest-path ties", () => {
  it.each(variants)("$name returns the same stable route with and without the path index", async ({ files, expectedHops }) => {
    const { project, dbPath } = makeFixture(files);
    expect(await invoke("scan", project, dbPath)).toMatchObject({ exitCode: 0 });

    const legacyDbPath = join(project, "legacy.db");
    copyFileSync(dbPath, legacyDbPath);
    const legacyDb = new Database(legacyDbPath);
    try {
      legacyDb.exec("DROP INDEX idx_edges_source_target");
    } finally {
      legacyDb.close();
    }

    const expectedPath = stableExpectedPath(dbPath, "entry.ts", "leaf.ts");
    const indexedJson = await invoke("path", dbPath, "entry.ts", "leaf.ts", "--json");
    const legacyJson = await invoke("path", legacyDbPath, "entry.ts", "leaf.ts", "--json");
    expect(indexedJson.exitCode).toBe(0);
    expect(legacyJson.exitCode).toBe(0);
    const indexedResult = JSON.parse(indexedJson.output);
    const legacyResult = JSON.parse(legacyJson.output);
    expect(indexedResult.hops).toBe(expectedHops);
    expect(indexedResult.path.map((node: { type: string; name: string }) => `${node.type}:${node.name}`)).toEqual(expectedPath);
    expect(legacyResult).toEqual(indexedResult);

    const indexedText = await invoke("path", dbPath, "entry.ts", "leaf.ts");
    const legacyText = await invoke("path", legacyDbPath, "entry.ts", "leaf.ts");
    expect(indexedText.exitCode).toBe(0);
    expect(indexedText.output).toBe(expectedPath.join(" → "));
    expect(legacyText).toEqual(indexedText);
  });
});
