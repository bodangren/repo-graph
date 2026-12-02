import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

/** The fixed seed used by default benchmark projects. */
export const BENCHMARK_SEED = 20260528;

/** The default number of source files in a benchmark project. */
export const DEFAULT_FILE_COUNT = 500;

/**
 * Create a deterministic TypeScript project for benchmark runs.
 *
 * @param dir Existing or new directory for the project.
 * @param options Optional source file count and content seed.
 * @returns Nothing.
 */
export function generateProject(
  dir: string,
  options: { files?: number; seed?: number } = {},
): void {
  const files = options.files ?? DEFAULT_FILE_COUNT;
  const seed = options.seed ?? BENCHMARK_SEED;
  if (!Number.isSafeInteger(files) || files < 1) throw new Error("files must be a whole number of 1 or more");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: { target: "ESNext", module: "ESNext", strict: true },
    include: ["src/**/*.ts"],
  }, null, 2) + "\n");

  for (let i = 0; i < files; i++) {
    const previous = i > 0 ? `import { value${i - 1} } from "./module${i - 1}";\n` : "";
    const input = i > 0 ? `value${i - 1} + ` : "";
    const offset = (seed + i * 31) % 997;
    const source = `${previous}export function value${i}(input = ${offset}): number {\n`
      + `  return ${input}input + ${i};\n`
      + `}\n\nexport function helper${i}(value: number): number {\n`
      + `  return value${i}(value);\n`
      + `}\n\nexport function adjust${i}(value: number): number {\n`
      + `  return helper${i}(value) + ${offset};\n`
      + `}\n\nexport function combine${i}(left: number, right: number): number {\n`
      + `  return adjust${i}(left) + right;\n`
      + `}\n\nexport function normalize${i}(value: number): number {\n`
      + `  return combine${i}(value, ${i});\n`
      + `}\n\nexport function evaluate${i}(value: number): number {\n`
      + `  return normalize${i}(value);\n}\n`;
    writeFileSync(join(dir, "src", `module${i}.ts`), source);
  }
}
