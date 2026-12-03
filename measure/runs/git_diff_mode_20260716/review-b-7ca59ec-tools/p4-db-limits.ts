// P4: read-only DB, failure paths, maxBuffer, no timeout, index side effect with --no-optional-locks.
import { makeProject, changeProject, runDiff, git, existsSync, writeFileSync, chmodSync, readdirSync, statSync, join, SCRATCH, sha, spawnSync, execFileSync, CLI, cleanEnv } from "./lib";
import { utimesSync, readFileSync } from "fs";
import { Database } from "bun:sqlite";

// --- DB unchanged, no side files, also from a read-only directory
{
  const { root, db, tmp } = makeProject("p4a");
  changeProject(root);
  const dir = join(SCRATCH, "work/p4a");
  const listing = () => readdirSync(dir).sort().join(",");
  const before = { sha: sha(db), mtime: statSync(db).mtimeMs, list: listing(), tmpList: readdirSync(tmp).join(",") };
  const r = runDiff(db, ["base", "--json"], tmp);
  const after = { sha: sha(db), mtime: statSync(db).mtimeMs, list: listing(), tmpList: readdirSync(tmp).join(",") };
  console.log("## DB sha same:", before.sha === after.sha, "mtime same:", before.mtime === after.mtime, "dir listing same:", before.list === after.list, "exit", r.code);
  console.log("   journal_mode of scanned DB:", new Database(db, { readonly: true }).query("PRAGMA journal_mode").get());
  chmodSync(db, 0o444);
  chmodSync(dir, 0o555);
  const r2 = runDiff(db, ["base"], tmp);
  console.log("## read-only dir + read-only file: exit", r2.code, JSON.stringify(r2.out.slice(0, 80)), JSON.stringify(r2.err));
  chmodSync(dir, 0o755);
  chmodSync(db, 0o644);

  // WAL-mode DB without -wal/-shm files
  const walDb = join(dir, "wal.db");
  const w = new Database(walDb);
  w.exec("PRAGMA journal_mode=WAL");
  w.close();
  console.log("   wal db files after close:", readdirSync(dir).filter((f) => f.startsWith("wal.db")).join(","));
}

// --- corrupt / foreign DB and DB without meta table
{
  const { root, db, tmp } = makeProject("p4b");
  const notDb = join(SCRATCH, "work/p4b/notdb.db");
  writeFileSync(notDb, "this is not sqlite\n".repeat(50));
  const r = runDiff(notDb, ["base"], tmp);
  console.log("## non-sqlite file: exit", r.code, JSON.stringify(r.out), JSON.stringify(r.err));
  const empty = join(SCRATCH, "work/p4b/empty.db");
  const e = new Database(empty);
  e.exec("CREATE TABLE x(a)");
  e.close();
  const r2 = runDiff(empty, ["base"], tmp);
  console.log("## sqlite without meta table: exit", r2.code, JSON.stringify(r2.out), JSON.stringify(r2.err));
  const r3 = runDiff(join(SCRATCH, "work/p4b/does-not-exist.db"), ["base"], tmp);
  console.log("## missing db: exit", r3.code, JSON.stringify(r3.err));
  const hostileDb = join(SCRATCH, "work/p4b/hostile-root.db");
  const h = new Database(db, { readonly: true });
  h.close();
  spawnSync("cp", [db, hostileDb]);
  const hw = new Database(hostileDb);
  hw.exec("UPDATE meta SET value='/etc' WHERE key='project_root'");
  hw.close();
  const r4 = runDiff(hostileDb, ["base"], tmp);
  console.log("## DB with project_root=/etc: exit", r4.code, JSON.stringify(r4.out), JSON.stringify(r4.err));
}

// --- git diff failure after rev-parse succeeded (corrupt index): exit code and message
{
  const { root, db, tmp } = makeProject("p4c");
  changeProject(root);
  writeFileSync(join(root, ".git/index"), "garbage-index-content");
  const r = runDiff(db, ["base"], tmp);
  console.log("## corrupt index: exit", r.code, JSON.stringify(r.out), JSON.stringify(r.err.slice(0, 400)));
}

// --- maxBuffer is honored by runGit (70 MB blob via cat-file) and returns undefined
{
  const { root } = makeProject("p4d");
  const big = join(SCRATCH, "work/p4d/big.bin");
  writeFileSync(big, Buffer.alloc(70 * 1024 * 1024, 97));
  const h = git(root, "hash-object", "-w", big).trim();
  const { runGit } = await import("../../../../graphing-tools/git");
  const t0 = Date.now();
  const out = runGit(["cat-file", "blob", h], root);
  console.log("## runGit with 70 MB output ->", out === undefined ? "undefined (maxBuffer hit, no partial output)" : "string length " + out.length, `${Date.now() - t0}ms`);
}

// --- no timeout: a slow fsmonitor hook blocks the verb for its whole duration
{
  const { root, db, tmp } = makeProject("p4e");
  changeProject(root);
  const hook = join(SCRATCH, "work/p4e/slow.sh");
  writeFileSync(hook, "#!/bin/sh\nsleep 4\nexit 0\n");
  chmodSync(hook, 0o755);
  git(root, "config", "core.fsmonitor", hook);
  const t0 = Date.now();
  const r = runDiff(db, ["base"], tmp);
  console.log("## slow hook: verb returned after", Date.now() - t0, "ms, exit", r.code, "(no timeout option on execFileSync)");
}

// --- does --no-optional-locks stop the index write?
{
  const { root } = makeProject("p4f");
  changeProject(root);
  const idx = join(root, ".git/index");
  const now = Date.now();
  utimesSync(join(root, "tsconfig.json"), new Date(now + 10000), new Date(now + 10000));
  const b = sha(idx);
  git(root, "--no-optional-locks", "diff", "--name-status", "-z", "base", "--");
  const a = sha(idx);
  console.log("## git --no-optional-locks diff: index changed", b !== a);
  git(root, "diff", "--name-status", "-z", "base", "--");
  console.log("## plain git diff: index changed after:", a !== sha(idx));
  utimesSync(join(root, "tsconfig.json"), new Date(now + 20000), new Date(now + 20000));
  const c = sha(idx);
  git(root, "diff-index", "--name-status", "-z", "-M", "--relative", "base", "--");
  console.log("## git diff-index (no refresh): index changed", c !== sha(idx));
}
