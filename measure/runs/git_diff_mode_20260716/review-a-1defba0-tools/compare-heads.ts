// Review A r2 (1defba0): byte-compare diff and affected output of two heads on the probe-blast.ts fixture.
// Uses the DB as scanned (reach table ready) and a copy with the reach_state meta row removed (reach not ready).
// Run first: bun .../review-a-7e470d1-tools/probe-blast.ts <scratch-dir> <head-b-root>
// Then:      bun .../review-a-1defba0-tools/compare-heads.ts <scratch-dir> <head-a-root> <head-b-root>
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { Database } from "bun:sqlite";
import { copyFileSync, readFileSync } from "fs";
import { join } from "path";

const [S, A, B] = process.argv.slice(2) as [string, string, string];
const root = join(S, "repo");
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
function rg(head: string, ...a: string[]) {
  const r = spawnSync("timeout", ["15", "bun", join(head, "graphing-tools/repo-graph.ts"), ...a], { cwd: S, env, encoding: "utf8", maxBuffer: 1 << 28 });
  return `${r.status}\n${r.stdout}\n--stderr--\n${r.stderr}`;
}
const dbReady = join(S, "g.db");
const dbNoReach = join(S, "g-noreach.db");
copyFileSync(dbReady, dbNoReach);
const h = new Database(dbNoReach);
h.run("DELETE FROM meta WHERE key = 'reach_state'");
h.close();
const before = [readFileSync(dbReady), readFileSync(dbNoReach)];

const argSets: string[][] = [[], ["--json"], ["--json", "--depth", "2"], ["--json", "--depth", "3"], ["--depth", "3"], ["--json", "--depth", "5"], ["--json", "--depth", "11"], ["--json", "--scope", "src/"], ["--json", "--scope", "src2"], ["--json", "--strict"], ["--committed", "--json"]];
let same = 0;
let differ = 0;
for (const db of [dbReady, dbNoReach]) {
  for (const extra of argSets) {
    const a = rg(A, "diff", db, "HEAD", ...extra);
    const b = rg(B, "diff", db, "HEAD", ...extra);
    const ok = a === b;
    ok ? same++ : differ++;
    console.log(`${ok ? "same  " : "DIFFER"} ${db.endsWith("noreach.db") ? "noreach" : "ready  "} diff ${extra.join(" ") || "(human)"} ${sha(b)}`);
  }
  for (const file of ["src/x.ts", "src/a.ts", "src/gone.ts", "src/y.ts"]) {
    for (const depth of ["1", "3", "5"]) {
      for (const json of [[], ["--json"]]) {
        const a = rg(A, "affected", db, join(root, file), "--depth", depth, ...json);
        const b = rg(B, "affected", db, join(root, file), "--depth", depth, ...json);
        const ok = a === b;
        ok ? same++ : differ++;
        if (!ok) console.log(`DIFFER affected ${file} ${depth} ${json.join("")}`);
      }
    }
  }
}
const ready = rg(B, "diff", dbReady, "HEAD", "--json", "--depth", "3");
const noReach = rg(B, "diff", dbNoReach, "HEAD", "--json", "--depth", "3");
const br = (t: string) => JSON.stringify(JSON.parse(t.split("\n").slice(1).join("\n").split("\n--stderr--\n")[0]!).blastRadius);
console.log(`reach-ready vs reach-not-ready blastRadius at depth 3 (head B): ${br(ready) === br(noReach) ? "equal" : "DIFFER"}`);
console.log(`DB bytes unchanged: ${readFileSync(dbReady).equals(before[0]!) && readFileSync(dbNoReach).equals(before[1]!)}`);
console.log(`same=${same} differ=${differ}`);
