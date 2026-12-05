import { describe, expect, it } from "bun:test";

/**
 * Phase 1 Red — failing input-parsing tests for the action (IN-1 to IN-7).
 *
 * Track: ci_cd_integration_20260528. Strategy: test-strategy.md section 8.
 * Every test fails at Red: `graphing-tools/action-inputs.ts` is absent, so
 * the loader throws the named missing-module error. No test type-imports the
 * new module, so `bun run typecheck` stays green.
 *
 * Contract names Green must provide (strategy section 7.1):
 *   `parseActionInputs(env)` reads the hyphenated keys `INPUT_BASE-REF`,
 *   `INPUT_WORKING-DIRECTORY`, `INPUT_GITHUB-TOKEN`, `INPUT_COMMENT-ON-PR`,
 *   `INPUT_FAIL-ON-IMPACT`, `INPUT_CRITICAL-PATHS`. It returns `ActionInputs`
 *   with `baseRef`, `workingDirectory`, `githubToken`, `commentOnPr`,
 *   `failOnImpact`, `criticalPaths`. Defaults: `baseRef` `""` (then the
 *   `GITHUB_BASE_REF` fallback), `workingDirectory` `"."`, `githubToken`
 *   `""`, `commentOnPr` `true`, `failOnImpact` `false`, `criticalPaths` `[]`.
 *   Booleans parse trimmed and case-insensitive; any other non-empty value
 *   throws an `Error` whose message starts with `Usage:`.
 *   `matchesCriticalPath(path, globs)` normalizes `\` to `/`, strips one
 *   leading `./`, and applies `globToRegexSource` semantics: `**` holds any
 *   text, `*` holds any text except `/`, `?` holds one character except `/`,
 *   other characters are literal, and the match covers the whole path.
 */

interface ActionInputs {
  baseRef: string;
  workingDirectory: string;
  githubToken: string;
  commentOnPr: boolean;
  failOnImpact: boolean;
  criticalPaths: string[];
}

interface InputsModule {
  parseActionInputs: (env: Record<string, string | undefined>) => ActionInputs;
  matchesCriticalPath: (path: string, globs: string[]) => boolean;
}

/** Normalize exactly as the spec pins: backslash to slash, one leading ./ removed. */
function normalizeTestPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "");
}

type NaiveToken = { kind: "literal"; value: string } | { kind: "star" | "globstar" | "globstarDirectory" | "question" };

/** Independent naive tokenizer: **\/ is an optional directory prefix, ** holds any text. */
function tokenizeNaive(pattern: string): NaiveToken[] {
  const tokens: NaiveToken[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      if (pattern[index + 2] === "/") {
        tokens.push({ kind: "globstarDirectory" });
        index += 2;
      } else {
        tokens.push({ kind: "globstar" });
        index++;
      }
    } else if (character === "*") {
      tokens.push({ kind: "star" });
    } else if (character === "?") {
      tokens.push({ kind: "question" });
    } else {
      tokens.push({ kind: "literal", value: character });
    }
  }
  return tokens;
}

/**
 * Independent naive recursive matcher with memoization. A star holds any text
 * except `/` (possibly empty, including at position zero), a globstar holds any
 * text, a globstar-directory holds an optional directory prefix, and `?` holds
 * one character except `/`.
 */
