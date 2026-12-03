// Re-run of receipts R1 to R4 for git_diff_mode Phase 4. Run: bun receipts.ts <workdir>
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

const work = process.argv[2];
if (!work || !work.startsWith("/home/daniebo/.cache/repo-graph-scratch/")) throw new Error("bad workdir");
const REPO = "/home/daniebo/Desktop/repo-graph";
const CLI = join(REPO, "graphing-tools/repo-graph.ts");
const BIN = join(REPO, "bin/repo-graph");
mkdirSync(join(work, "tmp"), { recursive: true });
const env = { ...process.env, TMPDIR: join(work, "tmp") };
const run = (cmd: string, args: string[], cwd: string) => {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "", ms: performance.now() - t0 };
};
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const results: Array<{ id: string; ok: boolean; note: string }> = [];
const check = (id: string, ok: boolean, note: string) => {
  results.push({ id, ok, note });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}: ${note}`);
};

// R1: scratch clone smoke
const clone = join(work, "clone");
const cdb = join(work, "clone.db");
rmSync(clone, { recursive: true, force: true });
rmSync(cdb, { force: true });
const cl = run("git", ["clone", "-q", REPO, clone], work);
check("R1 clone", cl.code === 0, `exit ${cl.code}`);
const cs = run("bun", [CLI, "scan", clone, cdb], clone);
check("R1 scan", cs.code === 0 && existsSync(cdb), `exit ${cs.code} ${cs.out.trim().split("\n").pop()}`);
const pp = join(clone, "graphing-tools/paths.ts");
const lines = readFileSync(pp, "utf8").split("\n");
const at = lines.findIndex((l) => l.startsWith("export function toRelativePath"));
lines.splice(at + 1, 0, "  const acceptanceMarker = 1;");
writeFileSync(pp, lines.join("\n"));
const d1 = run("bun", [CLI, "diff", cdb, "HEAD", "--json"], clone);
const r1 = JSON.parse(d1.out);
const pe = r1.files.find((f: any) => f.path === "graphing-tools/paths.ts");
console.log("R1 paths.ts entry:", JSON.stringify(pe));
check("R1 diff exit 0 and modified", d1.code === 0 && pe?.status === "modified", `exit ${d1.code} status ${pe?.status} nodes ${JSON.stringify(pe?.nodes)} edges ${JSON.stringify(pe?.edges)}`);
check("R1 counts real (not null)", Number.isInteger(pe?.nodes?.changed) && pe.nodes.changed >= 1, `changed ${pe?.nodes?.changed}`);

// R2 and R3: performance and read-only
const gdb = join(work, "graph.db");
rmSync(gdb, { force: true });
const gs = run("bun", [CLI, "scan", REPO, gdb], REPO);
check("R2 scan", gs.code === 0, `exit ${gs.code} ${gs.out.trim().split("\n").pop()}`);
const before = sha(gdb);
const d2 = run("bun", [CLI, "diff", gdb, "HEAD~50", "--json"], REPO);
const r2 = JSON.parse(d2.out);
check("R2 exit 0, under 30 s, at most 500 files", d2.code === 0 && d2.ms < 30000 && r2.files.length <= 500, `exit ${d2.code} wall ${(d2.ms / 1000).toFixed(2)} s files ${r2.files.length}`);
const after = sha(gdb);
check("R3 DB hash equal", before === after, `${before.slice(0, 16)} -> ${after.slice(0, 16)}`);
check("R3 no sidecar", !existsSync(gdb + "-wal") && !existsSync(gdb + "-shm") && !existsSync(gdb + "-journal"), "no wal, shm, or journal file");

// R4: existing compiled binary (not rebuilt)
check("R4 binary present", existsSync(BIN) && statSync(BIN).size > 1_000_000, `size ${statSync(BIN).size}`);
const b1 = run(BIN, ["diff", gdb, "HEAD~1", "--json"], REPO);
check("R4 valid ref exits 0", b1.code === 0 && (() => { try { JSON.parse(b1.out); return true; } catch { return false; } })(), `exit ${b1.code}`);
const b2 = run(BIN, ["diff", gdb, "no-such-ref"], REPO);
check("R4 bad ref exits 2", b2.code === 2, `exit ${b2.code} ${b2.err.trim()}`);
const b3 = run(BIN, ["diff", "--bogus"], REPO);
check("R4 --bogus exits 2", b3.code === 2, `exit ${b3.code}`);
check("R4 binary left DB unchanged", sha(gdb) === before, "hash equal");

const failed = results.filter((r) => !r.ok);
console.log(`\nTOTAL ${results.length} checks, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
