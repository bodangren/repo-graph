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

/**
 * Phase 2 Red — failing tests for the `verify` verb.
 *
 * The tests call `runVerify(db, args, options)` from `./verify` and the real
 * CLI entry point `graphing-tools/repo-graph.ts verify`. Both are absent at
 * Red, so every test fails for the stated reason: missing module or verb.
 *
 * Contract names chosen here (Green must follow them):
 *   export function runVerify(db: Database, args: VerifyArgs, options?: VerifyOptions)
 *   interface VerifyArgs { symbol?: string; newSig?: string; file?: string;
 *     changed?: string[]; diff?: string; }
 *   interface VerifyOptions { projectRoot?: string; json?: boolean; depth?: number;
 *     guardsPath?: string; }
 *   interface VerifyResult { output: string; exitCode: number }
 * CLI flags: --new-sig <sig>, --changed <file>..., --diff <ref>, --file <path>,
 *   --guards <path>, --json, --depth N.
 *
 * Exit-code reuse from contract.ts: pass = ExitCode.Success (0),
 * fail = ExitCode.NotFound (1), usage/not-found/stale = ExitCode.Ambiguous (2).
 *
 * Old signatures: the production schema has no `nodes.signature` column and
 * the scanner does not fill one. `verify` reads that column only when it
 * exists. Without it, the old declaration comes from git HEAD, or from the
 * working tree when the scan still matches it. The synthetic fixtures below
 * add the column directly. `verify-remediation.test.ts` covers scan-built graphs.
 *
 * Amended in the Phase 2 Green remediation (Review A): row "widened return type"
 * is breaking, and E1 lists the added `uncoveredTransitive` key.
 */

const V = {
  pass: ExitCode.Success,
  fail: ExitCode.NotFound,
  usage: ExitCode.Ambiguous,
} as const;

const ROOT = "/project";
const CORE = `${ROOT}/src/core.ts`;
const CALLER1 = `${ROOT}/src/caller1.ts`;
const CALLER2 = `${ROOT}/src/caller2.ts`;
const CALLER3 = `${ROOT}/src/caller3.ts`;
const OTHER = `${ROOT}/src/other/uncovered.ts`;
const UI = `${ROOT}/src/ui/panel.ts`;
const DBFILE = `${ROOT}/src/db/store.ts`;

const ID = {
  core: `function:${CORE}:core`,
  caller1: `function:${CALLER1}:caller1`,
  caller2: `function:${CALLER2}:caller2`,
  caller3: `function:${CALLER3}:caller3`,
  uncovered: `function:${OTHER}:uncovered`,
  widget: `class:${ROOT}/src/widget.ts:Widget`,
  config: `interface:${ROOT}/src/config.ts:Config`,
  mode: `type_alias:${ROOT}/src/mode.ts:Mode`,
  dupA: `function:${ROOT}/src/a.ts:dup`,
  dupB: `function:${ROOT}/src/b.ts:dup`,
  ui: `file:${UI}`,
  dbFile: `file:${DBFILE}`,
} as const;

interface Fixture {
  dir: string;
  root: string;
  dbPath: string;
  db: Database;
}

function addSignatureColumn(db: Database): void {
  try {
    db.exec("ALTER TABLE nodes ADD COLUMN signature TEXT");
  } catch {
    // The column already exists in a Green schema.
  }
}

function setSignature(db: Database, id: string, signature: string): void {
  db.prepare("UPDATE nodes SET signature = ? WHERE id = ?").run(signature, id);
}

function baseSignature(db: Database, signature = "(a: number, b: string) => number"): void {
  setSignature(db, ID.core, signature);
  setSignature(db, ID.caller1, "() => void");
  setSignature(db, ID.caller2, "() => void");
  setSignature(db, ID.caller3, "() => void");
  setSignature(db, ID.uncovered, "() => void");
  setSignature(db, ID.widget, "(a: number) => number");
  setSignature(db, ID.config, "(a: number) => number");
  setSignature(db, ID.mode, "(a: number) => number");
  setSignature(db, ID.dupA, "() => void");
  setSignature(db, ID.dupB, "() => void");
}

