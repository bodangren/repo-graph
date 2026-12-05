// Review C r3: create the r1 15-node fixture project and scan it into <S>/small.db with the audited CLI.
// Usage: bun smallfixture.ts <scratch-root>
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

const S = process.argv[2]!;
const repo = join(S, "repo");
rmSync(repo, { recursive: true, force: true });
for (const d of ["src", "web"]) mkdirSync(join(repo, d), { recursive: true });
writeFileSync(join(repo, "src/a.ts"), `import { readFileSync } from "fs";
import { Thing } from "./types";
export interface Shape2 { area(): number }
export type Id = string | number;
export function alpha(): number { beta(); return readFileSync("x").length; }
export function beta(): number { return 1; }
export class Box implements Shape2 { area() { alpha(); return 1; } }
export function useThing(t: Thing): Id { return t.id; }
`);
writeFileSync(join(repo, "src/types.ts"), `export interface Thing { id: string }
export function dup() { return 1; }
`);
writeFileSync(join(repo, "web/c.ts"), `import { alpha } from "../src/a";
export function dup() { return 2; }
export function gamma() { alpha(); return dup(); }
`);
writeFileSync(join(repo, "package.json"), `{"name":"scratchproj"}\n`);
const small = join(S, "small.db");
rmSync(small, { force: true });
const p = Bun.spawnSync(["bun", join(S, "head/graphing-tools/repo-graph.ts"), "scan", repo, small], {
  cwd: join(S, "cwd"),
  env: { ...process.env, TMPDIR: join(S, "tmp") },
});
console.log("small scan exit", p.exitCode, p.stdout.toString().trim(), p.stderr.toString().trim(), "exists", existsSync(small));
