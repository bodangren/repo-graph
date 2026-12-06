// Review A r3 independent differential check of matchesCriticalPath.
// A naive reference matcher, written independently from the Red test, over a
// small alphabet. Reports every mismatch.
import { matchesCriticalPath } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-inputs.ts";

function norm(s: string): string {
  return s.replace(/\\/g, "/").replace(/^\.\//, "");
}

// Reference matcher: explicit recursive backtracking over the pattern string.
// Semantics per spec: ** holds any text; **/ optional directory prefix;
// * holds any text except "/" (including empty); ? one char except "/";
// everything else literal.
function refMatch(path: string, pattern: string): boolean {
  const p = norm(pattern);
  const s = norm(path);
  const memo = new Map<string, boolean>();
  function go(pi: number, si: number): boolean {
    const key = pi + "|" + si;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let result = false;
    if (pi === p.length) {
      result = si === s.length;
    } else if (p[pi] === "*" && p[pi + 1] === "*") {
      if (p[pi + 2] === "/") {
        if (go(pi + 3, si)) result = true;
        if (!result) {
          for (let k = si; k < s.length && !result; k++) {
            if (s[k] === "/") result = go(pi + 3, k + 1);
          }
        }
      } else {
        if (go(pi + 2, si)) result = true;
        if (!result) {
          for (let k = si + 1; k <= s.length && !result; k++) result = go(pi + 2, k);
        }
      }
    } else if (p[pi] === "*") {
      if (go(pi + 1, si)) result = true;
      if (!result) {
        for (let k = si; k < s.length && s[k] !== "/" && !result; k++) result = go(pi + 1, k + 1);
      }
    } else if (p[pi] === "?") {
      result = si < s.length && s[si] !== "/" && go(pi + 1, si + 1);
    } else {
      result = si < s.length && s[si] === p[pi] && go(pi + 1, si + 1);
    }
    memo.set(key, result);
    return result;
  }
  return go(0, 0);
}

function allPatterns(): string[] {
  const out = new Set<string>();
  const chars = ["a", "*", "?", "/"];
  const build = (prefix: string): void => {
    if (prefix.length > 0) out.add(prefix);
    if (prefix.length === 4) return;
    for (const c of chars) build(prefix + c);
  };
  build("");
  for (const extra of ["**", "**/*.ts", "src/**", "**/a", "*.ts", "src\\*.ts", "./*.ts", "**/", "*/", "a*b", "a**b", "**?", "?*", "src/**/*.ts", "*.tsx", "*/router.ts"])
    out.add(extra);
  return [...out];
}

function allPaths(): string[] {
  const out = new Set<string>();
  const chars = ["a", "b", "/", "."];
  const build = (prefix: string): void => {
    if (prefix.length > 0) out.add(prefix);
    if (prefix.length === 4) return;
    for (const c of chars) build(prefix + c);
  };
  build("");
  for (const extra of ["App.tsx", "readme.md", "src/deep/a.ts", "a/b/router.ts", "a.tsx", "src/router.ts", "./a.ts", "src\\a.ts", "a.ts", "/a", "a/", "src/a.ts", "x/y/z.ts"])
    out.add(extra);
  return [...out];
}

const patterns = allPatterns();
const paths = allPaths();
let compared = 0;
const mismatches: string[] = [];
for (const pattern of patterns) {
  for (const path of paths) {
    const expected = refMatch(path, pattern);
    const actual = matchesCriticalPath(path, [pattern]);
    compared++;
    if (expected !== actual) mismatches.push(`pattern=${JSON.stringify(pattern)} path=${JSON.stringify(path)} ref=${expected} shipped=${actual}`);
  }
}
console.log(`compared=${compared} mismatches=${mismatches.length}`);
for (const m of mismatches.slice(0, 50)) console.log("MISMATCH " + m);
if (mismatches.length > 50) console.log(`... ${mismatches.length - 50} more`);
process.exit(mismatches.length === 0 ? 0 : 1);
