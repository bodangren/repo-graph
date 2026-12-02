import { describe, it, expect, beforeAll, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Project } from "ts-morph";
import { createSchema } from "./schema";
import { createIndexes } from "./indexes";
import { setMeta } from "./meta";
import { persistGraph } from "./persistence";
import { scanProject } from "./scanner";
import {
  computeContractOrphans,
  extractEnvFileContracts,
  type ContractOrphansReport,
} from "./contracts";

/**
 * Red round for the `next.config` env scanner defects F8, F10, F11, and F12.
 *
 * Source records:
 *   - measure/tech-debt.md rows F8, F10, F11, and F12 of gortex_ideas_20261129.
 *   - measure/runs/gortex_ideas_20261129/review-a-correctness-42781e4.json,
 *     blocking findings F8, F10, F11, and F12.
 *
 * F8: the scanner does not read regex literals and comments inside template
 *     interpolations. A regex literal in a value emits a phantom env key such
 *     as `env:GHOST`. A regex literal or a comment inside `${ ... }` hides the
 *     keys that follow it.
 * F10: the scanner misses a quoted key that has no preceding whitespace and a
 *      key that follows a comment. The missed key becomes a false unset-env
 *      orphan in the contract audit.
 * F11: the scanner takes the first unmasked `env: {` in the file, not the env
 *      property of the exported config object. A nested env block gives the
 *      wrong provider or none.
 * F12: the mutually recursive scanners raise RangeError on a malformed
 *      template with 20,000 nested interpolation openings, and the graph build
 *      stops with it.
 *
 * Every fixture below is invented and local. No live request runs. No secret
 * is used. Env fixture lines carry a name and an empty or dummy value only; no
 * test reads, stores, logs, or returns an env value.
 *
 * Guards G1 to G5 pass at HEAD. Tests F8 to F12 fail at HEAD for the reason
 * named in each test.
 */

/** Scratch base for fixture files. Never `/tmp`: fixtures stay on the scratch disk. */
const SCRATCH_BASE = process.env.REPO_GRAPH_SCRATCH_DIR
  ?? path.join(os.homedir(), ".cache", "repo-graph-scratch");

/** Fixture root for this test file. */
const FIXTURE_BASE = path.join(SCRATCH_BASE, "contract-env-scanner");

/** Roots created by the current test, removed after each test. */
let createdRoots: string[] = [];

/** 20,000 repeated backtick-plus-interpolation openings. */
const DEEP_TEMPLATE_OPENINGS = "`${".repeat(20000);

/** A malformed template that opens 20,000 interpolations and never closes them. */
const DEEP_TEMPLATE_CONFIG = `export default { env: { A: ${DEEP_TEMPLATE_OPENINGS} } };`;

/**
 * Write a fixture file and create its parent folder.
 *
 * @param filePath Absolute path of the file.
 * @param content File content.
 */
function writeFixtureFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

/**
 * Write a `tsconfig.json` that includes only the `lib` folder.
 *
 * @param root Fixture root.
 */
function writeTsconfig(root: string): void {
  writeFixtureFile(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
    },
    include: ["lib/**/*.ts"],
  }));
}

/**
 * Create a fixture root that holds one `next.config` file.
 *
 * @param fileName Name of the config file, such as `next.config.js`.
 * @param lines Source lines of the config file.
 * @returns Absolute path of the fixture root.
 */
function createConfigFixture(fileName: string, lines: string[]): string {
  const root = fs.mkdtempSync(path.join(FIXTURE_BASE, "cfg-"));
  createdRoots.push(root);
  writeFixtureFile(path.join(root, fileName), lines.join("\n") + "\n");
  return root;
}

/**
 * Create a fixture root that holds one `next.config` file and one code file.
 *
 * @param fileName Name of the config file.
 * @param configLines Source lines of the config file.
 * @param libLines Source lines of the code file that reads env names.
 * @returns Absolute path of the fixture root.
 */
function createScanFixture(fileName: string, configLines: string[], libLines: string[]): string {
  const root = fs.mkdtempSync(path.join(FIXTURE_BASE, "scan-"));
  createdRoots.push(root);
  writeTsconfig(root);
  writeFixtureFile(path.join(root, "lib", "reads.ts"), libLines.join("\n") + "\n");
  writeFixtureFile(path.join(root, fileName), configLines.join("\n") + "\n");
  return root;
}

