import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { spawnSync } from "child_process";
import { parseArgs } from "./cli";
import { ExitCode } from "./contract";
import { main } from "./repo-graph";

/**
 * Phase 2 Red — failing tests for the `benchmark` verb wiring and its artifacts.
 *
 * Track: query_performance_benchmarks_20260528. Strategy: section 7 (CLI-1 to CLI-7, ARC-1).
 * Tests CLI-1, CLI-2, CLI-4, CLI-6, and ARC-1 fail until Phase 3 adds the verb
 * and the five modules. The CLI-5 group fails until the documentation, the
 * package script, and the ignore rule exist. CLI-3 and CLI-7 are guards that
 * pass at Red: the shared exit-code map and the committed baseline file stay
 * unchanged and trackable.
 *
 * Contract names chosen here (Green must follow them):
 *   parseArgs(["bun", "repo-graph", "benchmark", ...flags]) returns
 *     { subcommand: "benchmark",
 *       args: { output: string | undefined, updateBaseline: boolean, files: number | undefined } }
 *   `files` is `undefined` when the flag is absent (the verb applies the default 500).
 *   `updateBaseline` is `false` when the flag is absent.
 *   A usage error is an Error whose message starts with `Usage`; `main` catches it,
 *   prints it to stderr, and returns 2 (it does not throw).
 *   Strict parser: unknown options, extra positionals, missing values, bad
 *   whole numbers, repeated options, and the `--flag=value` form are usage errors.
 *   The `benchmark/` modules are `baseline.ts`, `generator.ts`, `report.ts`,
 *   `suite.ts`, and `verb.ts`; only `graphing-tools/repo-graph.ts` imports `../benchmark/`.
 */

const REPO_ROOT = join(import.meta.dir, "..");
const BENCHMARK_DIR = join(REPO_ROOT, "benchmark");
const GRAPHING_DIR = join(REPO_ROOT, "graphing-tools");
const argv = (...args: string[]): string[] => ["bun", "repo-graph", ...args];

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** Make a temp directory under the scratch TMPDIR that the test run removes. */
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rg-bench-test-"));
  tempDirs.push(dir);
  return dir;
}

interface Captured {
  exitCode: number;
  stdout: string[];
  stderr: string[];
}

/** Run a `main` call with output captured. A throw from `main` fails the test that called this. */
async function runMain(...args: string[]): Promise<Captured> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const originals = {
    log: console.log,
    error: console.error,
    warn: console.warn,
    stderrWrite: process.stderr.write.bind(process.stderr),
  };
  const lines = (parts: unknown[]): string[] => parts.map(String).join(" ").split("\n");
  console.log = (...parts: unknown[]) => {
    stdout.push(...lines(parts));
  };
  console.error = (...parts: unknown[]) => {
    stderr.push(...lines(parts));
  };
  console.warn = (...parts: unknown[]) => {
    stderr.push(...lines(parts));
  };
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(...String(chunk).split("\n"));
    return true;
  }) as typeof process.stderr.write;
  try {
    const exitCode = await main(argv(...args));
    return { exitCode, stdout, stderr };
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
    process.stderr.write = originals.stderrWrite;
  }
}

interface ParsedBenchmark {
  subcommand: string;
  args: { output?: string; updateBaseline: boolean; files?: number };
}

/** Parse arguments of the benchmark verb. The cast hides the union that Green extends. */
function parseBenchmark(...flags: string[]): ParsedBenchmark {
  return parseArgs(argv("benchmark", ...flags)) as unknown as ParsedBenchmark;
}

/** List the repo-level results directory, or null when it is absent. */
function repoResultsListing(): string[] | null {
  const dir = join(BENCHMARK_DIR, "results");
  return existsSync(dir) ? readdirSync(dir).sort() : null;
}

/** Remove block and line comments so a source scan sees code only. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** Return the lines of `text` that start with `repo-graph benchmark` as a word. */
function benchmarkLines(text: string): string[] {
  return text.split("\n").filter((line) => /^repo-graph benchmark\b/.test(line));
}

const FLAGS = ["--output", "--update-baseline", "--files"];

