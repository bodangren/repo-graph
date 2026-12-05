import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

/**
 * Phase 4 Red — docs contract tests for `docs/ci-cd.md` and the README pointer
 * (DOC-1 to DOC-6; test-strategy.md section 11 and its Phase 4 Red brief notes).
 *
 * Track: ci_cd_integration_20260528. The test reads files only. It never writes
 * inside the repository and it never calls the network.
 *
 * Every test fails at Red. `docs/ci-cd.md` does not exist, so each read fails
 * with the named missing-file error `missing file: docs/ci-cd.md`. The README
 * pointer does not exist, so DOC-2 fails on the pointer count.
 *
 * The doc values come from the code (A11). The test reads the `bun-version` pin
 * from `action.yml`, the `MARKER` constant from `action-github.ts`, the cap
 * constant from `action-report.ts`, `REPO_GRAPH_MAX_RSS_MB` from the workflow,
 * the cache key form from `action.yml`, and the metric row labels from
 * `action-report.ts`. A doc value that differs from the code fails DOC-3.
 *
 * Contract Green must follow. The anchors are pinned here.
 *
 *   Sections (the exact heading lines):
 *     `## Add the action`
 *     `## Install and build`
 *     `## Cache, first pull request, and forks`
 *     `## The impact report and the marker`
 *     `## fail-on-impact and critical-paths`
 *     `## Troubleshooting`
 *     `## Security posture`
 *     `## Verification status`
 *
 *   Labeled lines. A labeled line starts with `<Label>:`, and its value is the
 *   rest of that line plus the lines that follow it until the next blank line.
 *   The labels are:
 *     `Action reference` (Add the action)
 *     `Checkout depth` (Add the action)
 *     `Action pin` (Add the action)
 *     `Token` (Add the action)
 *     `Bun version` (Install and build)
 *     `Binary path` (Install and build)
 *     `Cache key` (Cache, first pull request, and forks)
 *     `First pull request` (Cache, first pull request, and forks)
 *     `Cache hit` (Cache, first pull request, and forks)
 *     `Fork pull request` (Cache, first pull request, and forks)
 *     `Marker` (The impact report and the marker)
 *     `Report metrics` (The impact report and the marker)
 *     `Critical path` (fail-on-impact and critical-paths)
 *     `Exit codes` (Troubleshooting)
 *     `Memory limit` (Troubleshooting)
 *     `Memory stop` (Troubleshooting)
 *     `Comment cap` (Troubleshooting)
 *     `Comment list cap` (Troubleshooting)
 *     `Failed base checkout` (Troubleshooting)
 *     `Trusted posture` (Security posture)
 *     `Pull-request .env residual` (Security posture)
 *     `Later fix` (Security posture)
 *     `Checkout credentials` (Security posture)
 *     `Build flag` (Security posture)
 *     `Later gate` (Verification status)
 *
 *   The values that must equal the code: `Bun version` holds the
 *   `bun-version` pin, `Marker` holds the `MARKER` constant, `Comment cap`
 *   starts with the cap constant, `Memory limit` starts with
 *   `REPO_GRAPH_MAX_RSS_MB`, `Cache key` holds the cache key form, and
 *   `Report metrics` holds the five metric row labels.
 *
 *   README.md: exactly one line holds `docs/ci-cd.md`, and that line starts
 *   with `docs/ci-cd.md`.
 */

const REPO_ROOT = join(import.meta.dir, "..");
const DOC_PATH = join(REPO_ROOT, "docs", "ci-cd.md");
const DOC_REL = "docs/ci-cd.md";
const README_PATH = join(REPO_ROOT, "README.md");
const README_REL = "README.md";
const ACTION_YML_PATH = join(REPO_ROOT, ".github", "actions", "repo-graph-action", "action.yml");
const ACTION_REL = ".github/actions/repo-graph-action/action.yml";
const WORKFLOW_YML_PATH = join(REPO_ROOT, ".github", "workflows", "repo-graph.yml");
const WORKFLOW_REL = ".github/workflows/repo-graph.yml";
const REPORT_SOURCE_PATH = join(REPO_ROOT, "graphing-tools", "action-report.ts");
const REPORT_REL = "graphing-tools/action-report.ts";
const GITHUB_SOURCE_PATH = join(REPO_ROOT, "graphing-tools", "action-github.ts");
const GITHUB_REL = "graphing-tools/action-github.ts";