function seedNodes(db: Database): void {
  db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
    ('${ID.core}', 'function', 'core', '${CORE}'),
    ('${ID.caller1}', 'function', 'caller1', '${CALLER1}'),
    ('${ID.caller2}', 'function', 'caller2', '${CALLER2}'),
    ('${ID.caller3}', 'function', 'caller3', '${CALLER3}'),
    ('${ID.uncovered}', 'function', 'uncovered', '${OTHER}'),
    ('${ID.widget}', 'class', 'Widget', '${ROOT}/src/widget.ts'),
    ('${ID.config}', 'interface', 'Config', '${ROOT}/src/config.ts'),
    ('${ID.mode}', 'type_alias', 'Mode', '${ROOT}/src/mode.ts'),
    ('${ID.dupA}', 'function', 'dup', '${ROOT}/src/a.ts'),
    ('${ID.dupB}', 'function', 'dup', '${ROOT}/src/b.ts'),
    ('${ID.ui}', 'file', 'panel.ts', '${UI}'),
    ('${ID.dbFile}', 'file', 'store.ts', '${DBFILE}')`);
  db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
    ('${ID.caller1}', '${ID.core}', 'calls', 'forward', 1),
    ('${ID.caller2}', '${ID.caller1}', 'calls', 'forward', 1),
    ('${ID.caller3}', '${ID.caller2}', 'calls', 'forward', 1),
    ('${ID.uncovered}', '${ID.core}', 'calls', 'forward', 1),
    ('${ID.ui}', '${ID.dbFile}', 'imports', 'forward', 1)`);
}

function makeFixture(withReach = true): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-verify-"));
  const root = path.join(dir, "project");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  const dbPath = path.join(dir, "graph.db");
  const db = new Database(dbPath);
  createSchema(db);
  addSignatureColumn(db);
  setMeta(db, "project_root", root);
  seedNodes(db);
  baseSignature(db);
  if (withReach) buildReachTable(db);
  return { dir, root, dbPath, db };
}

function destroyFixture(fixture: Fixture): void {
  try {
    fixture.db.close();
  } catch {
    // Already closed.
  }
  fs.rmSync(fixture.dir, { recursive: true, force: true });
}

function writeGuards(fixture: Fixture, rules: unknown[]): string {
  const guardPath = path.join(fixture.dir, "verify-guards.json");
  fs.writeFileSync(guardPath, JSON.stringify({ rules }));
  return guardPath;
}

async function loadVerify(): Promise<any> {
  // Dynamic import keeps this file loadable while ./verify is absent.
  return await import("./verify");
}

function jsonRun(result: { output: string; exitCode: number }): any {
  return JSON.parse(result.output);
}

// ── A. Symbol resolution and caller reach ────────────────────────────────────

