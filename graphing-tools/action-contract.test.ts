import { describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";

/**
 * Phase 3 Red — contract tests for the action, the workflow, and the wiring
 * (AC-1 to AC-12, EN-1 to EN-9; test-strategy.md section 10 and its Phase 3
 * Red brief notes).
 *
 * Track: ci_cd_integration_20260528. Strategy: test-strategy.md section 10.
 * Every test fails at Red: `.github/actions/repo-graph-action/action.yml`,
 * `.github/actions/repo-graph-action/entry.ts`, and
 * `.github/workflows/repo-graph.yml` do not exist, so each read fails with a
 * named missing-file error and each entrypoint import fails with a named
 * missing-module error. No test type-imports the new files, so
 * `bun run typecheck` stays green at Red.
 *
 * The YAML checks use a test-local subset parser (strategy RA-9): block
 * mappings, block lists, and scalar strings. The test adds no dependency.
 * `node_modules/js-yaml` exists only as an eslint dependency and is not
 * declared in `package.json`, so the test does not use it.
 *
 * Pinned paths:
 *   `.github/actions/repo-graph-action/action.yml`   the composite action
 *   `.github/actions/repo-graph-action/entry.ts`     the thin entrypoint
 *   `.github/workflows/repo-graph.yml`                the workflow template
 *
 * Contract Green must provide (strategy sections 7.1, 7.4, 10):
 *   action.yml: `name`, `description`, `runs.using: composite`; the six
 *     inputs `base-ref`, `working-directory`, `github-token`,
 *     `comment-on-pr`, `fail-on-impact`, `critical-paths`, each with
 *     `required: false` and the literal default; the three outputs
 *     `nodes-changed`, `edges-changed`, `impact-report`, each with a `value:`
 *     that reads the entrypoint step output. The composite steps, in this
 *     order: a stop on a Windows runner, `oven-sh/setup-bun` with
 *     `bun-version: 1.3.14`, a `run:` step with
 *     `bun install --frozen-lockfile`, the binary key step, the binary cache
 *     restore, the Rust build, the binary cache save, the base database
 *     restore, one entrypoint call, and the base database save after the
 *     entrypoint. A `uses:` step holds no `working-directory`, because the
 *     runner rejects it. The install and key steps run at
 *     `${{ github.action_path }}/../../..`, and the build step at its `rust`
 *     directory, so Cargo and rustup never read the pull-request tree. The
 *     entrypoint step holds `working-directory: ${{ github.action_path }}`,
 *     so bun reads the action's own bunfig and never a pull-request bunfig.
 *     The build step runs `cargo build --release --locked` with the exact
 *     toolchain of `RUSTUP_TOOLCHAIN`. The build and the binary save run only
 *     on a binary cache miss, and the save comes before the entrypoint. The
 *     binary cache holds no `restore-keys`. The binary key is a hash of the
 *     action's `rust/` tree without `target`, `action.yml`, the C compiler,
 *     the C library, and the build environment variables. The base database
 *     key holds that hash, `${{ runner.os }}`, a hash of the
 *     `working-directory` input that the key step reads from its environment,
 *     and `${{ github.event.pull_request.base.sha }}`, and its save runs only
 *     on a cache miss. The cache restore path, the cache save path, and the
 *     entrypoint step env `REPO_GRAPH_BASE_DB` are the same string:
 *     `${{ runner.temp }}/repo-graph/base.db`. The entrypoint step env holds
 *     `INPUT_BASE-REF`, `INPUT_WORKING-DIRECTORY`, `REPO_GRAPH_BINARY`, and
 *     `REPO_GRAPH_BASE_DB`. The output descriptions name the `unknown`
 *     sentinel. The `github-token` description names the default workflow
 *     token and says a personal token never matches its own comment. Every
 *     `run:` step holds `shell: bash`. No `run:` script holds a `${{ }}`
 *     expression. The action holds no checkout step, no `run:` step that
 *     scans or diffs, and no `secrets.` reference.
 *   workflow: `on.pull_request.types` is exactly `[opened, synchronize]` and
 *     no other trigger; `permissions` is exactly `contents: read` and
 *     `pull-requests: write`; `timeout-minutes: 10`;
 *     `REPO_GRAPH_MAX_RSS_MB: "4096"`; one `actions/checkout` with
 *     `fetch-depth: 0`, `ref: ${{ github.event.pull_request.head.sha }}`, and
 *     `persist-credentials: false`; one `uses:` of
 *     `bodangren/repo-graph/.github/actions/repo-graph-action@`;
 *     `github-token: ${{ github.token }}`; a comment block that explains the
 *     `<sha>` placeholder and the fork note; no `pull_request_target`, no
 *     `secrets.`.
 *   entry.ts: the exports `escapeCoreText(text: string): string`,
 *     `createRunDeps(options): RunDeps`, `runProcess(command, args, options):
 *     Promise<CliResult>`, and `main(): Promise<void>`. `escapeCoreText`
 *     turns CR into `%0D`, LF into `%0A`, and `::` into `%3A%3A`.
 *     `createRunDeps` takes `env`, `event`, `exec`, `fetchImpl`, `append`,
 *     `setFailed`, and `repoRoot`, and returns the real `RunDeps`: the
 *     resolved working directory in `env["INPUT_WORKING-DIRECTORY"]`, the
 *     event facts in `event`, the CLI runner in `runCli`, the GitHub client
 *     in `client`, the file reader in `readFile`, the base database state in
 *     `baseDbExists` and `baseDbPath`, the binary in `binaryPath`, the
 *     summary writer in `writeSummary`, and the failure handler in
 *     `setFailed`. The failure handler passes the raw message to the injected
 *     failure callback (so `core.setFailed` escapes once) and writes the
 *     escaped text to `GITHUB_STEP_SUMMARY` (C5). `runProcess` runs one real
 *     child with the exit code, stdout, and stderr, and it drops
 *     `INPUT_GITHUB-TOKEN`, `GITHUB_TOKEN`, and every variable whose name
 *     contains `TOKEN` from the child environment. `main` catches every throw,
 *     names the cause in `setFailed`, and exits 2 for a usage problem and 4
 *     for a runtime error with no raw stack trace.
 *
 * Phase 3 fix round (review A F1 to F6, review B F1 to F6, review C F1 to F6
 * at 801726a). AC-4 is rewritten to pin the save after the entrypoint (the
 * one permitted change of an existing assertion). EN-7 is rewritten to stop
 * pinning the double escape. AC-13 to AC-19 and EN-10 to EN-14 are new.
 */

const REPO_ROOT = join(import.meta.dir, "..");
const ACTION_DIR = join(REPO_ROOT, ".github", "actions", "repo-graph-action");
const ACTION_YML = join(ACTION_DIR, "action.yml");
const ENTRY_TS = join(ACTION_DIR, "entry.ts");
const WORKFLOW_YML = join(REPO_ROOT, ".github", "workflows", "repo-graph.yml");
const ACTION_REL = ".github/actions/repo-graph-action/action.yml";
const ENTRY_REL = ".github/actions/repo-graph-action/entry.ts";
const WORKFLOW_REL = ".github/workflows/repo-graph.yml";
const REPORT_MODULE = join(REPO_ROOT, "graphing-tools", "action-report.ts");

const BASE_DB_PATH = "${{ runner.temp }}/repo-graph/base.db";
const ACTION_ROOT = "${{ github.action_path }}/../../..";
const BINARY_DIR = "${{ runner.temp }}/repo-graph/bin";
const BINARY_PATH = `${BINARY_DIR}/repo-graph`;
const SETUP_BUN_VERSION = "1.3.14";
const REPORT_CAP = 60000;

const INPUT_DEFAULTS: Array<[string, string]> = [
  ["base-ref", "${{ github.base_ref }}"],
  ["working-directory", "."],
  ["github-token", "${{ github.token }}"],
  ["comment-on-pr", "true"],
  ["fail-on-impact", "false"],
  ["critical-paths", ""],
];

const OUTPUT_IDS = ["nodes-changed", "edges-changed", "impact-report"];

/* ------------------------------------------------------------------ *
 * Test-local YAML subset parser (strategy RA-9).
 * ------------------------------------------------------------------ */

type YamlValue = string | YamlMapping | YamlSequence;

interface YamlMapping {
  [key: string]: YamlValue;
}

type YamlSequence = YamlValue[];

interface YamlLine {
  indent: number;
  text: string;
  raw: string;
}

/** Keep the meaningful lines of a YAML text: the indent and the line body. */
function yamlLines(text: string): YamlLine[] {
  const lines: YamlLine[] = [];
  for (const raw of text.split("\n")) {
    const expanded = raw.replace(/\t/g, "  ");
    const body = expanded.trim();
    if (body === "" || body.startsWith("#")) continue;
    const indent = expanded.length - expanded.trimStart().length;
    lines.push({ indent, text: expanded.slice(indent), raw: expanded });
  }
  return lines;
}

/** Split a flow sequence body on the commas that sit outside quotes. */
function splitFlowItems(body: string): string[] {
  const items: string[] = [];
  let current = "";
  let quote = "";
  for (const character of body) {
    if (quote !== "") {
      current += character;
      if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      current += character;
      continue;
    }
    if (character === ",") {
      items.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  items.push(current);
  return items.map((item) => item.trim()).filter((item) => item !== "");
}

/** Read one scalar: a quoted string loses its quotes, a plain string stays. */
function parseScalar(text: string): string {
  const value = text.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

/** Read one inline value: a flow sequence or a scalar. */
function parseInline(text: string): YamlValue {
  const value = text.trim();
  if (value.startsWith("[") && value.endsWith("]")) {
    return splitFlowItems(value.slice(1, -1)).map((item) => parseScalar(item));
  }
  return parseScalar(value);
}

/** Split `key: value` at the first colon that ends a key. */
function splitKeyValue(text: string): { key: string; rest: string } | null {
  const index = text.indexOf(":");
  if (index === -1) return null;
  const after = text.slice(index + 1);
  if (after !== "" && !after.startsWith(" ")) return null;
  return { key: text.slice(0, index).trim(), rest: after.trim() };
}

/** Parse the block that starts at `start` and sits at `indent`. */
function parseBlock(lines: YamlLine[], start: number, indent: number): [YamlValue, number] {
  if (start >= lines.length) return ["", start];
  const text = lines[start].text;
  if (text === "-" || text.startsWith("- ")) return parseSequence(lines, start, indent);
  return parseMapping(lines, start, indent);
}

/** Parse a block mapping whose keys sit at `indent`. */
function parseMapping(lines: YamlLine[], start: number, indent: number): [YamlMapping, number] {
  const map: YamlMapping = {};
  let index = start;
  while (index < lines.length && lines[index].indent === indent) {
    const split = splitKeyValue(lines[index].text);
    if (split === null) {
      index += 1;
      continue;
    }
    if (split.rest !== "") {
      if (split.rest === "|" || split.rest === "|-" || split.rest === ">" || split.rest === ">-") {
        const next = index + 1;
        let end = next;
        let blockIndent = -1;
        while (end < lines.length && lines[end].indent > indent) {
          if (blockIndent === -1) blockIndent = lines[end].indent;
          end += 1;
        }
        const bodies: string[] = [];
        for (let line = next; line < end; line += 1) {
          const cut = Math.min(blockIndent, lines[line].indent);
          bodies.push(lines[line].raw.slice(cut));
        }
        const joined = split.rest.startsWith(">") ? bodies.join(" ") : bodies.join("\n");
        map[split.key] = split.rest.endsWith("-") ? joined : `${joined}\n`;
        index = end;
        continue;
      }
      map[split.key] = parseInline(split.rest);
      index += 1;
      continue;
    }
    const next = index + 1;
    if (next < lines.length && lines[next].indent > indent) {
      const [value, consumed] = parseBlock(lines, next, lines[next].indent);
      map[split.key] = value;
      index = consumed;
      continue;
    }
    map[split.key] = "";
    index = next;
  }
  return [map, index];
}

/** Parse a block sequence whose dashes sit at `indent`. */
function parseSequence(lines: YamlLine[], start: number, indent: number): [YamlSequence, number] {
  const items: YamlSequence = [];
  let index = start;
  while (index < lines.length && lines[index].indent === indent) {
    const text = lines[index].text;
    if (text !== "-" && !text.startsWith("- ")) break;
    const afterDash = text.slice(1);
    const spaces = afterDash.length - afterDash.trimStart().length;
    const content = afterDash.trim();
    if (content === "") {
      const next = index + 1;
      if (next < lines.length && lines[next].indent > indent) {
        const [value, consumed] = parseBlock(lines, next, lines[next].indent);
        items.push(value);
        index = consumed;
        continue;
      }
      items.push("");
      index = next;
      continue;
    }
    const contentIndent = indent + 1 + spaces;
    const patched = lines.slice();
    patched[index] = { indent: contentIndent, text: content, raw: content };
    const [value, consumed] = parseBlock(patched, index, contentIndent);
    items.push(value);
    index = consumed;
  }
  return [items, index];
}

/** Parse a YAML text of the supported subset into a value. */
function parseYaml(text: string): YamlValue {
  const lines = yamlLines(text);
  if (lines.length === 0) return {};
  const [value] = parseBlock(lines, 0, lines[0].indent);
  return value;
}

/* ------------------------------------------------------------------ *
 * Readers and typed accessors.
 * ------------------------------------------------------------------ */

/** Read one repository file, or throw a named missing-file error. */
function readRepoFile(path: string, relative: string): string {
  if (!existsSync(path)) throw new Error(`missing file: ${relative}`);
  return readFileSync(path, "utf8");
}

/** Read the action definition, or throw a named missing-file error. */
function readActionYaml(): string {
  return readRepoFile(ACTION_YML, ACTION_REL);
}

/** Read the workflow template, or throw a named missing-file error. */
function readWorkflowYaml(): string {
  return readRepoFile(WORKFLOW_YML, WORKFLOW_REL);
}

/** Read the entrypoint source, or throw a named missing-file error. */
function readEntrySource(): string {
  return readRepoFile(ENTRY_TS, ENTRY_REL);
}

/** Narrow a value to a mapping. */
function asMapping(value: YamlValue | undefined, label: string): YamlMapping {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as YamlMapping;
  throw new Error(`expected a YAML mapping: ${label}`);
}

/** Narrow a value to a sequence. */
function asSequence(value: YamlValue | undefined, label: string): YamlSequence {
  if (Array.isArray(value)) return value;
  throw new Error(`expected a YAML sequence: ${label}`);
}

/** Narrow a value to a string. */
function asString(value: YamlValue | undefined, label: string): string {
  if (typeof value === "string") return value;
  throw new Error(`expected a YAML string: ${label}`);
}

/** Read a mapping of scalars, such as a `with:` or an `env:` block. */
function asStringMap(value: YamlValue | undefined, label: string): Record<string, string> {
  const map = asMapping(value, label);
  const result: Record<string, string> = {};
  for (const key of Object.keys(map)) result[key] = asString(map[key], `${label}.${key}`);
  return result;
}

/** One step of a composite action or of a workflow job. */
interface StepView {
  index: number;
  id: string;
  uses: string;
  run: string;
  with: Record<string, string>;
  env: Record<string, string>;
  shell: string;
  workingDirectory: string;
  condition: string;
}

/** Read the steps of a composite action. */
function actionSteps(action: YamlMapping): StepView[] {
  const runs = asMapping(action["runs"], "runs");
  const steps = asSequence(runs["steps"], "runs.steps");
  return steps.map((raw, index) => {
    const step = asMapping(raw, `runs.steps[${index}]`);
    const view: StepView = {
      index,
      id: typeof step["id"] === "string" ? (step["id"] as string) : "",
      uses: typeof step["uses"] === "string" ? (step["uses"] as string) : "",
      run: typeof step["run"] === "string" ? (step["run"] as string) : "",
      with: step["with"] === undefined ? {} : asStringMap(step["with"], `runs.steps[${index}].with`),
      env: step["env"] === undefined ? {} : asStringMap(step["env"], `runs.steps[${index}].env`),
      shell: typeof step["shell"] === "string" ? (step["shell"] as string) : "",
      workingDirectory:
        typeof step["working-directory"] === "string" ? (step["working-directory"] as string) : "",
      condition: typeof step["if"] === "string" ? (step["if"] as string) : "",
    };
    return view;
  });
}

/** The single job of the workflow template. */
function workflowJob(workflow: YamlMapping): YamlMapping {
  const jobs = asMapping(workflow["jobs"], "jobs");
  const names = Object.keys(jobs);
  if (names.length !== 1) throw new Error(`expected one workflow job, found ${names.length}`);
  return asMapping(jobs[names[0]], `jobs.${names[0]}`);
}

/** The steps of the single workflow job. */
function workflowSteps(workflow: YamlMapping): StepView[] {
  const job = workflowJob(workflow);
  const steps = asSequence(job["steps"], "jobs.<job>.steps");
  return steps.map((raw, index) => {
    const step = asMapping(raw, `jobs.<job>.steps[${index}]`);
    return {
      index,
      id: typeof step["id"] === "string" ? (step["id"] as string) : "",
      uses: typeof step["uses"] === "string" ? (step["uses"] as string) : "",
      run: typeof step["run"] === "string" ? (step["run"] as string) : "",
      with: step["with"] === undefined ? {} : asStringMap(step["with"], `steps[${index}].with`),
      env: step["env"] === undefined ? {} : asStringMap(step["env"], `steps[${index}].env`),
      shell: typeof step["shell"] === "string" ? (step["shell"] as string) : "",
      workingDirectory:
        typeof step["working-directory"] === "string" ? (step["working-directory"] as string) : "",
      condition: typeof step["if"] === "string" ? (step["if"] as string) : "",
    };
  });
}

/** The one step that uses the action, or null. */
function actionCallStep(steps: StepView[]): StepView | null {
  const calls = steps.filter((step) =>
    step.uses.startsWith("bodangren/repo-graph/.github/actions/repo-graph-action@")
  );
  return calls.length === 1 ? calls[0] : null;
}

/** The one step that calls the entrypoint, or null. */
function entrypointStep(steps: StepView[]): StepView | null {
  const calls = steps.filter((step) => step.run.includes("entry.ts"));
  return calls.length === 1 ? calls[0] : null;
}

/** The one step whose script holds a text, or null. */
function runStep(steps: StepView[], needle: string): StepView | null {
  const found = steps.filter((step) => step.run.includes(needle));
  return found.length === 1 ? found[0] : null;
}

/** The one step that builds the Rust binary, or null. */
function buildStep(steps: StepView[]): StepView | null {
  return runStep(steps, "cargo build");
}

/** The one step that writes the binary cache key, or null. */
function keyStep(steps: StepView[]): StepView | null {
  return runStep(steps, "$GITHUB_OUTPUT");
}

/** The cache steps of one action and one cached path. */
function cacheSteps(steps: StepView[], action: "restore" | "save", path: string): StepView[] {
  return steps.filter(
    (step) => step.uses.startsWith(`actions/cache/${action}@`) && step.with["path"] === path
  );
}

/** Require one step, with a named error. */
function one(step: StepView | null | undefined, label: string): StepView {
  if (!step) throw new Error(`missing step: ${label}`);
  return step;
}

/** Every `run:` script of a step list. */
function runScripts(steps: StepView[]): string[] {
  return steps.filter((step) => step.run !== "").map((step) => step.run);
}

/** Match a path against one glob of a tsconfig `include` entry. */
function globMatches(glob: string, path: string): boolean {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const source = escaped
    .replace(/\?/g, "\u0002")
    .split("**/")
    .join("\u0000")
    .replace(/\*\*/g, "\u0001")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, "(?:.*/)?")
    .replace(/\u0001/g, ".*")
    .replace(/\u0002/g, "[^/]");
  return new RegExp(`^${source}$`).test(path);
}

/* ------------------------------------------------------------------ *
 * action.yml contract.
 * ------------------------------------------------------------------ */

describe("action.yml contract", () => {
  it("AC-1 the action file exists at the pinned path and runs a composite action", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    expect(asString(action["name"], "name").length).toBeGreaterThan(0);
    expect(asString(action["description"], "description").length).toBeGreaterThan(0);
    expect(asMapping(action["runs"], "runs")["using"]).toBe("composite");
  });

  it("AC-2 the six inputs exist with required false and the literal defaults", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const inputs = asMapping(action["inputs"], "inputs");
    expect(Object.keys(inputs).sort()).toEqual(INPUT_DEFAULTS.map(([id]) => id).sort());
    for (const [id, fallback] of INPUT_DEFAULTS) {
      const input = asMapping(inputs[id], `inputs.${id}`);
      expect(input["required"]).toBe("false");
      expect(input["default"]).toBe(fallback);
    }
  });

  it("AC-3 the three outputs exist and read the entrypoint step output", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const outputs = asMapping(action["outputs"], "outputs");
    expect(Object.keys(outputs).sort()).toEqual([...OUTPUT_IDS].sort());
    const entry = entrypointStep(actionSteps(action));
    expect(entry).not.toBeNull();
    expect(entry?.id ?? "").not.toBe("");
    for (const id of OUTPUT_IDS) {
      const output = asMapping(outputs[id], `outputs.${id}`);
      expect(output["value"]).toBe(`\${{ steps.${entry?.id}.outputs.${id} }}`);
    }
  });

  it("AC-4 the composite steps build the Rust binary behind its cache, then restore the base database, call the entrypoint, and save", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const steps = actionSteps(action);
    const setupBun = steps.filter((step) => step.uses.startsWith("oven-sh/setup-bun"));
    expect(setupBun.length).toBe(1);
    expect(setupBun[0].with["bun-version"]).toBe(SETUP_BUN_VERSION);
    const order = [
      one(setupBun[0], "setup-bun"),
      one(runStep(steps, "bun install --frozen-lockfile"), "install"),
      one(keyStep(steps), "binary key"),
      one(cacheSteps(steps, "restore", BINARY_DIR)[0], "binary restore"),
      one(buildStep(steps), "build"),
      one(cacheSteps(steps, "save", BINARY_DIR)[0], "binary save"),
      one(cacheSteps(steps, "restore", BASE_DB_PATH)[0], "base database restore"),
      one(entrypointStep(steps), "entrypoint"),
      one(cacheSteps(steps, "save", BASE_DB_PATH)[0], "base database save"),
    ].map((step) => step.index);
    expect(order).toEqual([...order].sort((left, right) => left - right));
    expect(steps.filter((step) => step.uses.startsWith("actions/cache")).length).toBe(4);
    expect(runScripts(steps).filter((script) => script.includes("bun run build"))).toEqual([]);
  });

  it("AC-4b the action uses no third-party action beyond setup-bun and the cache", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const used = actionSteps(action)
      .filter((step) => step.uses !== "")
      .map((step) => step.uses);
    expect([...new Set(used)].sort()).toEqual([
      "actions/cache/restore@v4",
      "actions/cache/save@v4",
      "oven-sh/setup-bun@v2",
    ]);
  });

  it("AC-5 the build runs inside the action directory, the entrypoint receives the working directory, and no run step scans or diffs", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const steps = actionSteps(action);
    expect(one(runStep(steps, "bun install --frozen-lockfile"), "install").workingDirectory).toBe(ACTION_ROOT);
    expect(one(keyStep(steps), "binary key").workingDirectory).toBe(ACTION_ROOT);
    expect(one(buildStep(steps), "build").workingDirectory).toBe(`${ACTION_ROOT}/rust`);
    for (const step of steps) {
      if (/\b(?:cargo|rustup|rustc)\b/.test(step.run)) {
        expect(step.workingDirectory.startsWith(ACTION_ROOT)).toBe(true);
      }
      if (step.uses !== "") expect(step.workingDirectory).toBe("");
    }
    const entry = entrypointStep(steps);
    expect(entry?.env["INPUT_WORKING-DIRECTORY"] ?? "").toContain("inputs.working-directory");
    for (const script of runScripts(steps)) {
      expect(script).not.toMatch(/\bscan\b/);
      expect(script).not.toMatch(/\bdiff\b/);
    }
    expect(steps.filter((step) => step.uses.startsWith("actions/checkout")).length).toBe(0);
  });

  it("AC-6 the cache path, the scan output, and the diff positional are the same base database path", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const steps = actionSteps(action);
    const restore = cacheSteps(steps, "restore", BASE_DB_PATH);
    const save = cacheSteps(steps, "save", BASE_DB_PATH);
    const entry = entrypointStep(steps);
    expect(restore.length).toBe(1);
    expect(save.length).toBe(1);
    expect(entry?.env["REPO_GRAPH_BASE_DB"] ?? "").toBe(BASE_DB_PATH);
    const key = restore[0].with["key"] ?? "";
    expect(key).toContain("runner.os");
    expect(key).toContain("github.event.pull_request.base.sha");
    expect(save[0].with["key"] ?? "").toBe(key);
  });

  it("AC-6c the base database key holds the binary hash, so another binary never reads the database", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const steps = actionSteps(action);
    const id = one(keyStep(steps), "binary key").id;
    expect(id).not.toBe("");
    const hash = `\${{ steps.${id}.outputs.hash }}`;
    const base = one(cacheSteps(steps, "restore", BASE_DB_PATH)[0], "base database restore");
    const binary = one(cacheSteps(steps, "restore", BINARY_DIR)[0], "binary restore");
    expect(base.with["key"]).toContain(hash);
    expect(binary.with["key"]).toContain(hash);
    expect(binary.with["key"]).not.toBe(base.with["key"]);
    for (const step of steps) expect(step.with["restore-keys"]).toBeUndefined();
  });

  it("AC-6f the base database key holds a hash of working-directory, which reaches the key step in its environment", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const steps = actionSteps(action);
    const key = one(keyStep(steps), "binary key");
    expect(key.env["WORKING_DIRECTORY"]).toBe("${{ inputs.working-directory }}");
    const hash = `\${{ steps.${key.id}.outputs.directory }}`;
    const base = one(cacheSteps(steps, "restore", BASE_DB_PATH)[0], "base database restore");
    const binary = one(cacheSteps(steps, "restore", BINARY_DIR)[0], "binary restore");
    expect(base.with["key"]).toContain(hash);
    expect(binary.with["key"]).not.toContain(hash);
  });

  it("AC-6d the build and the binary save run only on a binary cache miss, and the entrypoint runs the cached path", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const steps = actionSteps(action);
    const restore = one(cacheSteps(steps, "restore", BINARY_DIR)[0], "binary restore");
    const save = one(cacheSteps(steps, "save", BINARY_DIR)[0], "binary save");
    const build = one(buildStep(steps), "build");
    const miss = `steps.${restore.id}.outputs.cache-hit != 'true'`;
    expect(restore.id).not.toBe("");
    expect(build.condition).toBe(miss);
    expect(save.condition).toBe(miss);
    expect(save.with["key"]).toBe(restore.with["key"] ?? "");
    expect(build.env["BINARY_DIR"]).toBe(BINARY_DIR);
    expect(build.run).toContain('"$BINARY_DIR/repo-graph"');
    expect(entrypointStep(steps)?.env["REPO_GRAPH_BINARY"]).toBe(BINARY_PATH);
  });

  it("AC-6e the build pins an exact toolchain that satisfies rust-version, and builds in release mode from the lock", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const build = one(buildStep(actionSteps(action)), "build");
    const manifest = readRepoFile(join(REPO_ROOT, "rust", "Cargo.toml"), "rust/Cargo.toml");
    const required = /^rust-version\s*=\s*"([0-9]+\.[0-9]+)"/m.exec(manifest)?.[1] ?? "";
    expect(required).not.toBe("");
    expect(build.env["RUSTUP_TOOLCHAIN"]).toBe(`${required}.0`);
    expect(build.run).toContain('rustup toolchain install "$RUSTUP_TOOLCHAIN"');
    expect(build.run).toContain('rustup run "$RUSTUP_TOOLCHAIN" cargo build --release --locked');
  });

  it("AC-6b the entrypoint receives the event base sha as INPUT_BASE-REF (PA2)", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const entry = entrypointStep(actionSteps(action));
    expect(entry?.env["INPUT_BASE-REF"] ?? "").not.toBe("");
    const workflow = asMapping(parseYaml(readWorkflowYaml()), "workflow.yml");
    const call = actionCallStep(workflowSteps(workflow));
    const fromAction = (entry?.env["INPUT_BASE-REF"] ?? "") === "${{ github.event.pull_request.base.sha }}";
    const fromWorkflow =
      call !== null && (call.with["base-ref"] ?? "") === "${{ github.event.pull_request.base.sha }}";
    expect(fromAction || fromWorkflow).toBe(true);
  });

  it("AC-8 the action holds no secret, and the fork guard reads the head repository of the event", () => {
    const actionText = readActionYaml();
    const workflowText = readWorkflowYaml();
    expect(actionText).not.toContain("secrets.");
    expect(workflowText).not.toContain("secrets.");
    expect(readEntrySource()).toContain("full_name");
  });

  it("AC-9 every run step uses bash, and no expression or pull-request title reaches a run script", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const workflow = asMapping(parseYaml(readWorkflowYaml()), "workflow.yml");
    for (const step of [...actionSteps(action), ...workflowSteps(workflow)]) {
      if (step.run === "") continue;
      expect(step.shell).toBe("bash");
      expect(step.run).not.toContain("${{");
      expect(step.run).not.toContain("pull_request.title");
    }
  });

  it("AC-10 the report cap is 60000 and the action and the workflow hold no second cap", () => {
    const report = readRepoFile(REPORT_MODULE, "graphing-tools/action-report.ts");
    expect(report).toMatch(/const\s+[A-Z0-9_]+\s*=\s*60000\b/);
    expect(readActionYaml()).not.toMatch(/\b\d{5,6}\b/);
    expect(readWorkflowYaml()).not.toMatch(/\b\d{5,6}\b/);
  });
});

