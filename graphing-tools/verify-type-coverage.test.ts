import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ExitCode } from "./contract";
import { runVerify } from "./verify";

/**
 * F1 remediation tests for the `verify` verb (Phase 2, acceptance fault F1).
 *
 * A real scan records `implements` and `extends` edges but no type-use edges.
 * A breaking change to a class, interface, or type alias with an empty caller
 * list can therefore hide type consumers. The verb must not pass that case: it
 * returns exit 2 with verdict `unknown` and a message that names the compiler
 * check. A function declaration keeps its behavior, and a declaration with
 * consumer edges keeps the caller verdict.
 *
 * Every fixture is a real two-commit git project scanned with the production
 * CLI, mirroring the helper in verify-remediation.test.ts. The class and alias
 * cases also run the TypeScript compiler on the scratch project: the baseline
 * compiles, and the unchanged consumer fails after the edit.
 */

const V = {
  pass: ExitCode.Success,
  fail: ExitCode.NotFound,
  usage: ExitCode.Ambiguous,
} as const;

const UNKNOWN_MESSAGE =
  "type consumers are not in the graph: coverage unknown. Check the type consumers with the compiler (tsc --noEmit)";

const REPO_GRAPH_CLI = path.resolve(import.meta.dir, "repo-graph.ts");
const TSC = path.resolve(import.meta.dir, "..", "node_modules", ".bin", "tsc");

function git(args: string[], cwd: string): void {
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdio: "pipe",
  });
}

interface Project {
  dir: string;
  root: string;
  dbPath: string;
  file: (name: string) => string;
  write: (name: string, text: string) => void;
}

/** Write a project, commit it twice, and scan it with the real CLI. */
function makeProject(files: Record<string, string>): Project {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-verify-coverage-"));
  const root = path.join(dir, "project");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { target: "ES2020", module: "ESNext", strict: true, moduleResolution: "bundler" }, include: ["src/**/*.ts"] })
  );
  const project: Project = {
    dir,
    root,
    dbPath: path.join(dir, "graph.db"),
    file: (name) => path.join(root, "src", name),
    write: (name, text) => fs.writeFileSync(path.join(root, "src", name), text),
  };
  for (const [name, text] of Object.entries(files)) project.write(name, text);
  git(["init", "-q"], root);
  git(["add", "."], root);
  git(["commit", "-q", "-m", "old"], root);
  fs.writeFileSync(path.join(root, "CHANGELOG.md"), "# Changelog\n");
  git(["add", "."], root);
  git(["commit", "-q", "-m", "second"], root);
  execFileSync(process.execPath, [REPO_GRAPH_CLI, "scan", root, project.dbPath], { stdio: "pipe" });
  return project;
}

function destroy(project: Project): void {
  fs.rmSync(project.dir, { recursive: true, force: true });
}

function verifyIn(project: Project, args: Parameters<typeof runVerify>[1], options: Parameters<typeof runVerify>[2] = {}) {
  const db = new Database(project.dbPath, { readonly: true });
  try {
    return runVerify(db, args, { json: true, projectRoot: project.root, ...options });
  } finally {
    db.close();
  }
}

/** Run the TypeScript compiler on the scratch project and report the exit code and text. */
function tscCheck(project: Project): { code: number; text: string } {
  try {
    const out = execFileSync(TSC, ["--noEmit", "-p", path.join(project.root, "tsconfig.json")], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, text: out };
  } catch (err) {
    const failure = err as { status?: number; stdout?: string; stderr?: string };
    return { code: failure.status ?? -1, text: `${failure.stdout ?? ""}${failure.stderr ?? ""}` };
  }
}

// ── 1. Class with an unchanged type consumer (F1) ────────────────────────────

describe("verify type coverage 1 — class gains a required method", () => {
  it("exits 2 unknown when the graph holds no type-use edges, and the consumer fails tsc", () => {
    const project = makeProject({
      "k.ts": "export class Klass { value = 1; }\n",
      "c.ts": "import { Klass } from './k';\nexport function kr(): Klass { return { value: 1 }; }\n",
    });
    try {
      expect(tscCheck(project).code).toBe(0);
      project.write("k.ts", "export class Klass { value = 1; m(): number { return this.value; } }\n");
      const result = verifyIn(project, { symbol: "Klass", diff: "HEAD" });
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("breaking");
      expect(parsed.callers).toEqual([]);
      expect(parsed.uncovered).toEqual([]);
      expect(parsed.verdict).toBe("unknown");
      expect(parsed.message).toBe(UNKNOWN_MESSAGE);
      expect(result.exitCode).toBe(V.usage);
      const broken = tscCheck(project);
      expect(broken.code).not.toBe(0);
      expect(broken.text).toContain("TS2741");
    } finally {
      destroy(project);
    }
  }, 30_000);

  it("text mode prints the unknown verdict and the message", () => {
    const project = makeProject({
      "k.ts": "export class Klass { value = 1; }\n",
      "c.ts": "import { Klass } from './k';\nexport function kr(): Klass { return { value: 1 }; }\n",
    });
    try {
      project.write("k.ts", "export class Klass { value = 1; m(): number { return this.value; } }\n");
      const result = verifyIn(project, { symbol: "Klass", diff: "HEAD" }, { json: false });
      expect(result.exitCode).toBe(V.usage);
      expect(result.output).toContain("Verdict: unknown");
      expect(result.output).toContain(UNKNOWN_MESSAGE);
    } finally {
      destroy(project);
    }
  });
});

// ── 2. Type alias with an unchanged type consumer (F1) ───────────────────────

