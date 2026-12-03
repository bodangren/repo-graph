import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Database } from "bun:sqlite";
import { isFileStale } from "./meta";
import {
  cleanupFixture,
  importModule,
  makeDiffFixture,
  runFixtureGit,
  runMain,
  stripComments,
  writeRepoFile,
  type DiffFixture,
} from "./diff-fixtures";

/**
 * Phase 3 Red — failing tests for `repo-graph diff` blast-radius traversal (D3).
 *
 * Track: git_diff_mode_20260716. Strategy: test-strategy.md section 10
 * (FX-3, D3-1 to D3-9) plus the Phase 2 review carry-forward: an unsafe-path
 * symlink file and an over-budget file still get their blast radius from DB
 * seeds like any other changed file (T5, T6 below).
 *
 * Every test except FX-3 fails at Red because Phase 2 implements only
 * classification (`status`, `nodes`, `edges`, `deltaReason`, `totals`): the
 * report carries no `blastRadius`, `depth`, `scope`, or `warnings`, no
 * `--depth` clamp or `--scope` filter exists, `computeAffected` is not
 * exported from `affected.ts`, and no human `dependents` section prints.
 * FX-3 passes at Red by design: it exercises the fixture and `update`
 * variants without touching the missing behavior.
 *
 * Contract names Green must follow (strategy sections 5 and 6):
 *   Reuse `computeAffected` (export it from `graphing-tools/affected.ts`
 *   with no other change) with one call for each changed file; group by
 *   changed file; sort entries by `dependentCount` descending then `file`
 *   ascending; sort each `dependents` by `path` ascending; drop each seed
 *   file from its own `dependents` (also when a cycle reaches it);
 *   `dependentCount` equals `dependents.length` after `--scope`;
 *   `--depth` defaults to 1 and clamps above 10 to 10 with one stderr
 *   warning; `--scope` is a literal string prefix on the dependent path
 *   and never filters changed files; `group` is `test` if and only if the
 *   exported `isTestFile` says so, else `source`. Human mode prints one
 *   `<file>: <n> dependents` line per changed file with `source (<n>):`
 *   and `tests (<n>):` blocks that list exactly the grouped paths.
 *
 * Derived values confirmed with real `scan` and `affected` runs on the
 * fixture before pinning (strategy section 7.4; see the Red log):
 *   `src/a.ts` depth 1 gives `./src/a.test.ts`, `./src/b.ts`,
 *   `./src/latest.ts`; `src/b.ts` depth 1 gives `./src/a.ts` and
 *   `./src/app/top.ts` (the a<->b call cycle); `src/gone.ts` gives
 *   `./src/user.ts`; `src/old.ts` gives `./src/user2.ts`;
 *   `src/stable.ts` gives none; `src/new.ts` gives itself only.
 *   `src/a.ts` depth 2 adds `./src/app/top.ts` and itself (cycle).
 * MISMATCHES to the orchestrator, not into the tests:
 *   (a) the strategy table lists D3-1 `src/b.ts (1)` with only
 *   `src/app/top.ts`, but the probe shows `src/b.ts` also depends on
 *   `src/a.ts` through the cycle, so the test pins count 2 with
 *   `[src/a.ts, src/app/top.ts]` (the spec-correct value under RA-3,
 *   which keeps other changed files as dependents).
 *   (b) `affected` entry paths carry a `./` prefix (`toRelativePath`),
 *   while the diff contract uses bare `src/...` paths, so the D3-2
 *   oracle compares after stripping one leading `./` on both sides.
 *   (c) D3-2 drops the seed file from the `affected` side too, per RA-3
 *   (cycles reach the seed at depth 2 and above).
 *
 * Dynamic imports use a non-literal specifier, so `bun run typecheck`
 * stays green at Red (strategy section 7.3).
 */

const REF = "HEAD~2";

/** One dependent entry of the Phase 3 `--json` report. */
interface BlastDependent {
  path: string;
  group: string;
}

