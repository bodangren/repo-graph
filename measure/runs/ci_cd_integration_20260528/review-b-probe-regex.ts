// Review B probe 4: regex safety (ReDoS, invalid glob, metachars, NUL) for
// matchesCriticalPath / globToRegexSource in action-inputs.ts.
const { matchesCriticalPath } = await import(
  "/home/daniebo/Desktop/repo-graph/graphing-tools/action-inputs.ts"
);

function time(label: string, fn: () => unknown): void {
  const start = performance.now();
  let result: unknown;
  let error = "";
  try {
    result = fn();
  } catch (e) {
    error = String(e);
  }
  const ms = performance.now() - start;
  const flag = ms > 1000 ? "  <<< OVER 1s" : "";
  console.log(`${label}: ${ms.toFixed(1)} ms, result=${error ? "THROW " + error : JSON.stringify(result)}${flag}`);
}

// 1. classic nested-quantifier glob shape (escaped to literals + [^/]*)
time("glob (a*)*b vs a^40+c", () => matchesCriticalPath("a".repeat(40) + "c", ["(a*)*b"]));
// 2. many single stars
time("glob 'a' + '*'x50 vs a+x*10000+/ ", () => matchesCriticalPath("a" + "x".repeat(10000) + "/", ["a" + "*".repeat(50)]));
// 3. long run of '**/'
time("glob '**/'x100 vs path a*100000 (no slash)", () => matchesCriticalPath("a".repeat(100000), ["**/".repeat(100)]));
time("glob '**/'x100 vs path '/'x50000", () => matchesCriticalPath("/".repeat(50000), ["**/".repeat(100)]));
time("glob '**/'x500 vs path '/'x50000", () => matchesCriticalPath("/".repeat(50000), ["**/".repeat(500)]));
// 4. '**a' repeated
time("glob '**a'x20 vs a*50000", () => matchesCriticalPath("a".repeat(50000), ["**a".repeat(20)]));
time("glob '**a'x20 vs a*19+b*50000 (fail)", () => matchesCriticalPath("a".repeat(19) + "b".repeat(50000), ["**a".repeat(20)]));
// 5. 100000-char path with a normal glob
time("glob '**/*.ts' vs 100000-char path", () => matchesCriticalPath("x".repeat(100000), ["**/*.ts"]));
// 6. many globs at once (critical-paths list) x one long path
time("glob list of 200 '**/*.ts' vs 10000-char path", () =>
  matchesCriticalPath("x".repeat(10000), Array.from({ length: 200 }, (_, i) => `src${i}/**/*.ts`)));
// 7. invalid globs must not throw
for (const bad of ["[", "(", "\\", "{2,", "**", "[a-", "a**b"]) {
  time(`invalid/odd glob ${JSON.stringify(bad)} vs path`, () => matchesCriticalPath("a(b)c.ts", [bad]));
}
// 8. regex metacharacters are literal
time("glob 'a+b.ts' matches literal only", () => matchesCriticalPath("a+b.ts", ["a+b.ts"]));
time("glob 'a+b.ts' does NOT match aab", () => matchesCriticalPath("aab.ts", ["a+b.ts"]));
time("glob 'a{1,2}.ts' literal", () => matchesCriticalPath("a{1,2}.ts", ["a{1,2}.ts"]));
time("glob 'a(b).ts' literal", () => matchesCriticalPath("a(b).ts", ["a(b).ts"]));
// 9. NUL byte in glob and in path
time("NUL in glob", () => matchesCriticalPath("a\u0000b.ts", ["a\u0000b.ts"]));
time("NUL in path", () => matchesCriticalPath("a\u0000b.ts", ["*.ts"]));
// 10. question marks long run
time("glob '?'x2000 vs path x*2000", () => matchesCriticalPath("x".repeat(2000), ["?".repeat(2000)]));