describe("verify type coverage 2 — alias widened", () => {
  it("exits 2 unknown when the graph holds no type-use edges, and the consumer fails tsc", () => {
    const project = makeProject({
      "k.ts": "export type Alias = number;\n",
      "c.ts": "import { Alias } from './k';\nexport function ar(a: Alias): number { return a; }\n",
    });
    try {
      expect(tscCheck(project).code).toBe(0);
      project.write("k.ts", "export type Alias = number | string;\n");
      const result = verifyIn(project, { symbol: "Alias", diff: "HEAD" });
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("breaking");
      expect(parsed.callers).toEqual([]);
      expect(parsed.verdict).toBe("unknown");
      expect(parsed.message).toBe(UNKNOWN_MESSAGE);
      expect(result.exitCode).toBe(V.usage);
      const broken = tscCheck(project);
      expect(broken.code).not.toBe(0);
      expect(broken.text).toContain("TS2322");
    } finally {
      destroy(project);
    }
  }, 30_000);

  it("an additive alias change still exits 0", () => {
    const project = makeProject({
      "k.ts": "export type Alias = number;\n",
      "c.ts": "import { Alias } from './k';\nexport function ar(a: Alias): number { return a; }\n",
    });
    try {
      project.write("k.ts", "export type Alias = number;\nexport type Extra = string;\n");
      const added = verifyIn(project, { symbol: "Extra", diff: "HEAD" });
      expect(JSON.parse(added.output).change).toBe("additive");
      expect(added.exitCode).toBe(V.pass);
      const same = verifyIn(project, { symbol: "Alias", diff: "HEAD" });
      expect(JSON.parse(same.output).change).toBe("none");
      expect(same.exitCode).toBe(V.pass);
    } finally {
      destroy(project);
    }
  });
});

// ── 3. Interface with an implementor: consumer edges keep the caller verdict ─

const IFACE = {
  "i.ts": "export interface I { a: number }\n",
  "impl.ts": "import type { I } from './i';\nexport class Impl implements I { a = 1; }\n",
};

describe("verify type coverage 3 — interface gains a required member", () => {
  it("exits 1 with the implementor uncovered, and exits 0 when the implementor file changed", () => {
    const project = makeProject(IFACE);
    try {
      project.write("i.ts", "export interface I { a: number; b: string }\n");
      const uncovered = verifyIn(project, { symbol: "I", diff: "HEAD" });
      const parsed = JSON.parse(uncovered.output);
      expect(parsed.change).toBe("breaking");
      expect(parsed.callers.map((c: { symbol: string; depth: number }) => [c.symbol, c.depth])).toEqual([["Impl", 1]]);
      expect(parsed.uncovered.map((c: { symbol: string }) => c.symbol)).toEqual(["Impl"]);
      expect(parsed.verdict).toBe("fail");
      expect(uncovered.exitCode).toBe(V.fail);

      project.write("impl.ts", "import type { I } from './i';\nexport class Impl implements I { a = 1; b = 'x'; }\n");
      const covered = verifyIn(project, { symbol: "I", diff: "HEAD" });
      const parsedCovered = JSON.parse(covered.output);
      expect(parsedCovered.change).toBe("breaking");
      expect(parsedCovered.uncovered).toEqual([]);
      expect(parsedCovered.verdict).toBe("pass");
      expect(covered.exitCode).toBe(V.pass);
    } finally {
      destroy(project);
    }
  });

  it("an optional member stays additive and exits 0 with the implementor listed", () => {
    const project = makeProject(IFACE);
    try {
      project.write("i.ts", "export interface I { a: number; b?: string }\n");
      const result = verifyIn(project, { symbol: "I", diff: "HEAD" });
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("additive");
      expect(parsed.callers.map((c: { symbol: string }) => c.symbol)).toEqual(["Impl"]);
      expect(parsed.verdict).toBe("pass");
      expect(result.exitCode).toBe(V.pass);
    } finally {
      destroy(project);
    }
  });
});

// ── 4. Function behavior is unchanged ────────────────────────────────────────

describe("verify type coverage 4 — function breaking change", () => {
  it("still exits 1 with uncovered callers", () => {
    const project = makeProject({
      "f.ts": "export function f(a: number): number { return a; }\n",
      "u.ts": "import { f } from './f';\nexport function u(): number { return f(1); }\n",
    });
    try {
      project.write("f.ts", "export function f(a: number, b: string): number { return a; }\n");
      const result = verifyIn(project, { symbol: "f", diff: "HEAD" });
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("breaking");
      expect(parsed.uncovered.map((c: { symbol: string }) => c.symbol)).toEqual(["u"]);
      expect(parsed.verdict).toBe("fail");
      expect(result.exitCode).toBe(V.fail);
    } finally {
      destroy(project);
    }
  });

  it("a breaking function change with no callers still passes", () => {
    const project = makeProject({
      "f.ts": "export function f(a: number): number { return a; }\n",
    });
    try {
      project.write("f.ts", "export function f(a: number, b: string): number { return a; }\n");
      const result = verifyIn(project, { symbol: "f", diff: "HEAD" });
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("breaking");
      // The scan records the parameter node of f as a depth 1 caller in the
      // defining file. The defining file is in the changed set, so nothing is
      // uncovered and a function keeps its behavior: the verdict is pass.
      expect(parsed.callers.every((c: { file: string }) => c.file.endsWith("src/f.ts"))).toBe(true);
      expect(parsed.uncovered).toEqual([]);
      expect(parsed.verdict).toBe("pass");
      expect(result.exitCode).toBe(V.pass);
    } finally {
      destroy(project);
    }
  });
});
