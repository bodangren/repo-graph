import { describe, it, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createSchema } from "./schema";
import { setMeta } from "./meta";
import { buildReachTable } from "./reach";
import { ExitCode } from "./contract";
import { runVerify } from "./verify";

/**
 * Review A remediation tests for the `verify` verb (Phase 2, Green remediation).
 *
 * Each test fails on 2e411dc and passes on the remediated verifier. The
 * classifier is text based: it reports `additive` or `none` only when it can
 * prove that an old call stays valid, and reports `breaking` for everything else.
 *
 * Fixtures with a real scan use the production schema (no `nodes.signature`
 * column) and real export tags. Table fixtures use an in-memory graph.
 */

const V = {
  pass: ExitCode.Success,
  fail: ExitCode.NotFound,
  usage: ExitCode.Ambiguous,
} as const;

type Change = "additive" | "breaking" | "none";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const REPO_GRAPH_CLI = path.resolve(import.meta.dir, "repo-graph.ts");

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

/** Write a project, optionally commit it, and scan it with the real CLI. */
function makeProject(files: Record<string, string>, options: { git?: boolean } = {}): Project {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-verify-rem-"));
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
  if (options.git !== false) {
    git(["init", "-q"], root);
    git(["add", "."], root);
    git(["commit", "-q", "-m", "old"], root);
  }
  execFileSync(process.execPath, [REPO_GRAPH_CLI, "scan", root, project.dbPath], { stdio: "pipe" });
  return project;
}

function destroy(project: Project): void {
  fs.rmSync(project.dir, { recursive: true, force: true });
}

function verifyIn(project: Project, args: Parameters<typeof runVerify>[1], options: Parameters<typeof runVerify>[2] = {}) {
  const db = new Database(project.dbPath, { readonly: true });
  try {
    return runVerify(db, args, { json: true, ...options });
  } finally {
    db.close();
  }
}

// ── 1. Classifier table (H2, H3, L1) ─────────────────────────────────────────

const CORE_ID = "function:/project/src/core.ts:core";

function tableFixture(): Database {
  const db = new Database(":memory:");
  createSchema(db);
  db.exec("ALTER TABLE nodes ADD COLUMN signature TEXT");
  setMeta(db, "project_root", "/project");
  db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
    ('${CORE_ID}', 'function', 'core', '/project/src/core.ts'),
    ('function:/project/src/user.ts:user', 'function', 'user', '/project/src/user.ts')`);
  db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
    ('function:/project/src/user.ts:user', '${CORE_ID}', 'calls', 'forward', 1)`);
  buildReachTable(db);
  return db;
}

const TABLE: Array<{ name: string; oldSig: string; newSig: string; expected: Change }> = [
  { name: "widened return type is breaking", oldSig: "() => number", newSig: "() => number | string", expected: "breaking" },
  { name: "added generic constraint is breaking", oldSig: "<T>(a: T) => T", newSig: "<T extends string>(a: T) => T", expected: "breaking" },
  { name: "removed generic is breaking", oldSig: "<T>(a: number) => number", newSig: "(a: number) => number", expected: "breaking" },
  { name: "changed literal spacing is breaking", oldSig: "(a: 'a  b') => void", newSig: "(a: 'a b') => void", expected: "breaking" },
  { name: "removed return annotation is breaking", oldSig: "(a: number) => number", newSig: "function core(a: number)", expected: "breaking" },
  { name: "identical text with other spacing is none", oldSig: "(a: number) => number", newSig: "(a:number)=>number", expected: "none" },
  { name: "destructured parameter gaining an optional key is additive", oldSig: "(o: { a: number }) => void", newSig: "(o: { a: number; b?: string }) => void", expected: "additive" },
  { name: "destructured pattern gaining an optional key is additive", oldSig: "function core({ a }: { a: number }): void", newSig: "function core({ a, b }: { a: number; b?: string }): void", expected: "additive" },
  { name: "destructured parameter gaining a required key is breaking", oldSig: "(o: { a: number }) => void", newSig: "(o: { a: number; b: string }) => void", expected: "breaking" },
  { name: "new default value on a new trailing parameter is additive", oldSig: "(a: number) => number", newSig: "function core(a: number, b: string = 'x'): number", expected: "additive" },
  { name: "default value on an existing parameter is additive", oldSig: "(a: number) => number", newSig: "function core(a: number = 1): number", expected: "additive" },
  { name: "new optional parameter at the end is additive", oldSig: "(a: number) => number", newSig: "(a: number, b?: string) => number", expected: "additive" },
  { name: "new required parameter is breaking", oldSig: "(a: number) => number", newSig: "(a: number, b: string) => number", expected: "breaking" },
  { name: "optional parameter in the middle is breaking", oldSig: "(a: number, c: string) => number", newSig: "(a: number, b?: string, c?: string) => number", expected: "breaking" },
  { name: "narrowed return keeps old assignments valid and stays additive", oldSig: "(a: number) => number | string", newSig: "(a: number) => number", expected: "additive" },
  { name: "widened parameter type stays additive", oldSig: "(a: number) => number", newSig: "(a: number | string) => number", expected: "additive" },
  { name: "return with a conditional type is breaking when it changes", oldSig: "<T>(a: T) => T extends string ? 1 : 2", newSig: "<T>(a: T) => T extends string ? 1 | 3 : 2", expected: "breaking" },
];

