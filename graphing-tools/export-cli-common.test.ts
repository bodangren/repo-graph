import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHash } from "crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { basename, dirname, join, resolve } from "path";
import { Database } from "bun:sqlite";
import type { ExportGraph, ExportSelectOptions, ExportSelection } from "./contract";
import { parseArgs } from "./cli";
import { main } from "./repo-graph";
import { selectExportGraph } from "./export-filter";
import { createSchema } from "./schema";
import { setMeta } from "./meta";
import { buildG1, cleanupDir, makeSyntheticDb, type G1Fixture } from "./export-fixtures.test";

/**
 * Shared helper for the `export-dot` and `export-html` CLI suites.
 *
 * Track: graph_visualization_export_20260528. Strategy: test-strategy.md
 * section 7.3 and section 9 (`CC-*` rows run through `defineCommonCliTests`).
 *
 * This file registers no test on import: it holds exports only, so Bun runs
 * it as `Ran 0 tests` with exit `0` (strategy section 7.4). Phase 2 calls
 * `defineCommonCliTests("export-dot", hooks)` from `export-cli.test.ts`;
 * Phase 3 calls it with `"export-html"` from `export-html-cli.test.ts`.
 * The per-verb `render` and `validate` hooks come from the caller, so this
 * helper imports no missing module and no sibling test file.
 *
 * Contract names Green must follow (strategy section 6.5):
 *   `EXPORT_DOT_USAGE` is
 *   `Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]`.
 *   `EXPORT_HTML_USAGE` is the same shape with `--title <title>`.
 *   `parseArgs(["bun","repo-graph",verb,...])` gives
 *   `{ subcommand: verb, args: { dbPath, output, packages, nodeTypes, edgeTypes, from, depth } }`
 *   (`title` added for `export-html`); the three lists default to `[]`;
 *   the rest default to `undefined`; `depth` is a number and is not clamped
 *   by the parser. `main` prints the usage text to stderr and returns `2`
 *   with empty stdout on every usage error; it never throws and never
 *   returns `3`. Both handlers use `console.log`, never `process.stdout.write`
 *   and never `process.exit` inside a handler. Both open the database with
 *   `{ readonly: true }`.
 */

/** NUL without a raw byte in source. */
const NUL = String.fromCharCode(0);

/** NUL character for tests that must name it without embedding a raw byte. */
export const NUL_CHAR = NUL;

/** Hostile names for the injection and escaping rows (strategy 7.2). */
export const HOSTILE_NAMES: readonly string[] = [
  'say "hi"',
  "back\\slash",
  "trail\\",
  "\\N",
  "line1\nline2",
  "cr\r\nlf",
  "lone\rcr",
  `nul${NUL}byte`,
  "日本語 😀 é",
  "</script><script>alert(1)</script>",
  "<!-- x -->",
  "a b c",
  "amp & gt > lt < 'q'",
  '<img src=x onerror="document.body.dataset.pwned=1">',
  "x".repeat(15000),
];

/** Label-cap rows (strategy 7.2): 199, 200, 201, and 5000 ASCII code points. */
export const LABEL_CAP_CASES: ReadonlyArray<{ label: string; text: string }> = [
  { label: "199 ASCII stays whole", text: "a".repeat(199) },
  { label: "200 ASCII stays whole", text: "b".repeat(200) },
  { label: "201 ASCII truncates", text: "c".repeat(201) },
  { label: "5000 ASCII truncates", text: "d".repeat(5000) },
  { label: "astral straddle stays whole", text: `${"e".repeat(199)}😀` },
  { label: "astral overrun truncates", text: `${"f".repeat(200)}😀` },
  { label: "NUL pair does not truncate", text: `g${NUL}${"h".repeat(198)}${NUL}i` },
];

/**
 * Apply the RA-12 label cap: drop NUL, then keep at most 200 code points
 * (the first 199 plus `…` when longer). The cut works on code points, so it
 * never splits a surrogate pair.
 *
 * @param text Raw node display name.
 * @returns The capped label text before DOT or JSON escaping.
 */
