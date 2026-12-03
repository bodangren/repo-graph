// Review A r2 (f53ec6c): exit codes of `repo-graph diff` for database and usage errors.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-f53ec6c-tools/probe-dbexits.ts <scratch-dir> <repo-root> <project-dir> <good-db>
import { spawnSync } from "child_process";
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";

const [S, R, P, GOOD] = process.argv.slice(2) as [string, string, string, string];
const dir = join(S, "dbexits");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "empty.db"), "");
writeFileSync(join(dir, "garbage.db"), "garbage, not sqlite ".repeat(20));
const blank = new Database(join(dir, "blank.db"));
blank.run("create table t(x)");
blank.close();

const rg = (...a: string[]) => spawnSync("bun", [join(R, "graphing-tools/repo-graph.ts"), ...a], { cwd: P, encoding: "utf8" });
const show = (label: string, a: string[]) => {
  const r = rg(...a);
  console.log(`${label}: exit ${r.status}; stderr ${JSON.stringify(r.stderr.trim().split("\n")[0]?.slice(0, 140))}`);
};
show("missing db", ["diff", join(dir, "missing.db"), "HEAD", "--json"]);
show("empty 0-byte db", ["diff", join(dir, "empty.db"), "HEAD", "--json"]);
show("garbage (corrupt) db", ["diff", join(dir, "garbage.db"), "HEAD", "--json"]);
show("valid sqlite, no graph tables", ["diff", join(dir, "blank.db"), "HEAD", "--json"]);
show("no args", ["diff"]);
show("bad --depth", ["diff", GOOD, "HEAD", "--depth", "x"]);
show("--bogus", ["diff", GOOD, "HEAD", "--bogus"]);
rmSync(dir, { recursive: true, force: true });
