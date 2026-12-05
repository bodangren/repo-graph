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
});