/* ------------------------------------------------------------------ *
 * Workflow template contract.
 * ------------------------------------------------------------------ */

describe("workflow template contract", () => {
  it("AC-7 the workflow triggers on pull_request opened and synchronize with exact permissions, the timeout, and the memory limit", () => {
    const workflow = asMapping(parseYaml(readWorkflowYaml()), "workflow.yml");
    const on = asMapping(workflow["on"], "on");
    expect(Object.keys(on)).toEqual(["pull_request"]);
    const pullRequest = asMapping(on["pull_request"], "on.pull_request");
    expect(asSequence(pullRequest["types"], "on.pull_request.types")).toEqual(["opened", "synchronize"]);
    const permissions = asMapping(workflow["permissions"], "permissions");
    expect(Object.keys(permissions).sort()).toEqual(["contents", "pull-requests"]);
    expect(permissions["contents"]).toBe("read");
    expect(permissions["pull-requests"]).toBe("write");
    const job = workflowJob(workflow);
    expect(job["timeout-minutes"]).toBe("10");
    const memory = memoryValues(workflow);
    expect(memory.length).toBeGreaterThan(0);
    for (const value of memory) expect(value).toBe("4096");
  });

  it("AC-8 the workflow holds no pull_request_target, no secret, and one action call with the workflow token", () => {
    const workflowText = readWorkflowYaml();
    expect(workflowText).not.toContain("pull_request_target");
    const workflow = asMapping(parseYaml(workflowText), "workflow.yml");
    const steps = workflowSteps(workflow);
    const calls = steps.filter((step) =>
      step.uses.startsWith("bodangren/repo-graph/.github/actions/repo-graph-action@")
    );
    expect(calls.length).toBe(1);
    expect((calls[0].uses.split("@")[1] ?? "").length).toBeGreaterThan(0);
    expect(calls[0].with["github-token"] ?? "").toBe("${{ github.token }}");
  });

  it("AC-8b the workflow checks out the pull-request head and never the base", () => {
    const workflow = asMapping(parseYaml(readWorkflowYaml()), "workflow.yml");
    const steps = workflowSteps(workflow);
    const checkouts = steps.filter((step) => step.uses.startsWith("actions/checkout"));
    expect(checkouts.length).toBe(1);
    expect(checkouts[0].with["fetch-depth"]).toBe("0");
    expect(checkouts[0].with["ref"] ?? "").toBe("${{ github.event.pull_request.head.sha }}");
    for (const step of steps) {
      expect(step.with["ref"] ?? "").not.toContain("base.sha");
    }
  });
});

