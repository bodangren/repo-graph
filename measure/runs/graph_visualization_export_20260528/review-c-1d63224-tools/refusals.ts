// Review C r2 scratch: the five refusal rows (and extra alias rows) against the real head CLI,
// with the base (d60bd13) text shown for contrast. Asserts the exact spec text on head.
// Usage: bun refusals.ts <scratch-root>
import { join, resolve, dirname, basename } from "node:path";
import { mkdirSync, symlinkSync, linkSync, readdirSync, readFileSync, statSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";

const S = process.argv[2]!;
const BASE = join(S, "base/graphing-tools/repo-graph.ts");
const HEAD = process.env.HEAD_CLI ?? "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const db = join(S, "repo.db");
const cwd = join(S, "cwd-refusal");
const sandbox = join(S, "refusals");
rmSync(sandbox, { recursive: true, force: true });
rmSync(cwd, { recursive: true, force: true });
mkdirSync(sandbox, { recursive: true });
mkdirSync(cwd, { recursive: true });
const dbState = () => createHash("sha256").update(readFileSync(db)).digest("hex").slice(0, 16) + "@" + statSync(db).mtimeMs;
const dbName = basename(db);
const dbDir = dirname(db);

// Fixtures first, so the listing before and after the rows is comparable.
const link = join(sandbox, "link.dot");
symlinkSync(db, link);
const hard = join(sandbox, "hard.dot");
linkSync(db, hard);
const d = join(sandbox, "adir");
mkdirSync(d);
const dirAlias = join(sandbox, "dir-alias");
symlinkSync(S, dirAlias);
const dirLink = join(sandbox, "dirlink");
symlinkSync(d, dirLink);

const h0 = dbState();
const listing = () => [readdirSync(cwd).join(","), readdirSync(sandbox).join(","), readdirSync(dbDir).join(",")].join(" | ");
const l0 = listing();

function run(cli: string, args: string[]) {
  const r = Bun.spawnSync(["bun", cli, "export-dot", ...args], { cwd, env: { ...process.env, TMPDIR: join(S, "tmp") } });
  return { code: r.exitCode ?? -1, out: r.stdout.length, err: r.stderr.toString() };
}
let bad = 0;
function row(label: string, args: string[], expected: string | undefined, expectCode = 2) {
  const h = run(HEAD, args);
  const b = run(BASE, args);
  const lines = h.err.split("\n").filter((l) => l !== "");
  const ok = h.code === expectCode && h.out === 0 && (expected === undefined || (lines.length === 1 && lines[0] === expected));
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "BAD "} ${label}\n  args: ${args.map((a) => JSON.stringify(a)).join(" ")}\n  head exit=${h.code} stdout=${h.out}B stderr=${JSON.stringify(h.err.trimEnd())}\n  base exit=${b.code} stdout=${b.out}B stderr=${JSON.stringify(b.err.trimEnd())}${expected !== undefined ? `\n  expected line: ${JSON.stringify(expected)}` : ""}`);
}
const dbText = (p: string) => `Refused --output ${p}: it is the database file.`;
const dirText = (p: string) => `Refused --output ${p}: it is a directory.`;

// Five spec rows.
row("1 database path", [db, "-o", db], dbText(db));
row("2 symlink to the database", [db, "-o", link], dbText(link));
row("4 existing directory", [db, "-o", d], dirText(d));
row("4b existing directory with trailing slash", [db, "-o", d + "/"], dirText(d));
row("5 missing database", [join(S, "nosuch.db"), "-o", join(sandbox, "never.dot")], `Database not found: ${join(S, "nosuch.db")}`);

// Alias rows.
row("a1 <dbdir>/./<dbname>", [db, "-o", `${dbDir}/./${dbName}`], dbText(db));
row("a2 <dbdir>/../<dbdirname>/<dbname>", [db, "-o", `${dbDir}/../${basename(dbDir)}/${dbName}`], dbText(db));
row("a3 relative path to the db (../repo.db from the cwd)", [db, "-o", `../${dbName}`], dbText(resolve(cwd, `../${dbName}`)));
row("a4 relative db argument and relative -o", [`../${dbName}`, "-o", `../${dbName}`], dbText(resolve(cwd, `../${dbName}`)));
row("a5 through a symlinked directory", [db, "-o", `${dirAlias}/${dbName}`], dbText(`${dirAlias}/${dbName}`));
row("a6 symlink to a directory", [db, "-o", dirLink], dirText(dirLink));
row("a7 db given through a symlink, -o the real db", [link, "-o", db], dbText(db));
row("a8 existing directory = the cwd (.)", [db, "-o", "."], dirText(cwd));
console.log(`\nrefusal rows bad=${bad}`);
console.log("db sha+mtime unchanged after the refusal rows:", dbState() === h0);
console.log("listing unchanged after the refusal rows:", listing() === l0);

// Hardlink row (not in the spec): the rename replaces the link entry, so the db must stay intact.
const inoDb = statSync(db).ino;
row("3 hardlink to the database (not in the spec; exit 0 expected, db intact)", [db, "-o", hard], undefined, 0);
console.log(`  after the hardlink row: db sha+mtime unchanged=${dbState() === h0}; db inode unchanged=${statSync(db).ino === inoDb}; db nlink=${statSync(db).nlink}; hard.dot size=${statSync(hard).size}B, same inode as db=${statSync(hard).ino === inoDb}`);
console.log("temp files left anywhere:", [dbDir, sandbox, cwd].flatMap((p) => readdirSync(p).filter((f) => f.endsWith(".tmp"))).join(",") || "none");
console.log("wal/shm/journal near db:", readdirSync(dbDir).filter((f) => /-wal$|-shm$|-journal$/.test(f)).join(",") || "none");
