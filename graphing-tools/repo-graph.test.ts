import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { join } from "path";
import { main } from "./repo-graph";

const fixture = join(process.cwd(), "graphing-tools/fixtures/sample-project");
const trackedBuildGraphSkill = join(process.cwd(), ".agents/skills/build-graph/SKILL.md");

function readTerminalSkillSection(markdown: string): { heading: string; body: string } {
  const headings = [...markdown.matchAll(/^## (?<heading>.+)$/gm)];
  const terminal = headings.at(-1);
  if (!terminal?.groups?.heading || terminal.index === undefined) {
    throw new Error("Tracked build-graph skill must have a terminal workflow section");
  }
  return {
    heading: terminal.groups.heading,
    body: markdown.slice(terminal.index + terminal[0].length),
  };
}

function issueSearchIndex(body: string, state: "open" | "closed"): number {
  return body.search(new RegExp(
    `gh\\s+(?:issue\\s+list|search\\s+issues)\\b[^\\n]*(?:--state(?:=|\\s+)${state}\\b)`,
    "i",
  ));
}

describe("repo-graph command dispatch", () => {
  it("runs the canonical command surface against a persisted fixture", async () => {
    const tempDir = mkdtempSync("/tmp/repo-graph-cli-");
    const dbPath = join(tempDir, "graph.db");
    const hooksPath = join(tempDir, ".git");

    try {
      expect(await main(["bun", "repo-graph", "init", dbPath])).toBe(0);
      expect(await main(["bun", "repo-graph", "scan", fixture, dbPath])).toBe(0);
      expect(await main(["bun", "repo-graph", "query", "--json", dbPath, "SELECT COUNT(*) AS count FROM nodes"])).toBe(0);
      expect(await main(["bun", "repo-graph", "search", dbPath, "formatName", "--json"])).toBe(0);
      expect(await main(["bun", "repo-graph", "stats", dbPath, "--json"])).toBe(0);
      expect(await main(["bun", "repo-graph", "files", dbPath, "--json"])).toBe(0);
      expect(await main(["bun", "repo-graph", "inspect", dbPath, "formatName", "--json"])).toBe(0);
      expect(await main(["bun", "repo-graph", "callers", dbPath, "formatName", "--json"])).toBe(1);
      expect(await main(["bun", "repo-graph", "deps", dbPath, "formatName", "--json"])).toBe(0);
      expect(await main(["bun", "repo-graph", "path", dbPath, "formatName", "calculateSum", "--json"])).toBe(1);
      expect(await main(["bun", "repo-graph", "explore", dbPath, "formatName", "--json"])).toBe(0);
      expect(await main(["bun", "repo-graph", "affected", dbPath, "auth.ts", "--json"])).toBe(0);
      expect(await main(["bun", "repo-graph", "impact", dbPath, "formatName", "--json"])).toBe(0);
      expect(await main(["bun", "repo-graph", "audit", dbPath, "--json", "--docs"])).toBe(0);
      expect(await main(["bun", "repo-graph", "update", dbPath, "--json"])).toBe(0);
      expect(await main(["bun", "repo-graph", "install-hooks", "--path", hooksPath, "--json"])).toBe(0);
      expect(existsSync(join(hooksPath, "hooks/pre-commit"))).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 60000);

  it("dispatches root, per-command help, config, and version output", async () => {
    const commands = ["scan", "config", "update", "install-hooks", "query", "search", "deps", "callers", "path", "stats", "files", "init", "inspect", "audit", "explore", "affected", "impact", "version"];
    expect(await main(["bun", "repo-graph", "--help"])).toBe(0);
    for (const command of commands) {
      expect(await main(["bun", "repo-graph", "help", command])).toBe(0);
    }
  });

  it("includes GitHub feedback guidance in root help", async () => {
    const output: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => output.push(args.join(" "));

    try {
      expect(await main(["bun", "repo-graph", "--help"])).toBe(0);
    } finally {
      console.log = originalLog;
    }

    const help = output.join("\n");
    expect(help).toContain("build-graph skill problem");
    expect(help).toContain("Create an issue with:");
    expect(help).toContain("gh issue create --repo bodangren/repo-graph");
    expect(help).not.toContain("Ask for approval");
  });

  it("keeps explicit incremental update JSON on stdout and progress diagnostics on stderr", async () => {
    const tempDir = mkdtempSync("/tmp/repo-graph-update-json-");
    const dbPath = join(tempDir, "graph.db");
    const changedFile = join(fixture, "src", "utils.ts");
    const stdout: string[] = [];
    const stderr: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;

    try {
      expect(await main(["bun", "repo-graph", "scan", fixture, dbPath])).toBe(0);

      console.log = (...args: unknown[]) => stdout.push(args.join(" "));
      console.error = (...args: unknown[]) => stderr.push(args.join(" "));

      expect(await main(["bun", "repo-graph", "update", dbPath, changedFile, "--json"])).toBe(0);
    } finally {
      console.log = originalLog;
      console.error = originalError;
      rmSync(tempDir, { recursive: true, force: true });
    }

    expect(stdout).toHaveLength(1);
    const result = JSON.parse(stdout[0] ?? "") as {
      mode: string;
      fallbackToFullScan: boolean;
      fallback?: unknown;
      fallbackReason?: unknown;
      changedFiles: string[];
    };
    expect(result).toMatchObject({
      mode: "incremental",
      fallbackToFullScan: false,
      changedFiles: [changedFile],
    });
    expect(result.fallback).toBeUndefined();
    expect(result.fallbackReason).toBeUndefined();
    expect(stderr).toEqual(expect.arrayContaining([
      expect.stringContaining("Update closure_discovery started"),
      expect.stringContaining("Update complete completed"),
    ]));
    expect(stderr.join("\n")).not.toContain("\"fallbackToFullScan\"");
  });

  describe("tracked build-graph skill continuous-improvement checkpoint", () => {
    function checkpoint(): { heading: string; body: string } {
      return readTerminalSkillSection(readFileSync(trackedBuildGraphSkill, "utf8"));
    }

    it("requires every workflow to conclude at an explicit defect/friction checkpoint", () => {
      const terminal = checkpoint();

      expect(terminal.heading).toMatch(/checkpoint/i);
      expect(terminal.heading).toMatch(/defect|friction/i);
      expect(terminal.body).toMatch(/end[- ]of[- ]workflow/i);
    });

    it("searches open and closed repo issues for duplicates before creating a report", () => {
      const body = checkpoint().body;
      const openSearch = issueSearchIndex(body, "open");
      const closedSearch = issueSearchIndex(body, "closed");
      const createIssue = body.search(/gh\s+issue\s+create\b/i);

      expect(openSearch).toBeGreaterThanOrEqual(0);
      expect(closedSearch).toBeGreaterThanOrEqual(0);
      expect(createIssue).toBeGreaterThanOrEqual(0);
      expect(openSearch).toBeLessThan(createIssue);
      expect(closedSearch).toBeLessThan(createIssue);
      expect(body).toMatch(/duplicate/i);
    });

    it("guards reports to observed repo-graph utility or build-graph skill defects", () => {
      const body = checkpoint().body;

      expect(body).toMatch(/(?:only|limited to)[\s\S]{0,100}(?:repo-graph utility|build-graph skill)/i);
      expect(body).toMatch(/do not[\s\S]{0,100}(?:unrelated|consumer repository)/i);
      expect(body).toMatch(/do not[\s\S]{0,100}invent/i);
    });

    it("records submitted, failed, and no-report outcomes with their required evidence", () => {
      const body = checkpoint().body;

      expect(body).toMatch(/submitted/i);
      expect(body).toMatch(/submitted[\s\S]{0,200}(?:created issue URL|https:\/\/github\.com\/[^\s]+\/issues\/)/i);
      expect(body).toMatch(/submission-failed/i);
      expect(body).toMatch(/submission-failed[\s\S]{0,200}(?:actual|underlying)[\s\S]{0,50}error/i);
      expect(body).toMatch(/no-report-warranted/i);
    });
  });
});