describe("verify A — symbol resolution and callers", () => {
  it("A1: resolves exported function, class, interface and type alias", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const cases: Array<[string, string]> = [
        ["core", CORE],
        ["Widget", `${ROOT}/src/widget.ts`],
        ["Config", `${ROOT}/src/config.ts`],
        ["Mode", `${ROOT}/src/mode.ts`],
      ];
      for (const [symbol, file] of cases) {
        const result = runVerify(fixture.db, { symbol }, { json: true, projectRoot: fixture.root });
        expect(result.exitCode).toBe(V.pass);
        const parsed = jsonRun(result);
        expect(parsed.symbol).toBe(symbol);
        expect(parsed.file.endsWith(file)).toBe(true);
      }
    } finally {
      destroyFixture(fixture);
    }
  });

  it("A2: reports direct callers and callers within depth 3 with their depth", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(fixture.db, { symbol: "core" }, { json: true, projectRoot: fixture.root });
      const parsed = jsonRun(result);
      const bySymbol = new Map(parsed.callers.map((c: { symbol: string }) => [c.symbol, c]));
      expect(bySymbol.get("caller1")).toEqual(expect.objectContaining({ symbol: "caller1", depth: 1 }));
      expect(bySymbol.get("caller2")).toEqual(expect.objectContaining({ symbol: "caller2", depth: 2 }));
      expect(bySymbol.get("caller3")).toEqual(expect.objectContaining({ symbol: "caller3", depth: 3 }));
      expect(bySymbol.get("uncovered")).toEqual(expect.objectContaining({ symbol: "uncovered", depth: 1 }));
    } finally {
      destroyFixture(fixture);
    }
  });

  it("A3: answers from the reach table after every edge is deleted", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const options = { json: true, projectRoot: fixture.root, depth: 3 };
      const before = jsonRun(runVerify(fixture.db, { symbol: "core" }, options));
      expect(before.callers.length).toBeGreaterThan(0);

      fixture.db.exec("DELETE FROM edges");
      const after = jsonRun(runVerify(fixture.db, { symbol: "core" }, options));
      expect(after.callers).toEqual(before.callers);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("A4: answers from BFS when the reach_state marker is missing, with the same callers", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const options = { json: true, projectRoot: fixture.root, depth: 3 };
      const before = jsonRun(runVerify(fixture.db, { symbol: "core" }, options));

      fixture.db.exec("DELETE FROM meta WHERE key = 'reach_state'");
      const after = jsonRun(runVerify(fixture.db, { symbol: "core" }, options));
      expect(after.callers).toEqual(before.callers);
      expect(after.callers.length).toBeGreaterThan(0);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("A5: unknown symbol exits 2", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(fixture.db, { symbol: "ghost" }, { json: true, projectRoot: fixture.root });
      expect(result.exitCode).toBe(V.usage);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("A6: ambiguous name lists candidates and exits 2, and --file resolves it", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const ambiguous = runVerify(fixture.db, { symbol: "dup" }, { json: true, projectRoot: fixture.root });
      expect(ambiguous.exitCode).toBe(V.usage);
      expect(ambiguous.output).toContain(`${ROOT}/src/a.ts`);
      expect(ambiguous.output).toContain(`${ROOT}/src/b.ts`);

      const resolved = runVerify(
        fixture.db,
        { symbol: "dup", file: `${ROOT}/src/a.ts` },
        { json: true, projectRoot: fixture.root }
      );
      expect(resolved.exitCode).toBe(V.pass);
      expect(jsonRun(resolved).file.endsWith(`${ROOT}/src/a.ts`)).toBe(true);
    } finally {
      destroyFixture(fixture);
    }
  });
});

// ── B. Signature-change classification table ─────────────────────────────────

type Change = "additive" | "breaking" | "none";

interface SigCase {
  name: string;
  oldSig: string;
  newSig: string;
  expected: Change;
}

const SIG_CASES: SigCase[] = [
  { name: "new optional parameter at end", oldSig: "(a: number) => number", newSig: "(a: number, b?: string) => number", expected: "additive" },
  { name: "two new optional parameters", oldSig: "(a: number) => number", newSig: "(a: number, b?: string, c?: boolean) => number", expected: "additive" },
  { name: "widened parameter type", oldSig: "(a: number) => number", newSig: "(a: number | string) => number", expected: "additive" },
  // Amended in the Phase 2 Green remediation (Review A, H2): a caller can assign the result to the old
  // return type `number`, and a `number | string` result breaks that assignment. A widened return is breaking.
  { name: "widened return type", oldSig: "(a: number) => number", newSig: "(a: number) => number | string", expected: "breaking" },
  { name: "narrowed return stays", oldSig: "(a: number) => number | string", newSig: "(a: number) => number", expected: "additive" },
  { name: "removed parameter", oldSig: "(a: number, b: string) => number", newSig: "(a: number) => number", expected: "breaking" },
  { name: "reordered parameters", oldSig: "(a: number, b: string) => number", newSig: "(b: string, a: number) => number", expected: "breaking" },
  { name: "new required parameter", oldSig: "(a: number) => number", newSig: "(a: number, b: string) => number", expected: "breaking" },
  { name: "narrowed parameter type", oldSig: "(a: number | string) => number", newSig: "(a: number) => number", expected: "breaking" },
  { name: "return changed to incompatible type", oldSig: "(a: number) => number", newSig: "(a: number) => string", expected: "breaking" },
  { name: "parameter changed to incompatible type", oldSig: "(a: number) => number", newSig: "(a: boolean) => number", expected: "breaking" },
  { name: "all parameters removed", oldSig: "(a: number, b: string) => number", newSig: "() => number", expected: "breaking" },
];