describe("self-test workflow contract", () => {
  const SELF_TEST_REL = ".github/workflows/action-self-test.yml";
  const selfTest = () =>
    asMapping(parseYaml(readRepoFile(join(REPO_ROOT, SELF_TEST_REL), SELF_TEST_REL)), "action-self-test.yml");

  it("AC-19 the template job does not run in this repository, where its placeholder cannot resolve", () => {
    const workflow = asMapping(parseYaml(readWorkflowYaml()), "workflow.yml");
    expect(workflowJob(workflow)["if"]).toBe("github.repository != 'bodangren/repo-graph'");
  });

  it("AC-19b this repository runs the action from the pull-request head with the template permissions", () => {
    const workflow = selfTest();
    expect(Object.keys(asMapping(workflow["on"], "on"))).toEqual(["pull_request"]);
    expect(workflow["permissions"]).toEqual(asMapping(parseYaml(readWorkflowYaml()), "workflow.yml")["permissions"]);
    expect(workflowJob(workflow)["if"]).toBe("github.repository == 'bodangren/repo-graph'");
    const steps = workflowSteps(workflow);
    expect(steps.map((step) => step.uses)).toEqual(["actions/checkout@v4", "./.github/actions/repo-graph-action"]);
    expect(steps[0].with["persist-credentials"]).toBe("false");
    expect(steps[0].with["fetch-depth"]).toBe("0");
  });
});

