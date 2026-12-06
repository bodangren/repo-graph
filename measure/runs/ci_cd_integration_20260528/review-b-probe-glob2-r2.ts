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

const checks: Array<[string, string]> = [
  ["a.ts", "*.ts"],
  ["src/a.ts", "*.ts"],
  ["a.ts", "**/*.ts"],
  ["a/b.ts", "**/*.ts"],
  ["src/a.ts", "src/**/*.ts"],
  ["src/x/y.ts", "src/**/*.ts"],
  ["a.ts", "*"],
  ["a/b.ts", "*"],
  ["a.ts", "a*"],
  ["a.ts", "?"],
  ["ab.ts", "a*"],
  ["a/b", "**"],
  ["a.ts", "*." + "t" + "s"],
  ["readme.md", "*.md"],
];
for (const [path, pattern] of checks) {
  console.log(
    "CASE",
    JSON.stringify({ path, pattern, new: matchesCriticalPath(path, [pattern]), old: oldMatch(path, pattern) })
  );
}

// Differential fuzz with normalization on both sides.
const alphabet = ["a", "b", "/", "*", "?", "."];
function randomString(length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}
let diffs = 0;
let starAtStart = 0;
const examples: string[] = [];
for (let i = 0; i < 50000; i++) {
  const pattern = randomString(1 + Math.floor(Math.random() * 7));
  const path = randomString(1 + Math.floor(Math.random() * 7));
  const next = matchesCriticalPath(path, [pattern]);
  const prev = oldMatch(path, pattern);
  if (next !== prev) {
    diffs++;
    if (!pattern.startsWith("*")) {
      if (examples.length < 10) examples.push(JSON.stringify({ path, pattern, next, prev }));
    } else {
      starAtStart++;
    }
  }
}
console.log("FUZZ_TRIALS 50000 DIFFS", diffs, "LEADING_STAR_DIFFS", starAtStart);
for (const example of examples) console.log("NON_LEADING_STAR_DIFF", example);