describe("verify B — signature classification table", () => {
  for (const row of SIG_CASES) {
    it(`B: ${row.name} -> ${row.expected}`, async () => {
      const fixture = makeFixture();
      try {
        const { runVerify } = await loadVerify();
        setSignature(fixture.db, ID.core, row.oldSig);
        const result = runVerify(
          fixture.db,
          { symbol: "core", newSig: row.newSig },
          { json: true, projectRoot: fixture.root }
        );
        const parsed = jsonRun(result);
        expect(parsed.change).toBe(row.expected);
        expect(result.exitCode).toBe(row.expected === "breaking" ? V.fail : V.pass);
      } finally {
        destroyFixture(fixture);
      }
    });
  }
});

// ── C. Uncovered callers ─────────────────────────────────────────────────────

describe("verify C — uncovered callers", () => {
  it("C1: breaking change with an uncovered caller fails and lists the file", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number) => string", changed: [CORE] },
        { json: true, projectRoot: fixture.root }
      );
      expect(result.exitCode).toBe(V.fail);
      const parsed = jsonRun(result);
      expect(parsed.verdict).toBe("fail");
      const uncoveredFiles = parsed.uncovered.map((c: { file: string }) => c.file);
      expect(uncoveredFiles.some((f: string) => f.endsWith(CALLER1))).toBe(true);
      expect(uncoveredFiles.some((f: string) => f.endsWith(OTHER))).toBe(true);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("C2: breaking change with every caller changed passes", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number) => string", changed: [CORE, CALLER1, CALLER2, CALLER3, OTHER] },
        { json: true, projectRoot: fixture.root }
      );
      expect(result.exitCode).toBe(V.pass);
      const parsed = jsonRun(result);
      expect(parsed.verdict).toBe("pass");
      expect(parsed.uncovered).toEqual([]);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("C3: additive change lists uncovered callers but still passes", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number, b?: string) => number", changed: [CORE] },
        { json: true, projectRoot: fixture.root }
      );
      expect(result.exitCode).toBe(V.pass);
      const parsed = jsonRun(result);
      expect(parsed.verdict).toBe("pass");
      expect(parsed.change).toBe("additive");
      expect(parsed.uncovered.length).toBeGreaterThan(0);
    } finally {
      destroyFixture(fixture);
    }
  });
});

// ── D. Guard rules ───────────────────────────────────────────────────────────