/* ------------------------------------------------------------------ *
 * Wiring contract.
 * ------------------------------------------------------------------ */

describe("wiring contract", () => {
  it("AC-11 the tsconfig include, the lint script, and the entrypoint import cover the entrypoint", () => {
    const tsconfig = JSON.parse(readRepoFile(join(REPO_ROOT, "tsconfig.json"), "tsconfig.json")) as {
      include?: string[];
    };
    const include = tsconfig.include ?? [];
    if (!include.some((entry) => globMatches(entry, ENTRY_REL))) {
      throw new Error(`missing tsconfig include for the entrypoint: ${ENTRY_REL}`);
    }
    const pkg = JSON.parse(readRepoFile(join(REPO_ROOT, "package.json"), "package.json")) as {
      scripts?: Record<string, string>;
    };
    if (!(pkg.scripts?.["lint"] ?? "").includes(".github/actions/repo-graph-action")) {
      throw new Error("missing lint coverage for the entrypoint: .github/actions/repo-graph-action");
    }
    const source = readEntrySource();
    const specifiers = [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
    const runImports = specifiers.filter((specifier) =>
      specifier.startsWith(".") && specifier.replace(/\\/g, "/").endsWith("action-run")
    );
    if (runImports.length === 0) {
      throw new Error("the entrypoint imports no run module");
    }
    for (const specifier of runImports) {
      const resolved = join(ACTION_DIR, specifier);
      if (!existsSync(`${resolved}.ts`) && !existsSync(join(resolved, "index.ts"))) {
        throw new Error(`missing module for the entrypoint import: ${specifier}`);
      }
    }
  });

  it("AC-12 @actions/core is a runtime dependency of the package, the lock, and the entrypoint", () => {
    const pkg = JSON.parse(readRepoFile(join(REPO_ROOT, "package.json"), "package.json")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const dependencies = Object.keys(pkg.dependencies ?? {});
    const devDependencies = Object.keys(pkg.devDependencies ?? {});
    if (!dependencies.includes("@actions/core")) {
      throw new Error("missing runtime dependency: @actions/core");
    }
    if (devDependencies.includes("@actions/core")) {
      throw new Error("wrong dependency kind: @actions/core sits in devDependencies");
    }
    if (!readRepoFile(join(REPO_ROOT, "bun.lock"), "bun.lock").includes('"@actions/core"')) {
      throw new Error("missing lock entry: @actions/core");
    }
    if (!/from\s+"@actions\/core"/.test(readEntrySource())) {
      throw new Error("missing import: @actions/core");
    }
  });
});

/* ------------------------------------------------------------------ *
 * Phase 3 fix round contract (AC-13 to AC-19).
 * ------------------------------------------------------------------ */

describe("phase 3 fix round contract", () => {
  it("AC-13 the base database save runs only on a cache miss, conditional on the restore step cache-hit output", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const steps = actionSteps(action);
    const restore = cacheSteps(steps, "restore", BASE_DB_PATH);
    const save = cacheSteps(steps, "save", BASE_DB_PATH);
    expect(restore.length).toBe(1);
    expect(save.length).toBe(1);
    expect(restore[0].id).not.toBe("");
    expect(save[0].condition).toContain(`steps.${restore[0].id}.outputs.cache-hit`);
    expect(save[0].condition).toContain("!=");
    expect(save[0].condition).toContain("'true'");
  });

  it("AC-14 the entrypoint step runs from the action path, so bun reads the action bunfig and not the pull-request tree", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const entry = entrypointStep(actionSteps(action));
    expect(entry).not.toBeNull();
    expect(entry?.workingDirectory).toBe("${{ github.action_path }}");
  });

  it("AC-15 the workflow checkout keeps no credentials, so the pull-request tree holds no token", () => {
    const workflow = asMapping(parseYaml(readWorkflowYaml()), "workflow.yml");
    const checkouts = workflowSteps(workflow).filter((step) => step.uses.startsWith("actions/checkout"));
    expect(checkouts.length).toBe(1);
    expect(checkouts[0].with["persist-credentials"]).toBe("false");
  });

  it("AC-16 the action stops on a Windows runner before any other step", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const first = one(actionSteps(action)[0], "first step");
    expect(first.condition).toBe("runner.os == 'Windows'");
    expect(first.run).toContain("::error::");
    expect(first.run).toContain("exit 1");
  });

  it("AC-17 the workflow comments explain the <sha> placeholder, the default token, and the fork note", () => {
    const text = readWorkflowYaml();
    const comments = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("#"));
    expect(comments.some((line) => /replace/i.test(line) && line.includes("<sha>"))).toBe(true);
    expect(comments.some((line) => /fork/i.test(line))).toBe(true);
    expect(text).toContain("${{ github.token }}");
  });

  it("AC-18 the action text names the unknown output sentinel and the default workflow token", () => {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const outputs = asMapping(action["outputs"], "outputs");
    const nodes = asMapping(outputs["nodes-changed"], "outputs.nodes-changed");
    const edges = asMapping(outputs["edges-changed"], "outputs.edges-changed");
    expect(asString(nodes["description"], "outputs.nodes-changed.description")).toContain("unknown");
    expect(asString(edges["description"], "outputs.edges-changed.description")).toContain("unknown");
    const inputs = asMapping(action["inputs"], "inputs");
    const token = asMapping(inputs["github-token"], "inputs.github-token");
    const description = asString(token["description"], "inputs.github-token.description");
    expect(description).toMatch(/default/i);
    expect(description).toMatch(/workflow token/i);
    expect(description).toMatch(/personal/i);
  });

  it("AC-19 the action runs no compiled Bun binary", () => {
    const text = readActionYaml();
    expect(text).not.toContain("bun run build");
    expect(text).not.toContain("bun build");
    expect(text).not.toContain("graphing-tools/repo-graph.ts");
  });
});

