import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from "fs";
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
  type Captured,
  type DiffFixture,
} from "./diff-fixtures";

/**
 * Phase 2 Red — failing tests for `repo-graph diff` change classification (D2).
 *
 * Track: git_diff_mode_20260716. Strategy: test-strategy.md section 9
 * (FX-2, D2-1 to D2-12, ARC-3). Every test except FX-2, D2-11, and the
 * ARC-3 identifier check fails at Red because Phase 1 implements only the
 * file list (`path`, `gitStatus`, `renamedFrom`, `unknown: 0`, `ignored`):
 * entries carry no `status`, `nodes`, `edges`, `deltaReason`, or `totals`,
 * no `scan-current`/`over-budget` rule exists, and `edgeKey` is not exported
 * from `persistence.ts`. FX-2, D2-11, and the ARC-3 identifier check pass at
 * Red by design: they exercise the fixture, the read-only handle, and the
 * absence of write calls without touching the missing behavior. Mutation
 * M12 proves D2-11 and the ARC-3 identifier check.
 *
 * Contract names Green must follow (strategy sections 5 and 6):
 *   Green writes its own node-row reader (line span, `summary`,
 *   `documentation`, `tags`) and edge-row reader in `graphing-tools/diff.ts`;
 *   it serializes each fresh node as `persistence.ts` does (`JSON.stringify`
 *   of `documentation` and `tags`) before it compares (RA-4). `changed`
 *   means the same node id with a different line span (`line_end -
 *   line_start`), `summary`, `documentation`, or `tags`; absolute line
 *   numbers are ignored. Green counts only edges whose source node belongs
 *   to the changed file, keyed with `edgeKey` (export it from
 *   `persistence.ts` without changing its format). Green keeps node ids per
 *   file for D3. A changed file the DB already reflects reports null counts
 *   with reason `scan-current`; above the 500-file parse budget the rest
 *   report null with reason `over-budget` (ascending path order, one stderr
 *   line, exit 0); above the closure budget (`discoverIncrementalClosure`,
 *   2000 files, depth 3, 1000 relationship owners) diff exits 2 with empty
 *   stdout. Staged `--json` fields: `status` (`modified`, `added`,
 *   `removed`), `nodes` (`added`, `removed`, `changed`), `edges` (`added`,
 *   `removed`), `deltaReason` (present if and only if the five counts are
 *   null), and `totals` (integers summed over files with non-null counts).
 *   Human mode prints one null-count reason per line and one `Totals:`
 *   line. Added files always parse and take no budget slot; removed files
 *   need no parse (RA-1).
 *
 * Derived values confirmed with real `scan` runs on the fixture before
 * pinning (strategy section 7.4; see the Red log):
 *   `src/a.ts` gives `nodes` `{ added: 0, removed: 0, changed: 2 }` (the
 *   file node and `alpha` change span; `beta` and `helper` only move) and
 *   `edges` `{ added: 0, removed: 0 }` (both C1 and C2 resolve the
 *   `alpha`-to-`beta` and `alpha`-to-`helper` `calls` edges, so the keyed
 *   sets are equal). The strategy table lists `edges added 1` for D2-5;
 *   the probe falsifies that rationale, so the test pins the observed
 *   `0/0` and the mismatch goes to the orchestrator, not into the test.
 *   D2-6 pins all `0` for `src/b.ts`, `src/c.tsx`, and `src/sp ace é.ts`,
 *   `changed 1` for `src/doc.ts` (JSDoc text) and `src/tagged.ts`
 *   (`tags` gain `exported`), likewise probe-confirmed.
 *
 * Dynamic imports use a non-literal specifier, so `bun run typecheck` stays
 * green at Red (strategy section 7.3).
 */

const REF = "HEAD~2";

/** One classified file entry of the Phase 2 `--json` report. */
interface ClassifyFile {
  path: string;
  gitStatus: string;
  renamedFrom?: string;
  status?: string;
  nodes?: { added: number | null; removed: number | null; changed: number | null };
  edges?: { added: number | null; removed: number | null };
  deltaReason?: string;
}

