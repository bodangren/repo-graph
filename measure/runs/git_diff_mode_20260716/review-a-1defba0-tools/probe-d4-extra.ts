// Review A r2 (1defba0): D4 for a regular scan-current file and for a modified file with no `files` row.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-1defba0-tools/probe-d4-extra.ts <scratch-dir> <head-root> [<head-root> ...]
import { spawnSync } from "child_process";
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { basename, join } from "path";

const [S, ...HEADS] = process.argv.slice(2) as [string, ...string[]];
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: join(S, "tmp") };
const fn = (n: string) => `/** ${n}. */\nexport function ${n}(): number {\n  return 1;\n}\n`;
function git(root: string, ...a: string[]) {
  const r = spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: root, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
}
function rg(head: string, cwd: string, ...a: string[]) {
  const r = spawnSync("timeout", ["15", "bun", join(head, "graphing-tools/repo-graph.ts"), ...a], { cwd, env, encoding: "utf8", maxBuffer: 1 << 28 });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
mkdirSync(join(S, "tmp"), { recursive: true });
for (const head of HEADS) {
  for (const name of ["current-regular", "no-files-row"]) {
    const dir = join(S, `${basename(head)}-${name}`);
    rmSync(dir, { recursive: true, force: true });
    const root = join(dir, "repo");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "tsconfig.json"), `{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n`);
    writeFileSync(join(root, "src/plain.ts"), fn("plain"));
    git(root, "init", "-q"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "c1");
    const db = join(dir, "g.db");
    if (name === "current-regular") {
      writeFileSync(join(root, "src/plain.ts"), fn("plain") + fn("plain2"));
      rg(head, dir, "scan", root, db);
    } else {
      rg(head, dir, "scan", root, db);
      writeFileSync(join(root, "src/plain.ts"), fn("plain") + fn("plain2"));
      const h = new Database(db);
      h.run("DELETE FROM files WHERE path = ?", [join(root, "src/plain.ts")]);
      h.close();
    }
    const r = rg(head, dir, "diff", db, "HEAD", "--json", "--strict");
    const j = JSON.parse(r.stdout);
    const err = r.stderr.split("\n").filter((l) => l.trim());
    console.log(`${basename(head)} ${name}: strict exit=${r.code} files=${j.files.map((f: any) => `${f.path}:${f.status}:${f.deltaReason ?? "-"}:${f.nodes?.added}`).join(" ")} mirror=${JSON.stringify(j.warnings) === JSON.stringify(err)}`);
    for (const l of err) console.log(`   ! ${l.slice(0, 120)}`);
  }
}
