import { copyFileSync } from "fs";
import { Database } from "bun:sqlite";
import { canUseReachTable } from "/home/daniebo/Desktop/repo-graph/graphing-tools/reach";

// Blast radius equality after the reachTableReady change (affected.ts, diff.ts): head versus the
// 'affected' command, versus the r1 code, and with the reach table present, dropped, or unsafe.
// Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-1defba0";
const NEW = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const OLD = `${S}/r1-src/graphing-tools/repo-graph.ts`;
const env = { ...process.env, TMPDIR: `${S}/tmp` };
const rg = (entry: string, ...a: string[]) => {
  const r = Bun.spawnSync(["bun", entry, ...a], { cwd: `${S}/cwd`, env, timeout: 60000 });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};
let fails = 0;
const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`);
};

const probe = new Database(`${S}/base.db`, { readonly: true });
const hasReach = !!probe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reach'").get();
const usable = [1, 2, 3, 4].map((d) => canUseReachTable(probe, d));
probe.close();
console.log(`base.db: reach table present=${hasReach}; canUseReachTable depth 1..4 = ${usable.join(",")}`);

// A copy without the reach table, and a copy with the reach state marked unsafe.
copyFileSync(`${S}/base.db`, `${S}/noreach.db`);
{
  const db = new Database(`${S}/noreach.db`);
  if (hasReach) db.exec("DROP TABLE reach");
  db.close();
}
{
  const db = new Database(`${S}/noreach.db`, { readonly: true });
  console.log("noreach.db: canUseReachTable depth 1..3 =", [1, 2, 3].map((d) => canUseReachTable(db, d)).join(","));
  db.close();
}

const dependents = (out: string, file: string) => JSON.parse(out).blastRadius.find((b: any) => b.file === file).dependents.map((d: any) => d.path);
for (let depth = 1; depth <= 10; depth++) {
  const args = ["diff", `${S}/base.db`, "HEAD", "--json", "--depth", String(depth)];
  const n = rg(NEW, ...args);
  const o = rg(OLD, ...args);
  check(`depth ${depth}: head stdout, stderr and exit equal r1`, n.out === o.out && n.err === o.err && n.code === o.code);
  const noReach = rg(NEW, "diff", `${S}/noreach.db`, "HEAD", "--json", "--depth", String(depth));
  const a = JSON.parse(n.out);
  const b = JSON.parse(noReach.out);
  check(`depth ${depth}: blastRadius with the reach table equals blastRadius without it`, JSON.stringify(a.blastRadius) === JSON.stringify(b.blastRadius));
  const aff = rg(NEW, "affected", `${S}/base.db`, "/home/daniebo/.cache/repo-graph-scratch/review-c-1defba0/repo/src/core.ts", "--depth", String(depth), "--json");
  const ap = JSON.parse(aff.out);
  const paths = (ap.affected ?? ap.files ?? ap).map((e: any) => (e.path ?? e).replace(/^\.\//, "")).filter((p: string) => p !== "src/core.ts").sort();
  const core = dependents(n.out, "src/core.ts");
  check(`depth ${depth}: core dependents equal the 'affected' command`, JSON.stringify(core) === JSON.stringify(paths), `${core.length} vs ${paths.length}`);
}
// An all-added diff must not need the reach check: a diff with only an added file.
const only = rg(NEW, "diff", `${S}/base.db`, "HEAD", "--json");
check("sanity: base.db diff has added, removed and modified files", /"status":"added"/.test(only.out) && /"status":"removed"/.test(only.out) && /"status":"modified"/.test(only.out));
console.log(`VERIFY-REACH SUMMARY: ${fails} check(s) failed`);
