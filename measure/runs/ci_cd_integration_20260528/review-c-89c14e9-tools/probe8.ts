/**
 * Review C re-review probe 8 for Phase 1 of ci_cd_integration_20260528.
 * Verifies C1 through the real parseActionInputs and matchesCriticalPath with
 * real input strings: comma lists, newline lists, whitespace around entries,
 * and a leading-star glob at the root. Also prints the parsed defaults.
 */
import { parseActionInputs, matchesCriticalPath } from "../../../../graphing-tools/action-inputs";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${label} actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
}

// 1. Comma list with padding and an empty entry.
const comma = parseActionInputs({
  "INPUT_CRITICAL-PATHS": " *.ts , src/api/**/*.ts ,, **/index.ts ",
});
check("comma criticalPaths", comma.criticalPaths, ["*.ts", "src/api/**/*.ts", "**/index.ts"]);
check("comma *.ts vs a.ts", matchesCriticalPath("a.ts", comma.criticalPaths), true);
check("comma *.ts vs src/a.ts", matchesCriticalPath("src/a.ts", comma.criticalPaths), false);
check("comma src/api/**/*.ts vs src/api/x/y.ts", matchesCriticalPath("src/api/x/y.ts", comma.criticalPaths), true);
check("comma **/index.ts vs index.ts", matchesCriticalPath("index.ts", comma.criticalPaths), true);
check("comma **/index.ts vs lib/index.ts", matchesCriticalPath("lib/index.ts", comma.criticalPaths), true);

// 2. Newline list with padding and CRLF.
const newline = parseActionInputs({
  "INPUT_CRITICAL-PATHS": "*.tsx\n  src/**/router.ts\r\n\nApp.tsx",
});
check("newline criticalPaths", newline.criticalPaths, ["*.tsx", "src/**/router.ts", "App.tsx"]);
check("newline *.tsx vs App.tsx", matchesCriticalPath("App.tsx", newline.criticalPaths), true);
check("newline src/**/router.ts vs src/a/b/router.ts", matchesCriticalPath("src/a/b/router.ts", newline.criticalPaths), true);

// 3. Leading star at position zero for root-level files, and no match below root.
check("*.ts vs a.ts", matchesCriticalPath("a.ts", ["*.ts"]), true);
check("*.ts vs index.ts", matchesCriticalPath("index.ts", ["*.ts"]), true);
check("*.ts vs src/a.ts", matchesCriticalPath("src/a.ts", ["*.ts"]), false);
check("*.md vs README.md", matchesCriticalPath("README.md", ["*.md"]), true);
check("*.tsx vs App.tsx", matchesCriticalPath("App.tsx", ["*.tsx"]), true);
check("* vs a.ts", matchesCriticalPath("a.ts", ["*"]), true);
check("* vs README.md", matchesCriticalPath("README.md", ["*"]), true);
check("* vs src/a.ts", matchesCriticalPath("src/a.ts", ["*"]), false);
check("**/*.ts vs a.ts", matchesCriticalPath("a.ts", ["**/*.ts"]), true);
check("**/*.ts vs src/a.ts", matchesCriticalPath("src/a.ts", ["**/*.ts"]), true);
check("**/*.ts vs src/x/y.ts", matchesCriticalPath("src/x/y.ts", ["**/*.ts"]), true);
check("src/*.ts vs src/a.ts", matchesCriticalPath("src/a.ts", ["src/*.ts"]), true);
check("src/*.ts vs src/x/a.ts", matchesCriticalPath("src/x/a.ts", ["src/*.ts"]), false);

// 4. Normalization of backslash and leading ./ against a leading star.
check("./*.ts vs ./a.ts", matchesCriticalPath("./a.ts", ["./*.ts"]), true);
check("src\\*.ts vs src\\a.ts", matchesCriticalPath("src\\a.ts", ["src\\*.ts"]), true);

// 5. Empty critical paths never match.
const empty = parseActionInputs({});
check("default criticalPaths", empty.criticalPaths, []);
check("empty matches nothing", matchesCriticalPath("a.ts", empty.criticalPaths), false);

// 6. Defaults.
check("defaults", empty, {
  baseRef: "",
  workingDirectory: ".",
  githubToken: "",
  commentOnPr: true,
  failOnImpact: false,
  criticalPaths: [],
});

// 7. Boolean usage errors.
for (const bad of ["yes", "1", "TRUE!"]) {
  let thrown = "";
  try {
    parseActionInputs({ "INPUT_COMMENT-ON-PR": bad });
  } catch (error) {
    thrown = (error as Error).message;
  }
  check(`boolean error for ${JSON.stringify(bad)}`, thrown.startsWith("Usage: comment-on-pr must be true or false."), true);
}
check("TRUE padded parses", parseActionInputs({ "INPUT_COMMENT-ON-PR": " TRUE " }).commentOnPr, true);

console.log(`failures=${failures}`);
if (failures > 0) process.exit(1);