describe("benchmark verb parser", () => {
  it("CLI-1 no flags give the defaults", () => {
    const parsed = parseBenchmark();
    expect(parsed.subcommand).toBe("benchmark");
    expect(parsed.args.output).toBeUndefined();
    expect(parsed.args.updateBaseline).toBe(false);
    expect(parsed.args.files).toBeUndefined();
  });

  it("CLI-1 --output alone", () => {
    const parsed = parseBenchmark("--output", "out.json");
    expect(parsed.subcommand).toBe("benchmark");
    expect(parsed.args.output).toBe("out.json");
    expect(parsed.args.updateBaseline).toBe(false);
    expect(parsed.args.files).toBeUndefined();
  });

  it("CLI-1 --update-baseline alone", () => {
    const parsed = parseBenchmark("--update-baseline");
    expect(parsed.subcommand).toBe("benchmark");
    expect(parsed.args.output).toBeUndefined();
    expect(parsed.args.updateBaseline).toBe(true);
    expect(parsed.args.files).toBeUndefined();
  });

  it("CLI-1 --files 10000 alone gives a number", () => {
    const parsed = parseBenchmark("--files", "10000");
    expect(parsed.subcommand).toBe("benchmark");
    expect(parsed.args.output).toBeUndefined();
    expect(parsed.args.updateBaseline).toBe(false);
    expect(parsed.args.files).toBe(10000);
    expect(typeof parsed.args.files).toBe("number");
  });

  it("CLI-1 all three flags in either order", () => {
    for (const flags of [
      ["--output", "r.json", "--update-baseline", "--files", "36"],
      ["--files", "36", "--update-baseline", "--output", "r.json"],
    ]) {
      const parsed = parseBenchmark(...flags);
      expect(parsed.subcommand).toBe("benchmark");
      expect(parsed.args.output).toBe("r.json");
      expect(parsed.args.updateBaseline).toBe(true);
      expect(parsed.args.files).toBe(36);
    }
  });
});

describe("benchmark verb usage errors", () => {
  const rows: { name: string; args: string[] }[] = [
    { name: "unknown option --bogus", args: ["--bogus"] },
    { name: "extra positional", args: ["extra"] },
    { name: "--output as last argument", args: ["--output"] },
    { name: "--output followed by a flag", args: ["--output", "--update-baseline"] },
    { name: "--files as last argument", args: ["--files"] },
    { name: "--files abc", args: ["--files", "abc"] },
    { name: "--files 0", args: ["--files", "0"] },
    { name: "--files -5", args: ["--files", "-5"] },
    { name: "--files 2.5", args: ["--files", "2.5"] },
    { name: "--files 10abc", args: ["--files", "10abc"] },
    { name: "--files 1e3", args: ["--files", "1e3"] },
    { name: "--files empty string", args: ["--files", ""] },
    { name: "repeated --output", args: ["--output", "a", "--output", "b"] },
    { name: "repeated --files", args: ["--files", "5", "--files", "6"] },
    { name: "--output=x equals form", args: ["--output=x"] },
    { name: "--files=5 equals form", args: ["--files=5"] },
  ];

  for (const row of rows) {
    it(`CLI-2 ${row.name} returns 2 with a usage line and starts no run`, async () => {
      const before = repoResultsListing();
      const captured = await runMain("benchmark", ...row.args);
      expect(captured.exitCode).toBe(2);
      expect(captured.stderr.some((line) => line.startsWith("Usage"))).toBe(true);
      expect(repoResultsListing()).toEqual(before);
    });
  }
});

describe("exit-code map guard", () => {
  it("CLI-3 the shared ExitCode map stays unchanged", () => {
    expect(ExitCode).toEqual({ Success: 0, NotFound: 1, Ambiguous: 2, Misuse: 3, RuntimeError: 4 });
  });
});

describe("benchmark verb help", () => {
  it("CLI-4 help benchmark prints the usage line", async () => {
    const captured = await runMain("help", "benchmark");
    expect(captured.exitCode).toBe(0);
    expect(captured.stdout.some((line) => line.startsWith("Usage: repo-graph benchmark"))).toBe(true);
  });

  it("CLI-4 the help Commands block lists the verb", async () => {
    const captured = await runMain("help");
    expect(captured.exitCode).toBe(0);
    const start = captured.stdout.findIndex((line) => line === "Commands:");
    const end = captured.stdout.findIndex((line) => line === "Options:");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const block = captured.stdout.slice(start + 1, end);
    expect(block.some((line) => /^ {2}benchmark\s+\S/.test(line))).toBe(true);
  });
});

