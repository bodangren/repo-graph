// Q5: DB read-only after the r3 delta. Uses the q3-reach project (30 modified files, valid reach table) and the q1 unsafe-path projects.
// Checks sha256, mtime and directory listing before and after human, JSON and traced runs; DB opens by flag; write-mode opens, unlink,
// rename and mkdir outside TMPDIR; sidecar touches; a 0444 DB in a 0555 directory.
import { runDiff, runDiffTraced, anyTouch, join, SCRATCH, readdirSync, statSync, chmodSync, sha, anyTouch as at } from "./lib";
import { copyFileSync } from "fs";

void at;
const targets: Array<{ name: string; root: string; db: string; tmp: string }> = [];
const q3 = join(SCRATCH, "work", "q3-reach");
targets.push({ name: "q3-reach (30 stale files, reach table valid)", root: join(q3, "proj"), db: join(q3, "v-normal.db"), tmp: join(q3, "tmp") });
for (const c of ["zero-symlink", "outside-parent-symlink", "hardlink-outside"]) {
  const b = join(SCRATCH, "work", "q1-" + c);
  targets.push({ name: "q1-" + c, root: join(b, "proj"), db: join(b, "proj.db"), tmp: join(b, "tmp") });
}
for (const t of targets) {
  const dir = join(t.db, "..");
  const listing = () => readdirSync(dir).sort().join(",");
  const before = { sha: sha(t.db), mtime: statSync(t.db).mtimeMs, listing: listing() };
  const human = runDiff(t.db, ["base", "--strict"], t.tmp, { cwd: t.root });
  const json = runDiff(t.db, ["base", "--json", "--depth", "3"], t.tmp, { cwd: t.root });
  const tr = runDiffTraced(t.db, ["base", "--json"], t.tmp, join(t.tmp, "trace-ro.txt"), t.root, 30000, "openat,open,unlink,unlinkat,rename,renameat,renameat2,mkdir,mkdirat,newfstatat,statx");
  const after = { sha: sha(t.db), mtime: statSync(t.db).mtimeMs, listing: listing() };
  const lines = tr.trace.split("\n");
  const dbName = t.db.split("/").pop()!;
  const dbOpens = lines.filter((l) => l.includes(dbName + '"') && /openat/.test(l));
  const writeOpens = lines.filter((l) => /openat/.test(l) && /O_WRONLY|O_RDWR|O_CREAT|O_TRUNC/.test(l) && !l.includes(t.tmp) && !l.includes("/dev/null") && !l.includes("trace_marker"));
  const mut = lines.filter((l) => /^\d+\s+(unlink|unlinkat|rename|renameat|renameat2|mkdir|mkdirat)\(/.test(l) && !/ENOENT|EEXIST/.test(l) && !l.includes(t.tmp));
  const sidecarOpens = lines.filter((l) => /openat/.test(l) && /proj\.db-(wal|journal|shm)/.test(l));
  console.log(`TARGET ${t.name}: human exit ${human.code}, json exit ${json.code}, traced exit ${tr.code}`);
  console.log(`  DB sha equal ${before.sha === after.sha}, mtime equal ${before.mtime === after.mtime}, listing equal ${before.listing === after.listing} (${after.listing})`);
  console.log(`  DB opens ${dbOpens.length}: ${dbOpens.map((l) => (l.match(/O_[A-Z_|]+/) ?? [""])[0]).join(" ; ")}`);
  console.log(`  write-mode opens outside TMPDIR (excluding /dev/null): ${writeOpens.length}; unlink/rename/mkdir outside TMPDIR: ${mut.length}; sidecar OPENS (not stat): ${sidecarOpens.length}`);
  for (const l of [...writeOpens, ...mut].slice(0, 3)) console.log("    ", l.slice(0, 170));
}
// 0444 DB in a 0555 directory (copy of the q3 normal DB into a fresh dir under the scratch root)
const roDir = join(SCRATCH, "work", "q5-ro");
require("fs").mkdirSync(roDir, { recursive: true });
const roDb = join(roDir, "ro.db");
copyFileSync(join(q3, "v-normal.db"), roDb);
chmodSync(roDb, 0o444);
chmodSync(roDir, 0o555);
const ro = runDiff(roDb, ["base", "--json"], join(q3, "tmp"), { cwd: join(q3, "proj") });
console.log("0444 DB in 0555 dir: exit", ro.code, "valid JSON", (() => { try { JSON.parse(ro.out); return true; } catch { return false; } })(), "listing", readdirSync(roDir).sort().join(","));
chmodSync(roDir, 0o755);
chmodSync(roDb, 0o644);
void anyTouch;
