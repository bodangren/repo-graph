import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { parseArgs } from "./cli";
import {
  EXPECTED_DIFF_FILES,
  cleanupFixture,
  corruptDb,
  importModule,
  runMain,
  stripComments,
  makeDiffFixture,
  type DiffFixture,
} from "./diff-fixtures";

/**
 * Phase 1 Red — failing tests for the `repo-graph diff` verb wiring (CLI-1
 * to CLI-4) and the module boundaries (ARC-1, ARC-2).
 *
 * Track: git_diff_mode_20260716. Strategy: test-strategy.md section 8. Every
 * test fails at Red: `parseArgs` throws `Unknown subcommand: diff`, `main()`
 * rethrows it, `help diff` prints no diff usage, and
 * `graphing-tools/git.ts` plus `graphing-tools/diff.ts` are absent.
 *
 * Contract names Green must follow (strategy section 6):
 *   `DIFF_USAGE` in `cli.ts` is
 *   `Usage: repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]`.
 *   `parseArgs(["bun","repo-graph","diff",...])` returns
 *   `{ subcommand: "diff", args: { dbPath, ref, committed, json, depth, scope, strict } }`;
 *   defaults are `committed`, `json`, `strict` = `false`, `depth`, `scope` = `undefined`.
 *   `--depth` takes a whole number of 1 or more (`/^[1-9]\d*$/`); the parser
 *   rejects unknown options, extra positionals, missing values, repeated
 *   options, and the `--flag=value` form with an `Error` whose message starts
 *   with `Usage`. `main` catches it for `argv[2] === "diff"` and returns 2
 *   with empty stdout, as it does for `benchmark`. `help diff` prints the
 *   usage line, the five flags, and the sentence
 *   `does not rebuild the graph at <git-ref>`; the `Commands:` block holds a
 *   `diff` row. `git.ts` exports `runGit` and `resolveGitRef` (moved verbatim
 *   from `verify.ts`); `diff.ts` imports `./git` and starts no shell;
 *   `handleDiff` in `repo-graph.ts` opens the DB with `{ readonly: true }`.
 *
 * Dynamic imports use a non-literal specifier, so `bun run typecheck` stays
 * green at Red (strategy section 7.3).
 */

const GRAPHING_DIR = join(import.meta.dir, ".");
const REF = "HEAD~2";

/** Parsed shape of the diff verb. The cast hides the union that Green extends. */
interface ParsedDiff {
  subcommand: string;
  args: {
    dbPath: string;
    ref: string;
    committed: boolean;
    json: boolean;
    depth?: number;
    scope?: string;
    strict: boolean;
  };
}

/** Parse diff arguments. The cast hides the union that Green extends. */
function parseDiff(...rest: string[]): ParsedDiff {
  return parseArgs(["bun", "repo-graph", "diff", ...rest]) as unknown as ParsedDiff;
}

/** Read a tool source file with comments stripped, or throw a named missing-module error. */
function readTool(name: string): string {
  try {
    return stripComments(readFileSync(join(GRAPHING_DIR, name), "utf8"));
  } catch {
    throw new Error(`missing module: graphing-tools/${name}`);
  }
}

let fx: DiffFixture;
const tempDirs: string[] = [];

beforeAll(async () => {
  fx = await makeDiffFixture();
}, 120_000);

afterAll(() => {
  cleanupFixture(fx);
  while (tempDirs.length > 0) rmSync(tempDirs.pop() as string, { recursive: true, force: true });
});

