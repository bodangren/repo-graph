// q5: DB read-only evidence at 1d63224. Usage: bun q5-readonly.ts <mode>
// modes: default | from-depth | to-file | refused
// Prints hash and mtime before and after, the folder listing, and a strace summary of opens and mutating syscalls.
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "fs";
import { join } from "path";
import { SCRATCH, TMP, CLI, sha, show, smallDb } from "./lib";

const mode = process.argv[2] ?? "default";
const dir = join(SCRATCH, `ro-${mode}`);
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, "outdir"), { recursive: true });
const dbPath = join(dir, "db.sqlite");
smallDb(dbPath);

const listing = () =>
  readdirSync(dir)
    .sort()
    .map((f) => `${f}:${statSync(join(dir, f)).size}`)
    .join(", ");
const st0 = statSync(dbPath);
const h0 = sha(dbPath);
console.log(`before: dir=[${listing()}] mtimeMs=${st0.mtimeMs} sha=${h0.slice(0, 16)}`);

const args =
  mode === "from-depth"
    ? ["export-dot", dbPath, "--from", "alpha", "--depth", "3"]
    : mode === "to-file"
      ? ["export-dot", dbPath, "-o", join(dir, "outdir", "out.dot")]
      : mode === "refused"
        ? ["export-dot", dbPath, "-o", dbPath]
        : ["export-dot", dbPath];
const trace = join(SCRATCH, `strace-${mode}.txt`);
const p = Bun.spawnSync(
  ["strace", "-f", "-o", trace, "-e", "trace=file,openat,write,pwrite64,unlink,unlinkat,rename,renameat2,mkdir,mkdirat,ftruncate,truncate,fsync,fdatasync", "bun", CLI, ...args],
  { cwd: dir, env: { ...process.env, TMPDIR: TMP }, stdout: "pipe", stderr: "pipe", timeout: 60000 } as never,
);
const err = p.stderr.toString();
console.log(`run: exit=${p.exitCode} stdoutLen=${p.stdout.length} stderr=${show(err.replace(/\n$/, ""), 160)}`);
const st1 = statSync(dbPath);
console.log(`after:  dir=[${listing()}] mtimeMs=${st1.mtimeMs} sha=${sha(dbPath).slice(0, 16)} sameHash=${sha(dbPath) === h0} sameMtime=${st1.mtimeMs === st0.mtimeMs}`);
console.log(`sidecars present: ${readdirSync(dir).filter((f) => /db\.sqlite-(wal|shm|journal)$/.test(f)).join(",") || "none"}`);

const lines = readFileSync(trace, "utf8").split("\n");
const dbOpens = lines.filter((l) => l.includes("db.sqlite") && /openat\(/.test(l));
console.log(`strace: ${lines.length} lines; opens touching db.sqlite*:`);
for (const l of dbOpens) console.log("  " + l.replace(/^\d+\s+/, "").slice(0, 200));
const writeOpensOnDb = dbOpens.filter((l) => /O_WRONLY|O_RDWR|O_CREAT|O_TRUNC/.test(l));
console.log(`opens of db.sqlite* with O_WRONLY/O_RDWR/O_CREAT/O_TRUNC: ${writeOpensOnDb.length}`);
const allWriteOpens = lines.filter((l) => /openat\(.*(O_WRONLY|O_RDWR|O_CREAT|O_TRUNC)/.test(l) && !l.includes("trace_marker") && !l.includes("/proc/") && !l.includes("/dev/"));
console.log(`all opens with a write flag (excluding trace_marker, /proc, /dev): ${allWriteOpens.length}`);
for (const l of allWriteOpens.slice(0, 6)) console.log("  " + l.replace(/^\d+\s+/, "").slice(0, 200));
const mut = lines.filter((l) => /\b(unlink|unlinkat|rename|renameat2|mkdir|mkdirat|ftruncate|truncate|pwrite64|fsync|fdatasync)\(/.test(l));
console.log(`mutating syscalls: ${mut.length}`);
for (const l of mut.slice(0, 6)) console.log("  " + l.replace(/^\d+\s+/, "").slice(0, 200));
const mutOnDb = mut.filter((l) => l.includes("db.sqlite"));
console.log(`mutating syscalls that name db.sqlite*: ${mutOnDb.length}`);
