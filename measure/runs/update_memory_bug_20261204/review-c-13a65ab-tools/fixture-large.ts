/**
 * Build a 40-file fixture whose util.ts is imported by every leaf, so a
 * changed util.ts exceeds a lowered owner cap and takes the fallback.
 *
 * Usage: TMPDIR=<own> bun fixture-large.ts <scratch-root>
 */
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const root = process.argv[2];
if (!root) throw new Error("Usage: fixture-large.ts <scratch-root>");

const project = join(root, "project40");
mkdirSync(join(project, "src"), { recursive: true });

writeFileSync(join(project, "tsconfig.json"), JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "bundler",
    strict: true,
  },
  include: ["src/**/*.ts"],
}, null, 2));

writeFileSync(join(project, "src", "util.ts"), [
  "export function add(a: number, b: number): number {",
  "  return a + b;",
  "}",
  "",
  "export const BASE = 2;",
  "",
].join("\n"));

const count = 39;
for (let index = 0; index < count; index += 1) {
  writeFileSync(join(project, "src", `leaf-${index}.ts`), [
    'import { add, BASE } from "./util";',
    "",
    `export function leaf${index}(value: number): number {`,
    `  return add(value, BASE + ${index});`,
    "}",
    "",
  ].join("\n"));
}

console.log(`fixture: ${project} (${count + 1} source files)`);