const HEADING_ADD = "## Add the action";
const HEADING_INSTALL = "## Install and build";
const HEADING_CACHE = "## Cache, first pull request, and forks";
const HEADING_REPORT = "## The impact report and the marker";
const HEADING_CRITICAL = "## fail-on-impact and critical-paths";
const HEADING_TROUBLESHOOT = "## Troubleshooting";
const HEADING_SECURITY = "## Security posture";
const HEADING_VERIFICATION = "## Verification status";

/** The live claims that the guide must not make (DOC-4). */
const LIVE_CLAIM_PATTERNS = [
  /verified on/i,
  /runs? in 2 minutes/i,
  /posted on (?:the )?(?:pull request|pr)\b/i,
];

/** The claims that pull-request code does not execute (DOC-5). */
const NEVER_EXECUTES_PATTERNS = [
  /pull[- ]request code (?:never|cannot|can not|can't|does not|doesn't) (?:run|execute)/i,
  /(?:never|no) (?:untrusted|pull[- ]request|fork) code (?:runs|executes)/i,
  /(?:code|changes) (?:from|in) (?:a )?pull[- ]request (?:never|does not|doesn't) runs?/i,
];

/** Read one repository file, or throw a named missing-file error. */
function readRepoFile(path: string, relative: string): string {
  if (!existsSync(path)) throw new Error(`missing file: ${relative}`);
  return readFileSync(path, "utf8");
}

/** Read the guide, or throw the named missing-file error. */
function readGuide(): string {
  return readRepoFile(DOC_PATH, DOC_REL);
}

/** Read the README, or throw the named missing-file error. */
function readReadme(): string {
  return readRepoFile(README_PATH, README_REL);
}

/** The body of one section, or null when the heading is absent. */
function sectionBody(text: string, heading: string): string | null {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,6}\s/.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/** The value of a labeled line, with the lines of its paragraph. */
function labeledValue(text: string, label: string): string | null {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => line.trim().startsWith(`${label}:`));
  if (index === -1) return null;
  const collected = [lines[index].trim().slice(label.length + 1).trim()];
  for (let offset = index + 1; offset < lines.length; offset += 1) {
    const line = lines[offset].trim();
    if (line === "") break;
    collected.push(line);
  }
  return collected.join(" ");
}

/** The paragraphs of a text. */
function paragraphs(text: string): string[] {
  return text
    .split(/\n[ \t]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");
}

/** The paragraph that holds the later-gate line, or null. */
function laterGateParagraph(text: string): string | null {
  for (const paragraph of paragraphs(text)) {
    if (paragraph.split("\n")[0].trim().startsWith("Later gate:")) return paragraph;
  }
  return null;
}

/** The leading integer of a value, or null when it holds none. */
function leadingInteger(value: string): number | null {
  const match = /^\s*(\d+)/.exec(value);
  return match === null ? null : Number(match[1]);
}

/** The integers of a value. */
function integersOf(value: string): number[] {
  return [...value.matchAll(/\d+/g)].map((match) => Number(match[0]));
}

/** Assert that a value holds every fact, case-insensitively. */
function expectFacts(value: string | null, facts: string[]): void {
  expect(value).not.toBeNull();
  const lower = (value as string).toLowerCase();
  for (const fact of facts) {
    expect(lower).toContain(fact.toLowerCase());
  }
}

/** The `bun-version` pin of the action definition. */
function actionBunVersion(): string {
  const text = readRepoFile(ACTION_YML_PATH, ACTION_REL);
  const match = /^\s*bun-version:\s*(\S+)\s*$/m.exec(text);
  if (match === null) throw new Error("action.yml holds no bun-version pin");
  return match[1];
}

/** The `MARKER` constant of the comment upsert. */
function markerConstant(): string {
  const text = readRepoFile(GITHUB_SOURCE_PATH, GITHUB_REL);
  const match = /export const MARKER = "([^"]+)"/.exec(text);
  if (match === null) throw new Error("action-github.ts holds no MARKER constant");
  return match[1];
}

