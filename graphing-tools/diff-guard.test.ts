import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { execFileSync } from "child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Database } from "bun:sqlite";
import { isFileStale } from "./meta";
import {
  cleanupFixture,
  makeDiffFixture,
  runFixtureGit,
  runMain,
  writeRepoFile,
  type DiffFixture,
} from "./diff-fixtures";

/**
 * Phase 3 Red — failing tests for the `repo-graph diff` staleness guard (D4).
 *
 * Track: git_diff_mode_20260716. Strategy: test-strategy.md section 10
 * (FX-3, D4-1 to D4-5, ARC-4). Every test except the exit-code halves of
 * D4-3 fails at Red because Phase 2 emits no stderr warning, no
 * `warnings` array, and no `--strict` handling: the command always exits
 * 0 with silent stderr. D4-3 fails at Red only on the missing `warnings`
 * key; its exit-0 and empty-stderr behavior already holds and is proven
 * by mutation M21 at Green (which makes `--strict` fail on `missing` or
 * `scan-current` and must fail D4-3 and D4-4).
 *
 * Contract names Green must follow (strategy sections 5 and 6):
 *   Check each changed file on disk with the exported `isFileStale`
 *   (never `getStaleFiles` or `buildFreshnessBlock`); a `stale` changed
 *   file warns on stderr with real counts and exits 1 under `--strict`;
 *   a scan-current changed file warns with null counts (`scan-current`)
 *   and never triggers `--strict`; only `stale` is stale (added, removed,
 *   and `unknown` files get no warning, never trigger `--strict`, and
 *   take no budget slot); every warning names its files and the
 *   `repo-graph update` command that refreshes them; the `warnings`
 *   array holds every stderr warning line in the same text and order.
 *
 * Dynamic imports are not needed here: no missing module is touched, so
 * `bun run typecheck` stays green at Red (strategy section 7.3).
 */

const REF = "HEAD~2";

/** The five stale changed files once `src/c.tsx` is made current. */
const STALE_FIVE = ["src/a.ts", "src/b.ts", "src/doc.ts", "src/sp ace é.ts", "src/tagged.ts"];

/**
 * The five modified files of the `HEAD~2 --committed` diff (strategy D4-4):
 * every modified changed file is current in `fiveCurrentDb`, so `--strict`
 * exits 0. `src/b.ts` is stale there but `--committed` drops it from the
 * diff, so it warns nothing.
 */
const CURRENT_FIVE = ["src/a.ts", "src/c.tsx", "src/doc.ts", "src/sp ace é.ts", "src/tagged.ts"];

/** Minimal shape of a Phase 3 `--json` report for the guard tests. */
interface GuardReport {
  files: Array<{ path: string; status?: string }>;
  warnings?: unknown;
}

/** Parse the `--json` report of a `diff` run. */
function parseReport(stdout: string[]): GuardReport {
  return JSON.parse(stdout.join("\n")) as GuardReport;
}

let fx: DiffFixture;
let cCurrentDb: string;
let fiveCurrentDb: string;

beforeAll(async () => {
  fx = await makeDiffFixture();
  cCurrentDb = join(fx.base, "guard-c-current.db");
  copyFileSync(fx.dbPath, cCurrentDb);
  const first = await runMain(["bun", "repo-graph", "update", cCurrentDb, join(fx.root, "src/c.tsx")]);
  if (first.exitCode !== 0) throw new Error(`variant update of src/c.tsx failed: ${first.stderr.join("\n")}`);
  fiveCurrentDb = join(fx.base, "guard-five-current.db");
  copyFileSync(fx.dbPath, fiveCurrentDb);
  const second = await runMain([
    "bun",
    "repo-graph",
    "update",
    fiveCurrentDb,
    ...CURRENT_FIVE.map((rel) => join(fx.root, rel)),
  ]);
  if (second.exitCode !== 0) throw new Error(`variant update of the five files failed: ${second.stderr.join("\n")}`);
}, 180_000);

afterAll(() => {
  cleanupFixture(fx);
});

