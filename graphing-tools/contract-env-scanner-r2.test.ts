import { describe, it, expect, beforeAll, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { extractEnvFileContracts } from "./contracts";

/**
 * Green-owned remediation tests for the `next.config` env scanner.
 *
 * Each case below is a fixture of Review A findings F1 to F5 at 2d2d91b, plus
 * the CRLF source lines (F4), a size receipt (F6), and the ambiguity and
 * unsupported-form rules of the AST scan. Every assertion names the exact
 * provider ids and their source lines. All fixtures are invented and local, and
 * carry names with empty values only.
 */

/** Scratch base for fixture files. Never `/tmp`: fixtures stay on the scratch disk. */
const SCRATCH_BASE = process.env.REPO_GRAPH_SCRATCH_DIR
  ?? path.join(os.homedir(), ".cache", "repo-graph-scratch");

/** Fixture root for this test file. */
const FIXTURE_BASE = path.join(SCRATCH_BASE, "contract-env-scanner-r2");

/** Roots created by the current test, removed after each test. */
let createdRoots: string[] = [];

/**
 * Create a fixture root that holds one `next.config` file.
 *
 * @param fileName Name of the config file, such as `next.config.js`.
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
 * Read the provided env contracts of a fixture as `id@line` strings.
 *
 * @param root Fixture root.
 * @returns Sorted `id@line` strings of every `provides` edge.
 */
function providers(root: string): string[] {
  const { edges } = extractEnvFileContracts(root);
  return edges
    .filter((edge) => edge.type === "provides")
    .map((edge) => {
      const metadata = JSON.parse(edge.metadata ?? "{}") as { line?: number };
      return `${edge.target}@${metadata.line ?? 0}`;
    })
    .sort();
}

/**
 * Write a config and read its providers.
 *
 * @param fileName Config file name.
 * @param content Config text.
 * @returns Sorted `id@line` strings.
 */
function scan(fileName: string, content: string): string[] {
  return providers(createFixture(fileName, content));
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

describe("env scanner r2 — F1 regex literals versus division", () => {
  it("F1: a regex after a division names no key", () => {
    expect(scan("next.config.mjs", "export default {env:{A: 12 / /x, GHOST: 1/.source.length + \"\", REAL:\"\"}}\n"))
      .toEqual(["env:A@1", "env:REAL@1"]);
  });

  it("F1: a division after a postfix operator is not a regex", () => {
    expect(scan("next.config.mjs", "let n=12; export default {env:{A: n++ / 2 + \"\", B: 3 / 4 + \"\",C:\"\"}}\n"))
      .toEqual(["env:A@1", "env:B@1", "env:C@1"]);
  });

  it("F1: a regex after a control condition hides no key", () => {
    expect(scan("next.config.js", "export default {webpack(){if (true) /}/.test(\"x\");},env:{REAL:\"\"}}\n"))
      .toEqual(["env:REAL@1"]);
  });

  it("F1: a regex with a quote after a control condition inside an interpolation hides no key", () => {
    const lines = [
      "export default {env:{",
      "  A: `${(function(){ if (true) /'/.test(\"x\"); return 1; })()}`,",
      "  REAL: \"\",",
      "}}",
    ];
    expect(scan("next.config.js", lines.join("\n") + "\n")).toEqual(["env:A@2", "env:REAL@3"]);
  });

  it("F1: a regex with a backtick after a control condition inside an interpolation hides no key", () => {
    const lines = [
      "export default {env:{",
      "  A: `${(function(){ if (true) /`/.test(\"x\"); return 1; })()}`,",
      "  REAL: \"\",",
      "}}",
    ];
    expect(scan("next.config.js", lines.join("\n") + "\n")).toEqual(["env:A@2", "env:REAL@3"]);
  });

  it("F1: a regex with a character class and flags keeps every key", () => {
    expect(scan("next.config.js", "export default {env:{A: /[/]/gi.source, B: \"\", C: \"\"}}\n"))
      .toEqual(["env:A@1", "env:B@1", "env:C@1"]);
  });
});

describe("env scanner r2 — F2 the exported config object", () => {
  it("F2: the last module.exports assignment is the config", () => {
    expect(scan("next.config.js", "module.exports={env:{GHOST:\"\"}}; module.exports={env:{REAL:\"\"}}\n"))
      .toEqual(["env:REAL@1"]);
  });

  it("F2: a member path that ends in module.exports is not the config", () => {
    const text = "const other={module:{exports:{}}}; other.module.exports={env:{GHOST:\"\"}}; module.exports={env:{REAL:\"\"}}\n";
    expect(scan("next.config.js", text)).toEqual(["env:REAL@1"]);
  });

  it("F2: an identifier takes its last assignment before the export", () => {
    const lines = [
      "let config",
      "const decoy={env:{GHOST:\"\"}}",
      "config={env:{REAL:\"\"}}",
      "export default config",
    ];
    expect(scan("next.config.mjs", lines.join("\n") + "\n")).toEqual(["env:REAL@3"]);
  });

  it("F2: a member of the config is not the config", () => {
    expect(scan("next.config.mjs", "const cfg={env:{REAL:\"\"}}; export default cfg.env\n")).toEqual([]);
  });

  it("F2: an uninitialized identifier gives no keys", () => {
    expect(scan("next.config.mjs", "let config\nconst decoy={env:{GHOST:\"\"}}\nexport default config\n")).toEqual([]);
  });

  it("F2: a double call wrapper, an as cast, and a satisfies check reach the object", () => {
    const text = "export default wrapB(wrapA({env:{REAL:\"\"}} as Config)) satisfies Config\n";
    expect(scan("next.config.ts", text)).toEqual(["env:REAL@1"]);
  });

  it("F2: a parenthesized object and a non-null assertion reach the object", () => {
    expect(scan("next.config.ts", "const cfg = ({env:{REAL:\"\"}})!;\nexport default cfg\n")).toEqual(["env:REAL@1"]);
  });

  it("F2: an export that cannot be resolved gives no keys", () => {
    expect(scan("next.config.js", "const cfg={env:{GHOST:\"\"}}\nmodule.exports = pick() ? cfg : cfg\n")).toEqual([]);
  });

  it("F2: a conditional reassignment of the export gives no keys", () => {
    const lines = [
      "module.exports = {env:{GHOST:\"\"}}",
      "if (process.env.X) { module.exports = {env:{OTHER:\"\"}} }",
    ];
    expect(scan("next.config.js", lines.join("\n") + "\n")).toEqual([]);
  });
});

describe("env scanner r2 — F3 later properties replace earlier ones", () => {
  it("F3: a duplicate env key takes the last one", () => {
    expect(scan("next.config.js", "module.exports={env:{GHOST:\"\"},env:{REAL:\"\"}}\n")).toEqual(["env:REAL@1"]);
  });

  it("F3: a later spread with an env property replaces the env", () => {
    expect(scan("next.config.mjs", "const base={env:{REAL:\"\"}}; export default {env:{GHOST:\"\"},...base}\n"))
      .toEqual(["env:REAL@1"]);
  });

  it("F3: module.exports.env after the assignment replaces the env", () => {
    expect(scan("next.config.js", "module.exports={env:{GHOST:\"\"}}; module.exports.env={REAL:\"\"}\n"))
      .toEqual(["env:REAL@1"]);
  });

  it("F3: an env property after a spread replaces the spread env", () => {
    expect(scan("next.config.mjs", "const base={env:{GHOST:\"\"}}; export default {...base,env:{REAL:\"\"}}\n"))
      .toEqual(["env:REAL@1"]);
  });

  it("F3: an unresolvable spread after the env makes the result ambiguous", () => {
    expect(scan("next.config.mjs", "export default {env:{GHOST:\"\"},...load()}\n")).toEqual([]);
  });

  it("F3: an unresolvable spread before the env changes nothing", () => {
    expect(scan("next.config.mjs", "export default {...load(),env:{REAL:\"\"}}\n")).toEqual(["env:REAL@1"]);
  });

  it("F3: an Object.assign on the config makes the result ambiguous", () => {
    const text = "const cfg={env:{GHOST:\"\"}}; Object.assign(cfg, load()); export default cfg\n";
    expect(scan("next.config.mjs", text)).toEqual([]);
  });

  it("F3: an env value that is not an object literal gives no keys", () => {
    expect(scan("next.config.mjs", "export default {env: buildEnv()}\n")).toEqual([]);
  });

  it("F3: an env identifier resolves to its object literal", () => {
    expect(scan("next.config.mjs", "const vars={REAL:\"\"}; export default {env: vars}\n")).toEqual(["env:REAL@1"]);
  });
});

describe("env scanner r2 — F4 CRLF and continued strings", () => {
  const rows = [
    "export default {",
    "  env: {",
    "    A: \"q\\\" // x\",",
    "    B: \"ab\\",
    "cd\",",
    "    C: \"\",",
    "  },",
    "};",
  ];

  it("F4: an escaped CRLF inside a string keeps the later key and its line", () => {
    expect(scan("next.config.js", rows.join("\r\n") + "\r\n")).toEqual(["env:A@3", "env:B@4", "env:C@6"]);
  });

  it("F4: the same string continued with LF gives the same lines", () => {
    expect(scan("next.config.js", rows.join("\n") + "\n")).toEqual(["env:A@3", "env:B@4", "env:C@6"]);
  });

  it("F4: a plain CRLF file gives exact lines", () => {
    const text = ["export default {", "  env: {", "    A: \"\",", "    B: \"\",", "  },", "};"].join("\r\n");
    expect(scan("next.config.js", text)).toEqual(["env:A@3", "env:B@4"]);
  });
});

describe("env scanner r2 — F5 ordinary property names", () => {
  it("F5: shorthand entries are keys", () => {
    expect(scan("next.config.js", "const A=\"\",B=\"\"; module.exports={env:{A,B,C:\"\"}}\n"))
      .toEqual(["env:A@1", "env:B@1", "env:C@1"]);
  });

  it("F5: escaped string keys are decoded", () => {
    expect(scan("next.config.js", "export default {env:{\"A\\u0042\":\"\", \"C\\x44\":\"\", E:\"\"}}\n"))
      .toEqual(["env:AB@1", "env:CD@1", "env:E@1"]);
  });

  it("F5: a no-break space before a key is whitespace", () => {
    expect(scan("next.config.js", "export default {env:{A:\"\",\u00a0REAL:\"\"}}\n")).toEqual(["env:A@1", "env:REAL@1"]);
  });

  it("F5: a quoted escaped env property name is the env property", () => {
    expect(scan("next.config.js", "export default {\"e\\u006ev\":{REAL:\"\"}}\n")).toEqual(["env:REAL@1"]);
  });

  it("F5: a string key with a line continuation is decoded", () => {
    expect(scan("next.config.js", "export default {env:{\"AB\\\nCD\":\"\", E:\"\"}}\n")).toEqual(["env:ABCD@1", "env:E@2"]);
  });

  it("F5: a computed literal key is a key and a dynamic key is skipped", () => {
    expect(scan("next.config.js", "export default {env:{[\"LIT\"]:\"\", [dyn()]:\"\", E:\"\"}}\n"))
      .toEqual(["env:E@1", "env:LIT@1"]);
  });

  it("F5: spread entries, methods, and numeric keys give no name", () => {
    const text = "export default {env:{...load(), get G(){return 1}, m(){}, 7:\"\", E:\"\"}}\n";
    expect(scan("next.config.js", text)).toEqual(["env:E@1"]);
  });

  it("F5: a resolvable spread inside the env contributes its keys", () => {
    expect(scan("next.config.mjs", "const common={S:\"\"}; export default {env:{...common, E:\"\"}}\n"))
      .toEqual(["env:E@1", "env:S@1"]);
  });

  it("F5: a duplicate env key is provided once", () => {
    expect(scan("next.config.js", "export default {env:{D:\"\",\nD:\"\"}}\n")).toEqual(["env:D@2"]);
  });
});

describe("env scanner r2 — F6 and F12 bounds", () => {
  it("F6: a 2 MB file with 16,000 keys keeps exact lines inside a generous bound", () => {
    const rows = ["export default {", "  env: {"];
    for (let index = 0; index < 16000; index++) {
      rows.push(`    KEY_${String(index).padStart(5, "0")}: "${"x".repeat(110)}",`);
    }
    rows.push("  },", "};");
    const root = createFixture("next.config.js", rows.join("\n") + "\n");
    const started = performance.now();
    const result = providers(root);
    const elapsed = performance.now() - started;
    console.log(`F6 receipt: ${fs.statSync(path.join(root, "next.config.js")).size} bytes, ${result.length} keys, ${elapsed.toFixed(0)} ms`);
    expect(result.length).toBe(16000);
    expect(result).toContain("env:KEY_00000@3");
    expect(result).toContain("env:KEY_15999@16002");
    expect(elapsed).toBeLessThan(1500);
  });

  it("F12: 20,000 nested interpolation openings give exactly no providers, twice", () => {
    const text = `export default { env: { A: ${"`${".repeat(20000)} } };\n`;
    for (let run = 0; run < 2; run++) {
      expect(scan("next.config.js", text)).toEqual([]);
    }
  });

  it("F12: 20,000 nested braces raise no error, twice", () => {
    const text = `export default { env: { A: "" }, deep: ${"{a:".repeat(20000)}1${"}".repeat(20000)} };\n`;
    for (let run = 0; run < 2; run++) {
      expect(() => scan("next.config.js", text)).not.toThrow();
    }
  });

  it("F12: 20,000 nested parentheses and brackets raise no error", () => {
    const text = `export default { env: { A: "" }, deep: ${"(".repeat(20000)}1${")".repeat(20000)}, list: ${"[".repeat(20000)}${"]".repeat(20000)} };\n`;
    expect(() => scan("next.config.js", text)).not.toThrow();
  });
});

describe("env scanner r2 — file kinds and syntax errors", () => {
  it("a TypeScript config with a type annotation and satisfies resolves", () => {
    const lines = [
      "import type { NextConfig } from \"next\";",
      "const nextConfig: NextConfig = { env: { REAL: \"\" } };",
      "export default nextConfig;",
    ];
    expect(scan("next.config.ts", lines.join("\n") + "\n")).toEqual(["env:REAL@2"]);
  });

  it("a syntax error gives no keys", () => {
    expect(scan("next.config.js", "export default {env:{GHOST:\"\"}\n")).toEqual([]);
  });

  it("an env block in a method of a wrapper call is not the config env", () => {
    expect(scan("next.config.js", "module.exports = withX({ webpack(c){ return {env:{GHOST:\"\"}} }, env:{REAL:\"\"} })\n"))
      .toEqual(["env:REAL@1"]);
  });
});