/** The comment cap of the report builder. */
function reportCap(): number {
  const text = readRepoFile(REPORT_SOURCE_PATH, REPORT_REL);
  const match = /DEFAULT_MAX_LENGTH = (\d+)/.exec(text);
  if (match === null) throw new Error("action-report.ts holds no cap constant");
  return Number(match[1]);
}

/** The metric row labels of the report builder. */
function reportMetricLabels(): string[] {
  const text = readRepoFile(REPORT_SOURCE_PATH, REPORT_REL);
  const labels = [...text.matchAll(/\|\s*((?:Nodes|Edges) (?:added|removed|changed))\s*\|/g)].map(
    (match) => match[1]
  );
  expect(labels.length).toBeGreaterThanOrEqual(5);
  return [...new Set(labels)];
}

/** The memory limit of the workflow template. */
function workflowMemoryLimit(): number {
  const text = readRepoFile(WORKFLOW_YML_PATH, WORKFLOW_REL);
  const match = /REPO_GRAPH_MAX_RSS_MB:\s*"?(\d+)"?/.exec(text);
  if (match === null) throw new Error("the workflow holds no REPO_GRAPH_MAX_RSS_MB value");
  return Number(match[1]);
}

/** The cache key form of the action, with the runner and the base sha replaced. */
function cacheKeyForm(): string {
  const text = readRepoFile(ACTION_YML_PATH, ACTION_REL);
  const keys = [...text.matchAll(/^[ \t]*key:[ \t]*(.+)$/gm)]
    .map((match) => match[1].trim())
    .filter((key) => key.startsWith("repo-graph-"));
  expect(keys.length).toBeGreaterThanOrEqual(1);
  const unique = [...new Set(keys)];
  expect(unique.length).toBe(1);
  return unique[0]
    .replace("${{ runner.os }}", () => "<os>")
    .replace("${{ github.event.pull_request.base.sha }}", () => "<base-sha>");
}