describe("diff staleness-guard fixture control", () => {
  it("FX-3 each guard variant makes exactly its files current without a full-scan fallback", () => {
    const main = new Database(fx.dbPath, { readonly: true });
    try {
      expect(isFileStale(main, join(fx.root, "src/a.ts"))).toBe("stale");
      expect(isFileStale(main, join(fx.root, "src/c.tsx"))).toBe("stale");
    } finally {
      main.close();
    }
    const current = new Database(cCurrentDb, { readonly: true });
    try {
      expect(isFileStale(current, join(fx.root, "src/c.tsx"))).toBe("current");
      expect(isFileStale(current, join(fx.root, "src/a.ts"))).toBe("stale");
    } finally {
      current.close();
    }
    const five = new Database(fiveCurrentDb, { readonly: true });
    try {
      for (const rel of CURRENT_FIVE) expect(isFileStale(five, join(fx.root, rel))).toBe("current");
    } finally {
      five.close();
    }
    for (const dbPath of [cCurrentDb, fiveCurrentDb]) {
      const db = new Database(dbPath, { readonly: true });
      try {
        const row = db.query("SELECT COUNT(*) AS n FROM nodes WHERE file_path LIKE '%/src/stable.ts'").get() as { n: number };
        expect(row.n).toBeGreaterThan(0);
        expect(isFileStale(db, join(fx.root, "src/new.ts"))).toBe("missing");
      } finally {
        db.close();
      }
    }
  });
});

describe("diff staleness guard", () => {
  it(
    "D4-1 stale files warn with real counts and the scan-current file warns with null counts",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", cCurrentDb, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      for (const rel of STALE_FIVE) {
        expect(captured.stderr.some((line) => line.includes(rel) && line.includes("stale") && line.includes("repo-graph update"))).toBe(true);
        expect(captured.stderr.some((line) => line.includes(rel) && line.includes("scan-current"))).toBe(false);
      }
      expect(
        captured.stderr.some((line) => line.includes("src/c.tsx") && line.includes("scan-current") && line.includes("repo-graph update")),
      ).toBe(true);
      const report = parseReport(captured.stdout);
      const files = new Map(
        report.files.map((file) => [file.path, file as { status?: string; nodes?: { added: unknown }; deltaReason?: string }]),
      );
      for (const rel of STALE_FIVE) {
        expect(typeof files.get(rel)?.nodes?.added).toBe("number");
        expect("deltaReason" in (files.get(rel) as Record<string, unknown>)).toBe(false);
      }
      expect(files.get("src/c.tsx")?.deltaReason).toBe("scan-current");
      for (const rel of ["src/extra.ts", "src/new.ts", "src/renamed.ts", "src/staged.ts", "src/gone.ts", "src/old.ts", "src/stable.ts"]) {
        expect(captured.stderr.some((line) => line.includes(rel))).toBe(false);
      }
    },
    60_000,
  );

  it(
    "D4-2 --strict exits 1 but still prints the full report",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", cCurrentDb, REF, "--strict", "--json"]);
      expect(captured.exitCode).toBe(1);
      const report = parseReport(captured.stdout);
      expect(report.files.map((file) => file.path)).toHaveLength(13);
      expect(Array.isArray(report.warnings)).toBe(true);
      expect((report.warnings as string[]).some((line) => line.includes("stale"))).toBe(true);
    },
    60_000,
  );

  it(
    "D4-3 added, removed, and unknown only with --strict exits 0 and stays silent",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, "HEAD~1", "--committed", "--strict", "--json"]);
      expect(captured.exitCode).toBe(0);
      expect(captured.stderr.filter((line) => line.trim() !== "")).toEqual([]);
      const report = parseReport(captured.stdout);
      expect(report.files.map((file) => file.path).sort()).toEqual(["src/extra.ts", "src/stable.ts"]);
      expect(report.warnings).toEqual([]);
    },
    60_000,
  );

  it(
    "D4-4 five scan-current files with --strict exit 0 with null counts",
    async () => {
      const five = new Database(fiveCurrentDb, { readonly: true });
      try {
        for (const rel of CURRENT_FIVE) expect(isFileStale(five, join(fx.root, rel))).toBe("current");
      } finally {
        five.close();
      }
      const captured = await runMain(["bun", "repo-graph", "diff", fiveCurrentDb, REF, "--committed", "--strict", "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parseReport(captured.stdout);
      const everyLine = captured.stderr.filter((line) => line.trim() !== "");
      expect(everyLine.length).toBeGreaterThan(0);
      for (const line of everyLine) expect(line.includes("scan-current")).toBe(true);
      const naming = everyLine.filter((line) => CURRENT_FIVE.every((rel) => line.includes(rel)));
      expect(naming.length).toBeGreaterThan(0);
      expect(naming.some((line) => line.includes("repo-graph update"))).toBe(true);
      const files = new Map(
        report.files.map((file) => [file.path, file as { deltaReason?: string }]),
      );
      for (const rel of CURRENT_FIVE) expect(files.get(rel)?.deltaReason).toBe("scan-current");
      expect(captured.stderr.some((line) => line.includes("stale") && !line.includes("scan-current"))).toBe(false);
    },
    60_000,
  );

  it(
    "D4-5 the warnings array mirrors the stderr lines in order",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", cCurrentDb, REF, "--depth", "11", "--json"]);
      expect(captured.exitCode).toBe(0);
      const lines = captured.stderr.filter((line) => line.trim() !== "");
      expect(lines.length).toBeGreaterThan(0);
      const report = JSON.parse(captured.stdout.join("\n")) as { warnings?: unknown; depth?: number };
      expect(report.depth).toBe(10);
      expect(report.warnings).toEqual(lines);
    },
    60_000,
  );
});