/**
 * Read the env contract ids that the contract layer provides.
 *
 * @param root Fixture root.
 * @returns Sorted contract ids of every `provides` edge.
 */
function providerIds(root: string): string[] {
  const { edges } = extractEnvFileContracts(root);
  return edges
    .filter((edge) => edge.type === "provides")
    .map((edge) => edge.target)
    .sort();
}

/**
 * Read the source lines of one provided env contract.
 *
 * @param root Fixture root.
 * @param target Contract id, such as `env:PLAIN_A`.
 * @returns Sorted source lines of the provider edges.
 */
function providerLines(root: string, target: string): number[] {
  const { edges } = extractEnvFileContracts(root);
  return edges
    .filter((edge) => edge.type === "provides" && edge.target === target)
    .map((edge) => {
      const metadata = JSON.parse(edge.metadata ?? "{}") as { line?: number };
      return metadata.line ?? 0;
    })
    .sort((left, right) => left - right);
}

/**
 * Scan a fixture root into an in-memory graph database.
 *
 * @param root Fixture root.
 * @returns Open graph database.
 */
function scanInto(root: string): Database {
  const db = new Database(":memory:");
  const project = new Project({ tsConfigFilePath: path.join(root, "tsconfig.json") });
  createSchema(db);
  createIndexes(db);
  setMeta(db, "project_root", root);
  persistGraph(db, scanProject(project), project, { projectRoot: root });
  return db;
}

/**
 * Read the contract ids of one orphan list of an audit report.
 *
 * @param report Contract orphan report.
 * @param list Name of the orphan list.
 * @returns Sorted contract ids of the list.
 */
function orphanIds(report: ContractOrphansReport, list: "deadRoutes" | "unservedFetches" | "unreadEnvs" | "unsetEnvs"): string[] {
  return report[list].map((orphan) => orphan.contractId).sort();
}

beforeAll(() => {
  fs.mkdirSync(FIXTURE_BASE, { recursive: true });
});

afterEach(() => {
  for (const root of createdRoots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
  createdRoots = [];
});

describe("contract env scanner — F8 regex literals and comments inside template interpolations", () => {
  it("F8: a regex literal in an env value names no key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {env: { P_RX: /x, GHOST: 1/.source, REAL: \"\" }}",
    ]);
    expect(providerIds(root)).toEqual(["env:P_RX", "env:REAL"]);
  });

  it("F8: a regex literal with a backtick inside an interpolation hides no key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env: {",
      "    P_RX: `${/a`b/.source}`,",
      "    REAL: \"\",",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:P_RX", "env:REAL"]);
    expect(providerLines(root, "env:P_RX")).toEqual([3]);
    expect(providerLines(root, "env:REAL")).toEqual([4]);
  });

  it("F8: a regex literal with a quote inside an interpolation hides no key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env: {",
      "    P_RX: `${/a'b/.source}`,",
      "    REAL: \"\",",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:P_RX", "env:REAL"]);
    expect(providerLines(root, "env:P_RX")).toEqual([3]);
    expect(providerLines(root, "env:REAL")).toEqual([4]);
  });

  it("F8: a regex literal with an unbalanced brace inside an interpolation hides no key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env: {",
      "    P_BR: `${/a{/.source}`,",
      "    REAL: \"\",",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:P_BR", "env:REAL"]);
    expect(providerLines(root, "env:P_BR")).toEqual([3]);
    expect(providerLines(root, "env:REAL")).toEqual([4]);
  });

  it("F8: a block comment with a brace and a backtick inside an interpolation hides no key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {env: { P_TPL: `${/* } ` */ \"\"} x, GHOST: 1`, REAL: \"\" }}",
    ]);
    expect(providerIds(root)).toEqual(["env:P_TPL", "env:REAL"]);
  });

  it("F8: a line comment inside an interpolation hides no key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env: {",
      "    P_TPL: `${ value // ` backtick",
      "    }`,",
      "    REAL: \"\",",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:P_TPL", "env:REAL"]);
    expect(providerLines(root, "env:P_TPL")).toEqual([3]);
    expect(providerLines(root, "env:REAL")).toEqual([5]);
  });

  it("F8: a nested template inside an interpolation hides no key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env: {",
      "    P_NEST: `${`inner ${/a`b/.source}`}`,",
      "    REAL: \"\",",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:P_NEST", "env:REAL"]);
    expect(providerLines(root, "env:P_NEST")).toEqual([3]);
    expect(providerLines(root, "env:REAL")).toEqual([4]);
  });

  it("F8: a regex literal with balanced braces inside an interpolation keeps every key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env: {",
      "    P_BR: `${/a{2}/.source}`,",
      "    REAL: \"\",",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:P_BR", "env:REAL"]);
  });
});