/** One blast-radius entry of the Phase 3 `--json` report. */
interface BlastEntry {
  file: string;
  dependentCount: number;
  dependents: BlastDependent[];
}

/** Phase 3 `--json` report shape. */
interface BlastReport {
  ref: string;
  committed: boolean;
  files: Array<{ path: string; gitStatus: string }>;
  unknown: number;
  ignored: number;
  blastRadius?: BlastEntry[];
  depth?: number;
  scope?: string;
  warnings?: unknown;
}

/** Parse the `--json` report of a `diff` run. */
function parseReport(stdout: string[]): BlastReport {
  return JSON.parse(stdout.join("\n")) as BlastReport;
}

/** Index a blast-radius list by changed file. */
function blastByFile(report: BlastReport): Map<string, BlastEntry> {
  return new Map((report.blastRadius ?? []).map((entry) => [entry.file, entry]));
}

/** Strip one leading `./` so `affected` paths compare with diff paths. */
function normalize(path: string): string {
  return path.startsWith("./") ? path.slice(2) : path;
}

/** Count nodes whose stored `file_path` ends with the project-relative path. */
function storedNodeCount(dbPath: string, rel: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db
      .query("SELECT COUNT(*) AS n FROM nodes WHERE file_path LIKE '%' || ?")
      .get(`/${rel}`) as { n: number };
    return row.n;
  } finally {
    db.close();
  }
}

/** Count edges whose source node belongs to the project-relative path. */
function storedEdgeCount(dbPath: string, rel: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db
      .query(
        "SELECT COUNT(*) AS n FROM edges e JOIN nodes n ON n.id = e.source WHERE n.file_path LIKE '%' || ?",
      )
      .get(`/${rel}`) as { n: number };
    return row.n;
  } finally {
    db.close();
  }
}

/** Paths the `affected` oracle reports for one seed at one depth. */
async function affectedPaths(dbPath: string, abs: string, depth: number): Promise<string[]> {
  const captured = await runMain(["bun", "repo-graph", "affected", dbPath, abs, "--depth", String(depth), "--json"]);
  expect(captured.exitCode).toBe(0);
  const output = JSON.parse(captured.stdout.join("\n")) as { affected: Array<{ path: string }> };
  return output.affected.map((entry) => entry.path);
}

let fx: DiffFixture;
let aCurrentDb: string;

beforeAll(async () => {
  fx = await makeDiffFixture();
  aCurrentDb = join(fx.base, "current-a.db");
  copyFileSync(fx.dbPath, aCurrentDb);
  const code = await runMain(["bun", "repo-graph", "update", aCurrentDb, join(fx.root, "src/a.ts")]);
  if (code.exitCode !== 0) throw new Error(`variant update of src/a.ts failed: ${code.stderr.join("\n")}`);
}, 180_000);

afterAll(() => {
  cleanupFixture(fx);
});

describe("diff blast-radius fixture control", () => {
  it("FX-3 the main DB is stale for a.ts and the a-current variant makes only a.ts current", () => {
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      expect(isFileStale(db, join(fx.root, "src/a.ts"))).toBe("stale");
    } finally {
      db.close();
    }
    expect(storedNodeCount(fx.dbPath, "src/stable.ts")).toBeGreaterThan(0);
    expect(storedNodeCount(fx.dbPath, "src/new.ts")).toBe(0);
    const variant = new Database(aCurrentDb, { readonly: true });
    try {
      expect(isFileStale(variant, join(fx.root, "src/a.ts"))).toBe("current");
    } finally {
      variant.close();
    }
    expect(storedNodeCount(aCurrentDb, "src/stable.ts")).toBeGreaterThan(0);
    const fresh = new Database(aCurrentDb, { readonly: true });
    try {
      expect(isFileStale(fresh, join(fx.root, "src/new.ts"))).toBe("missing");
    } finally {
      fresh.close();
    }
  });
});