/* ------------------------------------------------------------------ *
 * Binary key and build scripts, run for real against stub tools.
 * ------------------------------------------------------------------ */

/** A throwaway copy of the parts of the action root that the scripts read. */
function fakeActionRoot(): { root: string; bin: string; temp: string } {
  const dir = mkdtempSync(join(tmpdir(), "rg-action-key-"));
  const root = join(dir, "action");
  const bin = join(dir, "stubs");
  const temp = join(dir, "temp");
  const files: Record<string, string> = {
    "rust/Cargo.toml": "[package]\n",
    "rust/Cargo.lock": "version = 4\n",
    "rust/src/main.rs": "fn main() {}\n",
    "rust/vendor/lib/sqlite3.c": "int a;\n",
    "rust/target/release/stale": "old\n",
    ".github/actions/repo-graph-action/action.yml": "name: repo-graph\n",
  };
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), body);
  }
  mkdirSync(bin, { recursive: true });
  mkdirSync(temp, { recursive: true });
  return { root, bin, temp };
}

/** Write one stub executable. */
function stub(bin: string, name: string, body: string): void {
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
}

/** Run one `run:` script of the action the way the runner runs a bash step. */
function runActionScript(
  script: string,
  cwd: string,
  env: Record<string, string>
): { status: number | null; stderr: string } {
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30000,
  });
  return { status: result.status, stderr: result.stderr ?? "" };
}

