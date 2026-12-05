import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { EXPORT_DOT_USAGE, EXPORT_HTML_USAGE } from "./cli";

/**
 * Phase 4 Red — failing docs-contract tests for the export verbs
 * (DOC-1, test-strategy.md section 11).
 *
 * Track: graph_visualization_export_20260528. Every test except the harness
 * control fails at Red: no doc names `export-dot` or `export-html` yet, so
 * each anchored-line and window assertion fails on missing text.
 *
 * Contract names Green must follow (strategy section 6.5, spec CLI Contract):
 *   `EXPORT_DOT_USAGE` in `cli.ts` is
 *   `Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]`
 *   `EXPORT_HTML_USAGE` in `cli.ts` is the same plus `[--title <title>]`.
 *   Each doc line starts with `repo-graph export-dot` (or `export-html`) as a
 *   word and names exactly the flag set of its usage constant (fewer or more
 *   flags fail). `README.md` holds the `--output` rules (stdout default, the
 *   `Wrote` line on stderr, refusal of the database path with exit 2, the
 *   atomic temp file) and the exit codes 0/1/2/4 where the spec defines them,
 *   plus the self-contained page (no network, no CDN) for `export-html`.
 *   `graphing-tools/README.md` holds one section per verb, an Exit Codes
 *   section naming both verbs with the codes 0, 1, 2, 4, and the word
 *   `basename` for `--from`. The build-graph skill holds both verbs.
 *
 * Files Green must edit: `README.md`, `graphing-tools/README.md`, and
 * `.agents/skills/build-graph/SKILL.md` (the `## Commands` section). No
 * production source changes.
 *
 * Ambiguity resolved from the spec: the flag oracle is the imported usage
 * constant (A11); the `-o` alias is a single-dash flag so it never appears in
 * the `--flag` set; the refusal texts are `Refused --output <path>: it is the
 * database file.` and `Refused --output <path>: it is a directory.`; the
 * atomic write is a temp file in the same directory renamed over the target;
 * `--from` takes a node id, an exact or unique partial name, or a file
 * basename. The assertions pin meaning, not prose: a window around the verb
 * anchor must hold the contract words, so Green writes natural text. The
 * export windows stay repo-generic: no path under `/home/daniebo` (a path
 * context, not a bare-word filter, per A7). The checks only read files.
 */

const REPO_ROOT = join(import.meta.dir, "..");
const GRAPHING_DIR = join(import.meta.dir, ".");
const SKILL_REL = join(".agents", "skills", "build-graph", "SKILL.md");

const DOT_VERB = "export-dot";
const HTML_VERB = "export-html";

/** Lines that start with `repo-graph <verb>` as a word (A7: anchored, never a bare word). */
function verbLines(text: string, verb: string): string[] {
  const anchored = new RegExp(`^repo-graph ${verb}\\b`);
  return text.split("\n").filter((line) => anchored.test(line));
}

/** Long-flag set of one doc line, e.g. `--package`. */
function flagsOf(line: string): string[] {
  return [...new Set(line.match(/--[a-z][a-z-]*/g) ?? [])].sort();
}

/** Long-flag set of a production usage constant. */
function usageFlags(usage: string): string[] {
  return flagsOf(usage);
}

/** Slice the `## Commands` section of the skill (the export lines live there). */
function skillCommandsSection(skill: string): string {
  const start = skill.indexOf("\n## Commands");
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = skill.slice(start + 1);
  const next = rest.indexOf("\n## ", 1);
  return next === -1 ? rest : rest.slice(0, next);
}

/** Slice the Exit Codes section of a README (the export code rows live there). */
function exitCodesSection(text: string): string {
  const start = text.indexOf("## Exit Codes");
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start);
  const next = rest.indexOf("\n## ", 1);
  return next === -1 ? rest : rest.slice(0, next);
}

/**
 * Window around the first use of either export anchor. The presence
 * assertion fails at Red for the right reason: the doc names neither verb.
 */
function exportWindow(text: string, radius = 6000): string {
  const positions = [text.indexOf(DOT_VERB), text.indexOf(HTML_VERB)].filter((at) => at >= 0);
  expect(positions.length).toBeGreaterThan(0);
  const at = Math.min(...positions);
  return text.slice(Math.max(0, at - radius), at + radius);
}

/** Window around the first use of one verb anchor. */
function verbWindow(text: string, verb: string, radius = 6000): string {
  const at = text.indexOf(verb);
  expect(at).toBeGreaterThanOrEqual(0);
  return text.slice(Math.max(0, at - radius), at + verb.length + radius);
}

/** A line that names an exit and a standalone code, e.g. `exit code 4`. */
function hasExitCodeLine(window: string, code: string): boolean {
  const codePattern = new RegExp(`\\b${code}\\b`);
  return window.split("\n").some((line) => /exit/i.test(line) && codePattern.test(line));
}

/** Every anchored `repo-graph <verb>` line names exactly the usage flag set. */
function expectDocumented(text: string, verb: string, usage: string): void {
  const lines = verbLines(text, verb);
  expect(lines.length).toBeGreaterThanOrEqual(1);
  for (const line of lines) {
    expect(flagsOf(line)).toEqual(usageFlags(usage));
  }
}

function readDoc(relative: string): string {
  return readFileSync(join(REPO_ROOT, relative), "utf8");
}

function readSkillCommands(): string {
  return skillCommandsSection(readDoc(SKILL_REL));
}