function naiveMatch(path: string, pattern: string): boolean {
  const tokens = tokenizeNaive(pattern);
  const memo = new Map<string, boolean>();
  function go(tokenIndex: number, pathIndex: number): boolean {
    const key = `${tokenIndex},${pathIndex}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let result = false;
    if (tokenIndex === tokens.length) {
      result = pathIndex === path.length;
    } else {
      const token = tokens[tokenIndex];
      if (token.kind === "literal") {
        result =
          pathIndex < path.length && path[pathIndex] === token.value && go(tokenIndex + 1, pathIndex + 1);
      } else if (token.kind === "question") {
        result = pathIndex < path.length && path[pathIndex] !== "/" && go(tokenIndex + 1, pathIndex + 1);
      } else if (token.kind === "star") {
        result =
          go(tokenIndex + 1, pathIndex) ||
          (pathIndex < path.length && path[pathIndex] !== "/" && go(tokenIndex, pathIndex + 1));
      } else if (token.kind === "globstar") {
        result = go(tokenIndex + 1, pathIndex) || (pathIndex < path.length && go(tokenIndex, pathIndex + 1));
      } else if (go(tokenIndex + 1, pathIndex)) {
        result = true;
      } else {
        for (let next = pathIndex + 1; next <= path.length && !result; next++) {
          if (path[next - 1] === "/") result = go(tokenIndex + 1, next);
        }
      }
    }
    memo.set(key, result);
    return result;
  }
  return go(0, 0);
}

/** Every pattern of length 1 to 3 over a small glob alphabet, plus curated longer forms. */
function fuzzPatterns(): string[] {
  const out = new Set<string>();
  const chars = ["a", "*", "?", "/"];
  const build = (prefix: string, depth: number): void => {
    if (depth > 0) out.add(prefix);
    if (depth === 3) return;
    for (const c of chars) build(prefix + c, depth + 1);
  };
  build("", 0);
  for (const extra of ["**", "**/*.ts", "src/**", "**/a", "a**b", "*.ts", "src\\*.ts", "./*.ts", "**/", "*/", "?*", "**?", "a*b"]) {
    out.add(extra);
  }
  return [...out];
}

/** Every path of length 1 to 3 over a small path alphabet, plus curated realistic forms. */
function fuzzPaths(): string[] {
  const out = new Set<string>();
  const chars = ["a", "b", "/", "."];
  const build = (prefix: string, depth: number): void => {
    if (depth > 0) out.add(prefix);
    if (depth === 3) return;
    for (const c of chars) build(prefix + c, depth + 1);
  };
  build("", 0);
  for (const extra of ["App.tsx", "readme.md", "src/deep/a.ts", "a/b/router.ts", "a.tsx", "src/router.ts", "./a.ts", "src\\a.ts", "a.ts", "/a", "a/"]) {
    out.add(extra);
  }
  return [...out];
}

/** Load the not-yet-existing inputs module, or throw a named missing-module error. */
async function loadInputs(): Promise<InputsModule> {
  try {
    return (await import("./" + "action-inputs")) as InputsModule;
  } catch {
    throw new Error("missing module: graphing-tools/action-inputs.ts");
  }
}

describe("action inputs", () => {
  it("IN-1 all six env keys map to ActionInputs and unknown keys are ignored", async () => {
    const { parseActionInputs } = await loadInputs();
    const inputs = parseActionInputs({
      "INPUT_BASE-REF": "main",
      "INPUT_WORKING-DIRECTORY": "apps/x",
      "INPUT_GITHUB-TOKEN": "tok",
      "INPUT_COMMENT-ON-PR": "false",
      "INPUT_FAIL-ON-IMPACT": "true",
      "INPUT_CRITICAL-PATHS": "src/a.ts",
      INPUT_FOO: "bar",
    });
    expect(inputs.baseRef).toBe("main");
    expect(inputs.workingDirectory).toBe("apps/x");
    expect(inputs.githubToken).toBe("tok");
    expect(inputs.commentOnPr).toBe(false);
    expect(inputs.failOnImpact).toBe(true);
    expect(inputs.criticalPaths).toEqual(["src/a.ts"]);
  });

  it("IN-2 an empty env gives the defaults and GITHUB_BASE_REF fills baseRef", async () => {
    const { parseActionInputs } = await loadInputs();
    const defaults = parseActionInputs({});
    expect(defaults.baseRef).toBe("");
    expect(defaults.workingDirectory).toBe(".");
    expect(defaults.githubToken).toBe("");
    expect(defaults.commentOnPr).toBe(true);
    expect(defaults.failOnImpact).toBe(false);
    expect(defaults.criticalPaths).toEqual([]);
    expect(parseActionInputs({ GITHUB_BASE_REF: "main" }).baseRef).toBe("main");
    expect(parseActionInputs({ "INPUT_BASE-REF": "", GITHUB_BASE_REF: "main" }).baseRef).toBe("main");
    expect(parseActionInputs({ "INPUT_BASE-REF": "dev", GITHUB_BASE_REF: "main" }).baseRef).toBe("dev");
  });

  it("IN-3 true and false parse with case and padding ignored, empty uses the default", async () => {
    const { parseActionInputs } = await loadInputs();
    expect(parseActionInputs({ "INPUT_COMMENT-ON-PR": " True " }).commentOnPr).toBe(true);
    expect(parseActionInputs({ "INPUT_COMMENT-ON-PR": "FALSE" }).commentOnPr).toBe(false);
    expect(parseActionInputs({ "INPUT_FAIL-ON-IMPACT": "tRuE" }).failOnImpact).toBe(true);
    expect(parseActionInputs({ "INPUT_FAIL-ON-IMPACT": " false " }).failOnImpact).toBe(false);
    expect(parseActionInputs({ "INPUT_COMMENT-ON-PR": "" }).commentOnPr).toBe(true);
    expect(parseActionInputs({ "INPUT_FAIL-ON-IMPACT": "" }).failOnImpact).toBe(false);
  });

  it("IN-4 critical-paths splits on commas and newlines, trims, drops empties, keeps order", async () => {
    const { parseActionInputs } = await loadInputs();
    expect(parseActionInputs({ "INPUT_CRITICAL-PATHS": "a.ts,b.ts\nc.ts" }).criticalPaths).toEqual([
      "a.ts",
      "b.ts",
      "c.ts",
    ]);
    expect(parseActionInputs({ "INPUT_CRITICAL-PATHS": " , \n " }).criticalPaths).toEqual([]);
    expect(parseActionInputs({}).criticalPaths).toEqual([]);
  });

  it("IN-5 glob match and no-match cases follow globToRegexSource semantics", async () => {
    const { matchesCriticalPath } = await loadInputs();
    expect(matchesCriticalPath("src/a.ts", ["src/**/*.ts"])).toBe(true);
    expect(matchesCriticalPath("src/x/y.ts", ["src/**/*.ts"])).toBe(true);
    expect(matchesCriticalPath("src/a.ts", ["*.ts"])).toBe(false);
    expect(matchesCriticalPath("src/a.ts", ["src/?.ts"])).toBe(true);
    expect(matchesCriticalPath("src/ab.ts", ["src/?.ts"])).toBe(false);
    expect(matchesCriticalPath("a[1].ts", ["a[1].ts"])).toBe(true);
    expect(matchesCriticalPath("a1.ts", ["a[1].ts"])).toBe(false);
    expect(matchesCriticalPath("src\\api\\router.ts", ["src/api/*.ts"])).toBe(true);
    expect(matchesCriticalPath("./src/a.ts", ["src/a.ts"])).toBe(true);
    expect(matchesCriticalPath("src/a.js", ["src/**/*.ts"])).toBe(false);
    expect(matchesCriticalPath("web/src/a.ts", ["src/**/*.ts"])).toBe(false);
  });

  it("IN-6 the hyphenated INPUT_BASE-REF key is read and the underscore key is ignored", async () => {
    const { parseActionInputs } = await loadInputs();
    expect(parseActionInputs({ "INPUT_BASE-REF": "main" }).baseRef).toBe("main");
    expect(parseActionInputs({ INPUT_BASE_REF: "dev" }).baseRef).toBe("");
  });

  it("IN-7 an invalid non-empty boolean is a usage error", async () => {
    const { parseActionInputs } = await loadInputs();
    for (const value of ["yes", "1"]) {
      let message = "";
      try {
        parseActionInputs({ "INPUT_COMMENT-ON-PR": value });
      } catch (error) {
        message = String((error as Error).message);
      }
      expect(message.startsWith("Usage:")).toBe(true);
      let failMessage = "";
      try {
        parseActionInputs({ "INPUT_FAIL-ON-IMPACT": value });
      } catch (error) {
        failMessage = String((error as Error).message);
      }
      expect(failMessage.startsWith("Usage:")).toBe(true);
    }
  });

  it("IN-8 leading-star globs match at position zero and agree with a naive recursive matcher", async () => {
    const { matchesCriticalPath } = await loadInputs();
    const positives: Array<[string, string]> = [
      ["a.ts", "*.ts"],
      ["App.tsx", "*.tsx"],
      ["readme.md", "*.md"],
      ["src/router.ts", "*/router.ts"],
      ["a.ts", "**/*.ts"],
      ["src/deep/a.ts", "**/*.ts"],
      ["src/a.ts", "src/**"],
    ];
    for (const [path, glob] of positives) {
      expect(matchesCriticalPath(path, [glob])).toBe(true);
    }
    const negatives: Array<[string, string]> = [
      ["src/a.ts", "*.ts"],
      ["a/b/router.ts", "*/router.ts"],
      ["a.tsx", "*.ts"],
    ];
    for (const [path, glob] of negatives) {
      expect(matchesCriticalPath(path, [glob])).toBe(false);
    }
    const start = Date.now();
    let compared = 0;
    for (const pattern of fuzzPatterns()) {
      for (const path of fuzzPaths()) {
        const expected = naiveMatch(normalizeTestPath(path), normalizeTestPath(pattern));
        const actual = matchesCriticalPath(path, [pattern]);
        compared++;
        if (expected !== actual) {
          throw new Error(
            `differential mismatch: pattern=${JSON.stringify(pattern)} path=${JSON.stringify(path)} naive=${expected} shipped=${actual}`
          );
        }
      }
    }
    expect(compared).toBeGreaterThan(2000);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
