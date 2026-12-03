// Review C r2 scratch: build the scratch repo, two synthetic databases, a real-graph copy,
// and node_modules links for the d60bd13 (base) and 1d63224 (head) archives.
// Usage: bun setup.ts <scratch-root>
import { mkdirSync, writeFileSync, rmSync, symlinkSync, existsSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { createSchema } from "/home/daniebo/Desktop/repo-graph/graphing-tools/schema";

const S = process.argv[2];
if (!S) throw new Error("scratch root argument required");
const REPO_CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const repo = join(S, "repo");
const db = join(S, "repo.db");
rmSync(repo, { recursive: true, force: true });
rmSync(db, { force: true });
for (const d of ["src", "web", ".storybook"]) mkdirSync(join(repo, d), { recursive: true });
mkdirSync(join(S, "tmp"), { recursive: true });
mkdirSync(join(S, "cwd"), { recursive: true });

for (const side of ["base", "head"]) {
  const link = join(S, side, "node_modules");
  if (!existsSync(link)) symlinkSync("/home/daniebo/Desktop/repo-graph/node_modules", link);
}

writeFileSync(
  join(repo, "src/a.ts"),
  `import { readFileSync } from "fs";
import { Thing } from "./types";

export interface Shape2 { area(): number }
export type Id = string | number;

export function alpha(): number {
  beta();
  return readFileSync("x").length;
}

export function beta(): number {
  return 1;
}

export class Box implements Shape2 {
  area() { alpha(); return 1; }
}

export function useThing(t: Thing): Id {
  return t.id;
}
`,
);
writeFileSync(join(repo, "src/types.ts"), `export interface Thing { id: string }\nexport function dup() { return 1; }\n`);
writeFileSync(
  join(repo, "web/c.ts"),
  `import { alpha } from "../src/a";\nexport function dup() { return 2; }\nexport function gamma() { alpha(); console.log("x"); return dup(); }\n`,
);
writeFileSync(join(repo, ".storybook/main.ts"), `export function storyConfig() { return {}; }\n`);
writeFileSync(join(repo, "package.json"), `{"name":"scratchproj"}\n`);

const scan = Bun.spawnSync(["bun", REPO_CLI, "scan", repo, db], {
  cwd: join(S, "cwd"),
  env: { ...process.env, TMPDIR: join(S, "tmp") },
});
console.log("scan exit", scan.exitCode);

// Synthetic databases: edge-case file paths and names for the cluster regroup in export-dot.ts.
function synth(path: string, withRoot: boolean) {
  rmSync(path, { force: true });
  const d = new Database(path);
  createSchema(d);
  const root = "/proj";
  if (withRoot) d.prepare("INSERT INTO meta(key, value) VALUES ('project_root', ?)").run(root);
  const p = (rel: string) => (withRoot ? `${root}/${rel}` : rel);
  const ins = d.prepare(
    "INSERT INTO nodes(id, type, name, file_path, tags, package_id) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const long = "n".repeat(150) + "😀".repeat(80);
  const rows: Array<[string, string, string, string, string | null, string | null]> = [
    [`function:${p("src/a.ts")}:alpha`, "function", "alpha", p("src/a.ts"), null, "p1"],
    [`function:${p("src/a.ts")}:beta`, "function", "beta", p("src/a.ts"), null, "p1"],
    [`class:${p("src/a.ts")}:Box`, "class", "Box", p("src/a.ts"), null, "p1"],
    [`interface:${p("src/a.ts")}:Shape`, "interface", "Shape", p("src/a.ts"), null, "p1"],
    [`type_alias:${p("src/a.ts")}:Id`, "type_alias", "Id", p("src/a.ts"), null, "p1"],
    [`file:${p("src/a.ts")}`, "file", "a.ts", p("src/a.ts"), null, "p1"],
    [`function:${p("src/z.ts")}:zed`, "function", "zed", p("src/z.ts"), null, "p2"],
    [`function:${p("src/ä.ts")}:umlaut`, "function", "umlaut", p("src/ä.ts"), null, "p2"],
    [`function:${p("src/a b.ts")}:space`, "function", "space", p("src/a b.ts"), null, "p2"],
    [`function:${p('src/a"q.ts')}:quote`, "function", 'qu"ote', p('src/a"q.ts'), null, "p2"],
    [`function:${p("src/back\\slash.ts")}:bs`, "function", "back\\slash", p("src/back\\slash.ts"), null, "p2"],
    [`function:${p("src/new\nline.ts")}:nl`, "function", "new\nline", p("src/new\nline.ts"), null, "p2"],
    [`function:${p("src/😀.ts")}:emoji`, "function", long, p("src/😀.ts"), null, "p2"],
    [`function:${p("__proto__")}:proto`, "function", "proto", p("__proto__"), null, "p2"],
    [`function:${p("constructor")}:ctor`, "function", "ctor", p("constructor"), null, "p2"],
    [`function:${p("src/a.ts")}:a"id`, "function", 'a"id', p("src/a.ts"), null, "p1"],
    ["function::phantom", "function", "phantom", "", '["unresolved"]', null],
    ["function::readFileSync", "function", "readFileSync", "", '["unresolved"]', "p1"],
    ["param::loose", "param", "loose", "", null, "p1"],
    ["interface::loose2", "interface", "loose2", "", null, null],
  ];
  for (const r of rows) ins.run(...r);
  const e = d.prepare("INSERT INTO edges(source, target, type, direction) VALUES (?, ?, ?, 'forward')");
  const id = (i: number) => rows[i]![0];
  e.run(id(0), id(1), "calls");
  e.run(id(0), id(1), "calls");
  e.run(id(2), id(0), "calls");
  e.run(id(2), id(3), "implements");
  e.run(id(6), id(0), "calls");
  e.run(id(7), id(6), "imports");
  e.run(id(12), id(13), "calls");
  e.run(id(0), id(16), "calls");
  e.run(id(0), id(17), "calls");
  e.run(id(18), id(19), "has_field");
  e.run(id(1), "function:/gone:missing", "calls");
  e.run(id(15), id(0), "references");
  e.run(id(5), id(0), "contains");
  d.close();
}
synth(join(S, "synth-root.db"), true);
synth(join(S, "synth-noroot.db"), false);

const real = "/home/daniebo/.cache/repo-graph-scratch/graph-self-20261130.db";
if (existsSync(real)) copyFileSync(real, join(S, "real.db"));
console.log("setup done; real.db copied:", existsSync(join(S, "real.db")));
