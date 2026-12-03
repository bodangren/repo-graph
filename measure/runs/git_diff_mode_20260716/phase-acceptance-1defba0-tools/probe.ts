// Independent D3 and D4 probe for Phase 3 acceptance (audited head 1defba0).
// Usage (cwd = scratch): bun <this>
import { createHash } from "crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";

const REPO = "/home/daniebo/Desktop/repo-graph";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/acceptance-1defba0";
const CLI = join(REPO, "graphing-tools/repo-graph.ts");
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: join(SCRATCH, "tmp") };

function run(cmd: string[], cwd: string): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(cmd, { cwd, env: ENV });
  return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
}
function git(root: string, ...args: string[]): void {
  const r = run(["git", "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], root);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.err}`);
}
const put = (root: string, rel: string, text: string): void => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const sha = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 12);

mkdirSync(join(SCRATCH, "tmp"), { recursive: true });
const base = mkdtempSync(join(SCRATCH, "probe-"));
const root = join(base, "repo");
const db = join(base, "p.db");
put(root, "tsconfig.json", '{\n  "compilerOptions": { "strict": true, "target": "es2020", "module": "commonjs" },\n  "include": ["src/**/*.ts"]\n}\n');
put(root, "src/a.ts", "/** A. */\nexport function a(): number {\n  return 1;\n}\n");
put(root, "src/b.ts", 'import { a } from "./a";\n\n/** B. */\nexport function b(): number {\n  return a();\n}\n');
put(root, "src/c.ts", 'import { b } from "./b";\n\n/** C. */\nexport function c(): number {\n  return b();\n}\n');
put(root, "src/e.ts", 'import { c } from "./c";\n\n/** E. */\nexport function e(): number {\n  return c();\n}\n');
put(root, "src/a.test.ts", 'import { a } from "./a";\n\n/** Test A. */\nexport function testA(): number {\n  return a();\n}\n');
put(root, "src/gone.ts", "/** Gone. */\nexport function gone(): number {\n  return 2;\n}\n");
put(root, "src/user.ts", 'import { gone } from "./gone";\n\n/** User. */\nexport function user(): number {\n  return gone();\n}\n');
git(root, "init", "-q");
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "base");
let r = run(["bun", CLI, "scan", root, db], root);
if (r.code !== 0) throw new Error("scan failed: " + r.err);
put(root, "src/a.ts", "/** A. */\nexport function a(): number {\n  const x = 1;\n  return x;\n}\n");
rmSync(join(root, "src/gone.ts"));
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "change");

const out: string[] = [];
const hash0 = sha(db);
const aAbs = join(root, "src/a.ts");

// 1. stale a.ts: depth 3, strict, JSON
r = run(["bun", CLI, "diff", db, "HEAD~1", "--committed", "--depth", "3", "--json", "--strict"], root);
const rep = JSON.parse(r.out) as { files: Array<Record<string, unknown>>; blastRadius: Array<{ file: string; dependentCount: number; dependents: Array<{ path: string; group: string }> }>; warnings: string[]; depth: number };
out.push(`1. stale, --depth 3 --json --strict: exit ${r.code} (expect 1); depth ${rep.depth}`);
out.push(`   files: ${JSON.stringify(rep.files.map((f) => [f.path, f.status, f.deltaReason ?? null, f.nodes]))}`);
out.push(`   blastRadius: ${JSON.stringify(rep.blastRadius)}`);
out.push(`   stderr lines equal warnings: ${JSON.stringify(r.err.split("\n").filter((l) => l.trim() !== "")) === JSON.stringify(rep.warnings)}; warnings: ${JSON.stringify(rep.warnings)}`);

// 2. oracle: affected output for the same file and depth
const aff = run(["bun", CLI, "affected", db, aAbs, "--depth", "3", "--json"], root);
out.push(`2. affected a.ts --depth 3 --json: exit ${aff.code}; raw: ${aff.out.replace(/\s+/g, " ").slice(0, 600)}`);

// 3. human output of the same run
r = run(["bun", CLI, "diff", db, "HEAD~1", "--committed", "--depth", "3"], root);
out.push(`3. human (exit ${r.code}):\n${r.out}`);

// 4. scope literal prefix, never filters changed files
r = run(["bun", CLI, "diff", db, "HEAD~1", "--committed", "--depth", "3", "--scope", "src/e", "--json"], root);
const sc = JSON.parse(r.out) as { files: unknown[]; blastRadius: Array<{ file: string; dependentCount: number; dependents: Array<{ path: string }> }>; scope?: string };
out.push(`4. --scope src/e: files ${sc.files.length} (expect 2); scope ${sc.scope}; blast ${JSON.stringify(sc.blastRadius)}`);

// 5. depth clamp
r = run(["bun", CLI, "diff", db, "HEAD~1", "--committed", "--depth", "11", "--json"], root);
const cl = JSON.parse(r.out) as { depth: number; warnings: string[] };
out.push(`5. --depth 11: exit ${r.code}; depth ${cl.depth}; stderr lines ${JSON.stringify(r.err.split("\n").filter((l) => l.trim() !== ""))}`);

// 6. DB unchanged after every diff so far
out.push(`6. DB sha before ${hash0}, after ${sha(db)}`);

// 7. make a.ts current, rerun with --strict
r = run(["bun", CLI, "update", db, aAbs], root);
out.push(`7. update a.ts: exit ${r.code}`);
const hash1 = sha(db);
r = run(["bun", CLI, "diff", db, "HEAD~1", "--committed", "--strict", "--json"], root);
const cur = JSON.parse(r.out) as { files: Array<Record<string, unknown>>; warnings: string[] };
out.push(`   scan-current a.ts strict: exit ${r.code} (expect 0); a.ts ${JSON.stringify(cur.files.find((f) => f.path === "src/a.ts"))}; warnings ${JSON.stringify(cur.warnings)}`);
out.push(`   DB sha after update ${hash1}, after diff ${sha(db)}`);

// 8. HEAD~1 working-tree only added/removed, strict, silent
r = run(["bun", CLI, "diff", db, "HEAD", "--strict"], root);
out.push(`8. HEAD (empty diff) --strict: exit ${r.code}; stderr ${JSON.stringify(r.err)}`);

console.log(out.join("\n"));
rmSync(base, { recursive: true, force: true });
