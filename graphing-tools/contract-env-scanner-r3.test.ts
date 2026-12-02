import { describe, it, expect, beforeAll, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { extractEnvFileContracts } from "./contracts";

/**
 * Green-owned round 2 remediation tests for the `next.config` env scanner.
 *
 * Fixtures F9 to F14 come from Review A at 1627079. The design rule: no wrong
 * provider, and no missing key for an ordinary config. A form the scan cannot
 * prove gives an empty result. Every assertion names the exact `id@line` list
 * or the empty list. All fixtures are invented and carry names with empty values.
 */

/** Scratch base for fixture files. Never `/tmp`: fixtures stay on the scratch disk. */
const SCRATCH_BASE = process.env.REPO_GRAPH_SCRATCH_DIR
  ?? path.join(os.homedir(), ".cache", "repo-graph-scratch");

/** Fixture root for this test file. */
const FIXTURE_BASE = path.join(SCRATCH_BASE, "contract-env-scanner-r3");

/** Roots created by the current test, removed after each test. */
let createdRoots: string[] = [];

/**
 * Create a fixture root that holds one `next.config` file.
 *
 * @param fileName Name of the config file.
 * @param content Exact text of the config file.
 * @returns Absolute path of the fixture root.
 */
function createFixture(fileName: string, content: string): string {
  const root = fs.mkdtempSync(path.join(FIXTURE_BASE, "cfg-"));
  createdRoots.push(root);
  fs.writeFileSync(path.join(root, fileName), content);
  return root;
}

/**
 * Write a config and read its provided env contracts as `id@line` strings.
 *
 * @param fileName Config file name.
 * @param lines Source lines, joined with LF and ended with LF.
 * @returns Sorted `id@line` strings.
 */
function scan(fileName: string, lines: string[]): string[] {
  const root = createFixture(fileName, lines.join("\n") + "\n");
  return providersOf(root);
}

/**
 * Read the `id@line` provider list of a fixture root.
 *
 * @param root Fixture root.
 * @returns Sorted `id@line` strings.
 */
function providersOf(root: string): string[] {
  const { edges } = extractEnvFileContracts(root);
  return edges
    .filter((edge) => edge.type === "provides")
    .map((edge) => {
      const metadata = JSON.parse(edge.metadata ?? "{}") as { line?: number };
      return `${edge.target}@${metadata.line ?? 0}`;
    })
    .sort();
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

describe("env scanner r3 — F9 only a plain identifier call is a wrapper", () => {
  it("F9: Object.assign is not a wrapper", () => {
    expect(scan("next.config.js", [
      "module.exports = Object.assign(",
      " {env:{GHOST:\"\"}},",
      " {env:{REAL:\"\"}}",
      ");",
    ])).toEqual([]);
  });

  it("F9: JSON.stringify is not a wrapper", () => {
    expect(scan("next.config.js", ["module.exports = JSON.stringify({env:{GHOST:\"\"}});"])).toEqual([]);
  });

  it("F9: a member call such as _.merge is not a wrapper", () => {
    expect(scan("next.config.js", ["module.exports = _.merge({env:{GHOST:\"\"}}, other);"])).toEqual([]);
  });

  it("F9: a locally declared function is not a wrapper", () => {
    expect(scan("next.config.js", [
      "function wrap(config) { return {env:{OTHER:\"\"}}; }",
      "module.exports = wrap({env:{GHOST:\"\"}});",
    ])).toEqual([]);
  });

  it("F9: a locally declared arrow function is not a wrapper", () => {
    expect(scan("next.config.js", [
      "const wrap = (config) => ({env:{OTHER:\"\"}});",
      "module.exports = wrap({env:{GHOST:\"\"}});",
    ])).toEqual([]);
  });

  it("F9: an imported identifier wrapper keeps the config", () => {
    expect(scan("next.config.mjs", [
      "import withX from \"with-x\";",
      "export default withX({env:{REAL:\"\"}});",
    ])).toEqual(["env:REAL@2"]);
  });

  it("F9: a curried wrapper keeps the config", () => {
    expect(scan("next.config.js", [
      "const withAnalyzer = require(\"analyzer\")({enabled: true});",
      "module.exports = withAnalyzer({env:{REAL:\"\"}});",
    ])).toEqual(["env:REAL@2"]);
  });

  it("F9: a direct curried call keeps the config", () => {
    expect(scan("next.config.js", ["module.exports = withX({opt: 1})({env:{REAL:\"\"}});"])).toEqual(["env:REAL@1"]);
  });
});

describe("env scanner r3 — F10 module.exports writes in expression contexts", () => {
  it("F10: a nested module.exports assignment in a declaration gives no keys", () => {
    expect(scan("next.config.js", [
      "module.exports={env:{GHOST:\"\"}};",
      "const config = module.exports = {env:{REAL:\"\"}};",
    ])).toEqual([]);
  });

  it("F10: the module[\"exports\"] form in a declaration gives no keys", () => {
    expect(scan("next.config.js", [
      "module.exports={env:{GHOST:\"\"}};",
      "const config = module[\"exports\"]={env:{REAL:\"\"}};",
    ])).toEqual([]);
  });

  it("F10: a module.exports assignment inside a call argument gives no keys", () => {
    expect(scan("next.config.js", [
      "module.exports={env:{GHOST:\"\"}};",
      "register(module.exports = {env:{REAL:\"\"}});",
    ])).toEqual([]);
  });

  it("F10: a plain top-level module[\"exports\"] statement is a definite export", () => {
    expect(scan("next.config.js", ["module[\"exports\"]={env:{REAL:\"\"}};"])).toEqual(["env:REAL@1"]);
  });

  it("F10: the last of two plain export statements wins", () => {
    expect(scan("next.config.js", [
      "module[\"exports\"]={env:{GHOST:\"\"}};",
      "module.exports={env:{REAL:\"\"}};",
    ])).toEqual(["env:REAL@2"]);
  });

  it("F10: a write through the exports alias gives no keys", () => {
    expect(scan("next.config.js", [
      "module.exports={env:{GHOST:\"\"}};",
      "exports.env={REAL:\"\"};",
    ])).toEqual([]);
  });
});

describe("env scanner r3 — F11 mutation after definition", () => {
  it("F11: a delete and an add through module.exports.env give no keys", () => {
    expect(scan("next.config.js", [
      "module.exports={env:{GHOST:\"\"}};",
      "delete module.exports.env.GHOST;",
      "module.exports.env.REAL=\"\";",
    ])).toEqual([]);
  });

  it("F11: a delete and an add on a named env object give no keys", () => {
    expect(scan("next.config.js", [
      "const env={GHOST:\"\"};",
      "delete env.GHOST;",
      "env.REAL=\"\";",
      "module.exports={env};",
    ])).toEqual([]);
  });

  it("F11: a key added to a named env object gives no keys", () => {
    expect(scan("next.config.js", [
      "const env={A:\"\"};",
      "env.B=\"\";",
      "module.exports={env};",
    ])).toEqual([]);
  });

  it("F11: a key added through config.env gives no keys", () => {
    expect(scan("next.config.js", [
      "const config={env:{A:\"\"}};",
      "config.env.B=\"\";",
      "module.exports=config;",
    ])).toEqual([]);
  });

  it("F11: Object.defineProperty on the env gives no keys", () => {
    expect(scan("next.config.js", [
      "const env={A:\"\"};",
      "Object.defineProperty(env, \"B\", {value: \"\"});",
      "module.exports={env};",
    ])).toEqual([]);
  });

  it("F11: an alias of config.env that is written gives no keys", () => {
    expect(scan("next.config.js", [
      "const config={env:{A:\"\"}};",
      "const alias=config.env;",
      "alias.B=\"\";",
      "module.exports=config;",
    ])).toEqual([]);
  });

  it("F11: a helper function that receives the config gives no keys", () => {
    expect(scan("next.config.js", [
      "const config={env:{A:\"\"}};",
      "function patch(target) { target.env.B = \"\"; }",
      "patch(config);",
      "module.exports=config;",
    ])).toEqual([]);
  });

  it("F11: a call that receives the config and is not a wrapper gives no keys", () => {
    expect(scan("next.config.js", [
      "const config={env:{A:\"\"}};",
      "console.log(config);",
      "module.exports=config;",
    ])).toEqual([]);
  });

  it("F11: a write to an unrelated object keeps the config", () => {
    expect(scan("next.config.js", [
      "const config={env:{REAL:\"\"}};",
      "process.env.OTHER=\"1\";",
      "let count=0; count++;",
      "module.exports=config;",
    ])).toEqual(["env:REAL@1"]);
  });

  it("F11: a definite module.exports.env replacement still works", () => {
    expect(scan("next.config.js", [
      "module.exports={env:{GHOST:\"\"}};",
      "module.exports.env={REAL:\"\"};",
    ])).toEqual(["env:REAL@2"]);
  });

  it("F11: a definite config.env replacement still works", () => {
    expect(scan("next.config.js", [
      "const config={env:{GHOST:\"\"}};",
      "config.env={REAL:\"\"};",
      "module.exports=config;",
    ])).toEqual(["env:REAL@2"]);
  });
});

describe("env scanner r3 — F12 block scope", () => {
  it("F12: a mutation of a distinct block binding keeps the top-level config", () => {
    expect(scan("next.config.js", [
      "const cfg={env:{REAL:\"\"}};",
      "if(true){let cfg={};cfg.env={GHOST:\"\"}}",
      "module.exports=cfg;",
    ])).toEqual(["env:REAL@1"]);
  });

  it("F12: a function parameter with the same name keeps the top-level config", () => {
    expect(scan("next.config.js", [
      "const cfg={env:{REAL:\"\"}};",
      "function patch(cfg) { cfg.env = {GHOST:\"\"}; }",
      "module.exports=cfg;",
    ])).toEqual(["env:REAL@1"]);
  });

  it("F12: an arrow parameter with the same name keeps the top-level config", () => {
    expect(scan("next.config.js", [
      "const cfg={env:{REAL:\"\"}};",
      "const patch = (cfg) => { cfg.env = {GHOST:\"\"}; };",
      "module.exports=cfg;",
    ])).toEqual(["env:REAL@1"]);
  });

  it("F12: a block with another binding does not hide a write to the top-level config", () => {
    expect(scan("next.config.js", [
      "const cfg={env:{GHOST:\"\"}};",
      "if(true){let other={};cfg.env={REAL:\"\"}}",
      "module.exports=cfg;",
    ])).toEqual([]);
  });
});

describe("env scanner r3 — F13 TypeScript-only syntax in a JavaScript file", () => {
  it("F13: a type annotation, a cast, and a non-null assertion in .js give no keys", () => {
    expect(scan("next.config.js", [
      "const cfg: Config=({env:{",
      "REAL:\"\"}} as Config)!; export default cfg",
    ])).toEqual([]);
  });

  it("F13: satisfies in .mjs gives no keys", () => {
    expect(scan("next.config.mjs", ["export default {env:{REAL:\"\"}} satisfies Config;"])).toEqual([]);
  });

  it("F13: an interface in .js gives no keys", () => {
    expect(scan("next.config.js", ["interface I { a: number }", "export default {env:{REAL:\"\"}};"])).toEqual([]);
  });

  it("F13: a type alias in .js gives no keys", () => {
    expect(scan("next.config.js", ["type T = string;", "export default {env:{REAL:\"\"}};"])).toEqual([]);
  });

  it("F13: an enum in .js gives no keys", () => {
    expect(scan("next.config.js", ["enum E { A }", "export default {env:{REAL:\"\"}};"])).toEqual([]);
  });

  it("F13: a parameter type in .js gives no keys", () => {
    expect(scan("next.config.js", ["function f(a: number) { return a; }", "export default {env:{REAL:\"\"}};"])).toEqual([]);
  });

  it("F13: a type parameter on a call in .js gives no keys", () => {
    expect(scan("next.config.js", ["export default withX<Config>({env:{REAL:\"\"}});"])).toEqual([]);
  });

  it("F13: a declare statement in .js gives no keys", () => {
    expect(scan("next.config.js", ["declare const x: number;", "export default {env:{REAL:\"\"}};"])).toEqual([]);
  });

  it("F13: the same syntax in .ts keeps the config", () => {
    expect(scan("next.config.ts", [
      "interface I { a: number }",
      "const cfg: Config=({env:{",
      "REAL:\"\"}} as Config)!; export default cfg",
    ])).toEqual(["env:REAL@3"]);
  });

  it("F13: plain JavaScript with a class keeps the config", () => {
    expect(scan("next.config.js", [
      "class Helper extends Base { run() { return 1; } }",
      "export default {env:{REAL:\"\"}};",
    ])).toEqual(["env:REAL@2"]);
  });
});

describe("env scanner r3 — F14 file line count", () => {
  /**
   * Read the `lineEnd` of the env file node of a fixture root.
   *
   * @param root Fixture root.
   * @returns The `lineEnd` of the single file node.
   */
  function lineEnd(root: string): number | undefined {
    const { nodes } = extractEnvFileContracts(root);
    return nodes.find((node) => node.type === "file")?.lineEnd;
  }

  it("F14: a BOM and four CR-delimited lines give line 3 and a four-line file", () => {
    const text = "\uFEFFexport default {\r  env: {\r    REAL: \"\"\r  }};";
    const root = createFixture("next.config.js", text);
    expect(providersOf(root)).toEqual(["env:REAL@3"]);
    expect(lineEnd(root)).toBe(4);
  });

  it("F14: a CRLF file counts the same lines as the line map", () => {
    const text = "export default {\r\n  env: {\r\n    REAL: \"\"\r\n  }\r\n};\r\n";
    const root = createFixture("next.config.js", text);
    expect(providersOf(root)).toEqual(["env:REAL@3"]);
    expect(lineEnd(root)).toBe(6);
  });

  it("F14: an LF file keeps its line count", () => {
    const root = createFixture("next.config.js", "export default {\n  env: {\n    REAL: \"\"\n  }\n};\n");
    expect(lineEnd(root)).toBe(6);
  });
});
