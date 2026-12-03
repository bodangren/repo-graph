// p4: DB read-only evidence. Usage: bun p4-readonly.ts <mode>
// modes: default | wal | ambiguous-10000 | from-depth
// Prints hash/mtime before and after, directory listing, and strace summary of file writes.
import { mkdirSync, readdirSync, rmSync, statSync, readFileSync } from "fs";
import { join } from "path";
import { Database } from "bun:sqlite";
import { CLI, SCRATCH, TMP, fill, makeDbAt, sha, show, smallDb } from "./lib";

const mode = process.argv[2] ?? "default";
const dir = join(SCRATCH, `ro-${mode}`);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const dbPath = join(dir, "db.sqlite");

if (mode === "wal") {
  const db = makeDbAt(dbPath);
  db.exec("PRAGMA journal_mode=WAL");
  fill(
    db,
    [
      { id: "function:/rg-probe/a.ts:alpha", type: "function", name: "alpha", file_path: "/rg-probe/a.ts", package_id: "root" },
      { id: "function:/rg-probe/a.ts:beta", type: "function", name: "beta", file_path: "/rg-probe/a.ts", package_id: "root" },
    ],
    [{ source: "function:/rg-probe/a.ts:alpha", target: "function:/rg-probe/a.ts:beta", type: "calls" }],
  );
  db.close();
} else if (mode === "ambiguous-10000") {
  const db = makeDbAt(dbPath);
  const ns = Array.from({ length: 10000 }, (_, i) => ({
    id: `function:/rg-probe/f${i}.ts:dup`,
    type: "function",
    name: "dup",
    file_path: `/rg-probe/f${i}.ts`,
    package_id: "root",
  }));
  fill(db, ns, []);
  db.close();
} else {
  smallDb(dbPath);
}

function listing(): string {
  return readdirSync(dir)
    .sort()
    .map((f) => `${f}:${statSync(join(dir, f)).size}`)
    .join(", ");
}
const st0 = statSync(dbPath);
const h0 = sha(dbPath);
console.log(`before: dir=[${listing()}] mtimeMs=${st0.mtimeMs} sha=${h0.slice(0, 16)}`);

const trace = join(dir, "strace.txt");
const args =
  mode === "ambiguous-10000"
    ? ["export-dot", dbPath, "--from", "dup"]
    : mode === "from-depth"
      ? ["export-dot", dbPath, "--from", "alpha", "--depth", "3"]
      : ["export-dot", dbPath];
const t0 = performance.now();
const p = Bun.spawnSync(
  ["strace", "-f", "-o", trace, "-e", "trace=file,openat,write,pwrite64,unlink,unlinkat,rename,renameat2,mkdir,mkdirat,ftruncate,truncate,fsync,fdatasync,fcntl", "bun", CLI, ...args],
  { cwd: dir, env: { ...process.env, TMPDIR: TMP }, stdout: "pipe", stderr: "pipe", timeout: 60000 } as never,
);
const ms = Math.round(performance.now() - t0);
const err = p.stderr.toString();
console.log(`run: exit=${p.exitCode} ${ms} ms stdoutLen=${p.stdout.length} stderrLen=${err.length} stderrLines=${err.split("\n").length - 1}`);
console.log(`stderr head=${show(err.slice(0, 200))}`);
const st1 = statSync(dbPath);
console.log(`after:  dir=[${listing()}] mtimeMs=${st1.mtimeMs} sha=${sha(dbPath).slice(0, 16)} sameHash=${sha(dbPath) === h0} sameMtime=${st1.mtimeMs === st0.mtimeMs}`);

const lines = readFileSync(trace, "utf8").split("\n");
const dbOpens = lines.filter((l) => l.includes("db.sqlite") && /openat|open\(/.test(l));
console.log(`strace: ${lines.length} lines; opens touching db.sqlite*:`);
for (const l of dbOpens) console.log("  " + l.replace(/^\d+\s+/, "").slice(0, 200));
const writeOpen = lines.filter((l) => /openat\(.*(O_WRONLY|O_RDWR|O_CREAT|O_TRUNC)/.test(l) && !l.includes("trace_marker") && !l.includes("/proc/") && !l.includes("/dev/"));
console.log(`opens with O_WRONLY/O_RDWR/O_CREAT/O_TRUNC (excluding bun's own trace_marker, /proc, /dev): ${writeOpen.length}`);
for (const l of writeOpen.slice(0, 8)) console.log("  " + l.replace(/^\d+\s+/, "").slice(0, 220));
const mut = lines.filter((l) => /\b(unlink|unlinkat|rename|renameat2|mkdir|mkdirat|ftruncate|truncate|pwrite64|fsync|fdatasync)\(/.test(l));
console.log(`mutating syscalls: ${mut.length}`);
for (const l of mut.slice(0, 8)) console.log("  " + l.replace(/^\d+\s+/, "").slice(0, 200));
// write() to a file descriptor other than 1/2
const wr = lines.filter((l) => /\bwrite\((\d+),/.test(l)).map((l) => Number(l.match(/\bwrite\((\d+),/)![1]));
console.log(`write() fds: ${JSON.stringify([...new Set(wr)])}`);
