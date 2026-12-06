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

function normalize(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "");
}

function oldMatch(path: string, pattern: string): boolean {
  return new RegExp(`^${globToRegexSource(normalize(pattern))}$`).test(normalize(path));
}

const time = (label: string, fn: () => void) => {
  const start = performance.now();
  fn();
  const ms = performance.now() - start;
  console.log("TIME", label, ms.toFixed(1), "ms");
};

// 1. The exact F11 spot cases: leading-star false negatives must all be gone.
const f11Cases: Array<[string, string]> = [
  ["a.ts", "*.ts"],
  ["a.ts", "**/*.ts"],
  ["readme.md", "*.md"],
  ["a.ts", "*"],
  ["App.tsx", "*.tsx"],
  ["src/router.ts", "*/router.ts"],
  ["src/deep/a.ts", "**/*.ts"],
];
let f11Bad = 0;
for (const [path, pattern] of f11Cases) {
  const got = matchesCriticalPath(path, [pattern]);
  const old = oldMatch(path, pattern);
  if (!got) {
    f11Bad++;
    console.log("F11_STILL_FALSE_NEGATIVE", JSON.stringify({ path, pattern, got, old }));
  }
}
console.log("F11_CASES", f11Cases.length, "F11_STILL_FALSE_NEGATIVES", f11Bad);

// 2. Star must never consume '/'. Exhaustive over a small alphabet.
const smallAlpha = ["a", "b", "/"];
function allPaths(maxLen: number): string[] {
  const out: string[] = [];
  const build = (prefix: string, depth: number): void => {
    if (depth > 0) out.push(prefix);
    if (depth === maxLen) return;
    for (const c of smallAlpha) build(prefix + c, depth + 1);
  };
  build("", 0);
  return out;
}
let starSlashViolations = 0;
for (const path of allPaths(4)) {
  const expectedStar = !path.includes("/");
  const gotStar = matchesCriticalPath(path, ["*"]);
  if (gotStar && path.includes("/")) {
    starSlashViolations++;
    console.log("STAR_MATCHED_SLASH", JSON.stringify({ path, gotStar }));
  }
  if (gotStar !== expectedStar) {
    console.log("STAR_PROPERTY_MISMATCH", JSON.stringify({ path, expectedStar, gotStar }));
  }
}
console.log("STAR_SLASH_VIOLATIONS", starSlashViolations);

// 3. 50000-trial differential fuzz against the old regex matcher.
const alphabet = ["a", "b", "/", "*", "?", "."];
function randomString(length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}
let trials = 0;
let diffs = 0;
let leadingStarFalseNeg = 0;
let leadingStarOther = 0;
let newTrueOldFalse = 0;
let oldTrueNewFalseNonStar = 0;
const examples: string[] = [];
for (let i = 0; i < 50000; i++) {
  const pattern = randomString(1 + Math.floor(Math.random() * 7));
  const path = randomString(1 + Math.floor(Math.random() * 7));
  const next = matchesCriticalPath(path, [pattern]);
  const prev = oldMatch(path, pattern);
  trials++;
  if (next !== prev) {
    diffs++;
    if (pattern.startsWith("*")) {
      if (!next && prev) leadingStarFalseNeg++;
      else leadingStarOther++;
    } else if (next && !prev) {
      newTrueOldFalse++;
    } else if (!next && prev) {
      oldTrueNewFalseNonStar++;
    }
    if (examples.length < 25) examples.push(JSON.stringify({ path, pattern, new: next, old: prev }));
  }
}
console.log("FUZZ_TRIALS", trials, "DIFFS", diffs);
console.log("LEADING_STAR_FALSE_NEGATIVES", leadingStarFalseNeg);
console.log("LEADING_STAR_OTHER", leadingStarOther);
console.log("NEW_TRUE_OLD_FALSE", newTrueOldFalse);
console.log("OLD_TRUE_NEW_FALSE_NONSTAR", oldTrueNewFalseNonStar);
for (const example of examples) console.log("DIFF_EXAMPLE", example);

// 3b. Exhaustive short-pattern differential against the old matcher.
const patAlpha = ["a", "*", "?", "/"];
const pathAlpha = ["a", "b", "/"];
function allStrings(alpha: string[], maxLen: number): string[] {
  const out: string[] = [];
  const build = (prefix: string, depth: number): void => {
    if (depth > 0) out.push(prefix);
    if (depth === maxLen) return;
    for (const c of alpha) build(prefix + c, depth + 1);
  };
  build("", 0);
  return out;
}
const exPatterns = allStrings(patAlpha, 3);
const exPaths = allStrings(pathAlpha, 4);
let exCompared = 0;
let exDiffs = 0;
const exExamples: string[] = [];
for (const pattern of exPatterns) {
  for (const path of exPaths) {
    const next = matchesCriticalPath(path, [pattern]);
    const prev = oldMatch(path, pattern);
    exCompared++;
    if (next !== prev) {
      exDiffs++;
      if (exExamples.length < 20) exExamples.push(JSON.stringify({ path, pattern, new: next, old: prev }));
    }
  }
}
console.log("EXHAUSTIVE_COMPARED", exCompared, "EXHAUSTIVE_DIFFS", exDiffs);
for (const example of exExamples) console.log("EXHAUSTIVE_DIFF", example);

// 4. Timing on adversarial patterns and long paths.
const p20 = "**a".repeat(20);
const path4000 = "a".repeat(19) + "b".repeat(4000);
const path50000 = "a".repeat(19) + "b".repeat(50000);
time("PRIOR_k20_4000", () => console.log("  result", matchesCriticalPath(path4000, [p20])));
time("PRIOR_k20_50000", () => console.log("  result", matchesCriticalPath(path50000, [p20])));
time("GLOBSTAR_RUNS_100_path100k", () => console.log("  result", matchesCriticalPath("/".repeat(100000) + "a", ["**/".repeat(100)])));
time("GLOBSTAR_RUNS_500_path4k", () => console.log("  result", matchesCriticalPath("/b".repeat(2000), ["**/".repeat(500)])));
time("STARS_50_path4000", () => console.log("  result", matchesCriticalPath("a".repeat(4000), ["a" + "*".repeat(50)])));
time("GLOBSTAR_STARS_4000", () => console.log("  result", matchesCriticalPath("a".repeat(4000), ["**".repeat(4000)])));
time("NORMAL_GLOB_1000", () => {
  const globs = Array.from({ length: 1000 }, (_, i) => `src/pkg${i}/**/*.ts`);
  console.log("  result", matchesCriticalPath("src/pkg999/a/b.ts", globs));
});
// Large trusted glob: linear product (the F10 slow path, unchanged by the fix).
for (const k of [1000, 5000, 20000]) {
  const glob = "**a".repeat(k);
  const path = "a".repeat(19) + "b".repeat(4000);
  time(`BIG_GLOB_k${k}_tok${2 * k}_path${path.length}`, () => console.log("  result", matchesCriticalPath(path, [glob])));
}