describe("diff blast radius", () => {
  it(
    "D3-1 HEAD~2 groups one-hop dependents by file, sorted by count desc then path asc",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured.stdout);
      expect(report.depth).toBe(1);
      expect(report.blastRadius?.map((entry) => entry.file)).toEqual([
        "src/a.ts",
        "src/b.ts",
        "src/gone.ts",
        "src/old.ts",
        "src/c.tsx",
        "src/doc.ts",
        "src/extra.ts",
        "src/new.ts",
        "src/renamed.ts",
        "src/sp ace é.ts",
        "src/stable.ts",
        "src/staged.ts",
        "src/tagged.ts",
      ]);
      const byFile = blastByFile(report);
      expect(byFile.get("src/a.ts")?.dependentCount).toBe(3);
      expect(byFile.get("src/a.ts")?.dependents.map((entry) => entry.path)).toEqual([
        "src/a.test.ts",
        "src/b.ts",
        "src/latest.ts",
      ]);
      expect(byFile.get("src/b.ts")?.dependentCount).toBe(2);
      expect(byFile.get("src/b.ts")?.dependents.map((entry) => entry.path)).toEqual([
        "src/a.ts",
        "src/app/top.ts",
      ]);
      expect(byFile.get("src/gone.ts")?.dependents.map((entry) => entry.path)).toEqual(["src/user.ts"]);
      expect(byFile.get("src/old.ts")?.dependents.map((entry) => entry.path)).toEqual(["src/user2.ts"]);
      for (const path of [
        "src/c.tsx",
        "src/doc.ts",
        "src/extra.ts",
        "src/new.ts",
        "src/renamed.ts",
        "src/sp ace é.ts",
        "src/stable.ts",
        "src/staged.ts",
        "src/tagged.ts",
      ]) {
        expect(byFile.get(path)?.dependentCount).toBe(0);
        expect(byFile.get(path)?.dependents).toEqual([]);
      }
      for (const entry of report.blastRadius ?? []) {
        expect(entry.dependentCount).toBe(entry.dependents.length);
        const paths = entry.dependents.map((dependent) => dependent.path);
        expect([...paths].sort()).toEqual(paths);
        for (const dependent of entry.dependents) {
          expect(dependent.group === "source" || dependent.group === "test").toBe(true);
        }
      }
    },
    60_000,
  );

  it(
    "D3-2 every DB-held changed file matches the affected oracle at depths 1, 2, and 3",
    async () => {
      const held = [
        "src/a.ts",
        "src/b.ts",
        "src/c.tsx",
        "src/doc.ts",
        "src/gone.ts",
        "src/old.ts",
        "src/sp ace é.ts",
        "src/stable.ts",
        "src/tagged.ts",
      ];
      for (const rel of held) {
        expect(storedNodeCount(fx.dbPath, rel)).toBeGreaterThan(0);
      }
      for (const depth of [1, 2, 3]) {
        const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--depth", String(depth), "--json"]);
        expect(captured.exitCode).toBe(0);
        const report = parseReport(captured.stdout);
        expect(report.depth).toBe(depth);
        const byFile = blastByFile(report);
        for (const rel of held) {
          const oracle = (await affectedPaths(fx.dbPath, join(fx.root, rel), depth))
            .map(normalize)
            .filter((path) => path !== rel)
            .sort();
          const actual = (byFile.get(rel)?.dependents ?? []).map((entry) => normalize(entry.path)).sort();
          expect(actual).toEqual(oracle);
        }
      }
      const depth2 = parseReport(
        (await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--depth", "2", "--json"])).stdout,
      );
      expect(
        blastByFile(depth2).get("src/a.ts")?.dependents.map((entry) => entry.path),
      ).toContain("src/app/top.ts");
    },
    180_000,
  );

  it(
    "D3-3 removed files list their former importers",
    async () => {
      for (const rel of ["src/gone.ts", "src/old.ts"]) {
        expect(storedNodeCount(fx.dbPath, rel)).toBeGreaterThan(0);
        expect(storedEdgeCount(fx.dbPath, rel)).toBeGreaterThan(0);
      }
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const byFile = blastByFile(parseReport(captured.stdout));
      expect(byFile.get("src/gone.ts")?.dependents.map((entry) => entry.path).sort()).toEqual(["src/user.ts"]);
      expect(byFile.get("src/gone.ts")?.dependentCount).toBe(1);
      expect(byFile.get("src/old.ts")?.dependents.map((entry) => entry.path).sort()).toEqual(["src/user2.ts"]);
      expect(byFile.get("src/old.ts")?.dependentCount).toBe(1);
      expect(byFile.get("src/stable.ts")?.dependents).toEqual([]);
      expect(byFile.get("src/stable.ts")?.dependentCount).toBe(0);
      const human = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF]);
      expect(human.stdout.some((line) => /^src\/gone\.ts: 1 dependents$/.test(line))).toBe(true);
    },
    60_000,
  );

  it(
    "D3-4 added files report zero dependents with no self-entry",
    async () => {
      const oracle = await affectedPaths(fx.dbPath, join(fx.root, "src/new.ts"), 1);
      expect(oracle.map(normalize)).toContain("src/new.ts");
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const byFile = blastByFile(parseReport(captured.stdout));
      for (const path of ["src/new.ts", "src/extra.ts", "src/staged.ts", "src/renamed.ts"]) {
        expect(byFile.get(path)?.dependentCount).toBe(0);
        expect(byFile.get(path)?.dependents).toEqual([]);
      }
      for (const entry of byFile.values()) {
        expect(entry.dependents.map((dependent) => dependent.path)).not.toContain(entry.file);
      }
    },
    60_000,
  );

  it(
    "D3-5 --scope filters dependent paths by prefix and never filters changed files",
    async () => {
      const captured = await runMain([
        "bun",
        "repo-graph",
        "diff",
        fx.dbPath,
        REF,
        "--scope",
        "src/app/",
        "--depth",
        "2",
        "--json",
      ]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured.stdout);
      expect(report.scope).toBe("src/app/");
      expect(report.files.map((file) => file.path)).toHaveLength(13);
      const byFile = blastByFile(report);
      expect(byFile.get("src/a.ts")?.dependents.map((entry) => entry.path)).toEqual(["src/app/top.ts"]);
      expect(byFile.get("src/a.ts")?.dependentCount).toBe(1);
      const unscoped = parseReport(
        (await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--depth", "2", "--json"])).stdout,
      );
      expect("scope" in unscoped).toBe(false);
      const nomatch = parseReport(
        (await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--scope", "nomatch/", "--json"])).stdout,
      );
      expect(nomatch.files.map((file) => file.path)).toHaveLength(13);
      for (const entry of nomatch.blastRadius ?? []) {
        expect(entry.dependents).toEqual([]);
        expect(entry.dependentCount).toBe(0);
      }
    },
    120_000,
  );

  it(
    "D3-6 test-file dependents carry the test group and print in a separate block",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const groups = new Map(
        (blastByFile(parseReport(captured.stdout)).get("src/a.ts")?.dependents ?? []).map((entry) => [entry.path, entry.group]),
      );
      expect(groups.get("src/a.test.ts")).toBe("test");
      expect(groups.get("src/b.ts")).toBe("source");
      expect(groups.get("src/latest.ts")).toBe("source");
      const human = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF]);
      expect(human.exitCode).toBe(0);
      const lines = human.stdout;
      const head = lines.findIndex((line) => /^src\/a\.ts: 3 dependents$/.test(line));
      expect(head).not.toBe(-1);
      const section: string[] = [];
      for (let i = head + 1; i < lines.length; i++) {
        const line = lines[i] as string;
        if (/: \d+ dependents$/.test(line) || /^(Totals|Ignored|Unknown):/.test(line)) break;
        section.push(line);
      }
      const blockFor = (kind: string): { count: number; paths: string[] } => {
        const at = section.findIndex((line) => new RegExp(`^${kind} \\((\\d+)\\):$`).test(line));
        expect(at).not.toBe(-1);
        const count = Number(new RegExp(`^${kind} \\((\\d+)\\):$`).exec(section[at]!)?.[1]);
        const paths: string[] = [];
        for (let i = at + 1; i < section.length; i++) {
          if (/^(source|tests) \(\d+\):$/.test(section[i]!)) break;
          if (section[i]!.trim() !== "") paths.push(section[i]!.trim());
        }
        return { count, paths };
      };
      const source = blockFor("source");
      expect(source.count).toBe(source.paths.length);
      expect(source.paths.sort()).toEqual(["src/b.ts", "src/latest.ts"]);
      const tests = blockFor("tests");
      expect(tests.count).toBe(tests.paths.length);
      expect(tests.paths).toEqual(["src/a.test.ts"]);
    },
    60_000,
  );

  it(
    "D3-7 --depth above 10 clamps to 10 with one stderr warning",
    async () => {
      for (const depth of ["11", "100"]) {
        const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--depth", depth, "--json"]);
        expect(captured.exitCode).toBe(0);
        expect(parseReport(captured.stdout).depth).toBe(10);
        expect(captured.stderr.filter((line) => /depth/i.test(line))).toHaveLength(1);
      }
      for (const depth of ["10", "5"]) {
        const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--depth", depth, "--json"]);
        expect(captured.exitCode).toBe(0);
        expect(parseReport(captured.stdout).depth).toBe(Number(depth));
        expect(captured.stderr.some((line) => /depth/i.test(line))).toBe(false);
      }
    },
    120_000,
  );

  it(
    "D3-8 a scan-current file still reports its blast radius",
    async () => {
      const main = parseReport((await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"])).stdout);
      expect(main.blastRadius?.length).toBe(13);
      const expected = blastByFile(main).get("src/a.ts")?.dependents.map((entry) => entry.path);
      expect(expected).toEqual(["src/a.test.ts", "src/b.ts", "src/latest.ts"]);
      const captured = await runMain(["bun", "repo-graph", "diff", aCurrentDb, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured.stdout);
      expect(report.blastRadius?.length).toBe(13);
      const files = new Map(report.files.map((file) => [file.path, file]));
      const entry = files.get("src/a.ts") as { status?: string; deltaReason?: string } | undefined;
      expect(entry?.status).toBe("modified");
      expect(entry?.deltaReason).toBe("scan-current");
      const byFile = blastByFile(report);
      expect(byFile.get("src/a.ts")?.dependents.map((dependent) => dependent.path)).toEqual(expected);
      expect(byFile.get("src/a.ts")?.dependentCount).toBe(expected?.length);
    },
    60_000,
  );

  it(
    "D3-9 HEAD~2 closes the Phase 3 JSON contract with exact key sets",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = JSON.parse(captured.stdout.join("\n")) as Record<string, unknown>;
      expect(Object.keys(report).sort()).toEqual(
        ["blastRadius", "committed", "depth", "files", "ignored", "ref", "totals", "unknown", "warnings"].sort(),
      );
      const scoped = JSON.parse(
        (await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--scope", "src/", "--json"])).stdout.join("\n"),
      ) as Record<string, unknown>;
      expect(Object.keys(scoped).sort()).toEqual(
        ["blastRadius", "committed", "depth", "files", "ignored", "ref", "scope", "totals", "unknown", "warnings"].sort(),
      );
      expect(scoped["scope"]).toBe("src/");
      const allowed = new Set(["path", "gitStatus", "renamedFrom", "status", "nodes", "edges", "deltaReason"]);
      for (const file of report["files"] as Array<Record<string, unknown>>) {
        for (const key of Object.keys(file)) expect(allowed.has(key)).toBe(true);
        for (const key of ["path", "gitStatus", "status", "nodes", "edges"]) expect(key in file).toBe(true);
        const counts = [file["nodes"], file["edges"]].flatMap((part) => Object.values(part as Record<string, unknown>));
        if ((file["deltaReason"] as string | undefined) !== undefined) {
          expect(counts.every((count) => count === null)).toBe(true);
        } else {
          expect(counts.every((count) => typeof count === "number")).toBe(true);
          expect("deltaReason" in file).toBe(false);
        }
        if (file["path"] === "src/renamed.ts") {
          expect(file["renamedFrom"]).toBe("src/old.ts");
        } else {
          expect("renamedFrom" in file).toBe(false);
        }
      }
      for (const entry of report["blastRadius"] as Array<Record<string, unknown>>) {
        expect(Object.keys(entry).sort()).toEqual(["dependentCount", "dependents", "file"]);
        expect(entry["dependentCount"]).toBe((entry["dependents"] as unknown[]).length);
        for (const dependent of entry["dependents"] as Array<Record<string, unknown>>) {
          expect(Object.keys(dependent).sort()).toEqual(["group", "path"]);
        }
      }
      expect(Array.isArray(report["warnings"])).toBe(true);
      expect(captured.stdout.filter((line) => line.trim() !== "")).toHaveLength(1);
      for (const line of captured.stderr) {
        if (line.trim() === "") continue;
        expect(() => JSON.parse(line)).toThrow();
      }
    },
    60_000,
  );
});

describe("diff blast radius for unsafe and over-budget files (carry-forward)", () => {
  const extraBases: string[] = [];

  afterAll(() => {
    while (extraBases.length > 0) rmSync(extraBases.pop() as string, { recursive: true, force: true });
  });

  it(
    "T5 an unsafe-path symlink file still reports its DB-seed blast radius",
    async () => {
      const base = mkdtempSync(join(tmpdir(), "rg-diff-blast-"));
      extraBases.push(base);
      const root = join(base, "repo");
      const dbPath = join(base, "t5.db");
      mkdirSync(join(root, "src"), { recursive: true });
      writeRepoFile(root, "tsconfig.json", "{\n  \"compilerOptions\": { \"strict\": true, \"target\": \"es2020\", \"module\": \"commonjs\" },\n  \"include\": [\"src/**/*.ts\"]\n}\n");
      writeRepoFile(root, "src/real.ts", "/** Real entry. */\nexport function real(): number {\n  return 1;\n}\n");
      writeRepoFile(
        root,
        "src/user.ts",
        "import { real } from \"./real\";\n\n/** Uses real. */\nexport function useReal(): number {\n  return real();\n}\n",
      );
      runFixtureGit(root, "init", "-q");
      runFixtureGit(root, "add", "-A");
      runFixtureGit(root, "commit", "-q", "-m", "base");
      const scanCode = await runMain(["bun", "repo-graph", "scan", root, dbPath]);
      expect(scanCode.exitCode).toBe(0);
      expect(storedEdgeCount(dbPath, "src/real.ts")).toBeGreaterThan(0);
      const realAbs = join(root, "src/real.ts");
      rmSync(realAbs);
      symlinkSync(join(root, "src/user.ts"), realAbs);
      const fresh = new Database(dbPath, { readonly: true });
      try {
        expect(isFileStale(fresh, realAbs)).toBe("stale");
      } finally {
        fresh.close();
      }
      const captured = await runMain(["bun", "repo-graph", "diff", dbPath, "HEAD", "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured.stdout);
      const files = new Map(report.files.map((file) => [file.path, file]));
      const entry = files.get("src/real.ts") as { status?: string; deltaReason?: string } | undefined;
      expect(entry?.status).toBe("modified");
      expect(entry?.deltaReason).toBe("unsafe-path");
      const byFile = blastByFile(report);
      expect(byFile.get("src/real.ts")?.dependents.map((dependent) => dependent.path)).toEqual(["src/user.ts"]);
      expect(byFile.get("src/real.ts")?.dependentCount).toBe(1);
    },
    120_000,
  );

  it(
    "T6 an over-budget file still reports its DB-seed blast radius",
    async () => {
      const base = mkdtempSync(join(tmpdir(), "rg-diff-blast-"));
      extraBases.push(base);
      const root = join(base, "repo");
      const dbPath = join(base, "t6.db");
      mkdirSync(join(root, "src"), { recursive: true });
      writeRepoFile(root, "tsconfig.json", "{\n  \"compilerOptions\": { \"strict\": true, \"target\": \"es2020\", \"module\": \"commonjs\" },\n  \"include\": [\"src/**/*.ts\"]\n}\n");
      const n = 501;
      for (let i = 0; i < n; i++) {
        writeRepoFile(root, `src/f${String(i).padStart(5, "0")}.ts`, `/** Entry ${i}. */\nexport function f${i}(): number {\n  return ${i};\n}\n`);
      }
      writeRepoFile(
        root,
        "src/importer.ts",
        "import { f500 } from \"./f00500\";\n\n/** Uses f500. */\nexport function useIt(): number {\n  return f500();\n}\n",
      );
      runFixtureGit(root, "init", "-q");
      runFixtureGit(root, "add", "-A");
      runFixtureGit(root, "commit", "-q", "-m", "base");
      const scanCode = await runMain(["bun", "repo-graph", "scan", root, dbPath]);
      expect(scanCode.exitCode).toBe(0);
      for (let i = 0; i < n; i++) appendFileSync(join(root, `src/f${String(i).padStart(5, "0")}.ts`), "// churn\n");
      appendFileSync(join(root, "src/importer.ts"), "// churn\n");
      const captured = await runMain(["bun", "repo-graph", "diff", dbPath, "HEAD", "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured.stdout);
      expect(report.files.length).toBe(n + 1);
      const files = new Map(report.files.map((file) => [file.path, file as { status?: string; deltaReason?: string }]));
      expect(files.get("src/f00500.ts")?.deltaReason).toBe("over-budget");
      const byFile = blastByFile(report);
      expect(byFile.get("src/f00500.ts")?.dependents.map((dependent) => dependent.path)).toEqual(["src/importer.ts"]);
      expect(byFile.get("src/f00500.ts")?.dependentCount).toBe(1);
      let integers = 0;
      for (const file of report.files) {
        const typed = file as { deltaReason?: string; nodes?: { added: unknown } };
        if (typed.deltaReason === undefined && typeof typed.nodes?.added === "number") integers += 1;
      }
      expect(integers).toBe(500);
    },
    300_000,
  );
});

describe("diff blast-radius architecture", () => {
  it("ARC-4 computeAffected is exported from affected.ts with entries that carry a path", async () => {
    const mod = (await importModule("affected")) as {
      computeAffected?: (db: Database, changedFiles: string[], opts: { depth: number; testsOnly: boolean; filter: string | undefined; projectRoot: string | undefined }) => Array<{ path: string }>;
    };
    expect(typeof mod.computeAffected).toBe("function");
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      const entries = (mod.computeAffected as NonNullable<typeof mod.computeAffected>)(db, [join(fx.root, "src/a.ts")], {
        depth: 1,
        testsOnly: false,
        filter: undefined,
        projectRoot: fx.root,
      });
      expect(Array.isArray(entries)).toBe(true);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) expect(typeof entry.path).toBe("string");
      expect(entries.map((entry) => normalize(entry.path)).sort()).toEqual(["src/a.test.ts", "src/b.ts", "src/latest.ts"]);
    } finally {
      db.close();
    }
  });

  it("ARC-4 diff.ts names no whole-DB freshness scan", () => {
    const source = stripComments(readFileSync(join(import.meta.dir, "diff.ts"), "utf8"));
    for (const name of ["getStaleFiles", "buildFreshnessBlock"]) {
      expect(source).not.toContain(name);
    }
  });
});
