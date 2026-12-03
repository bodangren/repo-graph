// Review C scratch: build the scratch repo and scan it with the real CLI.
// Usage: bun setup.ts <scratch-root>
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const S = process.argv[2];
if (!S) throw new Error("scratch root argument required");
const repo = join(S, "repo");
const db = join(S, "repo.db");
rmSync(repo, { recursive: true, force: true });
rmSync(db, { force: true });
for (const d of ["src", "web", ".storybook"]) mkdirSync(join(repo, d), { recursive: true });
mkdirSync(join(S, "tmp"), { recursive: true });
mkdirSync(join(S, "cwd"), { recursive: true });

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

const scan = Bun.spawnSync(["bun", "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts", "scan", repo, db], {
  cwd: join(S, "cwd"),
  env: { ...process.env, TMPDIR: join(S, "tmp") },
});
console.log("scan exit", scan.exitCode);
console.log(scan.stdout.toString());
console.log(scan.stderr.toString());
