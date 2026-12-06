// Review B probe 4b: remaining regex cases (safe ones) after the hang case.
const { matchesCriticalPath } = await import(
  "/home/daniebo/Desktop/repo-graph/graphing-tools/action-inputs.ts"
);
function time(label: string, fn: () => unknown): void {
  const start = performance.now();
  let result: unknown; let error = "";
  try { result = fn(); } catch (e) { error = String(e); }
  const ms = performance.now() - start;
  console.log(`${label}: ${ms.toFixed(1)} ms, result=${error ? "THROW " + error : JSON.stringify(result)}${ms > 1000 ? "  <<< OVER 1s" : ""}`);
}
time("glob '**/*.ts' vs 100000-char path", () => matchesCriticalPath("x".repeat(100000), ["**/*.ts"]));
time("glob list of 200 'srcN/**/*.ts' vs 10000-char path", () =>
  matchesCriticalPath("x".repeat(10000), Array.from({ length: 200 }, (_, i) => `src${i}/**/*.ts`)));
for (const bad of ["[", "(", "\\", "{2,", "**", "[a-", "a**b"]) {
  time(`odd glob ${JSON.stringify(bad)}`, () => matchesCriticalPath("a(b)c.ts", [bad]));
}
time("glob 'a+b.ts' literal match", () => matchesCriticalPath("a+b.ts", ["a+b.ts"]));
time("glob 'a+b.ts' does NOT match aab", () => matchesCriticalPath("aab.ts", ["a+b.ts"]));
time("glob 'a{1,2}.ts' literal", () => matchesCriticalPath("a{1,2}.ts", ["a{1,2}.ts"]));
time("glob 'a(b).ts' literal", () => matchesCriticalPath("a(b).ts", ["a(b).ts"]));
time("NUL in glob", () => matchesCriticalPath("a\u0000b.ts", ["a\u0000b.ts"]));
time("NUL in path", () => matchesCriticalPath("a\u0000b.ts", ["*.ts"]));
time("glob '?'x2000 vs 2000-char path", () => matchesCriticalPath("x".repeat(2000), ["?".repeat(2000)]));
