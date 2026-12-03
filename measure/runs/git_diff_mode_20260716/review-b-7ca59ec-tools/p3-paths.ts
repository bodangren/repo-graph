// P3: -z path handling, hostile filenames, symlinks, unmerged state, subdirectory root, index side effect.
import { makeProject, changeProject, runDiff, git, existsSync, writeFileSync, mkdirSync, symlinkSync, readFileSync, statSync, join, SCRATCH, sha, spawnSync, CLI, cleanEnv } from "./lib";
import { utimesSync, readdirSync } from "fs";

// --- hostile filenames
{
  const { root, db, tmp } = makeProject("p3a");
  const names = [
    "src/new\nline.ts",
    "src/esc\u001b[2J\u001b[31mred.ts",
    "src/-dash.ts",
    "src/sp ace.ts",
    "src/quote\"q.ts",
    "src/ünï.ts",
    "gone.ts: removed\nforged.ts",
    "src/x.tsx",
    "src/dir.ts",
  ];
  for (const n of names) {
    if (n === "src/dir.ts") mkdirSync(join(root, "src/dir.ts"), { recursive: true }), writeFileSync(join(root, "src/dir.ts/inner.ts"), "export const q = 1;\n");
    else writeFileSync(join(root, n), "export const v = 1;\n");
  }
  symlinkSync("/etc/passwd", join(root, "src/link.ts"));
  symlinkSync("../../..", join(root, "src/up.ts"));
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "hostile names");
  const j = runDiff(db, ["base", "--json"], tmp);
  console.log("## JSON for hostile names: exit", j.code);
  for (const f of JSON.parse(j.out).files) console.log("   ", JSON.stringify(f));
  const h = runDiff(db, ["base"], tmp);
  console.log("## HUMAN output (raw JSON-escaped, exit " + h.code + "):", JSON.stringify(h.out));
  console.log("## human output line count:", h.out.split("\n").length, "files in json:", JSON.parse(j.out).files.length + 2);
}

// --- unmerged state, untracked, typechange, mode change
{
  const { root, db, tmp } = makeProject("p3b");
  git(root, "checkout", "-q", "-b", "side");
  writeFileSync(join(root, "src/a.ts"), "export function a(): number { return 100; }\n");
  git(root, "commit", "-q", "-am", "side");
  git(root, "checkout", "-q", "master").toString();
  writeFileSync(join(root, "src/a.ts"), "export function a(): number { return 200; }\n");
  git(root, "commit", "-q", "-am", "main");
  try { git(root, "merge", "side"); } catch { /* conflict expected */ }
  console.log("## status during conflict:", JSON.stringify(git(root, "status", "--porcelain")));
  const r = runDiff(db, ["base"], tmp);
  console.log("## conflicted a.ts: exit", r.code, JSON.stringify(r.out));
  const r2 = runDiff(db, ["HEAD"], tmp);
  console.log("## ref=HEAD during conflict:", r2.code, JSON.stringify(r2.out));
  writeFileSync(join(root, "src/untracked.ts"), "export const u = 1;\n");
  const r3 = runDiff(db, ["base"], tmp);
  console.log("## untracked file absent from output:", !r3.out.includes("untracked.ts"));
}

// --- project root is a subdirectory of the git toplevel (monorepo)
{
  const { root, db, tmp } = makeProject("p3c");
  // Move the project one level down inside a bigger repo: build a new repo around it.
  const base = join(SCRATCH, "work/p3c");
  const mono = join(base, "mono");
  mkdirSync(join(mono, "pkg/src"), { recursive: true });
  mkdirSync(join(mono, "other/src"), { recursive: true });
  writeFileSync(join(mono, "pkg/tsconfig.json"), '{"compilerOptions":{"strict":true,"target":"es2020","module":"commonjs"},"include":["src/**/*.ts"]}\n');
  writeFileSync(join(mono, "pkg/src/p.ts"), "export const p = 1;\n");
  writeFileSync(join(mono, "other/src/o.ts"), "export const o = 1;\n");
  git(mono, "init", "-q", ".");
  git(mono, "add", "-A");
  git(mono, "commit", "-q", "-m", "mono base");
  git(mono, "tag", "mbase");
  const mdb = join(base, "mono.db");
  const s = spawnSync("bun", [CLI, "scan", join(mono, "pkg"), mdb], { env: cleanEnv({ TMPDIR: tmp }), encoding: "utf8" });
  if (s.status !== 0) throw new Error("scan fail " + s.stderr);
  writeFileSync(join(mono, "pkg/src/p.ts"), "export const p = 2;\n");
  writeFileSync(join(mono, "other/src/o.ts"), "export const o = 2;\n");
  git(mono, "add", "-A");
  git(mono, "commit", "-q", "-m", "mono change");
  const r = runDiff(mdb, ["mbase", "--json"], tmp);
  console.log("## monorepo subdir root:", r.code, r.out.trim());
}

// --- project root reached through a symlink
{
  const { root, db, tmp } = makeProject("p3d");
  changeProject(root);
  const link = join(SCRATCH, "work/p3d/rootlink");
  symlinkSync(root, link);
  const sdb = join(SCRATCH, "work/p3d/linked.db");
  const s = spawnSync("bun", [CLI, "scan", link, sdb], { env: cleanEnv({ TMPDIR: tmp }), encoding: "utf8" });
  console.log("## scan via symlink root exit", s.status);
  const r = runDiff(sdb, ["base", "--json"], tmp);
  console.log("## symlink root diff:", r.code, r.out.trim(), JSON.stringify(r.err));
}

// --- index side effect: stat-dirty tracked file with unchanged content
{
  const { root, db, tmp } = makeProject("p3e");
  changeProject(root);
  const idx = join(root, ".git/index");
  const now = Date.now();
  utimesSync(join(root, "tsconfig.json"), new Date(now + 10000), new Date(now + 10000));
  const before = sha(idx);
  const a = runDiff(db, ["base"], tmp, { GIT_OPTIONAL_LOCKS: "0" });
  const afterLocked = sha(idx);
  console.log("## GIT_OPTIONAL_LOCKS=0: index changed", before !== afterLocked, "exit", a.code);
  const b = runDiff(db, ["base"], tmp);
  const afterNormal = sha(idx);
  console.log("## default env: index changed by git diff:", afterLocked !== afterNormal, "exit", b.code);
}

// --- git missing from PATH (keep bun reachable)
{
  const { root, db, tmp } = makeProject("p3f");
  const bunDir = process.execPath.replace(/\/[^/]+$/, "");
  const r = spawnSync(process.execPath, [CLI, "diff", db, "base"], { env: cleanEnv({ TMPDIR: tmp, PATH: bunDir + ":/nonexistent" }), encoding: "utf8" });
  console.log("## git missing:", r.status, JSON.stringify(r.stdout), JSON.stringify(r.stderr));
}