/** Phase 2 `--json` report shape. */
interface ClassifyReport {
  ref: string;
  committed: boolean;
  files: ClassifyFile[];
  unknown: number;
  ignored: number;
  totals?: { nodes: { added: number; removed: number; changed: number }; edges: { added: number; removed: number } };
}

/** Parse the `--json` report of a `diff` run. */
function parseReport(captured: Captured): ClassifyReport {
  return JSON.parse(captured.stdout.join("\n")) as ClassifyReport;
}

/** Index a report by file path. */
function byPath(report: ClassifyReport): Map<string, ClassifyFile> {
  return new Map(report.files.map((file) => [file.path, file]));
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

/** Count edges whose source node belongs to the project-relative path, on one database. */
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

let fx: DiffFixture;
let currentCtsxDb: string;
let renamedCurrentDb: string;
let scale: { base: string; root: string; dbPath: string } | undefined;

beforeAll(async () => {
  fx = await makeDiffFixture();
  currentCtsxDb = join(fx.base, "current-c.tsx.db");
  copyFileSync(fx.dbPath, currentCtsxDb);
  const ctsxCode = await runMain([
    "bun",
    "repo-graph",
    "update",
    currentCtsxDb,
    join(fx.root, "src/c.tsx"),
  ]);
  if (ctsxCode.exitCode !== 0) throw new Error(`variant update of src/c.tsx failed: ${ctsxCode.stderr.join("\n")}`);
  renamedCurrentDb = join(fx.base, "current-renamed.db");
  copyFileSync(fx.dbPath, renamedCurrentDb);
  const renamedCode = await runMain([
    "bun",
    "repo-graph",
    "update",
    renamedCurrentDb,
    join(fx.root, "src/old.ts"),
    join(fx.root, "src/renamed.ts"),
  ]);
  if (renamedCode.exitCode !== 0) {
    throw new Error(`variant update of old/renamed failed: ${renamedCode.stderr.join("\n")}`);
  }
}, 180_000);

afterAll(() => {
  cleanupFixture(fx);
  if (scale !== undefined) cleanupFixture(scale);
});

/** Read a tool source file with comments stripped. */
function readTool(name: string): string {
  return stripComments(readFileSync(join(import.meta.dir, name), "utf8"));
}

describe("diff classification fixture control", () => {
  it("FX-2 the main DB is stale for a.ts and missing for new.ts and old.ts", () => {
    const db = new Database(fx.dbPath, { readonly: true });
    try {
      expect(isFileStale(db, join(fx.root, "src/a.ts"))).toBe("stale");
      expect(isFileStale(db, join(fx.root, "src/new.ts"))).toBe("missing");
      expect(isFileStale(db, join(fx.root, "src/old.ts"))).toBe("missing");
    } finally {
      db.close();
    }
    expect(storedNodeCount(fx.dbPath, "src/stable.ts")).toBeGreaterThan(0);
    expect(storedNodeCount(fx.dbPath, "src/new.ts")).toBe(0);
  });

  it("FX-2 each update variant makes exactly its files current without a full-scan fallback", () => {
    for (const [dbPath, current] of [
      [currentCtsxDb, ["src/c.tsx"]],
      [renamedCurrentDb, ["src/renamed.ts"]],
    ] as const) {
      const db = new Database(dbPath, { readonly: true });
      try {
        for (const rel of current) expect(isFileStale(db, join(fx.root, rel))).toBe("current");
      } finally {
        db.close();
      }
      expect(storedNodeCount(dbPath, "src/stable.ts")).toBeGreaterThan(0);
      const fresh = new Database(dbPath, { readonly: true });
      try {
        expect(isFileStale(fresh, join(fx.root, "src/new.ts"))).toBe("missing");
      } finally {
        fresh.close();
      }
    }
    expect(storedNodeCount(renamedCurrentDb, "src/old.ts")).toBe(0);
  });
});

describe("diff change classification", () => {
  it(
    "D2-1 HEAD~2 classifies every changed file with status modified, added, or removed",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const files = byPath(parseReport(captured));
      for (const path of ["src/a.ts", "src/b.ts", "src/c.tsx", "src/doc.ts", "src/sp ace é.ts", "src/tagged.ts"]) {
        expect(files.get(path)?.status).toBe("modified");
      }
      for (const path of ["src/extra.ts", "src/new.ts", "src/renamed.ts", "src/staged.ts"]) {
        expect(files.get(path)?.status).toBe("added");
      }
      for (const path of ["src/gone.ts", "src/old.ts", "src/stable.ts"]) {
        expect(files.get(path)?.status).toBe("removed");
      }
      expect(parseReport(captured).unknown).toBe(0);
    },
    60_000,
  );

  it(
    "D2-2 HEAD~1 --committed counts the DB-unknown deleted file as unknown with no entry",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, "HEAD~1", "--committed", "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured);
      expect(report.unknown).toBe(1);
      expect(report.files.map((file) => file.path)).toEqual(["src/extra.ts", "src/stable.ts"]);
      expect(report.files.some((file) => file.path === "src/ghost.ts")).toBe(false);
    },
    60_000,
  );

  it(
    "D2-3 removed files report the stored node and edge counts with other counts zero",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const files = byPath(parseReport(captured));
      for (const path of ["src/gone.ts", "src/old.ts", "src/stable.ts"]) {
        const oracleNodes = storedNodeCount(fx.dbPath, path);
        const oracleEdges = storedEdgeCount(fx.dbPath, path);
        expect(oracleNodes).toBeGreaterThan(0);
        expect(oracleEdges).toBeGreaterThan(0);
        expect(files.get(path)?.nodes?.removed).toBe(oracleNodes);
        expect(files.get(path)?.edges?.removed).toBe(oracleEdges);
        expect(files.get(path)?.nodes?.added).toBe(0);
        expect(files.get(path)?.nodes?.changed).toBe(0);
        expect(files.get(path)?.edges?.added).toBe(0);
      }
    },
    60_000,
  );

  it(
    "D2-4 added files report the fresh node and edge counts with other counts zero",
    async () => {
      const refDb = join(fx.base, "d2-4-ref.db");
      const scanCode = await runMain(["bun", "repo-graph", "scan", fx.root, refDb]);
      expect(scanCode.exitCode).toBe(0);
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const files = byPath(parseReport(captured));
      for (const path of ["src/new.ts", "src/renamed.ts", "src/extra.ts", "src/staged.ts"]) {
        const oracleNodes = storedNodeCount(refDb, path);
        const oracleEdges = storedEdgeCount(refDb, path);
        expect(oracleNodes).toBeGreaterThan(0);
        expect(oracleEdges).toBeGreaterThan(0);
        expect(files.get(path)?.nodes?.added).toBe(oracleNodes);
        expect(files.get(path)?.edges?.added).toBe(oracleEdges);
        expect(files.get(path)?.nodes?.removed).toBe(0);
        expect(files.get(path)?.nodes?.changed).toBe(0);
        expect(files.get(path)?.edges?.removed).toBe(0);
      }
    },
    120_000,
  );

  it(
    "D2-5 the one-line edit in alpha changes two nodes and no edge",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const entry = byPath(parseReport(captured)).get("src/a.ts");
      expect(entry?.status).toBe("modified");
      expect(entry?.nodes).toEqual({ added: 0, removed: 0, changed: 2 });
      expect(entry?.edges).toEqual({ added: 0, removed: 0 });
      expect("deltaReason" in (entry as unknown as Record<string, unknown>)).toBe(false);
    },
    60_000,
  );

  it(
    "D2-6 same-line-count body edits change nothing while JSDoc and export changes change one node",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const files = byPath(parseReport(captured));
      for (const path of ["src/b.ts", "src/c.tsx", "src/sp ace é.ts"]) {
        expect(files.get(path)?.nodes).toEqual({ added: 0, removed: 0, changed: 0 });
        expect(files.get(path)?.edges).toEqual({ added: 0, removed: 0 });
      }
      expect(files.get("src/doc.ts")?.nodes?.changed).toBe(1);
      expect(files.get("src/tagged.ts")?.nodes?.changed).toBe(1);
    },
    60_000,
  );

  it(
    "D2-7 a scan-current file reports null counts with reason scan-current and drops out of totals",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", currentCtsxDb, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured);
      const files = byPath(report);
      const entry = files.get("src/c.tsx");
      expect(entry?.status).toBe("modified");
      expect(entry?.nodes).toEqual({ added: null, removed: null, changed: null });
      expect(entry?.edges).toEqual({ added: null, removed: null });
      expect(entry?.deltaReason).toBe("scan-current");
      let added = 0;
      let removed = 0;
      let changed = 0;
      let edgeAdded = 0;
      let edgeRemoved = 0;
      for (const file of report.files) {
        if (file.path === "src/c.tsx") continue;
        added += file.nodes?.added as number;
        removed += file.nodes?.removed as number;
        changed += file.nodes?.changed as number;
        edgeAdded += file.edges?.added as number;
        edgeRemoved += file.edges?.removed as number;
      }
      expect(report.totals?.nodes).toEqual({ added, removed, changed });
      expect(report.totals?.edges).toEqual({ added: edgeAdded, removed: edgeRemoved });
      const human = await runMain(["bun", "repo-graph", "diff", currentCtsxDb, REF]);
      expect(human.exitCode).toBe(0);
      expect(human.stdout.some((line) => line.includes("src/c.tsx") && line.includes("scan-current"))).toBe(true);
    },
    60_000,
  );

  it(
    "D2-8 a rename target with DB nodes classifies modified with renamedFrom and null scan-current counts",
    async () => {
      const captured = await runMain([
        "bun",
        "repo-graph",
        "diff",
        renamedCurrentDb,
        REF,
        "--committed",
        "--json",
      ]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured);
      const files = byPath(report);
      const entry = files.get("src/renamed.ts");
      expect(entry?.status).toBe("modified");
      expect(entry?.renamedFrom).toBe("src/old.ts");
      expect(entry?.nodes).toEqual({ added: null, removed: null, changed: null });
      expect(entry?.edges).toEqual({ added: null, removed: null });
      expect(entry?.deltaReason).toBe("scan-current");
      expect(files.has("src/old.ts")).toBe(false);
      expect(report.unknown).toBe(1);
    },
    60_000,
  );

  it(
    "D2-9 above the 500-file parse budget the rest report over-budget while added files still parse",
    async () => {
      const base = mkdtempSync(join(tmpdir(), "rg-diff-scale-"));
      const root = join(base, "repo");
      const dbPath = join(base, "scale.db");
      mkdirSync(join(root, "src"), { recursive: true });
      writeRepoFile(
        root,
        "tsconfig.json",
        `{
  "compilerOptions": { "strict": true, "target": "es2020", "module": "commonjs" },
  "include": ["src/**/*.ts"]
}
`,
      );
      for (let i = 0; i <= 500; i++) {
        const name = `src/f${String(i).padStart(5, "0")}.ts`;
        writeRepoFile(
          root,
          name,
          `/** Entry ${i}. */\nexport function f${i}(): number {\n  return ${i};\n}\n`,
        );
      }
      runFixtureGit(root, "init", "-q");
      runFixtureGit(root, "add", "-A");
      runFixtureGit(root, "commit", "-q", "-m", "base");
      const scanCode = await runMain(["bun", "repo-graph", "scan", root, dbPath]);
      expect(scanCode.exitCode).toBe(0);
      const db = new Database(dbPath, { readonly: true });
      let scannedFiles = 0;
      try {
        scannedFiles = (
          db.query("SELECT COUNT(DISTINCT file_path) AS n FROM nodes").get() as { n: number }
        ).n;
      } finally {
        db.close();
      }
      expect(scannedFiles).toBe(501);
      for (let i = 0; i <= 500; i++) {
        appendFileSync(join(root, `src/f${String(i).padStart(5, "0")}.ts`), "// churn\n");
      }
      writeRepoFile(
        root,
        "src/zadded.ts",
        `/** Z added. */\nexport function zadded(): number {\n  return 1;\n}\n`,
      );
      runFixtureGit(root, "add", "src/zadded.ts");
      scale = { base, root, dbPath };
      const captured = await runMain(["bun", "repo-graph", "diff", dbPath, "HEAD", "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured);
      expect(report.files.length).toBe(502);
      const files = byPath(report);
      let integerEntries = 0;
      for (let i = 0; i < 500; i++) {
        const entry = files.get(`src/f${String(i).padStart(5, "0")}.ts`);
        expect(entry?.status).toBe("modified");
        expect(typeof entry?.nodes?.added).toBe("number");
        expect(typeof entry?.nodes?.removed).toBe("number");
        expect(typeof entry?.nodes?.changed).toBe("number");
        expect(typeof entry?.edges?.added).toBe("number");
        expect(typeof entry?.edges?.removed).toBe("number");
        expect("deltaReason" in (entry as unknown as Record<string, unknown>)).toBe(false);
        integerEntries += 1;
      }
      expect(integerEntries).toBe(500);
      const last = files.get("src/f00500.ts");
      expect(last?.status).toBe("modified");
      expect(last?.nodes).toEqual({ added: null, removed: null, changed: null });
      expect(last?.edges).toEqual({ added: null, removed: null });
      expect(last?.deltaReason).toBe("over-budget");
      const addedEntry = files.get("src/zadded.ts");
      expect(addedEntry?.status).toBe("added");
      expect(typeof addedEntry?.nodes?.added).toBe("number");
      expect(captured.stderr.some(
        (line) => line.includes("over-budget") && line.includes("500") && line.includes("src/f00500.ts"),
      )).toBe(true);
    },
    300_000,
  );

  it(
    "D2-10 above the closure budget diff exits 2 with the budget message and empty stdout",
    async () => {
      const copyPath = join(fx.base, "closure-budget.db");
      copyFileSync(fx.dbPath, copyPath);
      const db = new Database(copyPath);
      try {
        const insertNode = db.prepare("INSERT INTO nodes (id, type, name, file_path) VALUES (?, ?, ?, ?)");
        const insertEdge = db.prepare(
          "INSERT INTO edges (source, target, type, direction, weight, metadata) VALUES (?, ?, ?, ?, ?, ?)",
        );
        for (let i = 0; i < 1001; i++) {
          const synth = `${fx.root}/src/synth${i}.ts`;
          insertNode.run(`file:${synth}`, "file", `synth${i}`, synth);
          insertEdge.run(`file:${synth}`, `file:${fx.root}/src/a.ts`, "imports", "forward", 1, null);
        }
      } finally {
        db.close();
      }
      for (const extra of [[], ["--json"]]) {
        const captured = await runMain([
          "bun",
          "repo-graph",
          "diff",
          copyPath,
          REF,
          "--committed",
          ...extra,
        ]);
        expect(captured.exitCode).toBe(2);
        const stderr = captured.stderr.join("\n");
        expect(stderr).toContain("diff budget");
        expect(stderr).toContain("2000 files");
        expect(stderr).toContain("1000 relationship owners");
        expect(captured.stdout.join("\n").trim()).toBe("");
      }
    },
    120_000,
  );

  it(
    "D2-11 diff never writes: DB bytes and mtime stay equal and no sidecar or git change appears",
    async () => {
      for (const dbPath of [fx.dbPath, currentCtsxDb]) {
        const beforeBytes = readFileSync(dbPath);
        const beforeMtime = statSync(dbPath).mtimeMs;
        const statusBefore = runFixtureGit(fx.root, "status", "--porcelain=v1", "-z");
        const captured = await runMain(["bun", "repo-graph", "diff", dbPath, REF, "--json"]);
        expect(captured.exitCode).toBe(0);
        expect(parseReport(captured).files.length).toBeGreaterThan(0);
        expect(readFileSync(dbPath).equals(beforeBytes)).toBe(true);
        expect(statSync(dbPath).mtimeMs).toBe(beforeMtime);
        for (const suffix of ["-wal", "-shm", "-journal"]) {
          expect(existsSync(`${dbPath}${suffix}`)).toBe(false);
        }
        expect(runFixtureGit(fx.root, "status", "--porcelain=v1", "-z")).toBe(statusBefore);
      }
    },
    120_000,
  );

  it(
    "D2-12 every entry carries status, nodes, and edges, and the human Totals line matches the JSON totals",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured);
      expect(typeof report.unknown).toBe("number");
      expect(typeof report.ignored).toBe("number");
      const paths = report.files.map((file) => file.path);
      expect([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(paths);
      let added = 0;
      let removed = 0;
      let changed = 0;
      let edgeAdded = 0;
      let edgeRemoved = 0;
      for (const file of report.files) {
        expect(["modified", "added", "removed"]).toContain(file.status ?? "missing");
        for (const count of [file.nodes?.added, file.nodes?.removed, file.nodes?.changed]) {
          expect(count === null || typeof count === "number").toBe(true);
        }
        for (const count of [file.edges?.added, file.edges?.removed]) {
          expect(count === null || typeof count === "number").toBe(true);
        }
        const allNull = [file.nodes?.added, file.nodes?.removed, file.nodes?.changed, file.edges?.added, file.edges?.removed].every(
          (count) => count === null,
        );
        expect(("deltaReason" in file)).toBe(allNull);
        if (!allNull) {
          added += file.nodes?.added as number;
          removed += file.nodes?.removed as number;
          changed += file.nodes?.changed as number;
          edgeAdded += file.edges?.added as number;
          edgeRemoved += file.edges?.removed as number;
        }
      }
      expect(report.totals?.nodes).toEqual({ added, removed, changed });
      expect(report.totals?.edges).toEqual({ added: edgeAdded, removed: edgeRemoved });
      const human = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF]);
      expect(human.exitCode).toBe(0);
      const totalsLine = human.stdout.find((line) => line.startsWith("Totals:"));
      expect(totalsLine).not.toBeUndefined();
      const match = /nodes added (\d+), removed (\d+), changed (\d+); edges added (\d+), removed (\d+)/.exec(
        totalsLine ?? "",
      );
      expect(match).not.toBeNull();
      const labeled = match === null ? [] : match.slice(1).map(Number);
      expect(labeled).toEqual([added, removed, changed, edgeAdded, edgeRemoved]);
    },
    60_000,
  );
});

describe("diff classification architecture", () => {
  it("ARC-3 edgeKey is exported from persistence.ts with its frozen key format", async () => {
    const mod = (await importModule("persistence")) as {
      edgeKey?: (edge: {
        source: string;
        target: string;
        type: string;
        direction: string;
        weight: number | null;
        metadata: string | null;
      }) => string;
    };
    expect(typeof mod.edgeKey).toBe("function");
    expect(
      (mod.edgeKey as (edge: never) => string)({
        source: "s",
        target: "t",
        type: "calls",
        direction: "forward",
        weight: 1,
        metadata: null,
      } as never),
    ).toBe("s\0t\0calls\0forward\0" + "1\0");
  });

  it("ARC-3 diff.ts performs no write: it names no persist or update routine", () => {
    const source = readTool("diff.ts");
    for (const name of ["runUpdate", "persistGraph", "persistPartialGraph", "persistPartialSnapshotAtomically"]) {
      expect(source).not.toContain(name);
    }
  });
});
