import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { DIFF_USAGE } from "./cli";

/**
 * Phase 4 Red — failing docs-contract tests for the `repo-graph diff` verb
 * (DOC-1, test-strategy.md section 11).
 *
 * Track: git_diff_mode_20260716. Every test fails at Red: the three docs hold
 * no `repo-graph diff` line, no baseline sentence, no diff Exit Codes row, no
 * JSON keys, no `deltaReason` values, and no `--scope` prefix note.
 *
 * Contract names Green must follow (strategy section 6.1, probed 2026-12-03):
 *   `DIFF_USAGE` in `cli.ts` is
 *   `Usage: repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]`
 *   (the probe equals the strategy pin; no disagreement to record).
 *   Each doc line starts with `repo-graph diff` as a word and names exactly
 *   the flag set of `DIFF_USAGE` (fewer or more flags fail). The baseline
 *   sentence is `does not rebuild the graph at <git-ref>`. The Exit Codes
 *   section of `graphing-tools/README.md` names `diff` and `--strict` with
 *   the codes 0, 1, 2, 4. `graphing-tools/README.md` names `blastRadius`,
 *   `deltaReason`, `renamedFrom`; documents `scan-current`, `over-budget`,
 *   `unsafe-path`; and notes that `--scope` is a literal string prefix (`src`
 *   also matches `src2/`, so the note holds the text `src2/`).
 *
 * The flag oracle is the imported `DIFF_USAGE` constant (A11): the tests
 * extract the `--flag` set from the constant and require each doc line to
 * carry exactly that set. `cli.ts` already exports `DIFF_USAGE`, so a static
 * import keeps `bun run typecheck` green at Red (strategy section 7.3).
 */

const REPO_ROOT = join(import.meta.dir, "..");
const GRAPHING_DIR = join(import.meta.dir, ".");

/** Lines that start with `repo-graph diff` as a word (A7: anchored, never a bare word). */
function diffLines(text: string): string[] {
  return text.split("\n").filter((line) => /^repo-graph diff\b/.test(line));
}

/** Long-flag set of one doc line, e.g. `--committed`. */
function flagsOf(line: string): string[] {
  return [...new Set(line.match(/--[a-z][a-z-]*/g) ?? [])].sort();
}

/** Long-flag set of the production usage constant. */
function usageFlags(): string[] {
  return flagsOf(DIFF_USAGE);
}

/** Slice the `## Commands` section of the skill (the diff line lives there). */
function skillCommandsSection(skill: string): string {
  const start = skill.indexOf("\n## Commands");
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = skill.slice(start + 1);
  const next = rest.indexOf("\n## ", 1);
  return next === -1 ? rest : rest.slice(0, next);
}

/** Slice the `## Exit Codes` section of a README (the diff rows live there). */
function exitCodesSection(text: string): string {
  const start = text.indexOf("## Exit Codes");
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start);
  const next = rest.indexOf("\n## ", 1);
  return next === -1 ? rest : rest.slice(0, next);
}

/** Every anchored `repo-graph diff` line names exactly the usage flag set. */
function expectDocumented(text: string): void {
  const lines = diffLines(text);
  expect(lines.length).toBeGreaterThanOrEqual(1);
  for (const line of lines) {
    expect(flagsOf(line)).toEqual(usageFlags());
  }
}

describe("diff verb docs contract", () => {
  it("DOC-1 README.md holds the anchored diff line with the usage flag set", () => {
    expectDocumented(readFileSync(join(REPO_ROOT, "README.md"), "utf8"));
  });

  it("DOC-1 graphing-tools/README.md holds the anchored diff line with the usage flag set", () => {
    expectDocumented(readFileSync(join(GRAPHING_DIR, "README.md"), "utf8"));
  });

  it("DOC-1 the skill Commands section holds the anchored diff line with the usage flag set", () => {
    const skill = readFileSync(join(REPO_ROOT, ".agents", "skills", "build-graph", "SKILL.md"), "utf8");
    expectDocumented(skillCommandsSection(skill));
  });

  it("DOC-1 no doc diff line lists fewer or more flags than the usage constant", () => {
    const docs = [
      readFileSync(join(REPO_ROOT, "README.md"), "utf8"),
      readFileSync(join(GRAPHING_DIR, "README.md"), "utf8"),
      skillCommandsSection(
        readFileSync(join(REPO_ROOT, ".agents", "skills", "build-graph", "SKILL.md"), "utf8"),
      ),
    ];
    expect(usageFlags()).toEqual(["--committed", "--depth", "--json", "--scope", "--strict"]);
    for (const doc of docs) {
      for (const line of diffLines(doc)) {
        expect(flagsOf(line)).toEqual(usageFlags());
      }
      expect(diffLines(doc).length).toBeGreaterThanOrEqual(1);
    }
  });

  it("DOC-1 README.md holds the baseline sentence", () => {
    const text = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
    expect(text).toContain("does not rebuild the graph at <git-ref>");
  });

  it("DOC-1 the skill holds the baseline sentence", () => {
    const skill = readFileSync(join(REPO_ROOT, ".agents", "skills", "build-graph", "SKILL.md"), "utf8");
    expect(skill).toContain("does not rebuild the graph at <git-ref>");
  });

  it("DOC-1 graphing-tools/README.md Exit Codes section mentions diff and --strict", () => {
    const section = exitCodesSection(readFileSync(join(GRAPHING_DIR, "README.md"), "utf8"));
    expect(section).toContain("diff");
    expect(section).toContain("--strict");
  });

  it("DOC-1 graphing-tools/README.md Exit Codes section documents the diff codes 0, 1, 2, 4", () => {
    const section = exitCodesSection(readFileSync(join(GRAPHING_DIR, "README.md"), "utf8"));
    expect(section).toContain("diff");
    expect(section).toContain("--strict");
    for (const code of ["0", "1", "2", "4"]) {
      expect(section.split("\n").some((line) => line.includes("diff") && line.includes(code))).toBe(true);
    }
  });

  it("DOC-1 graphing-tools/README.md names the diff JSON keys", () => {
    const text = readFileSync(join(GRAPHING_DIR, "README.md"), "utf8");
    for (const key of ["blastRadius", "deltaReason", "renamedFrom"]) {
      expect(text).toContain(key);
    }
  });

  it("DOC-1 graphing-tools/README.md documents the deltaReason values", () => {
    const text = readFileSync(join(GRAPHING_DIR, "README.md"), "utf8");
    for (const reason of ["scan-current", "over-budget", "unsafe-path"]) {
      expect(text).toContain(reason);
    }
  });

  it("DOC-1 graphing-tools/README.md notes the literal-prefix --scope rule", () => {
    const text = readFileSync(join(GRAPHING_DIR, "README.md"), "utf8");
    expect(text).toContain("--scope");
    expect(text).toMatch(/literal.*prefix|prefix.*literal/i);
    expect(text).toContain("src2/");
  });
});
