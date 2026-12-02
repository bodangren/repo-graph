import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
  BASE_TAG,
  C1_TS_PATHS,
  EXPECTED_DIFF_FILES,
  SHELL_TAG,
  cleanupFixture,
  dbTsPaths,
  fileStamp,
  importModule,
  makeBareDb,
  makeDiffFixture,
  makeMonorepoFixture,
  makeNonGitFixture,
  runFixtureGit,
  runMain,
  type Captured,
  type DiffFixture,
} from "./diff-fixtures";

/**
 * Phase 1 Red — failing tests for `repo-graph diff` git-ref discovery (D1).
 *
 * Track: git_diff_mode_20260716. Strategy: test-strategy.md section 8
 * (FX-1, D1-1 to D1-13). Every test except FX-1 fails at Red because the
 * `diff` verb, `graphing-tools/diff.ts`, and `graphing-tools/git.ts` do not
 * exist yet: `main()` throws `Unknown subcommand: diff`, and the dynamic
 * module import throws `Cannot find module`. FX-1 passes at Red by design:
 * it checks the fixture (real git, real scan, real SQLite) without touching
 * the missing verb.
 *
 * Contract names Green must follow (strategy section 6):
 *   `DIFF_USAGE` is
 *   `Usage: repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]`.
 *   `parseArgs(["bun","repo-graph","diff",...])` returns
 *   `{ subcommand: "diff", args: { dbPath, ref, committed, json, depth, scope, strict } }`;
 *   defaults are `committed`, `json`, `strict` = `false`, `depth`, `scope` = `undefined`.
 *   Human mode prints one line per changed file with its label (`added`,
 *   `modified`, `removed`), a rename target line holding
 *   `renamed from <old path>`, plus exact lines `Ignored: <n>` and
 *   `Unknown: <n>`. Exit codes and messages follow strategy section 6.1.
 *   Ref `HEAD HEAD` in D1-9 is a single argument with a space (whitespace
 *   rejection), not two positionals, so it stays distinct from the CLI-2
 *   extra-positional row.
 *
 * Dynamic imports use a non-literal specifier, so `bun run typecheck` stays
 * green at Red (strategy section 7.3).
 */

const REF = "HEAD~2";

/** Expected `files` (`path`, `gitStatus`) for `diff <db> HEAD~2 --json`, sorted ascending. */
const EXPECTED_WORKTREE = EXPECTED_DIFF_FILES;

/** Expected `files` for `diff <db> HEAD~2 --committed --json` (no working-tree-only entries). */
const EXPECTED_COMMITTED = EXPECTED_WORKTREE.filter((f) => f.path !== "src/b.ts" && f.path !== "src/staged.ts");

/** Git-status letter to human-mode label. */
const LABEL: Record<string, string> = { A: "added", M: "modified", D: "removed" };

interface Phase1File {
  path: string;
  gitStatus: string;
  renamedFrom?: string;
}

interface Phase1Report {
  ref: string;
  committed: boolean;
  files: Phase1File[];
  unknown: number;
  ignored: number;
}

function parsePhase1(captured: Captured): Phase1Report {
  return JSON.parse(captured.stdout.join("\n")) as Phase1Report;
}

let fx: DiffFixture;
let mono: { base: string; pkg: string; dbPath: string };
let plain: { base: string; root: string; dbPath: string };
const scratchDirs: string[] = [];

beforeAll(async () => {
  fx = await makeDiffFixture();
  mono = await makeMonorepoFixture();
  plain = await makeNonGitFixture();
}, 120_000);

afterAll(() => {
  cleanupFixture(fx);
  cleanupFixture(mono);
  cleanupFixture(plain);
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop() as string, { recursive: true, force: true });
});

/** Temp directory tracked for `afterAll` removal. */
function makeScratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rg-diff-test-"));
  scratchDirs.push(dir);
  return dir;
}

/** Porcelain v1 `-z` entries of the fixture repository. */
function porcelainEntries(): string[] {
  return runFixtureGit(fx.root, "status", "--porcelain=v1", "-z").split("\0").filter((e) => e.length > 0);
}

