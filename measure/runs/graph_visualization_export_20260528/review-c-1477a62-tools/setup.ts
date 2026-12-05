// Review C Phase 3 scratch: node_modules link, small repo + scan, real-repo scan, synthetic databases.
// Usage: bun setup.ts <scratch-root>
import { mkdirSync, writeFileSync, rmSync, symlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { createSchema } from "/home/daniebo/Desktop/repo-graph/graphing-tools/schema";

const S = process.argv[2];
if (!S) throw new Error("scratch root argument required");
const HEAD_CLI = join(S, "head/graphing-tools/repo-graph.ts");
const link = join(S, "head/node_modules");
if (!existsSync(link)) symlinkSync("/home/daniebo/Desktop/repo-graph/node_modules", link);
const env = { ...process.env, TMPDIR: join(S, "tmp") };

// small repo
const repo = join(S, "repo");
rmSync(repo, { recursive: true, force: true });
for (const d of ["src", "web"]) mkdirSync(join(repo, d), { recursive: true });
writeFileSync(
  join(repo, "src/a.ts"),
  `import { readFileSync } from "fs";
import { Thing } from "./types";
export interface Shape2 { area(): number }
export type Id = string | number;
export function alpha(): number { beta(); return readFileSync("x").length; }
export function beta(): number { return 1; }
export class Box implements Shape2 { area() { alpha(); return 1; } }
export function useThing(t: Thing): Id { return t.id; }
`,
);
writeFileSync(join(repo, "src/types.ts"), `export interface Thing { id: string }\nexport function dup() { return 1; }\n`);
writeFileSync(join(repo, "web/c.ts"), `import { alpha } from "../src/a";\nexport function dup() { return 2; }\nexport function gamma() { alpha(); return dup(); }\n`);
writeFileSync(join(repo, "package.json"), `{"name":"scratchproj"}\n`);
const small = join(S, "small.db");
rmSync(small, { force: true });
const scan = Bun.spawnSync(["bun", HEAD_CLI, "scan", repo, small], { cwd: join(S, "cwd"), env });
console.log("small scan exit", scan.exitCode);

// real repo (this repo's graphing-tools) scanned by the head CLI
const real = join(S, "real.db");
rmSync(real, { force: true });
const t0 = Date.now();
const rscan = Bun.spawnSync(["bun", HEAD_CLI, "scan", "/home/daniebo/Desktop/repo-graph", real], { cwd: join(S, "cwd"), env });
console.log("real scan exit", rscan.exitCode, "ms", Date.now() - t0);

// seeded synthetic graph
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const TYPES = ["function", "class", "interface", "type_alias", "file", "schema"];
function synth(path: string, n: number, m: number, opts: { longLabels?: boolean } = {}) {
  rmSync(path, { force: true });
  const d = new Database(path);
  createSchema(d);
  const root = "/proj";
  d.prepare("INSERT INTO meta(key, value) VALUES ('project_root', ?)").run(root);
  const r = rng(12345);
  const ins = d.prepare("INSERT INTO nodes(id, type, name, file_path, tags, package_id) VALUES (?, ?, ?, ?, ?, ?)");
  const ids: string[] = [];
  d.exec("BEGIN");
  for (let i = 0; i < n; i++) {
    const type = TYPES[i % TYPES.length]!;
    const file = `${root}/src/pkg${i % 7}/f${i % 400}.ts`;
    const id = `${type}:${file}:n${i}`;
    ids.push(id);
    const name = opts.longLabels && i % 3 === 0 ? `veryLongIdentifier_${"x".repeat(150)}_${i}` : `node${i}`;
    ins.run(id, type, name, file, null, `pkg${i % 7}`);
  }
  const e = d.prepare("INSERT INTO edges(source, target, type, direction) VALUES (?, ?, ?, 'forward')");
  const ETYPES = ["calls", "imports", "references", "contains"];
  for (let j = 0; j < m; j++) {
    const a = Math.floor(r() * n);
    // mostly local structure so the layout has clusters
    const b = r() < 0.7 ? (a + 1 + Math.floor(r() * 12)) % n : Math.floor(r() * n);
    e.run(ids[a]!, ids[b]!, ETYPES[j % ETYPES.length]!);
  }
  d.exec("COMMIT");
  d.close();
}
synth(join(S, "synth-5k.db"), 5000, 6500);
synth(join(S, "synth-10k.db"), 10000, 13000);
synth(join(S, "synth-long.db"), 60, 80, { longLabels: true });

// one-node and empty graphs
function tiny(path: string, nodes: number) {
  rmSync(path, { force: true });
  const d = new Database(path);
  createSchema(d);
  d.prepare("INSERT INTO meta(key, value) VALUES ('project_root', ?)").run("/proj");
  const ins = d.prepare("INSERT INTO nodes(id, type, name, file_path, tags, package_id) VALUES (?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < nodes; i++) ins.run(`function:/proj/src/a.ts:only${i}`, "function", `only${i}`, "/proj/src/a.ts", null, "p1");
  d.close();
}
tiny(join(S, "one.db"), 1);
tiny(join(S, "empty.db"), 0);
console.log("setup done");