describe("binary key and build scripts", () => {
  /** The `hash` output of the key step for one fake action root. */
  function hashOf(fake: ReturnType<typeof fakeActionRoot>, extra: Record<string, string> = {}): string {
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const step = one(keyStep(actionSteps(action)), "binary key");
    stub(fake.bin, "cc", 'echo "cc ${FAKE_CC_VERSION:-13}"');
    const output = join(fake.temp, "output");
    writeFileSync(output, "");
    const result = runActionScript(step.run, fake.root, {
      PATH: `${fake.bin}:${process.env.PATH ?? ""}`,
      GITHUB_OUTPUT: output,
      RUNNER_OS: "Linux",
      RUNNER_TEMP: fake.temp,
      RUNNER_ARCH: "X64",
      ImageOS: "ubuntu24",
      WORKING_DIRECTORY: ".",
      ...extra,
    });
    if (result.status !== 0) throw new Error(`the key script failed: ${result.stderr}`);
    const hash = /^hash=([0-9a-f]{64})$/m.exec(readFileSync(output, "utf8"))?.[1];
    if (!hash) throw new Error("the key step writes no hash output");
    return hash;
  }

  it("KEY-1 the hash is stable and ignores the target directory", () => {
    const fake = fakeActionRoot();
    const first = hashOf(fake);
    writeFileSync(join(fake.root, "rust/target/release/stale"), "new\n");
    expect(hashOf(fake)).toBe(first);
    expect(hashOf(fakeActionRoot())).toBe(first);
  });

  it("KEY-2 the hash changes with every build input", () => {
    const fake = fakeActionRoot();
    const seen = new Set([hashOf(fake)]);
    const expectNew = (hash: string): void => {
      expect(seen.has(hash)).toBe(false);
      seen.add(hash);
    };
    for (const name of [
      "rust/Cargo.toml",
      "rust/Cargo.lock",
      "rust/src/main.rs",
      "rust/vendor/lib/sqlite3.c",
      ".github/actions/repo-graph-action/action.yml",
    ]) {
      writeFileSync(join(fake.root, name), "changed\n");
      expectNew(hashOf(fake));
    }
    writeFileSync(join(fake.root, "rust/src/added.rs"), "\n");
    expectNew(hashOf(fake));
    mkdirSync(join(fake.root, ".cargo"));
    writeFileSync(join(fake.root, ".cargo/config.toml"), "[build]\n");
    expectNew(hashOf(fake));
    renameSync(join(fake.root, "rust/src/added.rs"), join(fake.root, "rust/src/renamed.rs"));
    expectNew(hashOf(fake));
    expectNew(hashOf(fake, { RUNNER_ARCH: "ARM64" }));
    expectNew(hashOf(fake, { ImageOS: "ubuntu22" }));
    expectNew(hashOf(fake, { FAKE_CC_VERSION: "14" }));
    expectNew(hashOf(fake, { RUSTFLAGS: "-C target-cpu=native" }));
    expectNew(hashOf(fake, { LIBSQLITE3_FLAGS: "SQLITE_OMIT_JSON" }));
    expectNew(hashOf(fake, { TARGET_CFLAGS: "-O1" }));
  });

  /** The `directory` output of the key step, and the directory in which the step ran. */
  function directoryHashOf(workingDirectory: string): { hash: string; root: string } {
    const fake = fakeActionRoot();
    hashOf(fake, { WORKING_DIRECTORY: workingDirectory });
    const output = readFileSync(join(fake.temp, "output"), "utf8");
    const hash = /^directory=([0-9a-f]{64})$/m.exec(output)?.[1];
    if (!hash) throw new Error("the key step writes no directory output");
    expect(output.trim().split("\n").length).toBe(2);
    return { hash, root: fake.root };
  }

  it("KEY-3 the directory hash follows working-directory, and the binary hash does not", () => {
    expect(directoryHashOf("web").hash).toBe(directoryHashOf("web").hash);
    expect(directoryHashOf("api").hash).not.toBe(directoryHashOf("web").hash);
    const fake = fakeActionRoot();
    expect(hashOf(fake, { WORKING_DIRECTORY: "web" })).toBe(hashOf(fake, { WORKING_DIRECTORY: "api" }));
  });

  it("KEY-4 a hostile working-directory is only hashed", () => {
    const value = `x"; touch quoted; "$(touch substituted)\n\`touch backquoted\`\nhash=0`;
    const { root } = directoryHashOf(value);
    for (const name of ["quoted", "substituted", "backquoted"]) {
      expect(existsSync(join(root, name))).toBe(false);
    }
  });

  it("KEY-5 the key step removes the base database that an earlier use of the action left in the job", () => {
    const fake = fakeActionRoot();
    const database = join(fake.temp, "repo-graph/base.db");
    mkdirSync(dirname(database), { recursive: true });
    writeFileSync(database, "the database of another directory\n");
    hashOf(fake);
    expect(existsSync(database)).toBe(false);
  });

  it("BUILD-1 the build installs the pinned toolchain, builds in the action's rust directory, and copies the binary", () => {
    const fake = fakeActionRoot();
    const action = asMapping(parseYaml(readActionYaml()), "action.yml");
    const step = one(buildStep(actionSteps(action)), "build");
    const log = join(fake.temp, "log");
    stub(
      fake.bin,
      "rustup",
      [
        'echo "$PWD|${CARGO_BUILD_TARGET:-unset}|$*" >> "$STUB_LOG"',
        'if [ "$1" = run ]; then',
        '  mkdir -p "$BUILD_DIR/release"',
        '  echo built > "$BUILD_DIR/release/repo-graph"',
        "fi",
      ].join("\n")
    );
    const cwd = join(fake.root, "rust");
    const binaryDir = join(fake.temp, "bin with space");
    const buildDir = join(fake.temp, "target with space");
    const result = runActionScript(step.run, cwd, {
      PATH: `${fake.bin}:${process.env.PATH ?? ""}`,
      STUB_LOG: log,
      RUSTUP_TOOLCHAIN: "1.94.0",
      BINARY_DIR: binaryDir,
      BUILD_DIR: buildDir,
      CARGO_BUILD_TARGET: "wasm32-unknown-unknown",
    });
    expect(result.status).toBe(0);
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
      `${cwd}|unset|toolchain install 1.94.0 --profile minimal --no-self-update`,
      `${cwd}|unset|run 1.94.0 cargo build --release --locked --target-dir ${buildDir}`,
    ]);
    expect(readFileSync(join(binaryDir, "repo-graph"), "utf8")).toBe("built\n");
  });
});

/* ------------------------------------------------------------------ *
 * Entrypoint contract.
 * ------------------------------------------------------------------ */

/** One pull-request comment as the entrypoint client maps it. */
interface CommentRow {
  id: number;
  body: string;
  user?: { login: string; type: string };
}

/** One process result as the entrypoint runner returns it. */
interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** The options that the exported process runner accepts. */
interface ProcessOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

/** One fetch result as the entrypoint client reads it. */
interface FetchResult {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/** The options that the entrypoint builds its run dependencies from. */
interface EntryOptions {
  env: Record<string, string | undefined>;
  event: unknown;
  exec: (argv: string[], opts: { cwd: string }) => Promise<CliResult>;
  fetchImpl: (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string }
  ) => Promise<FetchResult>;
  append: (path: string, text: string) => void;
  setFailed: (message: string) => void;
  repoRoot: string;
}

/** The run dependencies that the entrypoint hands to the run module. */
interface RunDepsShape {
  env: Record<string, string | undefined>;
  event: { repository: string; headRepoFullName: string; baseSha: string; headSha: string };
  client: {
    listComments(opts: { per_page: number; page: number }): Promise<CommentRow[]>;
    createComment(body: string): Promise<CommentRow>;
    updateComment(id: number, body: string): Promise<CommentRow>;
  };
  runCli: (argv: string[], opts: { cwd: string }) => Promise<CliResult>;
  readFile: (path: string) => Promise<string>;
  baseDbExists: boolean;
  baseDbPath: string;
  binaryPath: string;
  setFailed: (message: string) => void;
  writeSummary: (text: string) => void | Promise<void>;
}

