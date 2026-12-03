// Review A r2 (a24548c) probe: unsafe-path rules 1 to 6 of spec D2 on real runs.
// Run: TMPDIR=<scratch> bun measure/runs/git_diff_mode_20260716/review-a-a24548c-tools/probe-unsafe.ts
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { runMain, runFixtureGit, writeRepoFile, cleanupFixture } from "../../../../graphing-tools/diff-fixtures";
import { isFileStale } from "../../../../graphing-tools/meta";

const out: string[] = [];
const base = mkdtempSync(join(tmpdir(), "rg-review-a-r2-"));
try {
  const root = join(base, "repo");
  mkdirSync(join(root, "src"), { recursive: true });
  writeRepoFile(root, "tsconfig.json", `{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n`);
  runFixtureGit(root, "init", "-q"); runFixtureGit(root, "add", "-A"); runFixtureGit(root, "commit", "-q", "-m", "c0");
  const fn = (n: string) => `export function ${n}(): number {\n  return 1;\n}\n`;
  // in.ts: symlink inside root, stale. outx.ts: symlink outside root, stale. dir.ts: directory.
  // dirlink.ts: symlink to a directory. dang.ts: dangling symlink. cur.ts: DB-current symlink.
  // hash.ts: DB-current-by-metadata symlink whose target content changed (same size, same mtime).
  // safe.ts: plain stale file (parsed). imp.ts imports safe.ts.
  for (const n of ["in", "outx", "dir", "dirlink", "dang", "safe", "other"]) writeRepoFile(root, `src/${n}.ts`, fn(n));
  writeRepoFile(root, "src/imp.ts", `import { safe } from "./safe";\nexport function imp(): number {\n  return safe();\n}\n`);
  writeRepoFile(root, "src/curtarget.ts", fn("cur"));
  writeRepoFile(root, "src/hashtarget.ts", fn("hhh"));
  symlinkSync("curtarget.ts", join(root, "src/cur.ts"));
  symlinkSync("hashtarget.ts", join(root, "src/hash.ts"));
  runFixtureGit(root, "add", "-A"); runFixtureGit(root, "commit", "-q", "-m", "c1");
  const db = join(base, "g.db");
  const scan = await runMain(["bun", "repo-graph", "scan", root, db]);
  out.push(`scan exit=${scan.exitCode}`);
  const outside = join(base, "outside.ts");
  writeFileSync(outside, "SECRET-R2-MARKER\n");
  const rp = (n: string) => join(root, "src", n);
  rmSync(rp("in.ts")); symlinkSync("other.ts", rp("in.ts"));
  rmSync(rp("outx.ts")); symlinkSync(outside, rp("outx.ts"));
  rmSync(rp("dir.ts")); mkdirSync(rp("dir.ts"));
  mkdirSync(rp("realdir")); rmSync(rp("dirlink.ts")); symlinkSync("realdir", rp("dirlink.ts"));
  rmSync(rp("dang.ts")); symlinkSync("nope.ts", rp("dang.ts"));
  writeFileSync(rp("safe.ts"), fn("safe") + `export function safe2(): number {\n  return 2;\n}\n`);
  // hash.ts: same size, same floored mtime, other content.
  const ht = rp("hashtarget.ts");
  const st = statSync(ht);
  writeFileSync(ht, fn("hhx"));
  utimesSync(ht, st.atime, new Date(Math.floor(st.mtimeMs)));
  // Touch the commit so cur.ts and hash.ts appear in the diff vs HEAD~0? They are unchanged in git; diff from c0.
  const ro = new Database(db, { readonly: true });
  for (const n of ["in.ts", "outx.ts", "dir.ts", "dirlink.ts", "dang.ts", "safe.ts", "cur.ts", "hash.ts"]) {
    let s: string; try { s = isFileStale(ro, rp(n)); } catch (e) { s = `throw ${(e as Error).message}`; }
    out.push(`isFileStale(${n})=${s}`);
  }
  ro.close();
  // Root commit c0 holds only tsconfig.json, so every src path is in the changed set.
  const cap = await runMain(["bun", "repo-graph", "diff", db, "HEAD~1", "--json"]);
  out.push(`json exit=${cap.exitCode}`);
  out.push(...cap.stderr.filter((l) => l.trim()).map((l) => `  err: ${l}`));
  if (cap.exitCode === 0) {
    const r = JSON.parse(cap.stdout.join("\n"));
    for (const f of r.files) out.push(`  ${f.path} ${f.status} ${f.deltaReason ?? "-"} nodes=${JSON.stringify(f.nodes)} edges=${JSON.stringify(f.edges)}`);
    out.push(`  totals=${JSON.stringify(r.totals)} unknown=${r.unknown}`);
    out.push(`  marker leaked=${cap.stdout.join("").includes("SECRET-R2-MARKER")}`);
  } else out.push(...cap.stdout.map((l) => `  out: ${l}`));
  // Second run against HEAD: dir.ts (a directory in place of a tracked file) is now in the changed set.
  const capHead = await runMain(["bun", "repo-graph", "diff", db, "HEAD", "--json"]);
  out.push(`HEAD json exit=${capHead.exitCode}`);
  out.push(...capHead.stderr.filter((l) => l.trim()).map((l) => `  err: ${l}`));
  if (capHead.exitCode === 0) {
    const r = JSON.parse(capHead.stdout.join("\n"));
    for (const f of r.files) out.push(`  ${f.path} git=${f.gitStatus} ${f.status} ${f.deltaReason ?? "-"} nodes=${JSON.stringify(f.nodes)}`);
  }
} finally {
  cleanupFixture({ base });
}
console.log(out.join("\n"));