describe("contract env scanner — F10 quoted keys and keys that follow comments", () => {
  it("F10: a quoted key directly after the brace and after a comma is read", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {env:{\"P_DQ\":\"\",'P_SQ':\"\",P_BARE:\"\"}}",
    ]);
    expect(providerIds(root)).toEqual(["env:P_BARE", "env:P_DQ", "env:P_SQ"]);
  });

  it("F10: a quoted key directly after a block comment is read", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {env:{/* c */\"P_SAME\":\"\"}}",
    ]);
    expect(providerIds(root)).toEqual(["env:P_SAME"]);
  });

  it("F10: a bare key with a block comment before the colon is read", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {env:{P_B /* c */: \"\"}}",
    ]);
    expect(providerIds(root)).toEqual(["env:P_B"]);
  });

  it("F10: a bare key with a line comment before the colon is read", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {env:{P_B // c",
      ": \"\"}}",
    ]);
    expect(providerIds(root)).toEqual(["env:P_B"]);
  });

  it("F10: a quoted key with a trailing comma is read", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {env:{\"P_TRAIL\":\"\",}}",
    ]);
    expect(providerIds(root)).toEqual(["env:P_TRAIL"]);
  });

  it("F10: a key on the line after a comment is read", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env: {",
      "    P_A: \"\",",
      "    // note",
      "    \"P_AFTER\": \"\",",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:P_A", "env:P_AFTER"]);
  });

  it("F10: a read of a quoted key is not an unset-env orphan", () => {
    const root = createScanFixture(
      "next.config.js",
      ["export default {env:{\"P_DQ\":\"\",'P_SQ':\"\",P_BARE:\"\"}}"],
      [
        "export function readNames() {",
        "  return [process.env.P_DQ, process.env.P_SQ, process.env.P_BARE];",
        "}",
        "",
      ],
    );
    const db = scanInto(root);
    try {
      const report = computeContractOrphans(db);
      expect(orphanIds(report, "unsetEnvs")).toEqual([]);
      expect(report.matched).toBe(3);
    } finally {
      db.close();
    }
  });
});

describe("contract env scanner — F11 the env property of the exported config object", () => {
  it("F11: a nested env block before the config env gives the config keys", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  images: { env: { PHANTOM: \"\" } },",
      "  env: { REAL: \"\" },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:REAL"]);
    expect(providerLines(root, "env:REAL")).toEqual([3]);
  });

  it("F11: a config with only a nested env block gives no key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  images: { env: { PHANTOM: \"\" } },",
      "};",
    ]);
    expect(providerIds(root)).toEqual([]);
  });

  it("F11: a quoted env property gives its keys", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  \"env\": { REAL: \"\" },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:REAL"]);
    expect(providerLines(root, "env:REAL")).toEqual([2]);
  });

  it("F11: an env property with a comment before the colon gives its keys", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env /* note */: { REAL: \"\" },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:REAL"]);
    expect(providerLines(root, "env:REAL")).toEqual([2]);
  });

  it("F11: an env block inside a function does not replace the config env", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  webpack(config) { return { env: { NESTED: \"\" } }; },",
      "  env: { REAL: \"\" },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:REAL"]);
    expect(providerLines(root, "env:REAL")).toEqual([3]);
  });

  it("F11: an env block inside another property does not replace the config env", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  headers: { env: { HDR: \"\" } },",
      "  env: { REAL: \"\" },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:REAL"]);
    expect(providerLines(root, "env:REAL")).toEqual([3]);
  });

  it("F11: the module.exports form gives the config env keys", () => {
    const root = createConfigFixture("next.config.js", [
      "module.exports = {",
      "  images: { env: { PHANTOM: \"\" } },",
      "  env: { REAL: \"\" },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:REAL"]);
    expect(providerLines(root, "env:REAL")).toEqual([3]);
  });

  it("F11: the export default const form gives the config env keys", () => {
    const root = createConfigFixture("next.config.ts", [
      "const nextConfig = {",
      "  images: { env: { PHANTOM: \"\" } },",
      "  env: { REAL: \"\" },",
      "};",
      "export default nextConfig;",
    ]);
    expect(providerIds(root)).toEqual(["env:REAL"]);
    expect(providerLines(root, "env:REAL")).toEqual([3]);
  });

  it("F11: the object spread form gives the config env keys", () => {
    const root = createConfigFixture("next.config.js", [
      "const base = { images: { env: { PHANTOM: \"\" } } };",
      "export default {",
      "  ...base,",
      "  env: { REAL: \"\" },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:REAL"]);
    expect(providerLines(root, "env:REAL")).toEqual([4]);
  });

  it("F11: the mjs form gives the config env keys", () => {
    const root = createConfigFixture("next.config.mjs", [
      "export default {",
      "  images: { env: { PHANTOM: \"\" } },",
      "  env: { REAL: \"\" },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:REAL"]);
    expect(providerLines(root, "env:REAL")).toEqual([3]);
  });
});