describe("benchmark verb artifacts", () => {
  /** Assert that every anchored `repo-graph benchmark` line names the three flags. */
  function expectDocumented(text: string): void {
    const lines = benchmarkLines(text);
    expect(lines.length).toBeGreaterThanOrEqual(1);
    for (const line of lines) {
      for (const flag of FLAGS) expect(line).toContain(flag);
    }
  }

  it("CLI-5 README.md lists the verb with its three flags", () => {
    expectDocumented(readFileSync(join(REPO_ROOT, "README.md"), "utf8"));
  });

  it("CLI-5 graphing-tools/README.md lists the verb with its three flags", () => {
    expectDocumented(readFileSync(join(GRAPHING_DIR, "README.md"), "utf8"));
  });

  it("CLI-5 the build-graph skill Commands section lists the verb with its three flags", () => {
    const skill = readFileSync(join(REPO_ROOT, ".agents", "skills", "build-graph", "SKILL.md"), "utf8");
    const start = skill.indexOf("\n## Commands");
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = skill.slice(start + 1);
    const next = rest.indexOf("\n## ", 1);
    expectDocumented(next === -1 ? rest : rest.slice(0, next));
  });

  it("CLI-5 the package script runs the verb", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.benchmark).toBe("bun ./graphing-tools/repo-graph.ts benchmark");
  });

  it("CLI-5 the results directory is ignored", () => {
    const check = spawnSync("git", ["check-ignore", "-q", "benchmark/results/x.json"], { cwd: REPO_ROOT });
    expect(check.status).toBe(0);
  });

  it("CLI-7 the committed baseline file stays trackable", () => {
    const check = spawnSync("git", ["check-ignore", "-q", "benchmark/baseline.json"], { cwd: REPO_ROOT });
    expect(check.status).toBe(1);
  });
});

describe("benchmark verb process", () => {
  it("CLI-6 the real CLI runs, states the missing baseline, and rejects a bogus flag", async () => {
    const cwd = makeTempDir();
    const output = join(cwd, "r.json");
    const entry = join(GRAPHING_DIR, "repo-graph.ts");

    const run = Bun.spawn([process.execPath, entry, "benchmark", "--files", "36", "--output", output], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
    expect(await run.exited).toBe(0);
    expect(`${out}\n${err}`).toContain("baseline is missing");
    const report = JSON.parse(readFileSync(output, "utf8")) as { fileCount: number };
    expect(report.fileCount).toBe(36);

    const bogus = Bun.spawn([process.execPath, entry, "benchmark", "--bogus"], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    await Promise.all([new Response(bogus.stdout).text(), new Response(bogus.stderr).text()]);
    expect(await bogus.exited).toBe(2);
  }, 240_000);
});

describe("benchmark module boundary", () => {
  it("ARC-1 the benchmark modules are exactly the five files with sibling tests and no import cycle", () => {
    const entries = existsSync(BENCHMARK_DIR) ? readdirSync(BENCHMARK_DIR) : [];
    const modules = entries.filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")).sort();
    expect(modules).toEqual(["baseline.ts", "generator.ts", "report.ts", "suite.ts", "verb.ts"]);

    for (const name of modules) {
      const sibling = name.replace(/\.ts$/, ".test.ts");
      expect(existsSync(join(BENCHMARK_DIR, sibling))).toBe(true);
      const code = stripComments(readFileSync(join(BENCHMARK_DIR, name), "utf8"));
      // No benchmark module imports the CLI entry point `repo-graph` (it imports the verb).
      expect(code).not.toMatch(/(?:from|import\s*\(|require\s*\()\s*["'][^"']*\/repo-graph(?:\.ts)?["']/);
    }

    // Only the CLI entry point of graphing-tools imports the benchmark modules.
    const tools = readdirSync(GRAPHING_DIR).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "repo-graph.ts",
    );
    expect(tools.length > 0).toBe(true);
    for (const name of tools) {
      const code = stripComments(readFileSync(join(GRAPHING_DIR, name), "utf8"));
      expect(code).not.toMatch(/["'][^"']*\.\.\/benchmark\//);
    }
  });
});
