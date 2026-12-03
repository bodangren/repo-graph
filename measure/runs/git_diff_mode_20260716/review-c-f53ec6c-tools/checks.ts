import { spawnSync } from "child_process";
import { mkdirSync, writeFileSync, rmSync, readFileSync } from "fs";
import { createHash } from "crypto";

// Live checks of the edited diff statements (review C r2, audited head f53ec6c).
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-f53ec6c";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
function run(args: string[]) {
  const r = spawnSync("bun", [REPO_GRAPH, ...args], { cwd: `${S}/cwd`, env, encoding: "utf8", timeout: 180000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? " :: " + detail : ""}`);
}
const short = (s: string, n = 260) => (s.length > n ? s.slice(0, n) + `...(${s.length} bytes)` : s);
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12);

// --- strict: stale -> 1, report still on stdout ---
{
  const before = sha(`${S}/base.db`);
  const h = run(["diff", `${S}/base.db`, "HEAD", "--strict"]);
  check("strict + stale file: exit 1, report on stdout", h.code === 1 && h.out.includes("src/core.ts"), `exit ${h.code}; out ${short(h.out, 120)}`);
  const j = run(["diff", `${S}/base.db`, "HEAD", "--strict", "--json"]);
  check("strict --json + stale file: exit 1, JSON parses", j.code === 1 && !!JSON.parse(j.out).files, `exit ${j.code}`);
  const n = run(["diff", `${S}/base.db`, "HEAD"]);
  check("no --strict + stale file: exit 0", n.code === 0, `exit ${n.code}`);
  check("read-only (sha256 before and after)", before === sha(`${S}/base.db`));
}

// --- strict: only non-stale kinds -> 0 ---
{
  const r = run(["diff", `${S}/all.db`, "HEAD", "--strict", "--json"]);
  const j = JSON.parse(r.out);
  const reasons = j.files.map((f: any) => `${f.path}:${f.status}:${f.deltaReason ?? "-"}`);
  console.log("all.db files:", reasons.join(" "));
  const hasCurrent = j.files.some((f: any) => f.deltaReason === "scan-current");
  // fresh.ts was added to git and refreshed in all.db, so the graph knows it: it lists as modified + scan-current, not added.
  const hasRemoved = j.files.some((f: any) => f.status === "removed");
  check("scan-current + removed only: strict exit 0", r.code === 0 && hasCurrent && hasRemoved, `exit ${r.code}; current ${hasCurrent} removed ${hasRemoved}`);
  console.log("all.db stderr:", short(r.err, 500));
  const ar = run(["diff", `${S}/ar.db`, "HEAD", "--strict", "--json"]);
  const ja = JSON.parse(ar.out);
  check("added + removed only: strict exit 0", ar.code === 0 && ja.files.some((f: any) => f.status === "added") && ja.files.some((f: any) => f.status === "removed"), `exit ${ar.code}; stderr ${short(ar.err, 120)}`);
  const lk = run(["diff", `${S}/lnk.db`, "HEAD", "--strict", "--json"]);
  const jl = JSON.parse(lk.out);
  check("unsafe-path only: strict exit 0", lk.code === 0 && jl.files.some((f: any) => f.deltaReason === "unsafe-path"), `exit ${lk.code}; files ${JSON.stringify(jl.files)}; stderr ${short(lk.err, 160)}`);
}

// --- strict: over-budget is stale (505 stale files, 500 parsed, 5 over-budget) ---
{
  const r = run(["diff", `${S}/mass.db`, "HEAD", "--strict", "--json"]);
  const j = JSON.parse(r.out);
  const ob = j.files.filter((f: any) => f.deltaReason === "over-budget").length;
  const real = j.files.filter((f: any) => !f.deltaReason).length;
  check("mass: strict exit 1 with over-budget files present", r.code === 1 && ob > 0, `exit ${r.code}; real ${real}; over-budget ${ob}`);
  console.log("mass stderr lines:", r.err.split("\n").filter(Boolean).length);
}

// --- exit codes ---
{
  const base = `${S}/base.db`;
  rmSync(`${S}/does-not-exist.db`, { force: true });
  const cases: [string, string[], number][] = [
    ["usage: no args", ["diff"], 2],
    ["usage: one arg", ["diff", base], 2],
    ["usage: unknown flag", ["diff", base, "HEAD", "--nope"], 2],
    ["usage: --depth=2", ["diff", base, "HEAD", "--depth=2"], 2],
    ["usage: --depth 0", ["diff", base, "HEAD", "--depth", "0"], 2],
    ["usage: --depth -1", ["diff", base, "HEAD", "--depth", "-1"], 2],
    ["usage: --depth missing value", ["diff", base, "HEAD", "--depth"], 2],
    ["usage: --scope missing value", ["diff", base, "HEAD", "--scope"], 2],
    ["usage: extra positional", ["diff", base, "HEAD", "extra"], 2],
    ["git ref: not a commit", ["diff", base, "no-such-ref-xyz"], 2],
    ["git ref: range", ["diff", base, "HEAD~1..HEAD"], 2],
    ["missing database", ["diff", `${S}/does-not-exist.db`, "HEAD"], 2],
    ["non-git project root", ["diff", `${S}/nogit.db`, "HEAD"], 2],
  ];
  for (const [label, args, want] of cases) {
    const r = run(args);
    check(`exit ${want}: ${label}`, r.code === want && r.out.length === 0, `exit ${r.code}; stdout ${r.out.length}b; stderr ${JSON.stringify(short(r.err, 150))}`);
  }
  writeFileSync(`${S}/corrupt.db`, "this is not sqlite");
  const rc = run(["diff", `${S}/corrupt.db`, "HEAD"]);
  check("exit 4: corrupt database", rc.code === 4, `exit ${rc.code}; stderr ${JSON.stringify(short(rc.err, 200))}`);
  rmSync(`${S}/empty.db`, { force: true });
  run(["init", `${S}/empty.db`]);
  const re = run(["diff", `${S}/empty.db`, "HEAD"]);
  console.log(`empty db (no project root): exit ${re.code}; stderr ${JSON.stringify(short(re.err, 200))}`);
  mkdirSync(`${S}/dbdir`, { recursive: true });
  const rd = run(["diff", `${S}/dbdir`, "HEAD"]);
  console.log(`database path is a directory: exit ${rd.code}; stderr ${JSON.stringify(short(rd.err, 200))}`);
  writeFileSync(`${S}/zero.db`, "");
  const rz = run(["diff", `${S}/zero.db`, "HEAD"]);
  console.log(`zero-byte database file: exit ${rz.code}; stderr ${JSON.stringify(short(rz.err, 200))}`);
}

// --- other verbs with a missing database, to see what a reader of the general table expects ---
{
  let i = 0;
  for (const verb of [["stats"], ["search", "x"], ["verify", "x"], ["affected", "src/a.ts"], ["diff"]]) {
    const miss = `${S}/missing-${i++}.db`;
    rmSync(miss, { force: true });
    const args = verb[0] === "diff" ? ["diff", miss, "HEAD"] : [verb[0], miss, ...verb.slice(1)];
    const r = run(args);
    let created = "no file";
    try { created = `file created, ${readFileSync(miss).length} bytes`; } catch {}
    console.log(`${verb[0]} on a missing database: exit ${r.code}; stderr ${JSON.stringify(short(r.err, 120))}; ${created}`);
  }
  // a SQLite file that is not a repo-graph database
  const { Database } = await import("bun:sqlite");
  rmSync(`${S}/foreign.db`, { force: true });
  const fdb = new Database(`${S}/foreign.db`);
  fdb.run("create table t(x)");
  fdb.close();
  const rf = run(["diff", `${S}/foreign.db`, "HEAD"]);
  console.log(`diff on a foreign SQLite file: exit ${rf.code}; stderr ${JSON.stringify(short(rf.err, 160))}`);
}

// --- help ---
{
  const h = run(["help", "diff"]);
  console.log("help diff exit", h.code);
  console.log(h.out);
}
console.log(`FAILED CHECKS: ${failed}`);
