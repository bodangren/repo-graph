import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync, appendFileSync, unlinkSync, copyFileSync, symlinkSync } from "fs";
import { join, dirname } from "path";

// Scratch builder for review C, Phase 4 (audited head f7be6f7). Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-f7be6f7";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
mkdirSync(`${S}/tmp`, { recursive: true });
mkdirSync(`${S}/cwd`, { recursive: true });
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, env, encoding: "utf8" });
const rg = (...a: string[]) => execFileSync("bun", [REPO_GRAPH, ...a], { cwd: `${S}/cwd`, env, encoding: "utf8" });
const w = (root: string, rel: string, c: string) => {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, c);
};

// ---- Scenario 1: the greet example of graphing-tools/README.md (one changed file) ----
const ex = `${S}/example/project`;
rmSync(`${S}/example`, { recursive: true, force: true });
mkdirSync(ex, { recursive: true });
git(ex, "init", "-q");
w(ex, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(ex, "src/greet.ts", `export function greet(name: string): string {\n  return "hello " + name;\n}\n`);
git(ex, "add", "-A");
git(ex, "commit", "-q", "-m", "c1");
rg("scan", ex, `${S}/example/graph.db`);
appendFileSync(join(ex, "src/greet.ts"), `export function shout(name: string): string {\n  return greet(name).toUpperCase();\n}\nexport function whisper(name: string): string {\n  return greet(name).toLowerCase();\n}\n`);
console.log("example ready");

// ---- Scenario 2: blast radius, scope, tests/ dirs, rename, removed, added, current ----
const root = `${S}/repo`;
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
git(root, "init", "-q");
w(root, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts", "src2/**/*.ts", "tests/**/*.ts", "test/**/*.ts"] }));
w(root, "src/core.ts", `export function core(): number {\n  return 1;\n}\n`);
w(root, "src/m1.ts", `import { core } from "./core";\nexport function m1(): number {\n  return core();\n}\n`);
w(root, "src/core.test.ts", `import { core } from "./core";\nexport function coreTest(): number {\n  return core();\n}\n`);
w(root, "src2/other.ts", `import { core } from "../src/core";\nexport function other(): number {\n  return core();\n}\n`);
w(root, "tests/core-spec.ts", `import { core } from "../src/core";\nexport function spec(): number {\n  return core();\n}\n`);
w(root, "test/core-spec2.ts", `import { core } from "../src/core";\nexport function spec2(): number {\n  return core();\n}\n`);
w(root, "src/old.ts", `export function old(): number {\n  return 1;\n}\n`);
w(root, "src/gone.ts", `export function gone(): number {\n  return 1;\n}\n`);
w(root, "src/gone-user.ts", `import { gone } from "./gone";\nexport function goneUser(): number {\n  return gone();\n}\n`);
w(root, "src/cur.ts", `export function cur(): number {\n  return 1;\n}\n`);
w(root, "src/cur-user.ts", `import { cur } from "./cur";\nexport function curUser(): number {\n  return cur();\n}\n`);
w(root, "README.md", `# readme\n`);
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "c1");
const c1 = git(root, "rev-parse", "HEAD").trim();
rg("scan", root, `${S}/base.db`);
appendFileSync(join(root, "src/core.ts"), `export function core2(): number {\n  return 2;\n}\n`);
appendFileSync(join(root, "src/cur.ts"), `// edit\n`);
unlinkSync(join(root, "src/gone.ts"));
w(root, "src/fresh.ts", `export function fresh(): number {\n  return 1;\n}\n`);
git(root, "mv", "src/old.ts", "src/renamed.ts");
appendFileSync(join(root, "README.md"), `more\n`);
git(root, "add", "-A");
copyFileSync(`${S}/base.db`, `${S}/cur.db`);
rg("update", `${S}/cur.db`, join(root, "src/cur.ts"));
mkdirSync(`${S}/dbdir`, { recursive: true });
console.log("repo ready; base commit", c1);

// ---- Scenario 3: mass repo, 505 stale files (over-budget) ----
const mass = `${S}/mass`;
rmSync(mass, { recursive: true, force: true });
mkdirSync(mass, { recursive: true });
git(mass, "init", "-q");
w(mass, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
for (let i = 0; i < 505; i++) w(mass, `src/f${String(i).padStart(4, "0")}.ts`, `export function f${i}(): number {\n  return ${i};\n}\n`);
git(mass, "add", "-A");
git(mass, "commit", "-q", "-m", "c1");
rg("scan", mass, `${S}/mass.db`);
for (let i = 0; i < 505; i++) appendFileSync(join(mass, `src/f${String(i).padStart(4, "0")}.ts`), `// edit\n`);
console.log("mass ready");

// ---- Scenario 4: symlink (unsafe path) ----
const lnk = `${S}/lnk`;
rmSync(lnk, { recursive: true, force: true });
mkdirSync(lnk, { recursive: true });
git(lnk, "init", "-q");
w(lnk, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(lnk, "src/swap.ts", `export function swap(): number {\n  return 1;\n}\n`);
w(lnk, "src/real.ts", `export function real(): number {\n  return 2;\n}\n`);
git(lnk, "add", "-A");
git(lnk, "commit", "-q", "-m", "c1");
rg("scan", lnk, `${S}/lnk.db`);
unlinkSync(join(lnk, "src/swap.ts"));
symlinkSync("real.ts", join(lnk, "src/swap.ts"));
console.log("lnk ready");