/** Make a temp directory under the scratch TMPDIR that the test run removes. */
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rg-diff-cli-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("diff verb parser", () => {
  it("CLI-1 no flags give the defaults", () => {
    const parsed = parseDiff(fx.dbPath, REF);
    expect(parsed.subcommand).toBe("diff");
    expect(parsed.args.dbPath).toBe(fx.dbPath);
    expect(parsed.args.ref).toBe(REF);
    expect(parsed.args.committed).toBe(false);
    expect(parsed.args.json).toBe(false);
    expect(parsed.args.depth).toBeUndefined();
    expect(parsed.args.scope).toBeUndefined();
    expect(parsed.args.strict).toBe(false);
  });

  it("CLI-1 --committed alone", () => {
    const parsed = parseDiff(fx.dbPath, REF, "--committed");
    expect(parsed.args.committed).toBe(true);
    expect(parsed.args.json).toBe(false);
    expect(parsed.args.strict).toBe(false);
  });

  it("CLI-1 --json and -j alone", () => {
    for (const flag of ["--json", "-j"]) {
      const parsed = parseDiff(fx.dbPath, REF, flag);
      expect(parsed.args.json).toBe(true);
    }
  });

  it("CLI-1 --depth 3 and -d 3 alone give a number", () => {
    for (const flag of ["--depth", "-d"]) {
      const parsed = parseDiff(fx.dbPath, REF, flag, "3");
      expect(parsed.args.depth).toBe(3);
      expect(typeof parsed.args.depth).toBe("number");
    }
  });

  it("CLI-1 --scope and --strict alone", () => {
    const scoped = parseDiff(fx.dbPath, REF, "--scope", "src");
    expect(scoped.args.scope).toBe("src");
    const strict = parseDiff(fx.dbPath, REF, "--strict");
    expect(strict.args.strict).toBe(true);
  });

  it("CLI-1 all flags in either order", () => {
    for (const rest of [
      [fx.dbPath, REF, "--committed", "--json", "--depth", "3", "--scope", "src", "--strict"],
      ["--committed", "--json", "--depth", "3", "--scope", "src", "--strict", fx.dbPath, REF],
    ]) {
      const parsed = parseDiff(...rest);
      expect(parsed.subcommand).toBe("diff");
      expect(parsed.args.dbPath).toBe(fx.dbPath);
      expect(parsed.args.ref).toBe(REF);
      expect(parsed.args.committed).toBe(true);
      expect(parsed.args.json).toBe(true);
      expect(parsed.args.depth).toBe(3);
      expect(parsed.args.scope).toBe("src");
      expect(parsed.args.strict).toBe(true);
    }
  });

  it("CLI-1 flags before the positionals", () => {
    const parsed = parseDiff("--json", fx.dbPath, REF);
    expect(parsed.subcommand).toBe("diff");
    expect(parsed.args.dbPath).toBe(fx.dbPath);
    expect(parsed.args.ref).toBe(REF);
    expect(parsed.args.json).toBe(true);
  });
});

describe("diff verb usage errors", () => {
  const rows: { name: string; build: (db: string) => string[] }[] = [
    { name: "no positional", build: () => [] },
    { name: "db only", build: (db) => [db] },
    { name: "extra positional", build: (db) => [db, REF, "extra"] },
    { name: "unknown option --bogus", build: (db) => [db, REF, "--bogus"] },
    { name: "unknown option -x", build: (db) => [db, "-x"] },
    { name: "--depth as last argument", build: (db) => [db, REF, "--depth"] },
    { name: "--scope as last argument", build: (db) => [db, REF, "--scope"] },
    { name: "--scope followed by a flag", build: (db) => [db, REF, "--scope", "--json"] },
    { name: "--depth abc", build: (db) => [db, REF, "--depth", "abc"] },
    { name: "--depth 0", build: (db) => [db, REF, "--depth", "0"] },
    { name: "--depth -1", build: (db) => [db, REF, "--depth", "-1"] },
    { name: "--depth 2.5", build: (db) => [db, REF, "--depth", "2.5"] },
    { name: "--depth 1e1", build: (db) => [db, REF, "--depth", "1e1"] },
    { name: "--depth empty string", build: (db) => [db, REF, "--depth", ""] },
    { name: "repeated --depth", build: (db) => [db, REF, "--depth", "1", "--depth", "2"] },
    { name: "repeated --scope", build: (db) => [db, REF, "--scope", "a", "--scope", "b"] },
    { name: "equals form --depth=3", build: (db) => [db, REF, "--depth=3"] },
    { name: "equals form --scope=src", build: (db) => [db, REF, "--scope=src"] },
  ];

  for (const row of rows) {
    it(`CLI-2 ${row.name} returns 2 with a usage line and empty stdout`, async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", ...row.build(fx.dbPath)]);
      expect(captured.exitCode).toBe(2);
      expect(captured.stderr.some((line) => line.startsWith("Usage"))).toBe(true);
      expect(captured.stdout.join("\n").trim()).toBe("");
    });
  }
});