export function capLabel(text: string): string {
  const kept = [...text.replaceAll(NUL, "")];
  if (kept.length <= 200) return kept.join("");
  return `${kept.slice(0, 199).join("")}…`;
}

/** Hooks the caller supplies for one verb. */
export interface CommonCliHooks {
  /**
   * Render the selection graph to the verb document.
   *
   * @param graph Selected export graph in byte order.
   * @returns The document text without a trailing newline.
   */
  render: (graph: ExportGraph) => Promise<string>;
  /**
   * Count the statements of a rendered document (A3: labeled counts only).
   *
   * @param document Rendered document text.
   * @returns Node and edge statement counts.
   */
  validate: (document: string) => { nodeCount: number; edgeCount: number };
}

/**
 * Build the hostile in-memory graph: each hostile name sits in a node whose
 * id holds the name. One edge carries the hostile type `ca"lls\`; one
 * `file_path` holds a quote. SQLite is bypassed because it may cut NUL.
 *
 * @returns The hostile export graph.
 */
export function buildHostileGraph(): ExportGraph {
  const nodes = HOSTILE_NAMES.map((name, index) => ({
    id: `function:/rg-hostile/f.ts:${index}:${name}`,
    type: "function",
    name,
    file_path: index === 3 ? '/rg-hostile/qu"ote.ts' : "/rg-hostile/f.ts",
    package_id: "root" as string | null,
  }));
  return {
    nodes,
    edges: [
      { source: nodes[0]!.id, target: nodes[1]!.id, type: 'ca"lls\\' },
      { source: nodes[1]!.id, target: nodes[2]!.id, type: "calls" },
    ],
  };
}

/**
 * Write the hostile database: the same names minus the NUL name, for the
 * end-to-end rows CD-3 and HC-4.
 *
 * @param dir Scratch directory that receives `hostile.db`.
 * @returns Path of the hostile database.
 */
export function makeHostileDb(dir: string): string {
  const root = "/rg-hostile";
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "hostile.db");
  const db = new Database(dbPath);
  try {
    createSchema(db);
    setMeta(db, "project_root", root);
    const insertNode = db.prepare(
      "INSERT INTO nodes (id, type, name, file_path, package_id) VALUES (?, ?, ?, ?, ?)",
    );
    const insertEdge = db.prepare("INSERT INTO edges (source, target, type, direction) VALUES (?, ?, ?, ?)");
    const names = HOSTILE_NAMES.filter((name) => !name.includes(NUL));
    const ids = names.map((name, index) => `function:${root}/f.ts:${index}:${name}`);
    names.forEach((name, index) => {
      insertNode.run(ids[index], "function", name, `${root}/f.ts`, "root");
    });
    insertEdge.run(ids[0], ids[1], "calls", "forward");
    insertEdge.run(ids[1], ids[2], "calls", "forward");
  } finally {
    db.close();
  }
  return dbPath;
}

/** Captured `main()` result with split stdout and stderr lines. */
export interface CapturedMain {
  exitCode: number;
  stdout: string[];
  stderr: string[];
}

/**
 * Run a `main` call with output captured. A throw from `main` propagates to
 * the caller, so an unknown verb fails the calling test.
 *
 * @param argv Process argument vector.
 * @returns The exit code with captured lines.
 */
export async function captureMain(argv: string[]): Promise<CapturedMain> {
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
    const exitCode = await main(argv);
    return { exitCode, stdout, stderr };
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
    process.stderr.write = originals.stderrWrite;
  }
}

/** Real-process result with a hard-timeout flag. */
export interface ProcResult {
  code: number;
  out: string;
  err: string;
  timedOut: boolean;
}

/**
 * Run the real CLI entry with a hard spawn timeout. The timer kills the
 * child, so no test waits on a stuck process.
 *
 * @param args Arguments after the entry path.
 * @param cwd Working directory of the child.
 * @param timeoutMs Hard kill timeout in milliseconds.
 * @returns The exit code with captured output.
 */