describe("verify remediation 1 — classifier table", () => {
  for (const row of TABLE) {
    it(`${row.name}`, () => {
      const db = tableFixture();
      try {
        db.prepare("UPDATE nodes SET signature = ? WHERE id = ?").run(row.oldSig, CORE_ID);
        const result = runVerify(db, { symbol: "core", newSig: row.newSig }, { json: true, projectRoot: "/project" });
        expect(JSON.parse(result.output).change).toBe(row.expected);
        expect(result.exitCode).toBe(row.expected === "breaking" ? V.fail : V.pass);
      } finally {
        db.close();
      }
    });
  }
});

describe("verify remediation 1b — the defining file is part of the changed set (H7)", () => {
  it("a co-change guard on the defining file fails without --changed and passes with the counterpart", () => {
    const db = tableFixture();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-verify-guard-"));
    try {
      db.prepare("UPDATE nodes SET signature = ? WHERE id = ?").run("(a: number) => number", CORE_ID);
      const guardsPath = path.join(dir, "guards.json");
      fs.writeFileSync(guardsPath, JSON.stringify({ rules: [{ id: "pair", kind: "co-change", when: "src/core.ts", require: "src/impl.ts" }] }));
      const options = { json: true, projectRoot: "/project", guardsPath };
      const newSig = "(a: number, b?: string) => number";

      const without = runVerify(db, { symbol: "core", newSig }, options);
      expect(JSON.parse(without.output).guards).toEqual([{ id: "pair", kind: "co-change", pass: false }]);
      expect(without.exitCode).toBe(V.fail);

      const withPair = runVerify(db, { symbol: "core", newSig, changed: ["/project/src/impl.ts"] }, options);
      expect(JSON.parse(withPair.output).guards).toEqual([{ id: "pair", kind: "co-change", pass: true }]);
      expect(withPair.exitCode).toBe(V.pass);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ── 2. Declarations from git (H2, H3, L1, H1) ────────────────────────────────

const KINDS_OLD = [
  "export function ovl(a: number): number;",
  "export function ovl(a: string): string;",
  "export function ovl(a: any): any { return a; }",
  "export class Box { m(): number { return 1; } }",
  "export class Same { m(): number { return 1; } }",
  "export interface Shape { a: number }",
  "export interface Shape2 { a: number }",
  "export type Alias = number;",
  "export type Obj = { a: number };",
  "export function whole(a: number): number { return a; }",
  "export function lit(a: 'x  y'): void {}",
  "export function noann(a: number) { return a; }",
  "export function gen<T>(a: T): T { return a; }",
  "export function genc<T>(a: T): T { return a; }",
  "export function req(a: number): number { return a; }",
  "",
].join("\n");

const KINDS_NEW = [
  "export function ovl(a: number): number;",
  "export function ovl(a: any): any { return a; }",
  "export class Box { m(): number { return 1; } n(): number { return 2; } }",
  "export class Same { m(): number { return 1; } }",
  "export interface Shape { a: number; b?: string }",
  "export interface Shape2 { a: number; b: string }",
  "export type Alias = number | string;",
  "export type Obj = { a: number; b?: string };",
  "export function whole(a: number): number { return a + 0; }",
  "export function lit(a: 'x y'): void {}",
  "export function noann(a: number, b?: string) { return a; }",
  "export function gen(a: number): number { return a; }",
  "export function genc<T extends string>(a: T): T { return a; }",
  "export function req(a: number, b: string): number { return a; }",
  "",
].join("\n");

const KINDS_USER = [
  "import { ovl, whole, lit, noann, gen, genc, req } from './k';",
  "export function use(): void { ovl(1); whole(1); lit('x  y'); noann(1); gen(1); genc('a'); req(1); }",
  "",
].join("\n");

const KIND_CASES: Array<[string, Change]> = [
  ["ovl", "breaking"],
  ["Box", "breaking"],
  ["Same", "none"],
  ["Shape", "additive"],
  ["Shape2", "breaking"],
  ["Alias", "breaking"],
  ["Obj", "additive"],
  ["whole", "none"],
  ["lit", "breaking"],
  ["noann", "breaking"],
  ["gen", "breaking"],
  ["genc", "breaking"],
  ["req", "breaking"],
];

describe("verify remediation 2 — declarations from a git baseline", () => {
  it("--diff HEAD classifies functions, classes, interfaces and aliases conservatively", () => {
    const project = makeProject({ "k.ts": KINDS_OLD, "user.ts": KINDS_USER });
    try {
      project.write("k.ts", KINDS_NEW);
      for (const [symbol, expected] of KIND_CASES) {
        const result = verifyIn(project, { symbol, diff: "HEAD" }, { projectRoot: project.root });
        const parsed = JSON.parse(result.output);
        expect({ symbol, change: parsed.change }).toEqual({ symbol, change: expected });
      }
      const ovl = verifyIn(project, { symbol: "ovl", diff: "HEAD" }, { projectRoot: project.root });
      expect(ovl.exitCode).toBe(V.fail);
    } finally {
      destroy(project);
    }
  });

  it("H1: --new-sig compares with git HEAD, not with the edited working tree", () => {
    const project = makeProject({ "k.ts": KINDS_OLD, "user.ts": KINDS_USER });
    try {
      project.write("k.ts", KINDS_NEW);
      const result = verifyIn(
        project,
        { symbol: "req", newSig: "(a: number, b: string) => number", changed: [project.file("k.ts")] },
        { projectRoot: project.root }
      );
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("breaking");
      expect(parsed.uncovered.map((c: { file: string }) => c.file).some((f: string) => f.endsWith("src/user.ts"))).toBe(true);
      expect(result.exitCode).toBe(V.fail);
    } finally {
      destroy(project);
    }
  });

  it("L1: an unchanged full declaration given to --new-sig is none", () => {
    const project = makeProject({ "k.ts": KINDS_OLD, "user.ts": KINDS_USER });
    try {
      project.write("k.ts", KINDS_NEW);
      const same = verifyIn(
        project,
        { symbol: "Same", newSig: "class Same { m(): number { return 1; } }", changed: [project.file("k.ts")] },
        { projectRoot: project.root }
      );
      expect(JSON.parse(same.output).change).toBe("none");
      const shape = verifyIn(
        project,
        { symbol: "Shape2", newSig: "interface Shape2 { a: number }", changed: [project.file("k.ts")] },
        { projectRoot: project.root }
      );
      expect(JSON.parse(shape.output).change).toBe("none");
      expect(shape.exitCode).toBe(V.pass);
    } finally {
      destroy(project);
    }
  });

  it("H1: a stale defining file without a baseline exits 2 and names --diff", () => {
    const project = makeProject({ "k.ts": KINDS_OLD, "user.ts": KINDS_USER }, { git: false });
    try {
      project.write("k.ts", KINDS_NEW);
      const result = verifyIn(
        project,
        { symbol: "req", newSig: "(a: number, b: string) => number", changed: [project.file("k.ts")] },
        { projectRoot: project.root }
      );
      expect(result.exitCode).toBe(V.usage);
      expect(JSON.parse(result.output).error).toContain("old signature unknown: use --diff <ref>");
    } finally {
      destroy(project);
    }
  });

  it("H1: a fresh defining file without git still gives a verdict from the working tree", () => {
    const project = makeProject({ "k.ts": KINDS_OLD, "user.ts": KINDS_USER }, { git: false });
    try {
      const result = verifyIn(
        project,
        { symbol: "req", newSig: "(a: number, b?: string) => number" },
        { projectRoot: project.root }
      );
      expect(result.exitCode).toBe(V.pass);
      expect(JSON.parse(result.output).change).toBe("additive");
    } finally {
      destroy(project);
    }
  });

  it("H1: stale files outside the changed set give exit 2 (coverage unknown)", () => {
    const project = makeProject({ "k.ts": KINDS_OLD, "user.ts": KINDS_USER });
    try {
      project.write("k.ts", KINDS_NEW);
      project.write("user.ts", `${KINDS_USER}// edited\n`);
      const result = verifyIn(
        project,
        { symbol: "req", newSig: "(a: number, b: string) => number", changed: [project.file("k.ts")] },
        { projectRoot: project.root }
      );
      expect(result.exitCode).toBe(V.usage);
      expect(JSON.parse(result.output).error).toContain("stale");
    } finally {
      destroy(project);
    }
  });
});

// ── 3. Direct obligations (H5) ───────────────────────────────────────────────

const CHAIN = {
  "f.ts": "export function f(a: number): number { return a; }\n",
  "c.ts": "import { f } from './f';\nexport function c(): number { return f(1); }\n",
  "d.ts": "import { c } from './c';\nexport function d(): number { return c(); }\n",
};

describe("verify remediation 3 — direct obligations (H5)", () => {
  it("a repaired direct caller and an unchanged indirect caller pass, and the indirect caller is listed", () => {
    const project = makeProject(CHAIN);
    try {
      project.write("f.ts", "export function f(a: number, b: string): number { return a; }\n");
      project.write("c.ts", "import { f } from './f';\nexport function c(): number { return f(1, 'x'); }\n");
      const result = verifyIn(
        project,
        { symbol: "f", newSig: "(a: number, b: string) => number", changed: [project.file("f.ts"), project.file("c.ts")] },
        { projectRoot: project.root }
      );
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("breaking");
      // The scan also records the parameter node of f (file f.ts) as a depth 1 param_flow source.
      const listed = parsed.callers.map((c: { symbol: string; depth: number }) => [c.symbol, c.depth]);
      expect(listed).toContainEqual(["c", 1]);
      expect(listed).toContainEqual(["d", 2]);
      expect(parsed.uncovered).toEqual([]);
      expect(parsed.uncoveredTransitive.map((c: { symbol: string; depth: number }) => [c.symbol, c.depth])).toEqual([["d", 2]]);
      expect(parsed.verdict).toBe("pass");
      expect(result.exitCode).toBe(V.pass);
    } finally {
      destroy(project);
    }
  });

  it("an unrepaired direct caller fails and lists only the direct caller as uncovered", () => {
    const project = makeProject(CHAIN);
    try {
      project.write("f.ts", "export function f(a: number, b: string): number { return a; }\n");
      const result = verifyIn(
        project,
        { symbol: "f", newSig: "(a: number, b: string) => number", changed: [project.file("f.ts")] },
        { projectRoot: project.root }
      );
      const parsed = JSON.parse(result.output);
      expect(parsed.uncovered.map((c: { symbol: string }) => c.symbol)).toEqual(["c"]);
      expect(parsed.uncoveredTransitive.map((c: { symbol: string }) => c.symbol)).toEqual(["d"]);
      expect(result.exitCode).toBe(V.fail);
    } finally {
      destroy(project);
    }
  });
});

// ── 4. Implementors and extenders (H4) ───────────────────────────────────────

const INHERIT = {
  "i.ts": "export interface I { a: number }\nexport class Base { x = 1 }\n",
  "impl.ts": [
    "import type { I } from './i';",
    "import { Base } from './i';",
    "export class Impl implements I { a = 1 }",
    "export class Sub extends Base {}",
    "",
  ].join("\n"),
};

describe("verify remediation 4 — implementors and extenders (H4)", () => {
  it("lists implementors and extenders as direct obligations from both the reach table and the BFS", () => {
    const project = makeProject(INHERIT);
    try {
      project.write("i.ts", "export interface I { a: number; b: string }\nexport class Base { x = 1; y = 2 }\n");
      const db = new Database(project.dbPath);
      try {
        const run = (symbol: string, newSig: string) =>
          runVerify(db, { symbol, newSig, changed: [project.file("i.ts")] }, { json: true, projectRoot: project.root });

        const viaReach = run("I", "interface I { a: number; b: string }");
        const parsedReach = JSON.parse(viaReach.output);
        expect(parsedReach.change).toBe("breaking");
        expect(parsedReach.callers.map((c: { symbol: string; depth: number }) => [c.symbol, c.depth])).toEqual([["Impl", 1]]);
        expect(parsedReach.uncovered.map((c: { symbol: string }) => c.symbol)).toEqual(["Impl"]);
        expect(viaReach.exitCode).toBe(V.fail);

        const baseReach = JSON.parse(run("Base", "class Base { x = 1; y = 2 }").output);
        expect(baseReach.callers.map((c: { symbol: string }) => c.symbol)).toEqual(["Sub"]);

        db.exec("DELETE FROM meta WHERE key = 'reach_state'");
        const viaBfs = run("I", "interface I { a: number; b: string }");
        expect(JSON.parse(viaBfs.output).callers).toEqual(parsedReach.callers);
        expect(JSON.parse(run("Base", "class Base { x = 1; y = 2 }").output).callers).toEqual(baseReach.callers);
        expect(viaBfs.exitCode).toBe(V.fail);
      } finally {
        db.close();
      }
    } finally {
      destroy(project);
    }
  });

  it("an interface that gains an optional member passes with implementors listed", () => {
    const project = makeProject(INHERIT);
    try {
      project.write("i.ts", "export interface I { a: number; b?: string }\nexport class Base { x = 1 }\n");
      const result = verifyIn(
        project,
        { symbol: "I", newSig: "interface I { a: number; b?: string }" },
        { projectRoot: project.root }
      );
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("additive");
      expect(parsed.callers.map((c: { symbol: string }) => c.symbol)).toEqual(["Impl"]);
      expect(result.exitCode).toBe(V.pass);
    } finally {
      destroy(project);
    }
  });
});

// ── 5. JSON shape ────────────────────────────────────────────────────────────

describe("verify remediation 5 — JSON shape", () => {
  it("adds uncoveredTransitive and keeps every other stable key", () => {
    const project = makeProject(CHAIN);
    try {
      const result = verifyIn(project, { symbol: "f" }, { projectRoot: project.root });
      expect(Object.keys(JSON.parse(result.output)).sort()).toEqual([
        "callers", "change", "file", "freshness", "guards", "symbol", "uncovered", "uncoveredTransitive", "verdict",
      ]);
    } finally {
      destroy(project);
    }
  });
});

// ── 6. Strict command-line parser (H10) ──────────────────────────────────────

async function runCli(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, REPO_GRAPH_CLI, "verify", ...args], { stdout: "pipe", stderr: "pipe" });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  return { exitCode: await proc.exited, stdout, stderr };
}

const MISSING_DB = "/tmp/repo-graph-verify-no-such-dir/graph.db";

const BAD_ARGS: Array<[string, string[]]> = [
  ["an unknown flag", [MISSING_DB, "sym", "--bogus"]],
  ["an unknown short flag", [MISSING_DB, "sym", "-x"]],
  ["an extra positional", [MISSING_DB, "sym", "extra"]],
  ["--flag=value form", [MISSING_DB, "sym", "--diff=HEAD"]],
  ["--json=value form", [MISSING_DB, "sym", "--json=true"]],
  ["--depth without a value", [MISSING_DB, "sym", "--depth"]],
  ["--depth given a flag as value", [MISSING_DB, "sym", "--depth", "--json"]],
  ["--depth not a whole number", [MISSING_DB, "sym", "--depth", "abc"]],
  ["--depth zero", [MISSING_DB, "sym", "--depth", "0"]],
  ["--depth fractional", [MISSING_DB, "sym", "--depth", "1.5"]],
  ["--new-sig without a value", [MISSING_DB, "sym", "--new-sig"]],
  ["--new-sig given a flag as value", [MISSING_DB, "sym", "--new-sig", "--json"]],
  ["--diff given a dash value", [MISSING_DB, "sym", "--diff", "-bad"]],
  ["--changed without a file", [MISSING_DB, "sym", "--new-sig", "() => void", "--changed"]],
  ["--changed followed by a flag", [MISSING_DB, "sym", "--new-sig", "() => void", "--changed", "--json"]],
  ["a repeated value flag", [MISSING_DB, "sym", "--diff", "HEAD", "--diff", "HEAD~1"]],
  ["a missing symbol", [MISSING_DB]],
];

describe("verify remediation 6 — strict parser (H10)", () => {
  for (const [name, args] of BAD_ARGS) {
    it(`${name} exits 2 with a usage error before opening the database`, async () => {
      if (!args.includes("--json")) {
        const text = await runCli(args);
        expect(text.exitCode).toBe(V.usage);
        expect(text.stderr).toContain("Usage");
      }
      expect(fs.existsSync(path.dirname(MISSING_DB))).toBe(false);

      const json = await runCli(args.includes("--json") ? args : [...args, "--json"]);
      expect(json.exitCode).toBe(V.usage);
      const parsed = JSON.parse(json.stdout.trim());
      expect(typeof parsed.error).toBe("string");
      expect(parsed.error).toContain("Usage");
    });
  }

  it("a missing database exits with the not-found code and a JSON error", async () => {
    const json = await runCli([MISSING_DB, "sym", "--json"]);
    expect(json.exitCode).toBe(ExitCode.NotFound);
    expect(JSON.parse(json.stdout.trim()).error).toContain("Database not found");
    const text = await runCli([MISSING_DB, "sym"]);
    expect(text.exitCode).toBe(ExitCode.NotFound);
    expect(text.stderr).toContain("Database not found");
    expect(fs.existsSync(path.dirname(MISSING_DB))).toBe(false);
  });

  it("a valid command line still runs", async () => {
    const project = makeProject(CHAIN, { git: false });
    try {
      const result = await runCli([project.dbPath, "f", "--depth", "2", "--json"]);
      expect(result.exitCode).toBe(V.pass);
      expect(JSON.parse(result.stdout.trim()).symbol).toBe("f");
    } finally {
      destroy(project);
    }
  });
});

// ── 7. Git ref handling (H9) ─────────────────────────────────────────────────

const REF_OLD = "export function f(a: number): number { return a; }\n";
const REF_NEW = "export function f(a: number, b: string): number { return a; }\n";
const REF_USER = "import { f } from './f';\nexport function u(): number { return f(1); }\n";

describe("verify remediation 7 — one resolved git ref (H9)", () => {
  it("rejects ranges, leading dashes, option-like refs and unknown refs with exit 2", () => {
    const project = makeProject({ "f.ts": REF_OLD, "u.ts": REF_USER });
    try {
      project.write("f.ts", REF_NEW);
      const sideEffect = path.join(project.dir, "side-effect.txt");
      for (const ref of ["HEAD..HEAD", "HEAD...HEAD", "-bad", `--output=${sideEffect}`, "no-such-ref", "HEAD^{tree}", ""]) {
        const result = verifyIn(project, { symbol: "f", diff: ref }, { projectRoot: project.root });
        expect({ ref, exit: result.exitCode }).toEqual({ ref, exit: V.usage });
      }
      expect(fs.existsSync(sideEffect)).toBe(false);
      const ok = verifyIn(project, { symbol: "f", diff: "HEAD" }, { projectRoot: project.root });
      expect(JSON.parse(ok.output).change).toBe("breaking");
      expect(ok.exitCode).toBe(V.fail);
    } finally {
      destroy(project);
    }
  });

  it("a new staged file is a new export, and an unreadable repository is exit 2", () => {
    const project = makeProject({ "f.ts": REF_OLD, "u.ts": REF_USER });
    try {
      project.write("n.ts", "export function nn(a: number): number { return a; }\n");
      git(["add", "src/n.ts"], project.root);
      const result = verifyIn(project, { symbol: "nn", diff: "HEAD" }, { projectRoot: project.root });
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("additive");
      expect(parsed.callers).toEqual([]);
      expect(result.exitCode).toBe(V.pass);

      const outside = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-verify-nogit-"));
      try {
        const noGit = verifyIn(project, { symbol: "f", diff: "HEAD" }, { projectRoot: outside });
        expect(noGit.exitCode).toBe(V.usage);
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    } finally {
      destroy(project);
    }
  });
});

// ── 8. Canonical paths (H6) ──────────────────────────────────────────────────

describe("verify remediation 8 — canonical paths (H6)", () => {
  const sameVerdict = (files: string[]): number => {
    const db = tableFixture();
    try {
      db.prepare("UPDATE nodes SET signature = ? WHERE id = ?").run("(a: number) => number", CORE_ID);
      return runVerify(db, { symbol: "core", newSig: "(a: number, b: string) => number", changed: files }, { json: true, projectRoot: "/project" }).exitCode;
    } finally {
      db.close();
    }
  };

  it("equivalent spellings of a changed file give the same verdict", () => {
    const covered = "/project/src/user.ts";
    expect(sameVerdict([covered])).toBe(V.pass);
    for (const spelling of ["src/user.ts", "./src/user.ts", "/project/./src/user.ts", "/project/src/../src/user.ts", "src\\user.ts", ".\\src\\user.ts"]) {
      expect({ spelling, exit: sameVerdict([spelling]) }).toEqual({ spelling, exit: V.pass });
    }
    expect(sameVerdict(["src/other.ts"])).toBe(V.fail);
  });

  it("a symlink to a changed file counts as that file", () => {
    const project = makeProject(CHAIN);
    try {
      project.write("f.ts", "export function f(a: number, b: string): number { return a; }\n");
      project.write("c.ts", "import { f } from './f';\nexport function c(): number { return f(1, 'x'); }\n");
      fs.mkdirSync(path.join(project.root, "links"));
      fs.symlinkSync(project.file("c.ts"), path.join(project.root, "links", "c-link.ts"));
      const result = verifyIn(
        project,
        { symbol: "f", newSig: "(a: number, b: string) => number", changed: [project.file("f.ts"), "links/c-link.ts"] },
        { projectRoot: project.root }
      );
      expect(JSON.parse(result.output).uncovered).toEqual([]);
      expect(result.exitCode).toBe(V.pass);
    } finally {
      destroy(project);
    }
  });

  it("--diff reads NUL-separated names, so a non-ASCII file name is not lost", () => {
    const project = makeProject({
      "f.ts": REF_OLD,
      "café.ts": "import { f } from './f';\nexport function cafe(): number { return f(1); }\n",
    });
    try {
      project.write("f.ts", REF_NEW);
      project.write("café.ts", "import { f } from './f';\nexport function cafe(): number { return f(1, 'x'); }\n");
      const result = verifyIn(project, { symbol: "f", diff: "HEAD" }, { projectRoot: project.root });
      const parsed = JSON.parse(result.output);
      expect(parsed.change).toBe("breaking");
      expect(parsed.uncovered).toEqual([]);
      expect(result.exitCode).toBe(V.pass);
    } finally {
      destroy(project);
    }
  });
});

// ── 9. Exported declarations and exact --file (H8) ───────────────────────────

describe("verify remediation 9 — exported declarations and exact files (H8)", () => {
  it("an internal function is not a verifiable symbol, and a private name does not make an export ambiguous", () => {
    const project = makeProject({
      "a.ts": "function internal(): void {}\nfunction dup(): void {}\nexport function pub(): void { internal(); dup(); }\n",
      "b.ts": "export function dup(): void {}\n",
    });
    try {
      const internal = verifyIn(project, { symbol: "internal" }, { projectRoot: project.root });
      expect(internal.exitCode).toBe(V.usage);
      expect(JSON.parse(internal.output).error).toContain("not found");
      const dup = verifyIn(project, { symbol: "dup" }, { projectRoot: project.root });
      expect(dup.exitCode).toBe(V.pass);
      expect(JSON.parse(dup.output).file.endsWith("src/b.ts")).toBe(true);
    } finally {
      destroy(project);
    }
  });

  it("new same-name exports are ambiguous in diff mode, and --file selects one exactly", () => {
    const project = makeProject({ "f.ts": REF_OLD });
    try {
      project.write("a.ts", "export function twin(): void {}\n");
      project.write("b.ts", "export function twin(): void {}\n");
      git(["add", "src/a.ts", "src/b.ts"], project.root);
      const ambiguous = verifyIn(project, { symbol: "twin", diff: "HEAD" }, { projectRoot: project.root });
      expect(ambiguous.exitCode).toBe(V.usage);
      const candidates = JSON.parse(ambiguous.output).candidates.map((c: { file: string }) => c.file);
      expect(candidates.some((f: string) => f.endsWith("src/a.ts"))).toBe(true);
      expect(candidates.some((f: string) => f.endsWith("src/b.ts"))).toBe(true);

      const chosen = verifyIn(project, { symbol: "twin", diff: "HEAD", file: "src/b.ts" }, { projectRoot: project.root });
      expect(chosen.exitCode).toBe(V.pass);
      expect(JSON.parse(chosen.output).file.endsWith("src/b.ts")).toBe(true);

      // --file is an exact path, not a suffix.
      const suffix = verifyIn(project, { symbol: "twin", diff: "HEAD", file: "b.ts" }, { projectRoot: project.root });
      expect(suffix.exitCode).toBe(V.usage);
    } finally {
      destroy(project);
    }
  });
});
