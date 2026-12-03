import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync, symlinkSync, rmSync, copyFileSync, appendFileSync, unlinkSync } from "fs";
import { join, dirname } from "path";
import { Database } from "bun:sqlite";

// Scratch builder for review C r2. Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-a24548c";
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

// ---- Main scenario ----
const root = `${S}/repo`;
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
git(root, "init", "-q");
w(root, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
w(root, "src/a.ts", `import { beta } from "./b";\n/** Doc. */\nexport function alpha(n: number): number {\n  return beta(n);\n}\n`);
w(root, "src/b.ts", `export function beta(n: number): number {\n  return n + 1;\n}\n`);
w(root, "src/del.ts", `export function del(): number {\n  return 1;\n}\n`);
w(root, "src/del2.ts", `export function del2(): number {\n  return 2;\n}\n`);
w(root, "src/old.ts", `export function legacy(): number {\n  return 3;\n}\n`);
w(root, "src/user.ts", `import { del } from "./del";\nexport function u(): number {\n  return del();\n}\n`);
w(root, "src/swap.ts", `export function swapped(): number {\n  return 8;\n}\n`);
w(root, "src/dirrep.ts", `export function dirrep(): number {\n  return 6;\n}\n`);
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "c1");
rg("scan", root, `${S}/db1.db`); // baseline DB at C1
// C2
w(root, "src/b.ts", `export function beta(n: number): number {\n  // comment\n  return n + 1;\n}\n`);
git(root, "rm", "-q", "src/del2.ts");
git(root, "mv", "src/old.ts", "src/renamed.ts");
w(root, "src/added.ts", `export const added = (n: number): number => n;\nexport interface Thing { id: number }\n`);
w(root, "src/ghost.ts", `export function ghost(): number {\n  return 9;\n}\n`);
symlinkSync("/etc/hostname", join(root, "src/link.ts"));
symlinkSync("/nonexistent-review-c-target", join(root, "src/broken.ts"));
symlinkSync("/etc/hostname", join(root, "src/bad\nname.ts"));
symlinkSync("b.ts", join(root, "src/inlink.ts"));
unlinkSync(join(root, "src/swap.ts"));
symlinkSync("/etc/hostname", join(root, "src/swap.ts"));
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "c2");
// C3
git(root, "rm", "-q", "src/ghost.ts");
git(root, "commit", "-q", "-m", "c3");
// working tree
w(root, "src/a.ts", `import { beta } from "./b";\n/** Doc. */\nexport function alpha(n: number): number {\n  const x = beta(n);\n  return x;\n}\n`);
unlinkSync(join(root, "src/del.ts"));
w(root, "src/new.ts", `export function nw(): number {\n  return 5;\n}\n`);
git(root, "add", "src/new.ts");
unlinkSync(join(root, "src/dirrep.ts"));
mkdirSync(join(root, "src/dirrep.ts"));
// db2: scan of current state
rg("scan", root, `${S}/db2.db`);
console.log("main scenario ready");

// ---- Closure budget DB: copy of db1 with 1001 synthetic importers of a target file ----
function closureDb(name: string, targetRel: string, makeTarget: boolean) {
  copyFileSync(`${S}/db1.db`, `${S}/${name}`);
  const db = new Database(`${S}/${name}`);
  const insertNode = db.prepare("INSERT INTO nodes (id, type, name, file_path) VALUES (?, ?, ?, ?)");
  const insertEdge = db.prepare("INSERT INTO edges (source, target, type, direction, weight, metadata) VALUES (?, ?, ?, ?, ?, ?)");
  if (makeTarget) insertNode.run(`file:${root}/${targetRel}`, "file", targetRel, `${root}/${targetRel}`);
  for (let i = 0; i < 1001; i++) {
    const synth = `${root}/src/synth${i}.ts`;
    insertNode.run(`file:${synth}`, "file", `synth${i}`, synth);
    insertEdge.run(`file:${synth}`, `file:${root}/${targetRel}`, "imports", "forward", 1, null);
  }
  db.close();
}
closureDb("closure.db", "src/a.ts", false);
closureDb("closure-unsafe.db", "src/link.ts", true);
console.log("closure dbs ready");

// ---- Scale scenario: 501 stale + 1 added + 1 symlink ----
const sroot = `${S}/scale`;
rmSync(sroot, { recursive: true, force: true });
mkdirSync(sroot, { recursive: true });
git(sroot, "init", "-q");
w(sroot, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
for (let i = 0; i <= 500; i++) {
  w(sroot, `src/f${String(i).padStart(4, "0")}.ts`, `export function f${i}(): number {\n  return ${i};\n}\n`);
}
git(sroot, "add", "-A");
git(sroot, "commit", "-q", "-m", "s1");
rg("scan", sroot, `${S}/scale.db`);
for (let i = 0; i <= 500; i++) {
  appendFileSync(join(sroot, `src/f${String(i).padStart(4, "0")}.ts`), `// edit\n`);
}
w(sroot, "src/zadded.ts", `export function zadded(): number {\n  return 1;\n}\n`);
symlinkSync("/etc/hostname", join(sroot, "src/zlink.ts"));
git(sroot, "add", "src/zadded.ts", "src/zlink.ts");
console.log("scale scenario ready");