describe("CI/CD guide contract", () => {
  it("DOC-1 the guide exists at docs/ci-cd.md", () => {
    expect(existsSync(DOC_PATH)).toBe(true);
    expect(readGuide().length).toBeGreaterThan(0);
  });

  it("DOC-1 the guide holds the Add the action section with the action reference, the checkout depth, the sha pin, and the token", () => {
    const section = sectionBody(readGuide(), HEADING_ADD);
    expect(section).not.toBeNull();
    const body = section as string;
    expectFacts(labeledValue(body, "Action reference"), [
      "bodangren/repo-graph/.github/actions/repo-graph-action@",
    ]);
    expect(body).toContain(".github/workflows/repo-graph.yml");
    expectFacts(labeledValue(body, "Checkout depth"), ["fetch-depth: 0", "required"]);
    expectFacts(labeledValue(body, "Action pin"), ["sha", "floating tag", "move"]);
    expectFacts(labeledValue(body, "Token"), ["workflow token", "personal token", "duplicate"]);
  });

  it("DOC-1 the guide holds the Install and build section with setup-bun, the frozen lockfile install, the build, and the binary path", () => {
    const section = sectionBody(readGuide(), HEADING_INSTALL);
    expect(section).not.toBeNull();
    const body = section as string;
    expect(body).toContain("oven-sh/setup-bun");
    expect(body).toContain("bun install --frozen-lockfile");
    expect(body).toContain("bun run build");
    expect(labeledValue(body, "Bun version")).not.toBeNull();
    expectFacts(labeledValue(body, "Binary path"), ["bin/repo-graph", "bin/repo-graph.exe"]);
  });

  it("DOC-1 the guide holds the Cache, first pull request, and forks section with the cache key, the first pull request, the cache hit, and the fork rule", () => {
    const section = sectionBody(readGuide(), HEADING_CACHE);
    expect(section).not.toBeNull();
    const body = section as string;
    expectFacts(labeledValue(body, "Cache key"), ["repo-graph-"]);
    expectFacts(labeledValue(body, "First pull request"), ["cache", "base scan"]);
    expectFacts(labeledValue(body, "Cache hit"), ["cache hit", "base scan"]);
    expectFacts(labeledValue(body, "Fork pull request"), ["fork", "job summary", "comment"]);
  });

  it("DOC-1 the guide holds the The impact report and the marker section with the marker and the metric rows", () => {
    const section = sectionBody(readGuide(), HEADING_REPORT);
    expect(section).not.toBeNull();
    const body = section as string;
    expectFacts(labeledValue(body, "Marker"), ["repo-graph-impact"]);
    expectFacts(labeledValue(body, "Report metrics"), ["Nodes added", "Edges removed"]);
  });

  it("DOC-1 the guide holds the fail-on-impact and critical-paths section", () => {
    const section = sectionBody(readGuide(), HEADING_CRITICAL);
    expect(section).not.toBeNull();
    const body = section as string;
    expect(body).toContain("fail-on-impact");
    expect(body).toContain("critical-paths");
    expectFacts(labeledValue(body, "Critical path"), ["fail-on-impact", "critical-paths"]);
  });

  it("DOC-1 the guide holds the Troubleshooting section with the exit codes, the memory stop, the comment cap, the comment list cap, and the failed base checkout", () => {
    const section = sectionBody(readGuide(), HEADING_TROUBLESHOOT);
    expect(section).not.toBeNull();
    const body = section as string;
    const exits = labeledValue(body, "Exit codes");
    expect(exits).not.toBeNull();
    expect([...new Set(integersOf(exits as string))].sort((left, right) => left - right)).toEqual([
      0, 1, 2, 4,
    ]);
    expectFacts(labeledValue(body, "Memory limit"), ["mib"]);
    expectFacts(labeledValue(body, "Memory stop"), ["REPO_GRAPH_MAX_RSS_MB", "exit"]);
    expectFacts(labeledValue(body, "Comment cap"), ["characters"]);
    const listCap = labeledValue(body, "Comment list cap");
    expect(listCap).not.toBeNull();
    expect(listCap as string).toMatch(/1,?000/);
    expectFacts(listCap, ["duplicate"]);
    expectFacts(labeledValue(body, "Failed base checkout"), ["base sha", "before the scan"]);
  });

  it("DOC-1 the guide holds the Security posture section", () => {
    const section = sectionBody(readGuide(), HEADING_SECURITY);
    expect(section).not.toBeNull();
    expect((section as string).length).toBeGreaterThan(0);
  });

  it("DOC-1 the guide holds the Verification status section", () => {
    const section = sectionBody(readGuide(), HEADING_VERIFICATION);
    expect(section).not.toBeNull();
    expect((section as string).length).toBeGreaterThan(0);
  });

  it("DOC-2 README.md holds exactly one pointer line to docs/ci-cd.md", () => {
    const readme = readReadme();
    const pointers = readme.split("\n").filter((line) => line.includes("docs/ci-cd.md"));
    expect(pointers.length).toBe(1);
    expect((pointers[0] as string).trim().startsWith("docs/ci-cd.md")).toBe(true);
  });

  it("DOC-3 the Bun version in the guide equals the bun-version pin in action.yml", () => {
    const value = labeledValue(readGuide(), "Bun version");
    expect(value).not.toBeNull();
    expect(value).toBe(actionBunVersion());
  });

  it("DOC-3 the Marker in the guide equals the MARKER constant in action-github.ts", () => {
    const value = labeledValue(readGuide(), "Marker");
    expect(value).not.toBeNull();
    expect(value).toBe(markerConstant());
  });

  it("DOC-3 the Comment cap in the guide equals the cap constant in action-report.ts", () => {
    const value = labeledValue(readGuide(), "Comment cap");
    expect(value).not.toBeNull();
    expect(leadingInteger(value as string)).toBe(reportCap());
  });

  it("DOC-3 the Memory limit in the guide equals REPO_GRAPH_MAX_RSS_MB in the workflow", () => {
    const value = labeledValue(readGuide(), "Memory limit");
    expect(value).not.toBeNull();
    expect(leadingInteger(value as string)).toBe(workflowMemoryLimit());
  });

  it("DOC-3 the Cache key in the guide equals the cache key form in action.yml", () => {
    const value = labeledValue(readGuide(), "Cache key");
    expect(value).not.toBeNull();
    expect(value).toBe(cacheKeyForm());
  });

  it("DOC-3 the report metric rows in the guide equal the metric rows in action-report.ts", () => {
    const value = labeledValue(readGuide(), "Report metrics");
    expect(value).not.toBeNull();
    const labels = [...((value as string).match(/(?:Nodes|Edges) (?:added|removed|changed)/g) ?? [])];
    expect(labels.sort()).toEqual(reportMetricLabels().sort());
  });

  it("DOC-4 the guide holds a named later-gate paragraph", () => {
    const paragraph = laterGateParagraph(readGuide());
    expect(paragraph).not.toBeNull();
    expect((paragraph as string).toLowerCase()).toContain("later gate");
  });

  it("DOC-4 the guide makes no live claim outside the later-gate paragraph", () => {
    const guide = readGuide();
    const laterGate = laterGateParagraph(guide);
    for (const paragraph of paragraphs(guide)) {
      if (paragraph === laterGate) continue;
      for (const pattern of LIVE_CLAIM_PATTERNS) {
        expect(paragraph).not.toMatch(pattern);
      }
    }
  });

  it("DOC-5 the guide holds a Security posture section with the trusted same-repo pull_request posture", () => {
    const section = sectionBody(readGuide(), HEADING_SECURITY);
    expect(section).not.toBeNull();
    expectFacts(labeledValue(section as string, "Trusted posture"), [
      "same-repo",
      "pull_request",
      "token",
      "fork",
    ]);
  });

  it("DOC-5 the guide holds the pull-request .env residual and the safe child working directory later fix", () => {
    const section = sectionBody(readGuide(), HEADING_SECURITY);
    expect(section).not.toBeNull();
    const body = section as string;
    expectFacts(labeledValue(body, "Pull-request .env residual"), [
      ".env",
      "GIT_CONFIG_GLOBAL",
      "runProcess",
      "no token",
    ]);
    expectFacts(labeledValue(body, "Later fix"), ["safe child working directory"]);
  });

  it("DOC-5 the guide holds persist-credentials: false and --no-compile-autoload-bunfig", () => {
    const section = sectionBody(readGuide(), HEADING_SECURITY);
    expect(section).not.toBeNull();
    const body = section as string;
    expect(body).toContain("persist-credentials: false");
    expect(body).toContain("--no-compile-autoload-bunfig");
    expectFacts(labeledValue(body, "Checkout credentials"), ["persist-credentials: false"]);
    expectFacts(labeledValue(body, "Build flag"), ["--no-compile-autoload-bunfig"]);
  });

  it("DOC-5 the guide never claims that pull-request code does not execute", () => {
    for (const paragraph of paragraphs(readGuide())) {
      for (const pattern of NEVER_EXECUTES_PATTERNS) {
        expect(paragraph).not.toMatch(pattern);
      }
    }
  });

  it("DOC-6 the guide recommends a commit sha pin and says a floating tag can move", () => {
    const section = sectionBody(readGuide(), HEADING_ADD);
    expect(section).not.toBeNull();
    expectFacts(labeledValue(section as string, "Action pin"), ["sha", "floating tag", "move"]);
  });

  it("DOC-6 the guide names the default workflow token and the duplicate comment of a personal token", () => {
    const section = sectionBody(readGuide(), HEADING_ADD);
    expect(section).not.toBeNull();
    expectFacts(labeledValue(section as string, "Token"), [
      "workflow token",
      "personal token",
      "duplicate",
    ]);
  });
});