describe("verify D — guard rules", () => {
  it("D1: passing co-change rule reports pass", async () => {
    const fixture = makeFixture();
    writeGuards(fixture, [
      { id: "g-co", kind: "co-change", when: "src/core.ts", require: "src/caller1.ts" },
    ]);
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number, b: string, c?: boolean) => number", changed: [CORE, CALLER1] },
        { json: true, projectRoot: fixture.root }
      );
      expect(result.exitCode).toBe(V.pass);
      const parsed = jsonRun(result);
      expect(parsed.guards).toEqual([{ id: "g-co", kind: "co-change", pass: true }]);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("D2: failing co-change rule reports fail and exits 1", async () => {
    const fixture = makeFixture();
    writeGuards(fixture, [
      { id: "g-co", kind: "co-change", when: "src/core.ts", require: "src/caller1.ts" },
    ]);
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number, b: string, c?: boolean) => number", changed: [CORE] },
        { json: true, projectRoot: fixture.root }
      );
      expect(result.exitCode).toBe(V.fail);
      expect(jsonRun(result).guards).toEqual([{ id: "g-co", kind: "co-change", pass: false }]);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("D3: boundary rule fails when a changed file has a denied edge", async () => {
    const fixture = makeFixture();
    writeGuards(fixture, [
      { id: "g-bound", kind: "boundary", when: "src/ui/**", deny: "src/db/**" },
    ]);
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number, b: string, c?: boolean) => number", changed: [UI, DBFILE] },
        { json: true, projectRoot: fixture.root }
      );
      expect(result.exitCode).toBe(V.fail);
      expect(jsonRun(result).guards).toEqual([{ id: "g-bound", kind: "boundary", pass: false }]);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("D4: boundary rule passes when no denied edge exists", async () => {
    const fixture = makeFixture();
    writeGuards(fixture, [
      { id: "g-bound", kind: "boundary", when: "src/ui/**", deny: "src/db/**" },
    ]);
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number, b: string, c?: boolean) => number", changed: [UI] },
        { json: true, projectRoot: fixture.root }
      );
      expect(result.exitCode).toBe(V.pass);
      expect(jsonRun(result).guards).toEqual([{ id: "g-bound", kind: "boundary", pass: true }]);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("D5: a missing guard file means no rules", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number, b: string, c?: boolean) => number" },
        { json: true, projectRoot: fixture.root }
      );
      expect(result.exitCode).toBe(V.pass);
      expect(jsonRun(result).guards).toEqual([]);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("D6: invalid guard JSON exits 2", async () => {
    const fixture = makeFixture();
    fs.writeFileSync(path.join(fixture.dir, "verify-guards.json"), "{ not json");
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number) => number" },
        { json: true, projectRoot: fixture.root }
      );
      expect(result.exitCode).toBe(V.usage);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("D7: text output prints each rule as pass or fail", async () => {
    const fixture = makeFixture();
    writeGuards(fixture, [
      { id: "g-text", kind: "co-change", when: "src/core.ts", require: "src/caller1.ts" },
    ]);
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(
        fixture.db,
        { symbol: "core", newSig: "(a: number) => number", changed: [CORE, CALLER1] },
        { projectRoot: fixture.root }
      );
      expect(result.output).toMatch(/g-text[\s\S]*pass/i);
    } finally {
      destroyFixture(fixture);
    }
  });
});

// ── E. Exit codes, verdict and JSON shape ────────────────────────────────────

describe("verify E — exit codes and JSON shape", () => {
  it("E1: --json has a stable shape with all required fields", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const result = runVerify(fixture.db, { symbol: "core" }, { json: true, projectRoot: fixture.root });
      const parsed = jsonRun(result);
      expect(Object.keys(parsed).sort()).toEqual([
        "callers", "change", "file", "freshness", "guards", "symbol", "uncovered", "uncoveredTransitive", "verdict",
      ]);
      expect(parsed.change === "additive" || parsed.change === "breaking" || parsed.change === "none").toBe(true);
      expect(parsed.verdict === "pass" || parsed.verdict === "fail").toBe(true);
      expect(parsed.freshness).toEqual(expect.objectContaining({
        stale: expect.any(Array),
        missing: expect.any(Array),
        checkedAt: expect.any(Number),
      }));
      for (const caller of parsed.callers) {
        expect(Object.keys(caller).sort()).toEqual(["depth", "file", "symbol"]);
      }
    } finally {
      destroyFixture(fixture);
    }
  });

  it("E2: a stale or missing graph exits 2", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      fixture.db.exec("DELETE FROM meta WHERE key = 'graph'");
      fixture.db.exec("INSERT INTO meta (key, value) VALUES ('graph', '{\"schemaVersion\":\"0.0.0\"}')");
      const result = runVerify(fixture.db, { symbol: "core" }, { json: true, projectRoot: fixture.root });
      expect(result.exitCode).toBe(V.usage);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("E3: repeated calls produce identical JSON", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      const args = { symbol: "core", newSig: "(a: number) => number" };
      const options = { json: true, projectRoot: fixture.root };
      const first = runVerify(fixture.db, args, options);
      const second = runVerify(fixture.db, args, options);
      expect(second.output).toBe(first.output);
    } finally {
      destroyFixture(fixture);
    }
  });
});