export async function runProcess(args: string[], cwd: string, timeoutMs: number): Promise<ProcResult> {
  const entry = join(import.meta.dir, "repo-graph.ts");
  const proc = Bun.spawn([process.execPath, entry, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  let killed = false;
  const timer = setTimeout(() => {
    killed = true;
    try {
      proc.kill();
    } catch {
      /* the child already exited */
    }
  }, timeoutMs);
  try {
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, out, err, timedOut: killed };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hash a file with SHA-256.
 *
 * @param path File path.
 * @returns The hex digest.
 */
export function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Read one selection through the real engine on a read-only handle. */
function readSelection(dbPath: string, options: ExportSelectOptions): ExportSelection {
  const db = new Database(dbPath, { readonly: true });
  try {
    return selectExportGraph(db, options);
  } finally {
    db.close();
  }
}

/**
 * Define the shared CLI suite (`CC-1` to `CC-9`) for one verb. The caller
 * passes the verb name with its `render` and `validate` hooks; this helper
 * holds every database build, every real process, and every assertion.
 *
 * @param verb Verb under test (`export-dot` in Phase 2, `export-html` in Phase 3).
 * @param hooks Per-verb document hooks.
 */
export function defineCommonCliTests(verb: "export-dot" | "export-html", hooks: CommonCliHooks): void {
  const isDot = verb === "export-dot";
  const usage = isDot
    ? "Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]"
    : "Usage: repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]";
  const titleFlags = isDot ? [] : ["--title"];

  let fx: G1Fixture;
  let base = "";
  let scaleDb = "";
  const tempDirs: string[] = [];

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "rg-export-cli-"));
    fx = buildG1(base);
    scaleDb = makeSyntheticDb(base, { nodes: 3000, edges: 4000, nameLength: 200 });
  }, 120_000);

  afterAll(() => {
    cleanupDir(base);
    while (tempDirs.length > 0) rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  });

  /** Make a temp directory that the suite removes. */
  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "rg-export-cli-test-"));
    tempDirs.push(dir);
    return dir;
  }

  /** Parse one verb argument list. The cast hides the union Green extends. */
  function parseVerb(...rest: string[]): {
    subcommand: string;
    args: Record<string, unknown>;
  } {
    return parseArgs(["bun", "repo-graph", verb, ...rest]) as unknown as {
      subcommand: string;
      args: Record<string, unknown>;
    };
  }

  describe(`${verb} parser shape`, () => {
    it("CC-1 no flags give the defaults", () => {
      const parsed = parseVerb(fx.dbPath);
      expect(parsed.subcommand).toBe(verb);
      expect(parsed.args["dbPath"]).toBe(fx.dbPath);
      expect(parsed.args["output"]).toBeUndefined();
      expect(parsed.args["packages"]).toEqual([]);
      expect(parsed.args["nodeTypes"]).toEqual([]);
      expect(parsed.args["edgeTypes"]).toEqual([]);
      expect(parsed.args["from"]).toBeUndefined();
      expect(parsed.args["depth"]).toBeUndefined();
      if (!isDot) expect(parsed.args["title"]).toBeUndefined();
    });

    it("CC-1 all flags keep command-line order", () => {
      const rest = [
        fx.dbPath,
        "--output",
        "out.dot",
        "--package",
        "b",
        "--package",
        "a",
        "--node-type",
        "function",
        "--edge-type",
        "calls",
        "--from",
        "alpha",
        "--depth",
        "3",
        ...(!isDot ? ["--title", "T"] : []),
      ];
      const parsed = parseVerb(...rest);
      expect(parsed.args["dbPath"]).toBe(fx.dbPath);
      expect(parsed.args["output"]).toBe("out.dot");
      expect(parsed.args["packages"]).toEqual(["b", "a"]);
      expect(parsed.args["nodeTypes"]).toEqual(["function"]);
      expect(parsed.args["edgeTypes"]).toEqual(["calls"]);
      expect(parsed.args["from"]).toBe("alpha");
      expect(parsed.args["depth"]).toBe(3);
      expect(typeof parsed.args["depth"]).toBe("number");
      if (!isDot) expect(parsed.args["title"]).toBe("T");
    });

    it("CC-1 -o is an alias of --output", () => {
      const parsed = parseVerb(fx.dbPath, "-o", "out.dot");
      expect(parsed.args["output"]).toBe("out.dot");
    });

    it("CC-1 options may come before the database", () => {
      const parsed = parseVerb("--package", "root", "--depth", "2", "--from", "alpha", fx.dbPath);
      expect(parsed.args["dbPath"]).toBe(fx.dbPath);
      expect(parsed.args["packages"]).toEqual(["root"]);
      expect(parsed.args["from"]).toBe("alpha");
      expect(parsed.args["depth"]).toBe(2);
    });

    it("CC-1 depth 11 is accepted as a number and not clamped", () => {
      const parsed = parseVerb(fx.dbPath, "--from", "alpha", "--depth", "11");
      expect(parsed.args["depth"]).toBe(11);
      expect(typeof parsed.args["depth"]).toBe("number");
    });
  });

  describe(`${verb} usage errors`, () => {
    const rows: Array<{ name: string; build: (db: string, dir: string) => string[] }> = [
      { name: "missing db", build: () => [] },
      { name: "only --output", build: (_db, dir) => ["--output", join(dir, "out")] },
      { name: "extra positional", build: (db) => [db, "extra"] },
      { name: "unknown --bogus", build: (db) => [db, "--bogus"] },
      { name: "unknown -x", build: (db) => [db, "-x"] },
      { name: "unknown --json", build: (db) => [db, "--json"] },
      ...(isDot ? [{ name: "export-dot rejects --title", build: (db: string) => [db, "--title", "x"] }] : []),
      { name: "--output last", build: (db) => [db, "--output"] },
      { name: "--package last", build: (db) => [db, "--package"] },
      { name: "--node-type last", build: (db) => [db, "--node-type"] },
      { name: "--edge-type last", build: (db) => [db, "--edge-type"] },
      { name: "--from last", build: (db) => [db, "--from"] },
      { name: "--output takes no flag value", build: (db) => [db, "--output", "--package", "a"] },
      { name: "--from takes no flag value", build: (db) => [db, "--from", "--depth", "2"] },
      { name: "empty --output", build: (db) => [db, "--output", ""] },
      { name: "empty --package", build: (db) => [db, "--package", ""] },
      { name: "empty --node-type", build: (db) => [db, "--node-type", ""] },
      { name: "empty --edge-type", build: (db) => [db, "--edge-type", ""] },
      { name: 'empty --from ("--from "" is a usage error)', build: (db) => [db, "--from", ""] },
      { name: "bad depth abc", build: (db) => [db, "--from", "a", "--depth", "abc"] },
      { name: "bad depth 0", build: (db) => [db, "--from", "a", "--depth", "0"] },
      { name: "bad depth -1", build: (db) => [db, "--from", "a", "--depth", "-1"] },
      { name: "bad depth 2.5", build: (db) => [db, "--from", "a", "--depth", "2.5"] },
      { name: "bad depth 1e1", build: (db) => [db, "--from", "a", "--depth", "1e1"] },
      { name: "bad depth empty", build: (db) => [db, "--from", "a", "--depth", ""] },
      { name: "depth without from", build: (db) => [db, "--depth", "2"] },
      {
        name: "repeated --output",
        build: (db, dir) => [db, "--output", join(dir, "a"), "--output", join(dir, "b")],
      },
      {
        name: "repeated -o with --output",
        build: (db, dir) => [db, "-o", join(dir, "a"), "--output", join(dir, "b")],
      },
      { name: "repeated --from", build: (db) => [db, "--from", "a", "--from", "b"] },
      { name: "repeated --depth", build: (db) => [db, "--from", "a", "--depth", "1", "--depth", "1"] },
      { name: "equals --output=x", build: (db) => [db, "--output=x"] },
      { name: "equals --from=a", build: (db) => [db, "--from=a"] },
      { name: "equals --depth=2", build: (db) => [db, "--from", "a", "--depth=2"] },
      { name: "equals --package=a", build: (db) => [db, "--package=a"] },
      ...(!isDot
        ? [
            { name: "--title last", build: (db: string) => [db, "--title"] },
            { name: "empty --title", build: (db: string) => [db, "--title", ""] },
            { name: "repeated --title", build: (db: string) => [db, "--title", "a", "--title", "b"] },
            { name: "equals --title=x", build: (db: string) => [db, "--title=x"] },
          ]
        : []),
    ];

    for (const row of rows) {
      it(
        `CC-2 ${row.name} returns 2 with a usage line and empty stdout`,
        async () => {
          const dir = makeTempDir();
          const captured = await captureMain(["bun", "repo-graph", verb, ...row.build(fx.dbPath, dir)]);
          expect(captured.exitCode).toBe(2);
          expect(captured.stderr.some((line) => line.startsWith("Usage"))).toBe(true);
          expect(captured.stdout.join("\n").trim()).toBe("");
          expect(readdirSync(dir)).toEqual([]);
        },
        60_000,
      );
    }
  });

  describe(`${verb} help`, () => {
    it("CC-3 help prints the usage constant and every option", async () => {
      for (const argv of [
        ["bun", "repo-graph", "help", verb],
        ["bun", "repo-graph", verb, "--help"],
      ]) {
        const captured = await captureMain(argv);
        expect(captured.exitCode).toBe(0);
        expect(captured.stdout).toContain(usage);
        const text = captured.stdout.join("\n");
        for (const flag of ["--output", "-o", "--package", "--node-type", "--edge-type", "--from", "--depth", ...titleFlags]) {
          expect(text).toContain(flag);
        }
      }
    });

    it("CC-3 the Commands block holds the anchored verb row", async () => {
      const captured = await captureMain(["bun", "repo-graph", "help"]);
      expect(captured.exitCode).toBe(0);
      const start = captured.stdout.findIndex((line) => line === "Commands:");
      const end = captured.stdout.findIndex((line) => line === "Options:");
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      const block = captured.stdout.slice(start + 1, end);
      expect(block.some((line) => new RegExp(`^  ${verb}\\s+\\S`).test(line))).toBe(true);
    });
  });

  describe(`${verb} main paths`, () => {
    it("CC-4 packages plus edge types through main keeps notes intact", async () => {
      const selection = readSelection(fx.dbPath, { packages: ["root"], edgeTypes: ["calls"] });
      if (selection.kind !== "ok") throw new Error("CC-4 precondition: the G1 selection is ok");
      const expected = await hooks.render(selection.graph);
      const captured = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "--package", "root", "--edge-type", "calls"]);
      expect(captured.exitCode).toBe(0);
      expect(captured.stdout.join("\n")).toBe(expected);
      expect(captured.stderr).toEqual(selection.notes);
    });

    it(
      "CC-5 -o creates missing folders, replaces, and writes exact bytes",
      async () => {
        const dir = makeTempDir();
        const target = join(dir, "a", "b", "out");
        const selection = readSelection(fx.dbPath, {});
        if (selection.kind !== "ok") throw new Error("CC-5 precondition: the G1 selection is ok");
        const expected = await hooks.render(selection.graph);
        const first = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "--output", target]);
        expect(first.exitCode).toBe(0);
        expect(first.stdout.join("\n").trim()).toBe("");
        expect(readFileSync(target, "utf8")).toBe(expected);
        const last = first.stderr[first.stderr.length - 1] as string;
        const match = /^Wrote (.+): (\d+) nodes, (\d+) edges$/.exec(last);
        if (match === null) throw new Error(`CC-5 Wrote line has an unexpected shape: ${last}`);
        expect(match[1]).toBe(resolve(target));
        const counts = hooks.validate(expected);
        expect(Number(match[2])).toBe(counts.nodeCount);
        expect(Number(match[3])).toBe(counts.edgeCount);
        writeFileSync(target, "junk");
        const second = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "-o", target]);
        expect(second.exitCode).toBe(0);
        expect(readFileSync(target, "utf8")).toBe(expected);
        expect(readdirSync(join(dir, "a", "b"))).toEqual(["out"]);
        const third = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "-o", target]);
        expect(third.exitCode).toBe(0);
        expect(readFileSync(target, "utf8")).toBe(expected);
      },
      60_000,
    );

    it(
      "CC-6 refusal rows keep the database and the folder listing intact",
      async () => {
        const dir = makeTempDir();
        const dbDir = dirname(fx.dbPath);
        const dbBase = basename(fx.dbPath);
        const parentBase = basename(dbDir);
        const link = join(dir, "link.db");
        symlinkSync(fx.dbPath, link);
        const sub = join(dir, "sub");
        mkdirSync(sub, { recursive: true });
        const rows: Array<{ name: string; target: string; hint: string }> = [
          { name: "database path", target: fx.dbPath, hint: "database file" },
          { name: "dot alias", target: join(dbDir, ".", dbBase), hint: "database file" },
          { name: "dotdot alias", target: join(dbDir, "..", parentBase, dbBase), hint: "database file" },
          { name: "symlink", target: link, hint: "database file" },
          { name: "directory", target: sub, hint: "directory" },
        ];
        for (const row of rows) {
          const beforeHash = sha256Of(fx.dbPath);
          const beforeMtime = statSync(fx.dbPath).mtimeMs;
          const beforeDbDir = readdirSync(dbDir).sort();
          const beforeTmp = readdirSync(dir).sort();
          const captured = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "--output", row.target]);
          expect(captured.exitCode).toBe(2);
          expect(captured.stdout.join("\n").trim()).toBe("");
          expect(captured.stderr.some((line) => line.includes("Refused --output") && line.includes(row.hint))).toBe(true);
          expect(sha256Of(fx.dbPath)).toBe(beforeHash);
          expect(statSync(fx.dbPath).mtimeMs).toBe(beforeMtime);
          expect(readdirSync(dbDir).sort()).toEqual(beforeDbDir);
          expect(readdirSync(dir).sort()).toEqual(beforeTmp);
        }
        const missingDir = join(dir, "absent");
        const missingDb = join(missingDir, "missing.db");
        const missing = await captureMain(["bun", "repo-graph", verb, missingDb]);
        expect(missing.exitCode).toBe(2);
        expect(missing.stdout.join("\n").trim()).toBe("");
        expect(missing.stderr.some((line) => line.includes(`Database not found: ${missingDb}`))).toBe(true);
        expect(existsSync(missingDir)).toBe(false);
      },
      60_000,
    );

    it(
      "CC-9 --from exits in process",
      async () => {
        const missing = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "--from", "nosuch"]);
        expect(missing.exitCode).toBe(1);
        expect(missing.stdout.join("\n").trim()).toBe("");
        expect(missing.stderr.some((line) => line.includes("(no matches)") && line.includes("nosuch"))).toBe(true);
        const ambiguous = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "--from", "dup"]);
        expect(ambiguous.exitCode).toBe(2);
        expect(ambiguous.stdout.join("\n").trim()).toBe("");
        expect(ambiguous.stderr.some((line) => line.includes("Ambiguous name"))).toBe(true);
        const placeholder = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "--from", "missing"]);
        expect(placeholder.exitCode).toBe(1);
        expect(placeholder.stdout.join("\n").trim()).toBe("");
        const empty = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "--node-type", "widget"]);
        expect(empty.exitCode).toBe(0);
        expect(empty.stderr.some((line) => line.includes("selection is empty"))).toBe(true);
        const clamped = await captureMain(["bun", "repo-graph", verb, fx.dbPath, "--from", "alpha", "--depth", "11"]);
        expect(clamped.exitCode).toBe(0);
        expect(clamped.stderr.filter((line) => /depth/i.test(line) && line.includes("clamped to 10")).length).toBe(1);
      },
      60_000,
    );
  });

  describe(`${verb} real process`, () => {
    it(
      "CC-7a stdout holds the document plus one newline",
      async () => {
        const dir = makeTempDir();
        const selection = readSelection(fx.dbPath, {});
        if (selection.kind !== "ok") throw new Error("CC-7a precondition: the G1 selection is ok");
        const expected = await hooks.render(selection.graph);
        const proc = await runProcess([verb, fx.dbPath], dir, 60_000);
        expect(proc.timedOut).toBe(false);
        expect(proc.code).toBe(0);
        expect(proc.out).toBe(`${expected}\n`);
      },
      60_000,
    );

    it(
      "CC-7b relative -o lands under the cwd with an absolute Wrote path",
      async () => {
        const dir = makeTempDir();
        const proc = await runProcess([verb, fx.dbPath, "-o", join("rel", "out")], dir, 60_000);
        expect(proc.timedOut).toBe(false);
        expect(proc.code).toBe(0);
        expect(proc.out.trim()).toBe("");
        expect(existsSync(join(dir, "rel", "out"))).toBe(true);
        expect(proc.err).toContain(`Wrote ${join(dir, "rel", "out")}`);
      },
      60_000,
    );

    it(
      "CC-7c exit codes map in a real process",
      async () => {
        const dir = makeTempDir();
        const cases: Array<{ name: string; args: string[]; code: number }> = [
          { name: "no match", args: [verb, fx.dbPath, "--from", "nosuch"], code: 1 },
          { name: "ambiguous", args: [verb, fx.dbPath, "--from", "dup"], code: 2 },
          { name: "depth without from", args: [verb, fx.dbPath, "--depth", "2"], code: 2 },
          { name: "missing database", args: [verb, join(dir, "missing.db")], code: 2 },
          { name: "unknown option", args: [verb, fx.dbPath, "--bogus"], code: 2 },
          { name: "output is the database", args: [verb, fx.dbPath, "-o", fx.dbPath], code: 2 },
        ];
        for (const row of cases) {
          const proc = await runProcess(row.args, dir, 60_000);
          expect(proc.timedOut).toBe(false);
          expect(proc.code).toBe(row.code);
        }
      },
      120_000,
    );

    it(
      "CC-7d write failures exit 4 with no temp file left",
      async () => {
        const dir = makeTempDir();
        const blocker = join(dir, "blocker");
        writeFileSync(blocker, "x");
        const underFile = await runProcess([verb, fx.dbPath, "-o", join(blocker, "out")], dir, 60_000);
        expect(underFile.timedOut).toBe(false);
        expect(underFile.code).toBe(4);
        expect(underFile.err.includes("Unknown subcommand")).toBe(false);
        expect(underFile.err.trim().length).toBeGreaterThan(0);
        expect(underFile.err.trimStart().startsWith("Usage")).toBe(false);
        expect(readdirSync(dir).sort()).toEqual(["blocker"]);
        const roDir = join(dir, "ro");
        mkdirSync(roDir, { recursive: true });
        chmodSync(roDir, 0o555);
        try {
          let probeThrew = false;
          try {
            writeFileSync(join(roDir, "probe.tmp"), "x");
          } catch {
            probeThrew = true;
          }
          expect(probeThrew).toBe(true);
          const ro = await runProcess([verb, fx.dbPath, "-o", join(roDir, "out")], dir, 60_000);
          expect(ro.timedOut).toBe(false);
          expect(ro.code).toBe(4);
          expect(ro.err.includes("Unknown subcommand")).toBe(false);
          expect(ro.err.trim().length).toBeGreaterThan(0);
          expect(ro.err.trimStart().startsWith("Usage")).toBe(false);
          expect(readdirSync(roDir)).toEqual([]);
        } finally {
          chmodSync(roDir, 0o755);
        }
      },
      120_000,
    );

    it(
      "CC-7e the piped stdout holds exactly file bytes plus one",
      async () => {
        const dir = makeTempDir();
        const target = join(dir, "scale");
        const wrote = await runProcess([verb, scaleDb, "-o", target], dir, 120_000);
        expect(wrote.timedOut).toBe(false);
        expect(wrote.code).toBe(0);
        const fileBytes = statSync(target).size;
        expect(fileBytes).toBeGreaterThanOrEqual(1048576);
        const piped = await runProcess([verb, scaleDb], dir, 120_000);
        expect(piped.timedOut).toBe(false);
        expect(piped.code).toBe(0);
        expect(Buffer.byteLength(piped.out, "utf8")).toBe(fileBytes + 1);
      },
      120_000,
    );
  });

  describe(`${verb} read-only proof`, () => {
    it(
      "CC-8 every path leaves the database hash, mtime, and folder intact",
      async () => {
        const dir = makeTempDir();
        const target = join(dir, "out");
        const paths: Array<{ args: string[]; code: number }> = [
          { args: [verb, fx.dbPath], code: 0 },
          { args: [verb, fx.dbPath, "-o", target], code: 0 },
          { args: [verb, fx.dbPath, "--from", "nosuch"], code: 1 },
          { args: [verb, fx.dbPath, "--from", "dup"], code: 2 },
          { args: [verb, fx.dbPath, "--node-type", "widget"], code: 0 },
        ];
        for (const row of paths) {
          const beforeHash = sha256Of(fx.dbPath);
          const beforeMtime = statSync(fx.dbPath).mtimeMs;
          const beforeListing = readdirSync(dirname(fx.dbPath)).sort();
          const proc = await runProcess(row.args, dir, 60_000);
          expect(proc.timedOut).toBe(false);
          expect(proc.code).toBe(row.code);
          expect(sha256Of(fx.dbPath)).toBe(beforeHash);
          expect(statSync(fx.dbPath).mtimeMs).toBe(beforeMtime);
          expect(readdirSync(dirname(fx.dbPath)).sort()).toEqual(beforeListing);
          for (const suffix of ["-wal", "-shm", "-journal"]) {
            expect(existsSync(`${fx.dbPath}${suffix}`)).toBe(false);
          }
        }
      },
      120_000,
    );
  });
}

