/**
 * Build a small TypeScript project for Review C contract probes.
 *
 * Usage: TMPDIR=<own> bun fixture.ts <scratch-root>
 *
 * Layout: src/hub.ts imports src/leaf-N.ts; each leaf imports src/util.ts.
 * 12 source files; one tsconfig.json at the root.
 */
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const root = process.argv[2];
if (!root) throw new Error("Usage: fixture.ts <scratch-root>");

const project = join(root, "project");
mkdirSync(join(project, "src"), { recursive: true });

writeFileSync(join(project, "tsconfig.json"), JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "bundler",
    strict: true,
    allowJs: false,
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

const leafCount = 10;
for (let index = 0; index < leafCount; index += 1) {
  writeFileSync(join(project, "src", `leaf-${index}.ts`), [
    'import { add, BASE } from "./util";',
    "",
    `export function leaf${index}(value: number): number {`,
    `  return add(value, BASE + ${index});`,
    "}",
    "",
  ].join("\n"));
}

writeFileSync(join(project, "src", "hub.ts"), [
  ...Array.from({ length: leafCount }, (_, index) => `import { leaf${index} } from "./leaf-${index}";`),
  'import { add } from "./util";',
  "",
  "export function hub(value: number): number {",
  ...Array.from({ length: leafCount }, (_, index) => `  value = leaf${index}(value);`),
  "  return add(value, 1);",
  "}",
  "",
].join("\n"));

console.log(`fixture: ${project} (${leafCount + 2} source files)`);
