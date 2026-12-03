import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync, appendFileSync, unlinkSync, copyFileSync, symlinkSync } from "fs";
import { join, dirname } from "path";

// Scratch builder for review C r2 (audited head f53ec6c). Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-f53ec6c";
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

// ---- Scenario A: stale, scan-current, added, removed, rename, ignored ----
const root = `${S}/repo`;
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
git(root, "init", "-q");
w(root, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(root, "src/core.ts", `export function core(): number {\n  return 1;\n}\n`);
w(root, "src/m1.ts", `import { core } from "./core";\nexport function m1(): number {\n  return core();\n}\n`);
w(root, "src/old.ts", `export function old(): number {\n  return 1;\n}\n`);
w(root, "src/gone.ts", `export function gone(): number {\n  return 1;\n}\n`);
w(root, "src/cur.ts", `export function cur(): number {\n  return 1;\n}\n`);
w(root, "README.md", `# readme\n`);
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "c1");
rg("scan", root, `${S}/base.db`);
appendFileSync(join(root, "src/core.ts"), `export function core2(): number {\n  return 2;\n}\n`);
appendFileSync(join(root, "src/cur.ts"), `// edit\n`);
unlinkSync(join(root, "src/gone.ts"));
w(root, "src/fresh.ts", `export function fresh(): number {\n  return 1;\n}\n`);
git(root, "mv", "src/old.ts", "src/renamed.ts");
appendFileSync(join(root, "README.md"), `more\n`);
git(root, "add", "-A");
// all.db: every modified, added and renamed file refreshed -> scan-current files, added, removed only
copyFileSync(`${S}/base.db`, `${S}/all.db`);
rg("update", `${S}/all.db`, ...["src/core.ts", "src/cur.ts", "src/fresh.ts", "src/renamed.ts"].map((p) => join(root, p)));
console.log("repo ready");

// ---- Scenario B: added and removed only ----
const ar = `${S}/ar`;
rmSync(ar, { recursive: true, force: true });
mkdirSync(ar, { recursive: true });
git(ar, "init", "-q");
w(ar, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(ar, "src/gone.ts", `export function gone(): number {\n  return 1;\n}\n`);
w(ar, "src/old.ts", `export function old(): number {\n  return 1;\n}\n`);
git(ar, "add", "-A");
git(ar, "commit", "-q", "-m", "c1");
rg("scan", ar, `${S}/ar.db`);
unlinkSync(join(ar, "src/gone.ts"));
w(ar, "src/fresh.ts", `export function fresh(): number {\n  return 1;\n}\n`);
git(ar, "add", "src/fresh.ts");
console.log("ar ready");

// ---- Scenario C: unsafe path (symlink with a longer target) ----
const lnk = `${S}/lnk`;
rmSync(lnk, { recursive: true, force: true });
mkdirSync(lnk, { recursive: true });
git(lnk, "init", "-q");
w(lnk, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(lnk, "src/swap.ts", `export function swap(): number {\n  return 1;\n}\n`);
w(lnk, "src/real.ts", `export function real(): number {\n  return 2;\n}\n// a longer target so the size differs from swap.ts\n`);
git(lnk, "add", "-A");
git(lnk, "commit", "-q", "-m", "c1");
rg("scan", lnk, `${S}/lnk.db`);
unlinkSync(join(lnk, "src/swap.ts"));
symlinkSync("real.ts", join(lnk, "src/swap.ts"));
console.log("lnk ready");

// ---- Scenario D: mass repo, 505 stale files (500 parsed, 5 over-budget) ----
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

// ---- Scenario E: project root that is not a git work tree ----
const ng = `${S}/nogit`;
rmSync(ng, { recursive: true, force: true });
mkdirSync(ng, { recursive: true });
w(ng, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(ng, "src/a.ts", `export function a(): number {\n  return 1;\n}\n`);
rg("scan", ng, `${S}/nogit.db`);
console.log("nogit ready");
