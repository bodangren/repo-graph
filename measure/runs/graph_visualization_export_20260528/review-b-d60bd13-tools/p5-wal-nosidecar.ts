// p5: WAL-mode DB with its sidecars removed (checkpointed first). Does a readonly export create sidecars?
// Also: delete-mode DB in a read-only folder; DB file itself mode 0444 in a read-only folder.
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync } from "fs";
import { join } from "path";
import { SCRATCH, fill, makeDbAt, runCli, sha, show } from "./lib";

function listing(dir: string): string {
  return readdirSync(dir)
    .sort()
    .map((f) => `${f}:${statSync(join(dir, f)).size}`)
    .join(", ");
}

function wal(dir: string): string {
  const dbPath = join(dir, "db.sqlite");
  const db = makeDbAt(dbPath);
  db.exec("PRAGMA journal_mode=WAL");
  fill(
    db,
    [
      { id: "function:/rg-probe/a.ts:alpha", type: "function", name: "alpha", file_path: "/rg-probe/a.ts", package_id: "root" },
    ],
    [],
  );
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  for (const s of ["-wal", "-shm"]) {
    try {
      unlinkSync(dbPath + s);
    } catch {}
  }
  return dbPath;
}

const base = join(SCRATCH, "p5");
rmSync(base, { recursive: true, force: true });

// A. WAL, writable dir, no sidecars
{
  const dir = join(base, "a");
  mkdirSync(dir, { recursive: true });
  const db = wal(dir);
  const h = sha(db);
  console.log(`A before: [${listing(dir)}]`);
  const r = runCli(["export-dot", db], dir);
  console.log(`A run: exit=${r.code} stdoutLen=${r.stdout.length} stderr=${show(r.stderr, 200)}`);
  console.log(`A after:  [${listing(dir)}] sameHash=${sha(db) === h}`);
}

// B. WAL, read-only dir, no sidecars (read-only media / mounted volume)
{
  const dir = join(base, "b");
  mkdirSync(dir, { recursive: true });
  const db = wal(dir);
  chmodSync(db, 0o444);
  chmodSync(dir, 0o555);
  const r = runCli(["export-dot", db], dir);
  console.log(`B run (WAL, read-only dir, no sidecars): exit=${r.code} stdoutLen=${r.stdout.length} stderr=${show(r.stderr, 300)}`);
  chmodSync(dir, 0o755);
}

// C. delete-mode, read-only dir and 0444 db file
{
  const dir = join(base, "c");
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "db.sqlite");
  const db = makeDbAt(dbPath);
  fill(db, [{ id: "n1", type: "function", name: "n1", file_path: "", package_id: null }], []);
  db.close();
  chmodSync(dbPath, 0o444);
  chmodSync(dir, 0o555);
  const r = runCli(["export-dot", dbPath], dir);
  console.log(`C run (delete mode, read-only dir, 0444 db): exit=${r.code} stdoutLen=${r.stdout.length} stderr=${show(r.stderr, 300)}`);
  chmodSync(dir, 0o755);
}

// D. a hot rollback journal next to the DB (leftover from a crashed writer): does a read-only open roll it back?
{
  const dir = join(base, "d");
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "db.sqlite");
  const db = makeDbAt(dbPath);
  fill(db, [{ id: "n1", type: "function", name: "n1", file_path: "", package_id: null }], []);
  db.close();
  // garbage journal: not a valid hot journal header
  require("fs").writeFileSync(dbPath + "-journal", Buffer.alloc(600, 0xab));
  const h = sha(dbPath);
  const r = runCli(["export-dot", dbPath], dir);
  console.log(`D run (garbage -journal present): exit=${r.code} stdoutLen=${r.stdout.length} stderr=${show(r.stderr, 300)}; journal still present=${readdirSync(dir).includes("db.sqlite-journal")}; sameHash=${sha(dbPath) === h}`);
}