describe("export verbs docs contract", () => {
  it("DOC-1 harness control: the three docs exist and the skill has a Commands section", () => {
    expect(readDoc("README.md").length).toBeGreaterThan(0);
    expect(readDoc(join("graphing-tools", "README.md")).length).toBeGreaterThan(0);
    expect(readSkillCommands().length).toBeGreaterThan(0);
  });

  it("DOC-1 README.md holds the anchored export-dot line with the usage flag set", () => {
    expectDocumented(readDoc("README.md"), DOT_VERB, EXPORT_DOT_USAGE);
  });

  it("DOC-1 README.md holds the anchored export-html line with the usage flag set", () => {
    expectDocumented(readDoc("README.md"), HTML_VERB, EXPORT_HTML_USAGE);
  });

  it("DOC-1 graphing-tools/README.md holds the anchored export-dot line with the usage flag set", () => {
    expectDocumented(readDoc(join("graphing-tools", "README.md")), DOT_VERB, EXPORT_DOT_USAGE);
  });

  it("DOC-1 graphing-tools/README.md holds the anchored export-html line with the usage flag set", () => {
    expectDocumented(readDoc(join("graphing-tools", "README.md")), HTML_VERB, EXPORT_HTML_USAGE);
  });

  it("DOC-1 the skill Commands section holds the anchored export-dot line with the usage flag set", () => {
    expectDocumented(readSkillCommands(), DOT_VERB, EXPORT_DOT_USAGE);
  });

  it("DOC-1 the skill Commands section holds the anchored export-html line with the usage flag set", () => {
    expectDocumented(readSkillCommands(), HTML_VERB, EXPORT_HTML_USAGE);
  });

  it("DOC-1 no doc export line lists fewer or more flags than the usage constants", () => {
    expect(usageFlags(EXPORT_DOT_USAGE)).toEqual([
      "--depth",
      "--edge-type",
      "--from",
      "--node-type",
      "--output",
      "--package",
    ]);
    expect(usageFlags(EXPORT_HTML_USAGE)).toEqual([
      "--depth",
      "--edge-type",
      "--from",
      "--node-type",
      "--output",
      "--package",
      "--title",
    ]);
    const docs: Array<[string, string]> = [
      [readDoc("README.md"), DOT_VERB],
      [readDoc("README.md"), HTML_VERB],
      [readDoc(join("graphing-tools", "README.md")), DOT_VERB],
      [readDoc(join("graphing-tools", "README.md")), HTML_VERB],
      [readSkillCommands(), DOT_VERB],
      [readSkillCommands(), HTML_VERB],
    ];
    for (const [doc, verb] of docs) {
      const usage = verb === DOT_VERB ? EXPORT_DOT_USAGE : EXPORT_HTML_USAGE;
      const lines = verbLines(doc, verb);
      expect(lines.length).toBeGreaterThanOrEqual(1);
      for (const line of lines) {
        expect(flagsOf(line)).toEqual(usageFlags(usage));
      }
    }
  });

  it("DOC-1 README.md documents the --output stdout default and the Wrote line", () => {
    const window = exportWindow(readDoc("README.md"));
    expect(window).toContain("stdout");
    expect(window).toContain("Wrote");
    expect(window).not.toContain("/home/daniebo");
  });

  it("DOC-1 README.md documents the --output refusal and the atomic temp file", () => {
    const window = exportWindow(readDoc("README.md"));
    expect(window).toContain("Refused --output");
    expect(window).toContain("database file");
    expect(window).toContain("directory");
    expect(window).toContain("temp");
    expect(hasExitCodeLine(window, "2")).toBe(true);
    expect(window).not.toContain("/home/daniebo");
  });

  it("DOC-1 README.md documents the export exit codes 0, 1, 2, 4", () => {
    const window = exportWindow(readDoc("README.md"));
    for (const code of ["0", "1", "2", "4"]) {
      expect(hasExitCodeLine(window, code)).toBe(true);
    }
    expect(window).not.toContain("/home/daniebo");
  });

  it("DOC-1 README.md documents the self-contained export-html page with no network and no CDN", () => {
    const window = verbWindow(readDoc("README.md"), HTML_VERB);
    expect(window).toContain("self-contained");
    expect(window).toMatch(/cdn|external url|external library/i);
    expect(window).toMatch(/offline|network off|without network|no network/i);
    expect(window).not.toContain("/home/daniebo");
  });

  it("DOC-1 graphing-tools/README.md holds one section per export verb", () => {
    const text = readDoc(join("graphing-tools", "README.md"));
    for (const verb of [DOT_VERB, HTML_VERB]) {
      const headed = text.split("\n").some((line) => /^#{1,6}\s.*/.test(line) && line.includes(verb));
      expect(headed).toBe(true);
    }
    expect(exportWindow(text)).not.toContain("/home/daniebo");
  });

  it("DOC-1 graphing-tools/README.md Exit Codes section names both verbs with the codes 0, 1, 2, 4", () => {
    const section = exitCodesSection(readDoc(join("graphing-tools", "README.md")));
    for (const verb of [DOT_VERB, HTML_VERB]) {
      expect(section).toContain(verb);
      for (const code of ["0", "1", "2", "4"]) {
        const codePattern = new RegExp(`\\b${code}\\b`);
        const named = section
          .split("\n")
          .some((line) => line.includes(verb) && codePattern.test(line));
        expect(named).toBe(true);
      }
    }
  });

  it("DOC-1 graphing-tools/README.md names basename for --from", () => {
    const window = exportWindow(readDoc(join("graphing-tools", "README.md")));
    expect(window).toContain("--from");
    expect(window).toContain("basename");
    expect(window).not.toContain("/home/daniebo");
  });

  it("DOC-1 the skill Commands export window stays repo-generic", () => {
    const window = exportWindow(readSkillCommands());
    expect(window).toContain(DOT_VERB);
    expect(window).toContain(HTML_VERB);
    expect(window).not.toContain("/home/daniebo");
  });
});
