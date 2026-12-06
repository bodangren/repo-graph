/**
 * Review C re-review probe 4 for Phase 1 of ci_cd_integration_20260528.
 * Compares the fix-round iterative matcher with the pre-fix regex matcher
 * from commit 27a74b2 so no behaviour drifted in the changed lines.
 */
import { matchesCriticalPath } from "../../../../graphing-tools/action-inputs";

function oldGlobToRegexSource(pattern: string): string {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*" && pattern[i + 1] === "*") {
      i++;
      if (pattern[i + 1] === "/") {
        source += "(?:.*/)?";
        i++;
      } else {
        source += ".*";
      }
    } else if (ch === "*") {
      source += "[^/]*";
    } else if (ch === "?") {
      source += "[^/]";
    } else {
      source += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return source;
}

function oldMatchesCriticalPath(path: string, globs: string[]): boolean {
  const normalize = (value: string): string => value.replace(/\\/g, "/").replace(/^\.\//, "");
  const normalizedPath = normalize(path);
  return globs.some((glob) => {
    const normalizedGlob = normalize(glob);
    return new RegExp(`^${oldGlobToRegexSource(normalizedGlob)}$`).test(normalizedPath);
  });
}

const globs = [
  "src/**/*.ts",
  "**/*.ts",
  "src/**/a.ts",
  "src/*.ts",
  "*.ts",
  "src/?.ts",
  "src/a.ts",
  "a[1].ts",
  "src/**",
  "**",
  "**/a/**/b.ts",
  "src/a**b.ts",
  "src/**/*.test.ts",
  "src/**/*",
  "weird/[abc].ts",
  "a.b.ts",
  "src/a+b.ts",
  "**a",
];

const paths = [
  "src/a.ts",
  "src/x/y.ts",
  "src/a.ts",
  "src/x/a.ts",
  "src/a.ts",
  "a.ts",
  "src/a.ts",
  "src/ab.ts",
  "src/a.ts",
  "a[1].ts",
  "src/a.ts",
  "a.ts",
  "src/x/a/y/b.ts",
  "src/axxb.ts",
  "src/a.test.ts",
  "src/a/b/c.ts",
  "weird/[abc].ts",
  "a.b.ts",
  "src/a+b.ts",
  "aa",
  "",
  "./src/a.ts",
  "src\\a.ts",
  "src/sub/a.ts",
];

let differences = 0;
let compared = 0;
for (const glob of globs) {
  for (const path of paths) {
    compared++;
    const before = oldMatchesCriticalPath(path, [glob]);
    const after = matchesCriticalPath(path, [glob]);
    if (before !== after) {
      differences++;
      console.log(`DIFF glob=${JSON.stringify(glob)} path=${JSON.stringify(path)} before=${before} after=${after}`);
    }
  }
}
console.log(`compared=${compared} differences=${differences}`);

// The shipped verify.ts matcher treats "**/" as ".*" and gives different answers.
function verifyGlobToRegexSource(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*" && pattern[i + 1] === "*") {
      out += ".*";
      i++;
    } else if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return out;
}

for (const glob of ["src/**/*.ts", "**/*.ts", "src/**/a.ts"]) {
  for (const path of ["src/a.ts", "a.ts", "src/x/a.ts"]) {
    const verify = new RegExp(`^${verifyGlobToRegexSource(glob)}$`).test(path);
    const action = matchesCriticalPath(path, [glob]);
    if (verify !== action) {
      console.log(`VERIFY-DIVERGENCE glob=${glob} path=${path} verify=${verify} action=${action}`);
    }
  }
}