/**
 * Expected exact stderr line of an `--output` database refusal (Review A N6,
 * Review C N10: the full line, not a substring). The path is the resolved
 * absolute `--output` value, per `handleExportDot` and spec lines 205-206.
 *
 * @param outputPath Resolved absolute output path shown after `--output`.
 * @returns The exact refusal line.
 */
export function expectedRefusalDatabaseLine(outputPath: string): string {
  return `Refused --output ${outputPath}: it is the database file.`;
}

/**
 * Expected exact stderr line of an `--output` directory refusal (Review A N6,
 * Review C N10: the full line, not a substring).
 *
 * @param outputPath Resolved absolute output path shown after `--output`.
 * @returns The exact refusal line.
 */
export function expectedRefusalDirectoryLine(outputPath: string): string {
  return `Refused --output ${outputPath}: it is a directory.`;
}

/**
 * Prototype-polluting file paths for the grouping test (Review B S19). A
 * grouping built on a plain object drops or misplaces these keys (control:
 * a plain object throws `group.push is not a function` for each one).
 */
export const PROTOTYPE_FILE_PATHS: readonly string[] = ["__proto__", "constructor"];

/**
 * Build a small graph whose file paths are prototype keys plus one normal
 * path and one empty path. The exporter must group each path exactly.
 *
 * @returns The prototype-path export graph.
 */
export function buildPrototypeGraph(): ExportGraph {
  return {
    nodes: [
      { id: "function:/proto.ts:a", type: "function", name: "a", file_path: "__proto__", package_id: "root" },
      { id: "function:/proto.ts:b", type: "function", name: "b", file_path: "constructor", package_id: "root" },
      { id: "function:/proto.ts:c", type: "function", name: "c", file_path: "./a.ts", package_id: "root" },
      { id: "function:/proto.ts:d", type: "function", name: "d", file_path: "", package_id: null },
    ],
    edges: [],
  };
}