describe("contract env scanner — F12 deep template interpolation nesting", () => {
  it("F12: 20,000 nested interpolation openings raise no error", () => {
    const root = createConfigFixture("next.config.js", [DEEP_TEMPLATE_CONFIG]);
    expect(() => extractEnvFileContracts(root)).not.toThrow();
  });

  it("F12: the malformed template yields a bounded result", () => {
    const root = createConfigFixture("next.config.js", [DEEP_TEMPLATE_CONFIG]);
    const ids = providerIds(root);
    expect(ids.filter((id) => id !== "env:A")).toEqual([]);
  });

  it("F12: the graph build still finishes after a malformed template", () => {
    const root = createScanFixture(
      "next.config.js",
      [DEEP_TEMPLATE_CONFIG],
      [
        "export function readA() {",
        "  return process.env.A;",
        "}",
        "",
      ],
    );
    const db = scanInto(root);
    try {
      const rows = db.prepare("SELECT id FROM nodes").all() as Array<{ id: string }>;
      expect(rows.some((row) => row.id.endsWith("lib/reads.ts"))).toBe(true);
      expect(rows.some((row) => row.id.endsWith("readA"))).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe("contract env scanner — guards that pass at HEAD", () => {
  it("G1: an ordinary env block with plain keys provides every key in the js form", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env: {",
      "    PLAIN_A: \"\",",
      "    PLAIN_B: \"\",",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:PLAIN_A", "env:PLAIN_B"]);
    expect(providerLines(root, "env:PLAIN_A")).toEqual([3]);
    expect(providerLines(root, "env:PLAIN_B")).toEqual([4]);
  });

  it("G2: an ordinary env block with plain keys provides every key in the mjs form", () => {
    const root = createConfigFixture("next.config.mjs", [
      "export default {",
      "  env: {",
      "    PLAIN_A: \"\",",
      "    PLAIN_B: \"\",",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:PLAIN_A", "env:PLAIN_B"]);
  });

  it("G3: an ordinary env block with plain keys provides every key in the ts form", () => {
    const root = createConfigFixture("next.config.ts", [
      "const nextConfig = {",
      "  env: {",
      "    PLAIN_A: \"\",",
      "    PLAIN_B: \"\",",
      "  },",
      "};",
      "export default nextConfig;",
    ]);
    expect(providerIds(root)).toEqual(["env:PLAIN_A", "env:PLAIN_B"]);
  });

  it("G4: a string value never names a key", () => {
    const root = createConfigFixture("next.config.js", [
      "export default {",
      "  env: {",
      "    PLAIN_A: \"\",",
      "    PLAIN_CFG: '{\"alpha\":1,\"beta\":2}',",
      "  },",
      "};",
    ]);
    expect(providerIds(root)).toEqual(["env:PLAIN_A", "env:PLAIN_CFG"]);
  });

  it("G5: an ordinary env block keeps its orphan categories", () => {
    const root = createScanFixture(
      "next.config.js",
      [
        "export default {",
        "  env: {",
        "    PLAIN_A: \"\",",
        "    PLAIN_B: \"\",",
        "  },",
        "};",
      ],
      [
        "export function readPlain() {",
        "  return process.env.PLAIN_A;",
        "}",
        "",
      ],
    );
    const db = scanInto(root);
    try {
      const report = computeContractOrphans(db);
      expect(report.matched).toBe(1);
      expect(orphanIds(report, "unreadEnvs")).toEqual(["env:PLAIN_B"]);
      expect(orphanIds(report, "unsetEnvs")).toEqual([]);
    } finally {
      db.close();
    }
  });
});