/** The entrypoint exports that the contract pins. */
interface EntryModule {
  escapeCoreText: (text: string) => string;
  createRunDeps: (options: EntryOptions) => RunDepsShape;
  runProcess: (command: string, args: string[], options?: ProcessOptions) => Promise<CliResult>;
  main: () => Promise<void>;
}

/** Load the not-yet-existing entrypoint, or throw a named missing-module error. */
async function loadEntry(): Promise<EntryModule> {
  try {
    return (await import("./" + "../.github/actions/repo-graph-action/entry")) as EntryModule;
  } catch {
    throw new Error("missing module: .github/actions/repo-graph-action/entry.ts");
  }
}

/** The default entrypoint options; every test overrides what it needs. */
function entryOptions(overrides: Partial<EntryOptions> = {}): EntryOptions {
  const base: EntryOptions = {
    env: { "INPUT_BASE-REF": "a".repeat(40), GITHUB_REPOSITORY: "owner/repo" },
    event: {
      repository: { full_name: "owner/repo" },
      pull_request: {
        number: 7,
        base: { sha: "b".repeat(40) },
        head: { sha: "c".repeat(40), repo: { full_name: "owner/repo" } },
      },
    },
    exec: async () => ({ code: 0, stdout: "", stderr: "" }),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [] }),
    append: () => undefined,
    setFailed: () => undefined,
    repoRoot: "/workspace/project",
  };
  return { ...base, ...overrides, env: { ...base.env, ...(overrides.env ?? {}) } };
}

/** The runner environment for one spawned entrypoint process. */
function entryChildEnv(
  workspace: string,
  overrides: Record<string, string | undefined> = {}
): Record<string, string | undefined> {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    GITHUB_REPOSITORY: "owner/repo",
    GITHUB_WORKSPACE: workspace,
    "INPUT_COMMENT-ON-PR": "false",
    ...overrides,
  };
}

/** Run the real entrypoint as a child and return its exit code and combined output. */
function spawnEntry(
  env: Record<string, string | undefined>,
  cwd: string
): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [ENTRY_TS], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30000,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

/** The stack-frame shape that a caught entrypoint error must never print. */
const RAW_STACK = /\n\s+at .+:\d+:\d+/;

/** Every `REPO_GRAPH_MAX_RSS_MB` value of the workflow, the job, and the steps. */
function memoryValues(workflow: YamlMapping): string[] {
  const values: string[] = [];
  const collect = (value: YamlValue | undefined, label: string): void => {
    if (value === undefined) return;
    const map = asMapping(value, label);
    const memory = map["REPO_GRAPH_MAX_RSS_MB"];
    if (memory !== undefined) values.push(asString(memory, `${label}.REPO_GRAPH_MAX_RSS_MB`));
  };
  collect(workflow["env"], "env");
  const job = workflowJob(workflow);
  collect(job["env"], "jobs.<job>.env");
  for (const step of workflowSteps(workflow)) collect(step.env, `steps[${step.index}].env`);
  return values;
}