// ── F. Read-only ─────────────────────────────────────────────────────────────

describe("verify F — read-only", () => {
  it("F1: the database bytes and reach_state are unchanged after a call", async () => {
    const fixture = makeFixture();
    try {
      const { runVerify } = await loadVerify();
      fixture.db.close();
      const before = fs.readFileSync(fixture.dbPath);
      const markerBefore = (() => {
        const ro = new Database(fixture.dbPath, { readonly: true });
        try {
          return (ro.query("SELECT value FROM meta WHERE key = 'reach_state'").get() as { value: string } | undefined)?.value;
        } finally {
          ro.close();
        }
      })();
      expect(markerBefore).toBeDefined();

      const ro = new Database(fixture.dbPath, { readonly: true });
      try {
        const result = runVerify(ro, { symbol: "core" }, { json: true, projectRoot: fixture.root });
        expect(result.exitCode).toBe(V.pass);
      } finally {
        ro.close();
      }

      const after = fs.readFileSync(fixture.dbPath);
      expect(after.equals(before)).toBe(true);
      const markerAfter = (() => {
        const check = new Database(fixture.dbPath, { readonly: true });
        try {
          return (check.query("SELECT value FROM meta WHERE key = 'reach_state'").get() as { value: string } | undefined)?.value;
        } finally {
          check.close();
        }
      })();
      expect(markerAfter).toBe(markerBefore);
    } finally {
      destroyFixture(fixture);
    }
  });
});

// ── G. --diff mode (temp git repo with two commits) ───────────────────────────

interface GitFixture extends Fixture {
  repo: string;
}

function git(args: string[], cwd: string): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

