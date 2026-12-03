// Performance, read-only, and compiled-binary receipts. Run: bun receipts.ts <workdir>
// Scans the repo into a scratch DB, times `diff HEAD~50`, and runs the compiled binary.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const work = process.argv[2];
if (!work || !work.startsWith("/home/daniebo/.cache/repo-graph-scratch/final-67630c8/")) throw new Error("bad workdir");
const REPO = "/home/daniebo/Desktop/repo-graph";
mkdirSync(join(work, "tmp"), { recursive: true });
const env = { ...process.env, TMPDIR: join(work, "tmp") };
const db = join(work, "graph.db");
rmSync(db, { force: true });
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const run = (cmd: string, args: string[]) => {
  const t = Date.now();
  const r = spawnSync(cmd, args, { cwd: REPO, env, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "", ms: Date.now() - t };
};
const results: Array<{ id: string; ok: boolean; note: string }> = [];
function check(id: string, ok: boolean, note: string) {
  results.push({ id, ok, note });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}: ${note}`);
}

const scan = run("bun", [join(REPO, "graphing-tools/repo-graph.ts"), "scan", REPO, db]);
check("scan repo into scratch DB", scan.code === 0 && existsSync(db), `exit ${scan.code} in ${scan.ms} ms`);
const h0 = sha(db);
const m0 = lstatSync(db).mtimeMs;

// R2: 50-commit ref
const perf = run("bun", [join(REPO, "graphing-tools/repo-graph.ts"), "diff", db, "HEAD~50", "--json"]);
const rep = JSON.parse(perf.out);
check("R2 diff HEAD~50 exits 0", perf.code === 0, `exit ${perf.code}`);
check("R2 file count within the 500 limit", rep.files.length <= 500, `files ${rep.files.length}`);
check("R2 under 30 s", perf.ms < 30000, `${perf.ms} ms`);
const perf2 = run("bun", [join(REPO, "graphing-tools/repo-graph.ts"), "diff", db, "HEAD~50", "--committed", "--json"]);
check("R2 committed mode under 30 s", perf2.code === 0 && perf2.ms < 30000, `exit ${perf2.code} ${perf2.ms} ms`);
// R3: read-only
check("R3 DB hash unchanged", sha(db) === h0, `${h0.slice(0, 12)} -> ${sha(db).slice(0, 12)}`);
check("R3 DB mtime unchanged", lstatSync(db).mtimeMs === m0, "equal");
check("R3 no sidecar files in scratch dir", readdirSync(work).filter((f) => /-(wal|shm|journal)$/.test(f)).length === 0, "none");

// R4: compiled binary (built before this script by the heavy wrapper)
const bin = join(REPO, "bin/repo-graph");
check("R4 binary exists", existsSync(bin), `${lstatSync(bin).size} bytes, mtime ${new Date(lstatSync(bin).mtimeMs).toISOString()}`);
const ok = run(bin, ["diff", db, "HEAD~1", "--json"]);
let okJson = false;
try {
  const j = JSON.parse(ok.out);
  okJson = Array.isArray(j.files) && j.ref === "HEAD~1";
} catch {}
check("R4 binary valid ref exits 0 with JSON", ok.code === 0 && okJson, `exit ${ok.code}`);
const badRef = run(bin, ["diff", db, "no-such-ref"]);
check("R4 binary invalid ref exits 2", badRef.code === 2 && /does not name a commit/.test(badRef.err), `exit ${badRef.code} ${JSON.stringify(badRef.err.trim())}`);
const bogus = run(bin, ["diff", "--bogus"]);
check("R4 binary usage error exits 2", bogus.code === 2, `exit ${bogus.code}`);
const wide = run(bin, ["diff", db, "HEAD~50", "--json"]);
check("R4 binary diff HEAD~50 under 30 s", wide.code === 0 && wide.ms < 30000 && JSON.parse(wide.out).files.length === rep.files.length, `exit ${wide.code} ${wide.ms} ms`);
check("R4 binary leaves DB unchanged", sha(db) === h0, "hash equal");
const help = run(bin, ["help", "diff"]);
check("R4 binary help diff states baseline design", help.code === 0 && /does not rebuild the graph at <git-ref>/.test(help.out), help.out.split("\n")[0]);

const failed = results.filter((r) => !r.ok);
console.log(`\nTOTAL ${results.length} checks, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
