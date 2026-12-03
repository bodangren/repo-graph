import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { copyFileSync } from "fs";
import { join } from "path";
import { Database } from "bun:sqlite";
import { isFileStale } from "./meta";
import {
  cleanupFixture,
  makeDiffFixture,
  runMain,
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