describe("diff fixture control", () => {
  it("FX-1 the C1 scan holds nodes for all 14 C1 TypeScript paths", () => {
    expect(dbTsPaths(fx.dbPath, fx.root)).toEqual([...C1_TS_PATHS].sort());
  });

  it("FX-1 git shows exactly one rename between HEAD~2 and the working tree", () => {
    const lines = runFixtureGit(fx.root, "diff", "-M", "--name-status", "HEAD~2")
      .split("\n")
      .filter((l) => l.length > 0);
    const renames = lines.filter((l) => l.startsWith("R"));
    expect(renames.length).toBe(1);
    expect(renames[0]).toContain("src/old.ts");
    expect(renames[0]).toContain("src/renamed.ts");
  });

  it("FX-1 src/untracked.ts is untracked and src/staged.ts is staged", () => {
    const entries = porcelainEntries();
    expect(entries.some((e) => e.startsWith("??") && e.includes("src/untracked.ts"))).toBe(true);
    expect(entries.some((e) => e.startsWith("A") && e.includes("src/staged.ts"))).toBe(true);
  });
});

describe("diff git-ref discovery", () => {
  it(
    "D1-1 HEAD~2 --json reports the 13-row file list with ref, committed, unknown, and ignored",
    async () => {
      await importModule("diff");
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parsePhase1(captured);
      expect(report.ref).toBe(REF);
      expect(report.committed).toBe(false);
      expect(report.files.map((f) => ({ path: f.path, gitStatus: f.gitStatus }))).toEqual(EXPECTED_WORKTREE);
      expect(report.files.find((f) => f.path === "src/renamed.ts")?.renamedFrom).toBe("src/old.ts");
      for (const f of report.files) {
        if (f.path !== "src/renamed.ts") expect("renamedFrom" in f).toBe(false);
      }
      expect(report.unknown).toBe(0);
      expect(report.ignored).toBe(3);
      for (const absent of ["README.md", "data.json", "src/script.js"]) {
        expect(report.files.some((f) => f.path === absent)).toBe(false);
      }
      expect(report.files.some((f) => f.path === "src/c.tsx")).toBe(true);
      expect(report.files.some((f) => f.path === "src/sp ace é.ts")).toBe(true);
    },
    60_000,
  );

  it(
    "D1-2 --committed drops the working-tree-only entries and marks committed true",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--committed", "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parsePhase1(captured);
      expect(report.committed).toBe(true);
      expect(report.files.map((f) => ({ path: f.path, gitStatus: f.gitStatus }))).toEqual(EXPECTED_COMMITTED);
      expect(report.files.some((f) => f.path === "src/b.ts")).toBe(false);
      expect(report.files.some((f) => f.path === "src/staged.ts")).toBe(false);
    },
    60_000,
  );

  it(
    "D1-3 human mode labels every file and prints the Ignored and Unknown counts",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF]);
      expect(captured.exitCode).toBe(0);
      for (const f of EXPECTED_WORKTREE) {
        const label = LABEL[f.gitStatus] as string;
        expect(captured.stdout.some((line) => line.includes(f.path) && line.includes(label))).toBe(true);
      }
      expect(
        captured.stdout.some((line) => line.includes("src/renamed.ts") && line.includes("renamed from src/old.ts")),
      ).toBe(true);
      expect(captured.stdout.some((line) => line.trim() === "Ignored: 3")).toBe(true);
      expect(captured.stdout.some((line) => line.trim() === "Unknown: 0")).toBe(true);
    },
    60_000,
  );

  it(
    "D1-4 rename and delete map to D/A with renamedFrom only on the rename target",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parsePhase1(captured);
      const byPath = new Map(report.files.map((f) => [f.path, f]));
      expect(byPath.get("src/old.ts")?.gitStatus).toBe("D");
      expect(byPath.get("src/renamed.ts")?.gitStatus).toBe("A");
      expect(byPath.get("src/renamed.ts")?.renamedFrom).toBe("src/old.ts");
      expect(byPath.get("src/gone.ts")?.gitStatus).toBe("D");
      expect(report.files.some((f) => f.gitStatus === "R")).toBe(false);
      for (const f of report.files) {
        if (f.path === "src/renamed.ts") continue;
        expect("renamedFrom" in f).toBe(false);
      }
    },
    60_000,
  );

  it(
    "D1-5 untracked files stay absent while staged files appear as added",
    async () => {
      expect(runFixtureGit(fx.root, "ls-files", "--others", "--exclude-standard").split("\n")).toContain(
        "src/untracked.ts",
      );
      const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parsePhase1(captured);
      expect(report.files.some((f) => f.path === "src/untracked.ts")).toBe(false);
      expect(report.files.find((f) => f.path === "src/staged.ts")?.gitStatus).toBe("A");
    },
    60_000,
  );

  it(
    "D1-6 tag, full sha, short sha, and HEAD~2 give equal file lists",
    async () => {
      const short = fx.baseSha.slice(0, 7);
      const lists: { path: string; gitStatus: string }[][] = [];
      for (const ref of [BASE_TAG, fx.baseSha, short, REF]) {
        const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, ref, "--json"]);
        expect(captured.exitCode).toBe(0);
        lists.push(parsePhase1(captured).files.map((f) => ({ path: f.path, gitStatus: f.gitStatus })));
      }
      for (const list of lists.slice(1)) expect(list).toEqual(lists[0]);
      expect(lists[0]).toEqual(EXPECTED_WORKTREE);
    },
    60_000,
  );

  it(
    "D1-7 HEAD --committed is empty and HEAD working tree holds only b.ts and staged.ts",
    async () => {
      const committed = await runMain(["bun", "repo-graph", "diff", fx.dbPath, "HEAD", "--committed", "--json"]);
      expect(committed.exitCode).toBe(0);
      const committedReport = parsePhase1(committed);
      expect(committedReport.files).toEqual([]);
      expect(committedReport.ignored).toBe(0);
      const working = await runMain(["bun", "repo-graph", "diff", fx.dbPath, "HEAD", "--json"]);
      expect(working.exitCode).toBe(0);
      expect(parsePhase1(working).files.map((f) => ({ path: f.path, gitStatus: f.gitStatus }))).toEqual([
        { path: "src/b.ts", gitStatus: "M" },
        { path: "src/staged.ts", gitStatus: "A" },
      ]);
    },
    60_000,
  );

  it(
    "D1-8 monorepo diff lists only the in-project path relative to the project root",
    async () => {
      const captured = await runMain(["bun", "repo-graph", "diff", mono.dbPath, "HEAD~1", "--committed", "--json"]);
      expect(captured.exitCode).toBe(0);
      const report = parsePhase1(captured);
      expect(report.files.map((f) => ({ path: f.path, gitStatus: f.gitStatus }))).toEqual([
        { path: "src/p.ts", gitStatus: "M" },
      ]);
      expect(report.files.some((f) => f.path.includes("outside"))).toBe(false);
      expect(report.files.some((f) => f.path.includes("pkg/"))).toBe(false);
    },
    60_000,
  );

  it(
    "D1-9 invalid refs exit 2 with an actionable message and empty stdout",
    async () => {
      const rows: { ref: string; phrase: "does not name a commit" | "is not valid" }[] = [
        { ref: "no-such-ref", phrase: "does not name a commit" },
        { ref: "HEAD~99", phrase: "does not name a commit" },
        { ref: "HEAD^{tree}", phrase: "does not name a commit" },
        { ref: "a..b", phrase: "is not valid" },
        { ref: "HEAD..HEAD~1", phrase: "is not valid" },
        { ref: "HEAD HEAD", phrase: "is not valid" },
      ];
      for (const row of rows) {
        const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, row.ref]);
        expect(captured.exitCode).toBe(2);
        const stderr = captured.stderr.join("\n");
        expect(stderr).toContain(row.ref);
        expect(stderr).toContain(row.phrase);
        expect(stderr).not.toContain("git work tree");
        expect(captured.stdout.join("\n").trim()).toBe("");
      }
    },
    60_000,
  );

  it(
    "D1-10 outside a work tree the work-tree message wins even for a bad ref",
    async () => {
      const ceiling = dirname(plain.root);
      let failed = false;
      try {
        runFixtureGit(plain.root, "rev-parse", "--is-inside-work-tree");
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
      const withCeiling = async (args: string[]): Promise<Captured> => {
        const previous = process.env.GIT_CEILING_DIRECTORIES;
        process.env.GIT_CEILING_DIRECTORIES = ceiling;
        try {
          return await runMain(args);
        } finally {
          if (previous === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
          else process.env.GIT_CEILING_DIRECTORIES = previous;
        }
      };
      for (const ref of ["HEAD", "no-such-ref"]) {
        const captured = await withCeiling(["bun", "repo-graph", "diff", plain.dbPath, ref]);
        expect(captured.exitCode).toBe(2);
        const stderr = captured.stderr.join("\n");
        expect(stderr).toContain("not inside a git work tree");
        expect(stderr).toContain(plain.root);
        expect(stderr).not.toContain("does not name a commit");
        expect(captured.stdout.join("\n").trim()).toBe("");
      }
      const gitDirDb = makeBareDb(makeScratchDir(), join(fx.root, ".git"));
      const gitDir = await runMain(["bun", "repo-graph", "diff", gitDirDb, "HEAD"]);
      expect(gitDir.exitCode).toBe(2);
      const gitDirStderr = gitDir.stderr.join("\n");
      expect(gitDirStderr).toContain("not inside a git work tree");
      expect(gitDirStderr).toContain(join(fx.root, ".git"));
      expect(gitDirStderr).not.toContain("does not name a commit");
      expect(gitDir.stdout.join("\n").trim()).toBe("");
    },
    60_000,
  );

  it(
    "D1-11 a missing DB and a DB without a project root exit 2 with distinct messages",
    async () => {
      const noRoot = makeBareDb(makeScratchDir(), undefined);
      const noRootRun = await runMain(["bun", "repo-graph", "diff", noRoot, REF]);
      expect(noRootRun.exitCode).toBe(2);
      expect(noRootRun.stderr.join("\n")).toContain("no project root");
      expect(noRootRun.stdout.join("\n").trim()).toBe("");
      const missing = join(makeScratchDir(), "missing.db");
      for (const extra of [[], ["--json"]]) {
        const captured = await runMain(["bun", "repo-graph", "diff", missing, REF, ...extra]);
        expect(captured.exitCode).toBe(2);
        expect(captured.stderr.join("\n")).toContain(`Database not found: ${missing}`);
        expect(captured.stdout.join("\n").trim()).toBe("");
      }
    },
    60_000,
  );

  it(
    "D1-12 a shell-metacharacter ref resolves as argv with no side effect",
    async () => {
      const base = await runMain(["bun", "repo-graph", "diff", fx.dbPath, BASE_TAG, "--json"]);
      expect(base.exitCode).toBe(0);
      const shell = await runMain(["bun", "repo-graph", "diff", fx.dbPath, SHELL_TAG, "--json"]);
      expect(shell.exitCode).toBe(0);
      expect(parsePhase1(shell).files).toEqual(parsePhase1(base).files);
      expect(parsePhase1(shell).files.map((f) => ({ path: f.path, gitStatus: f.gitStatus }))).toEqual(
        EXPECTED_WORKTREE,
      );
      for (const dir of [fx.root, process.cwd()]) {
        const intruders = readdirSync(dir).filter((name) => name.startsWith("pwned"));
        expect(intruders).toEqual([]);
      }
    },
    60_000,
  );

  it(
    "D1-13 diff never writes: DB bytes and mtime stay equal and no sidecar or git change appears",
    async () => {
      await importModule("diff");
      for (const extra of [[], ["--committed"]]) {
        const before = fileStamp(fx.dbPath);
        const statusBefore = runFixtureGit(fx.root, "status", "--porcelain=v1", "-z");
        const captured = await runMain(["bun", "repo-graph", "diff", fx.dbPath, REF, "--json", ...extra]);
        expect(captured.exitCode).toBe(0);
        expect(parsePhase1(captured).files.length).toBeGreaterThan(0);
        const after = fileStamp(fx.dbPath);
        expect(after.sha256).toBe(before.sha256);
        expect(after.mtimeMs).toBe(before.mtimeMs);
        for (const suffix of ["-wal", "-shm", "-journal"]) {
          expect(existsSync(`${fx.dbPath}${suffix}`)).toBe(false);
        }
        expect(runFixtureGit(fx.root, "status", "--porcelain=v1", "-z")).toBe(statusBefore);
      }
    },
    60_000,
  );
});
