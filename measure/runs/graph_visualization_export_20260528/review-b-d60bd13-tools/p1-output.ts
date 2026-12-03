// p1: --output path attack surface. Runs the real CLI as a subprocess in scratch case dirs.
import { chmodSync, linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { SCRATCH, describe, runCli, sha, show, smallDb, tree } from "./lib";

const BASE = join(SCRATCH, "o");
rmSync(BASE, { recursive: true, force: true });
mkdirSync(BASE, { recursive: true });

interface Case {
  name: string;
  setup?: (dir: string, db: string) => void;
  cwd?: (dir: string) => string;
  args: (dir: string, db: string) => string[]; // args after the db path is inserted by this fn
  note?: string;
}

const cases: Case[] = [
  { name: "01-relative", args: (d, db) => [db, "-o", "out.dot"] },
  {
    name: "02-traversal",
    setup: (d) => mkdirSync(join(d, "sub")),
    cwd: (d) => join(d, "sub"),
    args: (d, db) => [db, "-o", "../up/out.dot"],
  },
  { name: "03-absolute", args: (d, db) => [db, "-o", join(d, "abs", "out.dot")] },
  {
    name: "04-symlink-target-to-victim",
    setup: (d) => {
      writeFileSync(join(d, "victim.txt"), "VICTIM-ORIGINAL");
      symlinkSync("victim.txt", join(d, "out.dot"));
    },
    args: (d, db) => [db, "-o", "out.dot"],
  },
  {
    name: "05-symlink-parent-dir",
    setup: (d) => {
      mkdirSync(join(d, "real"));
      symlinkSync("real", join(d, "linkdir"));
    },
    args: (d, db) => [db, "-o", "linkdir/out.dot"],
  },
  {
    name: "06-dangling-symlink-target",
    setup: (d) => symlinkSync("does-not-exist.txt", join(d, "out.dot")),
    args: (d, db) => [db, "-o", "out.dot"],
  },
  { name: "07-equals-db-relative", args: (d, db) => ["db.sqlite", "-o", "db.sqlite"] },
  { name: "08-equals-db-abs-vs-rel", args: (d, db) => [db, "-o", "db.sqlite"] },
  { name: "09-equals-db-dotdot", args: (d, db) => ["db.sqlite", "-o", "./x/../db.sqlite"] },
  { name: "10-equals-db-trailing-slash", args: (d, db) => ["db.sqlite", "-o", "db.sqlite/"] },
  {
    name: "11-symlink-to-db",
    setup: (d) => symlinkSync("db.sqlite", join(d, "link-to-db")),
    args: (d, db) => ["db.sqlite", "-o", "link-to-db"],
  },
  {
    name: "12-db-is-symlink-output-real",
    setup: (d) => {
      symlinkSync("db.sqlite", join(d, "dblink"));
    },
    args: (d, db) => ["dblink", "-o", "db.sqlite"],
  },
  {
    name: "13-hardlink-to-db",
    setup: (d) => linkSync(join(d, "db.sqlite"), join(d, "hard.dot")),
    args: (d, db) => ["db.sqlite", "-o", "hard.dot"],
  },
  {
    name: "14-parent-symlink-to-db-dir",
    setup: (d) => symlinkSync(".", join(d, "selfdir")),
    args: (d, db) => ["db.sqlite", "-o", "selfdir/db.sqlite"],
  },
  {
    name: "15-existing-dir",
    setup: (d) => mkdirSync(join(d, "adir")),
    args: (d, db) => ["db.sqlite", "-o", "adir"],
  },
  {
    name: "16-symlink-to-dir",
    setup: (d) => {
      mkdirSync(join(d, "adir"));
      symlinkSync("adir", join(d, "dlink"));
    },
    args: (d, db) => ["db.sqlite", "-o", "dlink"],
  },
  {
    name: "17-dot-and-slash",
    args: (d, db) => ["db.sqlite", "-o", "."],
  },
  {
    name: "18-trailing-slash-missing-dir",
    args: (d, db) => ["db.sqlite", "-o", "newdir/"],
  },
  {
    name: "19-readonly-target-file",
    setup: (d) => {
      writeFileSync(join(d, "out.dot"), "OLD", { mode: 0o400 });
      chmodSync(join(d, "out.dot"), 0o400);
    },
    args: (d, db) => ["db.sqlite", "-o", "out.dot"],
  },
  {
    name: "20-private-0600-target",
    setup: (d) => {
      writeFileSync(join(d, "out.dot"), "OLD");
      chmodSync(join(d, "out.dot"), 0o600);
    },
    args: (d, db) => ["db.sqlite", "-o", "out.dot"],
  },
  {
    name: "21-readonly-folder",
    setup: (d) => {
      mkdirSync(join(d, "ro"));
      chmodSync(join(d, "ro"), 0o555);
    },
    args: (d, db) => ["db.sqlite", "-o", "ro/out.dot"],
  },
  {
    name: "22-readonly-folder-missing-sub",
    setup: (d) => {
      mkdirSync(join(d, "ro"));
      chmodSync(join(d, "ro"), 0o555);
    },
    args: (d, db) => ["db.sqlite", "-o", "ro/a/b/out.dot"],
  },
  {
    name: "23-path-through-file",
    setup: (d) => writeFileSync(join(d, "afile"), "x"),
    args: (d, db) => ["db.sqlite", "-o", "afile/sub/out.dot"],
  },
  {
    name: "24-path-through-dangling-link",
    setup: (d) => symlinkSync("nowhere", join(d, "dang")),
    args: (d, db) => ["db.sqlite", "-o", "dang/out.dot"],
  },
  {
    name: "25-long-component-300",
    args: (d, db) => ["db.sqlite", "-o", "a".repeat(300) + ".dot"],
  },
  {
    name: "26-long-path-deep",
    args: (d, db) => ["db.sqlite", "-o", "d/".repeat(1800) + "out.dot"],
  },
  {
    name: "27-long-path-over-PATH_MAX",
    args: (d, db) => ["db.sqlite", "-o", "d/".repeat(2300) + "out.dot"],
  },
  {
    name: "28-newline-in-path",
    args: (d, db) => ["db.sqlite", "-o", "line1\nFAKE: Dropped edges: dangling=0, filtered=0\nout.dot"],
  },
  {
    name: "29-ansi-in-path",
    args: (d, db) => ["db.sqlite", "-o", "\x1b[31mred\x1b[0m‮evil.dot"],
  },
  {
    name: "30-fifo-target",
    setup: (d) => {
      Bun.spawnSync(["mkfifo", join(d, "out.fifo")]);
    },
    args: (d, db) => ["db.sqlite", "-o", "out.fifo"],
  },
  { name: "31-dev-null", args: (d, db) => ["db.sqlite", "-o", "/dev/null"] },
  { name: "32-dev-stdout", args: (d, db) => ["db.sqlite", "-o", "/dev/stdout"] },
  { name: "33-proc-self-fd-1", args: (d, db) => ["db.sqlite", "-o", "/proc/self/fd/1"] },
  { name: "34-db-sidecar-journal", args: (d, db) => ["db.sqlite", "-o", "db.sqlite-journal"] },
  { name: "35-db-sidecar-wal", args: (d, db) => ["db.sqlite", "-o", "db.sqlite-wal"] },
  { name: "36-tilde-literal", args: (d, db) => ["db.sqlite", "-o", "~/out.dot"] },
  { name: "37-url-like", args: (d, db) => ["db.sqlite", "-o", "file:///etc/x.dot"] },
  { name: "38-output-empty-from-nomatch", args: (d, db) => ["db.sqlite", "--from", "zzz-no-such", "-o", "nomatch/out.dot"] },
  { name: "39-refusal-no-dirs-created", args: (d, db) => ["db.sqlite", "-o", "newparent/../db.sqlite"] },
];

for (const c of cases) {
  const dir = join(BASE, c.name);
  mkdirSync(dir, { recursive: true });
  const db = join(dir, "db.sqlite");
  smallDb(db);
  c.setup?.(dir, db);
  const cwd = c.cwd ? c.cwd(dir) : dir;
  const before = sha(db);
  const beforeTree = tree(dir).length;
  const r = runCli(["export-dot", ...c.args(dir, db)], cwd, { timeoutMs: 30000 });
  const after = sha(db);
  console.log(`\n=== ${c.name} (${r.ms} ms)`);
  console.log(`exit=${r.code} signal=${r.signal} dbHashSame=${before === after} stdoutLen=${r.stdout.length}`);
  console.log(`stderr=${show(r.stderr, 400)}`);
  if (c.name === "31-dev-null") {
    console.log(`/dev/null still: ${describe("/dev/null")}`);
  }
  if (c.name !== "26-long-path-deep" && c.name !== "27-long-path-over-PATH_MAX") {
    for (const l of tree(dir)) console.log(`  ${l}`);
  } else {
    const t = tree(dir);
    console.log(`  tree entries=${t.length} (before=${beforeTree}); last=${t[t.length - 1]?.slice(-80)}`);
  }
}
// restore perms so the scratch can be inspected
for (const d of ["21-readonly-folder", "22-readonly-folder-missing-sub"]) {
  try {
    chmodSync(join(BASE, d, "ro"), 0o755);
  } catch {}
}