describe("diff verb help", () => {
  it("CLI-3 help diff prints the usage line, the five flags, and the baseline sentence", async () => {
    const captured = await runMain(["bun", "repo-graph", "help", "diff"]);
    expect(captured.exitCode).toBe(0);
    const text = captured.stdout.join("\n");
    expect(captured.stdout.some((line) => line.startsWith("Usage: repo-graph diff"))).toBe(true);
    for (const flag of ["--committed", "--json", "--depth", "--scope", "--strict"]) {
      expect(text).toContain(flag);
    }
    expect(text).toContain("does not rebuild the graph at <git-ref>");
  });

  it("CLI-3 the help Commands block lists the verb", async () => {
    const captured = await runMain(["bun", "repo-graph", "help"]);
    expect(captured.exitCode).toBe(0);
    const start = captured.stdout.findIndex((line) => line === "Commands:");
    const end = captured.stdout.findIndex((line) => line === "Options:");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const block = captured.stdout.slice(start + 1, end);
    expect(block.some((line) => /^ {2}diff\s+\S/.test(line))).toBe(true);
  });
});

describe("diff verb process", () => {
  it(
    "CLI-4 the real CLI exits 0 with the D1-1 files and maps errors to 2 and 4",
    async () => {
      const cwd = makeTempDir();
      const entry = join(GRAPHING_DIR, "repo-graph.ts");
      const run = async (...args: string[]): Promise<{ code: number; out: string; err: string }> => {
        const proc = Bun.spawn([process.execPath, entry, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
        const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
        return { code: await proc.exited, out, err };
      };
      const valid = await run("diff", fx.dbPath, REF, "--json");
      expect(valid.code).toBe(0);
      const report = JSON.parse(valid.out) as {
        files: { path: string; gitStatus: string; renamedFrom?: string }[];
      };
      expect(report.files.map((f) => ({ path: f.path, gitStatus: f.gitStatus }))).toEqual(EXPECTED_DIFF_FILES);
      expect(report.files.find((f) => f.path === "src/renamed.ts")?.renamedFrom).toBe("src/old.ts");
      for (const f of report.files) {
        if (f.path !== "src/renamed.ts") expect("renamedFrom" in f).toBe(false);
      }
      const invalid = await run("diff", fx.dbPath, "no-such-ref");
      expect(invalid.code).toBe(2);
      const bogus = await run("diff", fx.dbPath, REF, "--bogus");
      expect(bogus.code).toBe(2);
      const missing = await run("diff", join(cwd, "missing.db"), REF);
      expect(missing.code).toBe(2);
      const garbage = corruptDb(makeTempDir());
      const corrupt = await run("diff", garbage, REF);
      expect(corrupt.code).toBe(4);
      expect(corrupt.err.trim().length).toBeGreaterThan(0);
      expect(corrupt.err.trimStart().startsWith("Usage")).toBe(false);
    },
    120_000,
  );
});

describe("diff module boundary", () => {
  it("ARC-1 git.ts exports the git helpers, verify.ts imports them, diff.ts starts no shell, and no tool imports the fixtures helper", async () => {
    const git = await importModule("git");
    const helpers = git as { runGit?: unknown; resolveGitRef?: unknown };
    expect(typeof helpers.runGit).toBe("function");
    expect(typeof helpers.resolveGitRef).toBe("function");
    const gitCode = readTool("git.ts");
    expect(gitCode).toMatch(/export\s+(async\s+)?function\s+runGit/);
    expect(gitCode).toMatch(/export\s+(async\s+)?function\s+resolveGitRef/);
    expect(gitCode).not.toContain("shell: true");
    expect(gitCode).not.toContain("execSync(");
    const verifyCode = readTool("verify.ts");
    expect(verifyCode).not.toMatch(/function\s+runGit/);
    expect(verifyCode).not.toMatch(/function\s+resolveGitRef/);
    expect(verifyCode).toMatch(/from\s*["']\.\/git["']/);
    const diffCode = readTool("diff.ts");
    expect(diffCode).toMatch(/from\s*["']\.\/git["']/);
    expect(diffCode).not.toContain("execFileSync");
    expect(diffCode).not.toContain("execSync");
    expect(diffCode).not.toMatch(/\bspawn\b/);
    expect(diffCode).not.toContain("child_process");
    expect(diffCode).not.toContain("shell: true");
    const tools = readdirSync(GRAPHING_DIR).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "diff-fixtures.ts",
    );
    expect(tools.length).toBeGreaterThan(0);
    for (const name of tools) {
      expect(stripComments(readFileSync(join(GRAPHING_DIR, name), "utf8"))).not.toContain("diff-fixtures");
    }
  });

  it("ARC-2 handleDiff opens the database read-only", () => {
    const code = readTool("repo-graph.ts");
    const index = code.indexOf("handleDiff");
    expect(index).toBeGreaterThanOrEqual(0);
    expect(code.slice(index, index + 3000)).toContain("readonly: true");
  });
});
