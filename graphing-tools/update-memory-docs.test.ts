import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

/**
 * Phase 4 Red — failing docs-contract tests for the update memory guard
 * (DOC-1, test-strategy.md section 12).
 *
 * Track: update_memory_bug_20261204. Every test except the harness control
 * fails at Red: no doc names `REPO_GRAPH_MAX_RSS_MB`,
 * `REPO_GRAPH_UPDATE_MAX_FILES`, a guard stage, or a receipt field yet.
 *
 * Contract Green must follow (strategy sections 7.2, 12, RA-1, RA-10, RA-12):
 * each doc holds a section that names `REPO_GRAPH_MAX_RSS_MB` with the
 * default `4096`, the disable values `0` and `off`, the stop exit `4`, and
 * the exact message start `memory budget exceeded at`; each doc names
 * `REPO_GRAPH_UPDATE_MAX_FILES` with the default `10000` and the hint
 * `run repo-graph scan`; `graphing-tools/README.md` names every guard stage
 * (`scan-batch`, `update-load`, `update-scan`, `reach-rebuild`,
 * `affected-depth`, `impact-depth`); each doc names the additive receipt
 * fields `batches`, `maxActiveProjects`, and `memoryLimitMiB` beside
 * `benchmark`. The guard sections stay repo-generic: no path under
 * `/home/daniebo` (a path context, not a bare-word filter, per A7).
 *
 * The assertions pin meaning, not prose: a window around the variable name
 * must hold the default and the contract values, so Green writes natural
 * text. The checks only read files; no process runs here.
 */

const REPO_ROOT = join(import.meta.dir, "..");

const GUARD_VAR = "REPO_GRAPH_MAX_RSS_MB";
const CEILING_VAR = "REPO_GRAPH_UPDATE_MAX_FILES";
const MESSAGE_START = "memory budget exceeded at";
const SCAN_HINT = "run repo-graph scan";
const STAGES = [
  "scan-batch",
  "update-load",
  "update-scan",
  "reach-rebuild",
  "affected-depth",
  "impact-depth",
];
const RECEIPT_FIELDS = ["batches", "maxActiveProjects", "memoryLimitMiB"];

function readDoc(relative: string): string {
  return readFileSync(join(REPO_ROOT, relative), "utf8");
}

/** Slice the `## Commands` section of the skill (the guard line lives there). */
function skillCommandsSection(skill: string): string {
  const start = skill.indexOf("\n## Commands");
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = skill.slice(start + 1);
  const next = rest.indexOf("\n## ", 1);
  return next === -1 ? rest : rest.slice(0, next);
}

/**
 * Window around the first use of the anchor. The presence assertion fails
 * at Red for the right reason: the doc does not name the variable yet.
 */
function windowAround(text: string, anchor: string, radius = 3000): string {
  const at = text.indexOf(anchor);
  expect(at).toBeGreaterThanOrEqual(0);
  return text.slice(Math.max(0, at - radius), at + anchor.length + radius);
}

/** A line that names an exit and a standalone code, e.g. `exit code 4`. */
function hasExitCodeLine(window: string, code: string): boolean {
  const codePattern = new RegExp(`\\b${code}\\b`);
  return window
    .split("\n")
    .some((line) => /exit/i.test(line) && codePattern.test(line));
}

/** DOC-1 guard contract for one doc: variable, default, disable values, stop. */
function expectGuardContract(text: string): void {
  const guard = windowAround(text, GUARD_VAR);
  expect(guard).toContain("4096");
  expect(guard).toMatch(/\b0\b/);
  expect(guard).toMatch(/off/i);
  expect(hasExitCodeLine(guard, "4")).toBe(true);
  expect(guard).toContain(MESSAGE_START);
  expect(guard).not.toContain("/home/daniebo");
}

/** DOC-1 ceiling contract for one doc: variable, default, scan hint. */
function expectCeilingContract(text: string): void {
  const ceiling = windowAround(text, CEILING_VAR);
  expect(ceiling).toContain("10000");
  expect(ceiling).toContain(SCAN_HINT);
  expect(ceiling).not.toContain("/home/daniebo");
}

/** DOC-1 receipt contract for one doc: benchmark fields beside benchmark. */
function expectReceiptFields(text: string): void {
  expect(text).toContain("benchmark");
  for (const field of RECEIPT_FIELDS) {
    expect(text).toContain(field);
  }
}

function skillCommands(): string {
  return skillCommandsSection(readDoc(".agents/skills/build-graph/SKILL.md"));
}

describe("update memory guard docs contract", () => {
  it("DOC-1 harness control: the three docs exist and the skill has a Commands section", () => {
    expect(readDoc("README.md").length).toBeGreaterThan(0);
    expect(readDoc("graphing-tools/README.md").length).toBeGreaterThan(0);
    expect(skillCommands().length).toBeGreaterThan(0);
  });

  it("DOC-1 README.md documents the memory guard contract", () => {
    expectGuardContract(readDoc("README.md"));
  });

  it("DOC-1 graphing-tools/README.md documents the memory guard contract", () => {
    expectGuardContract(readDoc("graphing-tools/README.md"));
  });

  it("DOC-1 the skill Commands section documents the memory guard contract", () => {
    expectGuardContract(skillCommands());
  });

  it("DOC-1 README.md documents the update ceiling contract", () => {
    expectCeilingContract(readDoc("README.md"));
  });

  it("DOC-1 graphing-tools/README.md documents the update ceiling contract", () => {
    expectCeilingContract(readDoc("graphing-tools/README.md"));
  });

  it("DOC-1 the skill Commands section documents the update ceiling contract", () => {
    expectCeilingContract(skillCommands());
  });

  it("DOC-1 graphing-tools/README.md names every guard stage", () => {
    const text = readDoc("graphing-tools/README.md");
    for (const stage of STAGES) {
      expect(text).toContain(stage);
    }
  });

  it("DOC-1 README.md names the benchmark receipt fields", () => {
    expectReceiptFields(readDoc("README.md"));
  });

  it("DOC-1 graphing-tools/README.md names the benchmark receipt fields", () => {
    expectReceiptFields(readDoc("graphing-tools/README.md"));
  });

  it("DOC-1 the skill Commands section names the benchmark receipt fields", () => {
    expectReceiptFields(skillCommands());
  });
});
