import { matchesCriticalPath } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-inputs.ts";

function globToRegexSource(pattern: string): string {
  let source = "";
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      index++;
      if (pattern[index + 1] === "/") {
        source += "(?:.*/)?";
        index++;
      } else {
        source += ".*";
      }
    } else if (character === "*") {
      source += "[^/]*";
    } else if (character === "?") {
      source += "[^/]";
    } else {
      source += character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return source;
}

function oldMatch(path: string, pattern: string): boolean {
  return new RegExp(`^${globToRegexSource(pattern)}$`).test(path);
}

const time = (label: string, fn: () => void) => {
  const start = performance.now();
  fn();
  const ms = performance.now() - start;
  console.log(label, ms.toFixed(1), "ms");
};

// Correctness spot checks (IN-5 and edges).
const cases: Array<[string, string, boolean]> = [
  ["src/a.ts", "src/**/*.ts", true],
  ["src/x/y.ts", "src/**/*.ts", true],
  ["src/a.ts", "*.ts", false],
  ["src/a.ts", "src/?.ts", true],
  ["src/ab.ts", "src/?.ts", false],
  ["a[1].ts", "a[1].ts", true],
  ["src/api/router.ts", "src\\api\\router.ts", true],
  ["src/a.ts", "./src/a.ts", true],
  ["a.ts", "**/*.ts", true],
  ["src/x.ts", "src/**/x.ts", true],
  ["src/a/b/x.ts", "src/**/x.ts", true],
  ["src/ax.ts", "src/**/x.ts", false],
  ["a/b/c", "a/**", true],
  ["a/b.ts", "a**b.ts", true],
  ["ab.ts", "a**b.ts", true],
  ["a/b.ts", "a*/b.ts", false],
  ["a/b/c.ts", "a/*/*.ts", true],
  ["a/b/c/d.ts", "a/*/*.ts", false],
];
let bad = 0;
for (const [path, pattern, expected] of cases) {
  const got = matchesCriticalPath(path, [pattern]);
  if (got !== expected) {
    bad++;
    console.log("SPOT_MISMATCH", JSON.stringify({ path, pattern, expected, got }));
  }
}
console.log("SPOT_CASES", cases.length, "SPOT_MISMATCHES", bad);

// Differential fuzz: new DP matcher vs the old regex matcher.
const alphabet = ["a", "b", "/", "*", "?", "."];
function randomString(length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}
let diffs = 0;
let trialed = 0;
for (let i = 0; i < 30000; i++) {
  const pattern = randomString(1 + Math.floor(Math.random() * 7));
  const path = randomString(1 + Math.floor(Math.random() * 7));
  const next = matchesCriticalPath(path, [pattern]);
  const prev = oldMatch(path, pattern);
  trialed++;
  if (next !== prev) {
    diffs++;
    if (diffs <= 15) console.log("FUZZ_DIFF", JSON.stringify({ path, pattern, next, prev }));
  }
}
console.log("FUZZ_TRIALS", trialed, "FUZZ_DIFFS", diffs);

// The prior failing shapes.
const p20 = "**a".repeat(20);
const path4000 = "a".repeat(19) + "b".repeat(4000);
const path50000 = "a".repeat(19) + "b".repeat(50000);
time("PRIOR_k20_4000", () => console.log("  result", matchesCriticalPath(path4000, [p20])));
time("PRIOR_k20_50000", () => console.log("  result", matchesCriticalPath(path50000, [p20])));
time("LITERAL_(a*)*b", () => console.log("  result", matchesCriticalPath("a".repeat(30) + "b", ["(a*)*b"])));
time("STARS_50", () => console.log("  result", matchesCriticalPath("a".repeat(4000), ["a" + "*".repeat(50)])));
time("GLOBSTAR_DIR_100_path100k", () =>
  console.log("  result", matchesCriticalPath("/".repeat(100000) + "a", ["**/".repeat(100)]))
);
time("GLOBSTAR_DIR_500_path4k", () =>
  console.log("  result", matchesCriticalPath("/b".repeat(2000), ["**/".repeat(500)]))
);
time("NORMAL_GLOB_1000", () => {
  const globs = Array.from({ length: 1000 }, (_, i) => `src/pkg${i}/**/*.ts`);
  console.log("  result", matchesCriticalPath("src/pkg999/a/b.ts", globs));
});

// Worst-case linear product with a very large trusted glob.
for (const k of [1000, 5000, 20000]) {
  const glob = "**a".repeat(k);
  const path = "a".repeat(19) + "b".repeat(4000);
  time(`BIG_GLOB_k${k}_tok${2 * k}_path${path.length}`, () => console.log("  result", matchesCriticalPath(path, [glob])));
}
