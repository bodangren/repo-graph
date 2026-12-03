import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync, appendFileSync, unlinkSync, symlinkSync, copyFileSync } from "fs";
import { join, dirname } from "path";

// Scratch builder for review C, Phase 3. Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, env, encoding: "utf8" });
const rg = (...a: string[]) => execFileSync("bun", [REPO_GRAPH, ...a], { cwd: `${S}/cwd`, env, encoding: "utf8" });
const w = (root: string, rel: string, c: string) => {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, c);
};
const fn = (name: string, imp?: string) =>
  `${imp ? `import { ${imp.split("/").pop()} } from "${imp.startsWith(".") ? imp : "./" + imp}";\n` : ""}export function ${name}(): number {\n  return 1;\n}\n`;

// ---- Main scenario: blast radius shapes ----
const root = `${S}/repo`;
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
git(root, "init", "-q");
w(root, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts", "src2/**/*.ts", "tests/**/*.ts", "src/**/*.tsx"] }));
// core.ts is the changed file with the biggest radius.
w(root, "src/core.ts", `export function core(): number {\n  return 1;\n}\n`);
// direct importers: 3 source, 2 tests (a .test.ts and a tests dir __tests__), 1 in src2
for (const n of ["m1", "m2", "m3"]) w(root, `src/${n}.ts`, `import { core } from "./core";\nexport function ${n}(): number {\n  return core();\n}\n`);
w(root, "src/core.test.ts", `import { core } from "./core";\nexport function coreTest(): number {\n  return core();\n}\n`);
w(root, "src/__tests__/deep.ts", `import { core } from "../core";\nexport function deepTest(): number {\n  return core();\n}\n`);
w(root, "src2/other.ts", `import { core } from "../src/core";\nexport function other(): number {\n  return core();\n}\n`);
// chain: lvl1 -> core; lvl2 -> lvl1; lvl3 -> lvl2; lvl4 -> lvl3
w(root, "src/lvl1.ts", `import { core } from "./core";\nexport function lvl1(): number {\n  return core();\n}\n`);
w(root, "src/lvl2.ts", `import { lvl1 } from "./lvl1";\nexport function lvl2(): number {\n  return lvl1();\n}\n`);
w(root, "src/lvl3.ts", `import { lvl2 } from "./lvl2";\nexport function lvl3(): number {\n  return lvl2();\n}\n`);
w(root, "src/lvl4.ts", `import { lvl3 } from "./lvl3";\nexport function lvl4(): number {\n  return lvl3();\n}\n`);
// two changed files with equal dependent count 1 (tie sorts by path), one with zero
w(root, "src/tieb.ts", `export function tieb(): number {\n  return 1;\n}\n`);
w(root, "src/tiea.ts", `export function tiea(): number {\n  return 1;\n}\n`);
w(root, "src/tieb-user.ts", `import { tieb } from "./tieb";\nexport function tiebUser(): number {\n  return tieb();\n}\n`);
w(root, "src/tiea-user.ts", `import { tiea } from "./tiea";\nexport function tieaUser(): number {\n  return tiea();\n}\n`);
w(root, "src/zero.ts", `export function zero(): number {\n  return 1;\n}\n`);
// path with spaces
w(root, "src/my dir/sp ace.ts", `export function sp(): number {\n  return 1;\n}\n`);
w(root, "src/sp-user.ts", `import { sp } from "./my dir/sp ace";\nexport function spUser(): number {\n  return sp();\n}\n`);
// removed file with an importer
w(root, "src/gone.ts", `export function gone(): number {\n  return 1;\n}\n`);
w(root, "src/gone-user.ts", `import { gone } from "./gone";\nexport function goneUser(): number {\n  return gone();\n}\n`);
// a file that will be scan-current (edited and then re-scanned in db2)
w(root, "src/cur.ts", `export function cur(): number {\n  return 1;\n}\n`);
w(root, "src/cur-user.ts", `import { cur } from "./cur";\nexport function curUser(): number {\n  return cur();\n}\n`);
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "c1");
rg("scan", root, `${S}/base.db`);
// working-tree edits (stale vs base.db)
for (const f of ["core", "tieb", "tiea", "zero", "my dir/sp ace", "cur"]) appendFileSync(join(root, `src/${f}.ts`), `// edit\n`);
appendFileSync(join(root, "src/core.ts"), `export function core2(): number {\n  return 2;\n}\n`);
unlinkSync(join(root, "src/gone.ts"));
w(root, "src/fresh.ts", `export function fresh(): number {\n  return 1;\n}\n`);
git(root, "add", "src/fresh.ts");
// db with cur.ts current: copy base.db and update only cur.ts
copyFileSync(`${S}/base.db`, `${S}/cur.db`);
rg("update", `${S}/cur.db`, join(root, "src/cur.ts"));
// copy of base.db in a directory with spaces in its name
mkdirSync(`${S}/db dir`, { recursive: true });
copyFileSync(`${S}/base.db`, `${S}/db dir/my graph.db`);
console.log("main scenario ready");

// ---- Mass-stale scenario: 505 stale files (and a strict case) ----
const mroot = `${S}/mass`;
rmSync(mroot, { recursive: true, force: true });
mkdirSync(mroot, { recursive: true });
git(mroot, "init", "-q");
w(mroot, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
for (let i = 0; i < 505; i++) w(mroot, `src/f${String(i).padStart(4, "0")}.ts`, `export function f${i}(): number {\n  return ${i};\n}\n`);
git(mroot, "add", "-A");
git(mroot, "commit", "-q", "-m", "m1");
rg("scan", mroot, `${S}/mass.db`);
for (let i = 0; i < 505; i++) appendFileSync(join(mroot, `src/f${String(i).padStart(4, "0")}.ts`), `// edit\n`);
console.log("mass scenario ready");

// ---- Symlink swap scenario: a stale tracked file replaced by a symlink ----
const lroot = `${S}/lnk`;
rmSync(lroot, { recursive: true, force: true });
mkdirSync(lroot, { recursive: true });
git(lroot, "init", "-q");
w(lroot, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(lroot, "src/swap.ts", `export function swapped(): number {\n  return 8;\n}\n`);
w(lroot, "src/user.ts", `import { swapped } from "./swap";\nexport function u(): number {\n  return swapped();\n}\n`);
git(lroot, "add", "-A");
git(lroot, "commit", "-q", "-m", "l1");
rg("scan", lroot, `${S}/lnk.db`);
unlinkSync(join(lroot, "src/swap.ts"));
symlinkSync("/etc/hostname", join(lroot, "src/swap.ts"));
console.log("symlink scenario ready");