function makeGitFixture(): GitFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-graph-verify-git-"));
  const repo = path.join(dir, "repo");
  const src = path.join(repo, "src");
  fs.mkdirSync(src, { recursive: true });
  git(["init", "-q"], repo);

  const oldCore = [
    "export function core(a: number, b: string): number { return a; }",
    "export function removed(x: number): number { return x; }",
    "export function legacy(a: number): number { return a; }",
    "",
  ].join("\n");
  const newCore = [
    "export function core(a: number, b: string, c?: boolean): number { return a; }",
    "export function added(x: number): number { return x; }",
    "export function modern(a: number): number { return a; }",
    "",
  ].join("\n");
  const client = [
    "import { core, removed, legacy } from './core';",
    "export function client(): void { core(1, 'x'); removed(1); legacy(1); }",
    "",
  ].join("\n");

  fs.writeFileSync(path.join(src, "core.ts"), oldCore);
  fs.writeFileSync(path.join(src, "client.ts"), client);
  git(["add", "."], repo);
  git(["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "old"], repo);

  fs.writeFileSync(path.join(src, "core.ts"), newCore);
  git(["add", "."], repo);
  git(["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "new"], repo);

  const dbPath = path.join(dir, "graph.db");
  const db = new Database(dbPath);
  createSchema(db);
  addSignatureColumn(db);
  setMeta(db, "project_root", repo);
  db.exec(`INSERT INTO nodes (id, type, name, file_path) VALUES
    ('function:${repo}/src/core.ts:core', 'function', 'core', '${repo}/src/core.ts'),
    ('function:${repo}/src/core.ts:removed', 'function', 'removed', '${repo}/src/core.ts'),
    ('function:${repo}/src/core.ts:legacy', 'function', 'legacy', '${repo}/src/core.ts'),
    ('function:${repo}/src/client.ts:client', 'function', 'client', '${repo}/src/client.ts')`);
  // Deliberately wrong db signature: --diff must read the signature from git.
  setSignature(db, `function:${repo}/src/core.ts:core`, "(wrong) => never");
  setSignature(db, `function:${repo}/src/core.ts:removed`, "(x: number) => number");
  setSignature(db, `function:${repo}/src/core.ts:legacy`, "(a: number) => number");
  setSignature(db, `function:${repo}/src/client.ts:client`, "() => void");
  db.exec(`INSERT INTO edges (source, target, type, direction, weight) VALUES
    ('function:${repo}/src/client.ts:client', 'function:${repo}/src/core.ts:core', 'calls', 'forward', 1),
    ('function:${repo}/src/client.ts:client', 'function:${repo}/src/core.ts:removed', 'calls', 'forward', 1),
    ('function:${repo}/src/client.ts:client', 'function:${repo}/src/core.ts:legacy', 'calls', 'forward', 1)`);
  buildReachTable(db);
  return { dir, root: repo, dbPath, db, repo };
}

const DIFF_CASES: Array<{ name: string; symbol: string; expected: Change; exit: number; uncoveredCaller: boolean }> = [
  { name: "optional parameter in changed file", symbol: "core", expected: "additive", exit: V.pass, uncoveredCaller: true },
  { name: "new export", symbol: "added", expected: "additive", exit: V.pass, uncoveredCaller: false },
  { name: "removed export", symbol: "removed", expected: "breaking", exit: V.fail, uncoveredCaller: true },
  { name: "renamed export", symbol: "legacy", expected: "breaking", exit: V.fail, uncoveredCaller: true },
];

describe("verify G — --diff mode", () => {
  for (const row of DIFF_CASES) {
    it(`G: --diff ${row.symbol} -> ${row.expected}`, async () => {
      const fixture = makeGitFixture();
      try {
        const { runVerify } = await loadVerify();
        const options = { json: true, projectRoot: fixture.repo, depth: 3 };
        const result = runVerify(fixture.db, { symbol: row.symbol, diff: "HEAD~1" }, options);
        expect(result.exitCode).toBe(row.exit);
        const parsed = jsonRun(result);
        expect(parsed.change).toBe(row.expected);
        const uncovered = parsed.uncovered.map((c: { file: string }) => c.file);
        if (row.uncoveredCaller) {
          expect(uncovered.some((f: string) => f.endsWith("src/client.ts"))).toBe(true);
        } else {
          // A new export has no graph node and no caller. Never invent one.
          expect(uncovered).toEqual([]);
          expect(parsed.callers).toEqual([]);
        }
      } finally {
        destroyFixture(fixture);
      }
    });
  }
});

// ── H. Real CLI entry point ──────────────────────────────────────────────────

async function runCli(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "graphing-tools/repo-graph.ts", "verify", ...args], {
    cwd: process.cwd(),
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  return { exitCode, stdout, stderr };
}

describe("verify H — real CLI", () => {
  it("H1: additive verify exits 0 and prints pass JSON", async () => {
    const fixture = makeFixture();
    try {
      const result = await runCli([
        fixture.dbPath,
        "core",
        "--new-sig",
        "(a: number, b?: string) => number",
        "--changed",
        CORE,
        CALLER1,
        "--json",
      ]);
      expect(result.exitCode).toBe(V.pass);
      const parsed = JSON.parse(result.stdout.trim());
      expect(parsed.verdict).toBe("pass");
      expect(parsed.change).toBe("additive");
    } finally {
      destroyFixture(fixture);
    }
  });

  it("H2: breaking verify with uncovered callers exits 1 and prints fail JSON", async () => {
    const fixture = makeFixture();
    try {
      const result = await runCli([
        fixture.dbPath,
        "core",
        "--new-sig",
        "(a: number) => string",
        "--changed",
        CORE,
        "--json",
      ]);
      expect(result.exitCode).toBe(V.fail);
      const parsed = JSON.parse(result.stdout.trim());
      expect(parsed.verdict).toBe("fail");
      expect(parsed.uncovered.length).toBeGreaterThan(0);
    } finally {
      destroyFixture(fixture);
    }
  });

  it("H3: an unknown symbol exits 2 on the CLI", async () => {
    const fixture = makeFixture();
    try {
      const result = await runCli([fixture.dbPath, "ghost", "--new-sig", "() => void", "--json"]);
      expect(result.exitCode).toBe(V.usage);
    } finally {
      destroyFixture(fixture);
    }
  });
});