describe("entrypoint contract", () => {
  it("EN-1 the entrypoint exports escapeCoreText and createRunDeps", async () => {
    const entry = await loadEntry();
    expect(typeof entry.escapeCoreText).toBe("function");
    expect(typeof entry.createRunDeps).toBe("function");
  });

  it("EN-2 escapeCoreText escapes CR, LF, and the workflow command separator", async () => {
    const { escapeCoreText } = await loadEntry();
    expect(escapeCoreText("plain text")).toBe("plain text");
    expect(escapeCoreText("a\rb")).toBe("a%0Db");
    expect(escapeCoreText("a\nb")).toBe("a%0Ab");
    expect(escapeCoreText("a\r\nb")).toBe("a%0D%0Ab");
    expect(escapeCoreText("a::b")).toBe("a%3A%3Ab");
    expect(escapeCoreText("::set-output name=x::")).toBe("%3A%3Aset-output name=x%3A%3A");
  });

  it("EN-3 the working directory resolves against the repository root and never leaves it", async () => {
    const { createRunDeps } = await loadEntry();
    const repoRoot = "/workspace/project";
    const root = createRunDeps(entryOptions({ repoRoot }));
    expect(root.env["INPUT_WORKING-DIRECTORY"]).toBe(repoRoot);
    const nested = createRunDeps(entryOptions({ repoRoot, env: { "INPUT_WORKING-DIRECTORY": "apps/x" } }));
    expect(nested.env["INPUT_WORKING-DIRECTORY"]).toBe("/workspace/project/apps/x");
    expect(() =>
      createRunDeps(entryOptions({ repoRoot, env: { "INPUT_WORKING-DIRECTORY": "../outside" } }))
    ).toThrow();
  });

  it("EN-4 the CLI runner dispatches git, bun, and the binary and returns the exit code, stdout, and stderr", async () => {
    const { createRunDeps } = await loadEntry();
    const calls: Array<{ argv: string[]; cwd: string }> = [];
    const exec = async (argv: string[], opts: { cwd: string }): Promise<CliResult> => {
      calls.push({ argv, cwd: opts.cwd });
      return { code: 7, stdout: "out", stderr: "err" };
    };
    const deps = createRunDeps(entryOptions({ exec }));
    const argvs = [
      ["git", "checkout", "--detach", "abc"],
      ["bun", "install"],
      ["/action/bin/repo-graph", "scan", ".", "/db"],
    ];
    for (const argv of argvs) {
      const result = await deps.runCli(argv, { cwd: "/workspace/project" });
      expect(result).toEqual({ code: 7, stdout: "out", stderr: "err" });
    }
    expect(calls.length).toBe(3);
    expect(calls[0].argv[0]).toBe("git");
    expect(calls[1].argv[0]).toBe("bun");
    expect(calls[2].argv[0]).toBe("/action/bin/repo-graph");
    expect(calls[0].cwd).toBe("/workspace/project");
  });

  it("EN-5 the GitHub client lists with per_page 100 and maps each comment to id, body, and user", async () => {
    const { createRunDeps } = await loadEntry();
    const requests: Array<{ url: string; init: { method: string; headers: Record<string, string> } }> = [];
    const fetchImpl = async (
      url: string,
      init: { method: string; headers: Record<string, string>; body?: string }
    ): Promise<FetchResult> => {
      requests.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => [
          { id: 42, body: "<!-- repo-graph-impact --> body", user: { login: "github-actions[bot]", type: "Bot" } },
        ],
      };
    };
    const deps = createRunDeps(
      entryOptions({ fetchImpl, env: { "INPUT_GITHUB-TOKEN": "token-value" } })
    );
    const comments = await deps.client.listComments({ per_page: 100, page: 1 });
    expect(requests.length).toBe(1);
    expect(requests[0].url).toContain("per_page=100");
    expect(requests[0].url).toContain("page=1");
    expect(JSON.stringify(requests[0].init.headers)).toContain("token-value");
    expect(comments.length).toBe(1);
    expect(comments[0].id).toBe(42);
    expect(comments[0].body).toBe("<!-- repo-graph-impact --> body");
    expect(comments[0].user?.login).toBe("github-actions[bot]");
    expect(comments[0].user?.type).toBe("Bot");
  });

  it("EN-6 the summary writer writes to GITHUB_STEP_SUMMARY and stays quiet without it", async () => {
    const { createRunDeps } = await loadEntry();
    const writes: Array<{ path: string; text: string }> = [];
    const append = (path: string, text: string): void => {
      writes.push({ path, text });
    };
    const deps = createRunDeps(
      entryOptions({ append, env: { GITHUB_STEP_SUMMARY: "/runner/summary.md" } })
    );
    await deps.writeSummary("the report");
    expect(writes.length).toBe(1);
    expect(writes[0].path).toBe("/runner/summary.md");
    expect(writes[0].text).toBe("the report");
    const quiet = createRunDeps(entryOptions({ append }));
    await quiet.writeSummary("no summary path");
    expect(writes.length).toBe(1);
  });

  it("EN-7 setFailed passes the raw text to the failure callback and writes the escaped text to the job summary (C5)", async () => {
    const { createRunDeps } = await loadEntry();
    const failures: string[] = [];
    const writes: Array<{ path: string; text: string }> = [];
    const deps = createRunDeps(
      entryOptions({
        setFailed: (message: string): void => {
          failures.push(message);
        },
        append: (path: string, text: string): void => {
          writes.push({ path, text });
        },
        env: { GITHUB_STEP_SUMMARY: "/runner/summary.md" },
      })
    );
    deps.setFailed("boom\r\n::set-output name=x::");
    expect(failures.length).toBe(1);
    expect(failures[0]).toBe("boom\r\n::set-output name=x::");
    expect(writes.length).toBe(1);
    expect(writes[0].path).toBe("/runner/summary.md");
    expect(writes[0].text).toBe("boom%0D%0A%3A%3Aset-output name=x%3A%3A");
  });

  it("EN-8 the entrypoint maps the event facts and the fork head repository", async () => {
    const { createRunDeps } = await loadEntry();
    const deps = createRunDeps(
      entryOptions({
        event: {
          repository: { full_name: "owner/repo" },
          pull_request: {
            base: { sha: "b".repeat(40) },
            head: { sha: "c".repeat(40), repo: { full_name: "fork/repo" } },
          },
        },
      })
    );
    expect(deps.event.repository).toBe("owner/repo");
    expect(deps.event.headRepoFullName).toBe("fork/repo");
    expect(deps.event.baseSha).toBe("b".repeat(40));
    expect(deps.event.headSha).toBe("c".repeat(40));
  });

  it("EN-9 the base database path, its existence, and the binary path come from the environment", async () => {
    const { createRunDeps } = await loadEntry();
    const dir = mkdtempSync(join(tmpdir(), "rg-action-"));
    const dbPath = join(dir, "base.db");
    writeFileSync(dbPath, "db");
    const deps = createRunDeps(
      entryOptions({ env: { REPO_GRAPH_BASE_DB: dbPath, REPO_GRAPH_BINARY: "/action/bin/repo-graph" } })
    );
    expect(deps.baseDbPath).toBe(dbPath);
    expect(deps.baseDbExists).toBe(true);
    expect(deps.binaryPath).toBe("/action/bin/repo-graph");
    const missing = createRunDeps(entryOptions({ env: { REPO_GRAPH_BASE_DB: join(dir, "missing.db") } }));
    expect(missing.baseDbExists).toBe(false);
  });

  it("EN-10 runProcess returns the exit code, stdout, and stderr of a real child", async () => {
    const entry = await loadEntry();
    expect(typeof entry.runProcess).toBe("function");
    const cwd = mkdtempSync(join(tmpdir(), "rg-action-proc-"));
    const result = await entry.runProcess(
      process.execPath,
      ["-e", 'console.log("OUT-LINE"); console.error("ERR-LINE"); process.exit(3);'],
      { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME } }
    );
    expect(result.code).toBe(3);
    expect(result.stdout).toContain("OUT-LINE");
    expect(result.stderr).toContain("ERR-LINE");
  });

  it("EN-11 runProcess scrubs the token and every TOKEN variable but keeps PATH, HOME, and REPO_GRAPH_MAX_RSS_MB", async () => {
    const entry = await loadEntry();
    expect(typeof entry.runProcess).toBe("function");
    const cwd = mkdtempSync(join(tmpdir(), "rg-action-proc-"));
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      REPO_GRAPH_MAX_RSS_MB: "4096",
      SAFE_VARIABLE: "kept",
      "INPUT_GITHUB-TOKEN": "secret-input",
      GITHUB_TOKEN: "secret-gh",
      MY_TOKEN: "secret-my",
    };
    const result = await entry.runProcess(
      process.execPath,
      ["-e", "process.stdout.write(JSON.stringify(process.env));"],
      { cwd, env }
    );
    const childEnv = JSON.parse(result.stdout) as Record<string, string>;
    expect(childEnv["INPUT_GITHUB-TOKEN"]).toBeUndefined();
    expect(childEnv["GITHUB_TOKEN"]).toBeUndefined();
    expect(childEnv["MY_TOKEN"]).toBeUndefined();
    expect(childEnv["PATH"]).toBe(env.PATH ?? "");
    expect(childEnv["HOME"]).toBe(env.HOME ?? "");
    expect(childEnv["REPO_GRAPH_MAX_RSS_MB"]).toBe("4096");
    expect(childEnv["SAFE_VARIABLE"]).toBe("kept");
  });

  it("EN-12 main catches every throw, names the cause, exits 2 for usage and 4 for runtime, and prints no raw stack", async () => {
    const entry = await loadEntry();
    expect(typeof entry.main).toBe("function");
    const dir = mkdtempSync(join(tmpdir(), "rg-action-main-"));
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });

    const unset = spawnEntry(entryChildEnv(workspace), dir);
    expect(unset.status).toBe(2);
    expect(unset.output).toContain("::error::");
    expect(unset.output).toMatch(/Usage: base-ref/);
    expect(unset.output).not.toMatch(RAW_STACK);

    const missing = spawnEntry(
      entryChildEnv(workspace, { GITHUB_EVENT_PATH: join(dir, "missing-event.json") }),
      dir
    );
    expect(missing.status).toBe(2);
    expect(missing.output).toContain("::error::");
    expect(missing.output).toMatch(/event/i);
    expect(missing.output).not.toMatch(RAW_STACK);

    const badEvent = join(dir, "bad-event.json");
    writeFileSync(badEvent, "{ not json", "utf8");
    const corrupt = spawnEntry(entryChildEnv(workspace, { GITHUB_EVENT_PATH: badEvent }), dir);
    expect(corrupt.status).toBe(4);
    expect(corrupt.output).toContain("::error::");
    expect(corrupt.output).toMatch(/event|JSON/i);
    expect(corrupt.output).not.toMatch(RAW_STACK);

    const escape = spawnEntry(
      entryChildEnv(workspace, { "INPUT_WORKING-DIRECTORY": "../outside" }),
      dir
    );
    expect(escape.status).toBe(2);
    expect(escape.output).toContain("::error::");
    expect(escape.output).toMatch(/working-directory/i);
    expect(escape.output).not.toMatch(RAW_STACK);
  });

  it("EN-13 a comment with a missing or non-numeric id stays non-finite, so the run module skips it and never updates id 0", async () => {
    const { createRunDeps } = await loadEntry();
    const rows: Array<Record<string, unknown>> = [
      {
        body: "<!-- repo-graph-impact --> no id",
        user: { login: "github-actions[bot]", type: "Bot" },
      },
      {
        id: "not-a-number",
        body: "<!-- repo-graph-impact --> bad id",
        user: { login: "github-actions[bot]", type: "Bot" },
      },
      {
        id: 42,
        body: "<!-- repo-graph-impact --> good",
        user: { login: "github-actions[bot]", type: "Bot" },
      },
    ];
    const deps = createRunDeps(
      entryOptions({
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => rows }),
      })
    );
    const comments = await deps.client.listComments({ per_page: 100, page: 1 });
    expect(comments.length).toBe(3);
    expect(Number.isFinite(comments[0].id)).toBe(false);
    expect(Number.isFinite(comments[1].id)).toBe(false);
    expect(comments[2].id).toBe(42);
    const updated: number[] = [];
    const github = await import("./" + "action-github");
    const client = {
      listComments: async () => comments,
      createComment: async () => {
        throw new Error("created a comment instead of updating 42");
      },
      updateComment: async (id: number) => {
        updated.push(id);
        return { id, body: "x", user: { login: "github-actions[bot]", type: "Bot" } };
      },
    };
    const outcome = await github.upsertComment(client, github.MARKER, "new body");
    expect(outcome).toBe("updated");
    expect(updated).toEqual([42]);
  });

  it("EN-14 the real core.setFailed receives the raw message, so the annotation holds %0A once and never %250A", async () => {
    const { createRunDeps } = await loadEntry();
    const core = await import("@actions/core");
    const chunks: string[] = [];
    const originalWrite = process.stdout.write;
    const previousExitCode = process.exitCode;
    try {
      process.stdout.write = ((chunk: string | Uint8Array) => {
        chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        return true;
      }) as typeof process.stdout.write;
      const deps = createRunDeps(
        entryOptions({ setFailed: (message: string): void => core.setFailed(message) })
      );
      deps.setFailed("first\nsecond");
    } finally {
      process.stdout.write = originalWrite;
      process.exitCode = previousExitCode ?? 0;
    }
    const line = chunks.join("");
    expect(line).toContain("::error::first%0Asecond");
    expect(line).not.toContain("%250A");
  });
});