describe("diff D4 unsafe paths (r3)", () => {
  /**
   * Red tests for the Phase 3 review finding (F1/S18/N9): the D4 loop must
   * derive freshness from the D2 classification and never run `isFileStale`
   * (or any read) on a path that `safeDiskPath` refuses. Each test fails at
   * the reviewed head because `diff.ts` calls `isFileStale` on every
   * modified file: a FIFO hangs the verb, a retargeted equal-size/mtime
   * symlink gets a stale line with `--strict` exit 1, an outside file is
   * read and hashed, and `/dev/zero` is read into memory.
   *
   * Contract names Green must follow (orchestrator decision on D4):
   *   a changed file with real counts is stale (stale warning, `--strict`
   *   exits 1); `deltaReason` `scan-current` gets the scan-current warning
   *   with null counts and never triggers `--strict` (also for a symlink
   *   that `symlinkIsCurrent` judged current); `deltaReason` `unsafe-path`
   *   gets no D4 warning (the Phase 2 `Diff skipped unsafe path` line
   *   already reports it) and never triggers `--strict`; over-budget files
   *   keep their current D4 behaviour.
   */
  const unsafeBases: string[] = [];

  afterAll(() => {
    while (unsafeBases.length > 0) rmSync(unsafeBases.pop() as string, { recursive: true, force: true });
  });

  /** Spawn the real CLI with a hard timeout and an RSS watchdog; kill on breach. */
  async function runDiffChild(
    root: string,
    argv: string[],
    opts?: { timeoutMs?: number; rssKillMb?: number },
  ): Promise<{
    exitCode: number | null;
    stdout: string;
    stderr: string;
    elapsedMs: number;
    peakRssMb: number;
    killed: string | null;
  }> {
    const entry = join(import.meta.dir, "repo-graph.ts");
    const child = Bun.spawn([process.execPath, entry, ...argv], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    const timeoutMs = opts?.timeoutMs ?? 10_000;
    const rssKillMb = opts?.rssKillMb ?? 800;
    const outText = new Response(child.stdout).text();
    const errText = new Response(child.stderr).text();
    const start = Date.now();
    let peakRssMb = 0;
    let killed: string | null = null;
    for (;;) {
      if (child.exitCode !== null) break;
      const elapsedMs = Date.now() - start;
      let rssMb = 0;
      try {
        const status = readFileSync(`/proc/${child.pid}/status`, "utf8");
        const match = /VmRSS:\s*(\d+)\s*kB/.exec(status);
        if (match?.[1] !== undefined) rssMb = Number(match[1]) / 1024;
      } catch {
        rssMb = 0;
      }
      if (rssMb > peakRssMb) peakRssMb = rssMb;
      if (elapsedMs >= timeoutMs || rssMb >= rssKillMb) {
        killed = elapsedMs >= timeoutMs ? "timeout" : "rss";
        try {
          child.kill("SIGKILL");
        } catch {
          killed = `${killed}+reap-failed`;
        }
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const [stdout, stderr] = await Promise.all([outText, errText]);
    return {
      exitCode: await child.exited,
      stdout,
      stderr,
      elapsedMs: Date.now() - start,
      peakRssMb,
      killed,
    };
  }

  /** Build a scanned repo whose tracked `src/real.ts` is imported by `src/user.ts`. */
  async function makeUnsafeFixture(): Promise<{ base: string; root: string; dbPath: string }> {
    const base = mkdtempSync(join(tmpdir(), "rg-diff-d4-"));
    unsafeBases.push(base);
    const root = join(base, "repo");
    const dbPath = join(base, "u.db");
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
    return { base, root, dbPath };
  }

  /** Shape of the JSON report fields these tests pin. */
  interface UnsafeFile {
    path: string;
    status?: string;
    nodes?: { added: unknown; removed: unknown; changed: unknown };
    edges?: { added: unknown; removed: unknown };
    deltaReason?: string;
  }

  function unsafeEntry(stdout: string, rel: string): UnsafeFile | undefined {
    const report = JSON.parse(stdout) as { files: UnsafeFile[] };
    return report.files.find((file) => file.path === rel);
  }

  it(
    "T7 a FIFO and a symlink to an outside FIFO finish fast with exit 0, unsafe-path, and no stale line",
    async () => {
      for (const kind of ["fifo", "fifo-link"] as const) {
        const f = await makeUnsafeFixture();
        const realAbs = join(f.root, "src/real.ts");
        rmSync(realAbs);
        if (kind === "fifo") {
          execFileSync("mkfifo", [realAbs]);
        } else {
          const fifoAbs = join(f.base, "outside-fifo");
          execFileSync("mkfifo", [fifoAbs]);
          symlinkSync(fifoAbs, realAbs);
        }
        const run = await runDiffChild(f.root, ["diff", f.dbPath, "HEAD", "--json", "--strict"]);
        expect(run.killed).toBeNull();
        expect(run.exitCode).toBe(0);
        expect(run.elapsedMs).toBeLessThan(10_000);
        expect(run.peakRssMb).toBeLessThan(800);
        const entry = unsafeEntry(run.stdout, "src/real.ts");
        expect(entry?.status).toBe("modified");
        expect(entry?.deltaReason).toBe("unsafe-path");
        const errLines = run.stderr.split("\n").filter((line) => line.trim() !== "");
        expect(errLines.some((line) => line.startsWith("Diff skipped unsafe path:") && line.includes("src/real.ts"))).toBe(true);
        expect(errLines.some((line) => line.includes("Diff stale file") && line.includes("src/real.ts"))).toBe(false);
      }
    },
    120_000,
  );

  it(
    "T8 a retargeted symlink with equal size and mtime warns scan-current with null counts, never stale, --strict exits 0",
    async () => {
      const f = await makeUnsafeFixture();
      const linked = "/** Linked entry. */\nexport function linked(): number {\n  return 1;\n}\n";
      const linkAbs = join(f.root, "src/link.ts");
      writeRepoFile(f.root, "src/link.ts", linked);
      runFixtureGit(f.root, "add", "-A");
      runFixtureGit(f.root, "commit", "-q", "-m", "link");
      const rescan = await runMain(["bun", "repo-graph", "scan", f.root, f.dbPath]);
      expect(rescan.exitCode).toBe(0);
      const stored = statSync(linkAbs);
      const floored = Math.floor(stored.mtimeMs);
      const targetAbs = join(f.root, "src/target.ts");
      writeRepoFile(f.root, "src/target.ts", linked.replace("Linked", "Linxed"));
      expect(statSync(targetAbs).size).toBe(stored.size);
      utimesSync(targetAbs, new Date(floored), new Date(floored));
      rmSync(linkAbs);
      symlinkSync(targetAbs, linkAbs);
      const captured = await runMain(["bun", "repo-graph", "diff", f.dbPath, "HEAD", "--json", "--strict"]);
      expect(captured.exitCode).toBe(0);
      const entry = unsafeEntry(captured.stdout.join("\n"), "src/link.ts");
      expect(entry?.status).toBe("modified");
      expect(entry?.nodes).toEqual({ added: null, removed: null, changed: null });
      expect(entry?.edges).toEqual({ added: null, removed: null });
      expect(entry?.deltaReason).toBe("scan-current");
      expect(
        captured.stderr.some((line) => line.includes("src/link.ts") && line.includes("scan-current") && line.includes("repo-graph update")),
      ).toBe(true);
      expect(captured.stderr.some((line) => line.includes("Diff stale file") && line.includes("src/link.ts"))).toBe(false);
    },
    60_000,
  );

  it(
    "T9 a symlink to an outside regular file is never read: unsafe-path only, --strict exits 0, target content absent",
    async () => {
      const f = await makeUnsafeFixture();
      const marker = "OUTSIDE-SECRET-MARKER-4821";
      const outsideAbs = join(f.base, "outside-secret.txt");
      writeFileSync(outsideAbs, `${marker}\n`);
      const realAbs = join(f.root, "src/real.ts");
      rmSync(realAbs);
      symlinkSync(outsideAbs, realAbs);
      const captured = await runMain(["bun", "repo-graph", "diff", f.dbPath, "HEAD", "--json", "--strict"]);
      expect(captured.exitCode).toBe(0);
      const entry = unsafeEntry(captured.stdout.join("\n"), "src/real.ts");
      expect(entry?.status).toBe("modified");
      expect(entry?.nodes).toEqual({ added: null, removed: null, changed: null });
      expect(entry?.edges).toEqual({ added: null, removed: null });
      expect(entry?.deltaReason).toBe("unsafe-path");
      const errLines = captured.stderr.filter((line) => line.trim() !== "");
      expect(errLines.filter((line) => line.startsWith("Diff skipped unsafe path:"))).toHaveLength(1);
      expect(errLines.some((line) => line.includes("src/real.ts") && line.includes("Diff skipped unsafe path:"))).toBe(true);
      expect(errLines.some((line) => line.includes("Diff stale file") && line.includes("src/real.ts"))).toBe(false);
      expect(`${captured.stdout.join("\n")}\n${captured.stderr.join("\n")}`).not.toContain(marker);
    },
    60_000,
  );

  it(
    "T10 a symlink to /dev/zero finishes within the timeout with exit 0 and bounded memory",
    async () => {
      const f = await makeUnsafeFixture();
      const realAbs = join(f.root, "src/real.ts");
      rmSync(realAbs);
      symlinkSync("/dev/zero", realAbs);
      const run = await runDiffChild(f.root, ["diff", f.dbPath, "HEAD", "--json", "--strict"]);
      expect(run.killed).toBeNull();
      expect(run.exitCode).toBe(0);
      expect(run.elapsedMs).toBeLessThan(10_000);
      expect(run.peakRssMb).toBeLessThan(800);
      const entry = unsafeEntry(run.stdout, "src/real.ts");
      expect(entry?.status).toBe("modified");
      expect(entry?.deltaReason).toBe("unsafe-path");
      const errLines = run.stderr.split("\n").filter((line) => line.trim() !== "");
      expect(errLines.some((line) => line.includes("Diff stale file") && line.includes("src/real.ts"))).toBe(false);
    },
    60_000,
  );
});
