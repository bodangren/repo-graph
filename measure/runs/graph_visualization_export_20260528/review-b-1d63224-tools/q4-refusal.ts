// q4: the three --output refusal strings after 9d83933. Checks the exact text, the exit code, empty stdout,
// DB hash and mtime, no new file or folder, and whether control characters in a path reach stderr raw.
import { mkdirSync, rmSync, statSync, symlinkSync } from "fs";
import { join } from "path";
import { SCRATCH, runCli, sha, show, smallDb, tree } from "./lib";

const base = join(SCRATCH, "q4");
rmSync(base, { recursive: true, force: true });
mkdirSync(base, { recursive: true });

// Raw-control scan by code point: C0, DEL, C1, bidi controls, line and paragraph separators.
const RAW_CODES: Array<[number, number]> = [[0, 0x1f], [0x7f, 0x9f], [0x202a, 0x202e], [0x2066, 0x2069], [0x2028, 0x2029]];
const ESC_CH = String.fromCharCode(0x1b);
const BEL_CH = String.fromCharCode(0x07);
const RLO_CH = String.fromCharCode(0x202e);
function rawKinds(s: string): string {
  const kinds: string[] = [];
  if (s.includes(ESC_CH)) kinds.push("ESC");
  if (s.includes(BEL_CH)) kinds.push("BEL");
  if (s.includes(RLO_CH)) kinds.push("U+202E");
  const body = s.replace(/\n$/, "");
  if (body.includes("\n")) kinds.push("embedded-newline");
  const other = [...body.replaceAll("\n", "")].some((ch) => RAW_CODES.some(([lo, hi]) => ch.codePointAt(0)! >= lo && ch.codePointAt(0)! <= hi));
  if (other) kinds.push("other-control-or-bidi");
  return kinds.join(",") || "none";
}

let fails = 0;
function expect(name: string, ok: boolean, detail = "") {
  if (!ok) fails++;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? " :: " + detail : ""}`);
}

interface Case {
  name: string;
  setup?: (dir: string) => void;
  db: (dir: string) => string; // db path as passed on argv
  out: (dir: string) => string; // --output argv
  expectStderr: (dir: string) => string; // exact stderr
  dbFile?: (dir: string) => string; // real db file for hashing
}

const ESC = `${ESC_CH}[31mRED${ESC_CH}[0m`;
const OSC = `t${ESC_CH}]0;pwn${BEL_CH}.dot`;
const FORGE = "a\nWrote fake.dot: 1 nodes, 0 edges";
const BIDI_DIR = `dir${RLO_CH}evil`;
const cases: Case[] = [
  {
    name: "same path",
    db: (d) => join(d, "db.sqlite"),
    out: (d) => join(d, "db.sqlite"),
    expectStderr: (d) => `Refused --output ${join(d, "db.sqlite")}: it is the database file.\n`,
  },
  {
    name: "relative alias ./x/../db.sqlite",
    setup: (d) => mkdirSync(join(d, "x")),
    db: (d) => join(d, "db.sqlite"),
    out: () => "./x/../db.sqlite",
    expectStderr: (d) => `Refused --output ${join(d, "db.sqlite")}: it is the database file.\n`,
  },
  {
    name: "symlink to the DB",
    setup: (d) => symlinkSync(join(d, "db.sqlite"), join(d, "alias.dot")),
    db: (d) => join(d, "db.sqlite"),
    out: () => "alias.dot",
    expectStderr: (d) => `Refused --output ${join(d, "alias.dot")}: it is the database file.\n`,
  },
  {
    name: "DB given as symlink, output is the real file",
    setup: (d) => symlinkSync(join(d, "db.sqlite"), join(d, "dblink.sqlite")),
    db: (d) => join(d, "dblink.sqlite"),
    out: (d) => join(d, "db.sqlite"),
    expectStderr: (d) => `Refused --output ${join(d, "db.sqlite")}: it is the database file.\n`,
  },
  {
    name: "directory (dot)",
    db: (d) => join(d, "db.sqlite"),
    out: () => ".",
    expectStderr: (d) => `Refused --output ${d}: it is a directory.\n`,
  },
  {
    name: "directory with trailing slash",
    setup: (d) => mkdirSync(join(d, "sub")),
    db: (d) => join(d, "db.sqlite"),
    out: () => "sub/",
    expectStderr: (d) => `Refused --output ${join(d, "sub")}: it is a directory.\n`,
  },
  {
    name: "symlink to a directory",
    setup: (d) => {
      mkdirSync(join(d, "realdir"));
      symlinkSync(join(d, "realdir"), join(d, "dirlink"));
    },
    db: (d) => join(d, "db.sqlite"),
    out: () => "dirlink",
    expectStderr: (d) => `Refused --output ${join(d, "dirlink")}: it is a directory.\n`,
  },
  {
    name: "parent symlink to the DB folder",
    setup: (d) => symlinkSync(d, join(d, "up")),
    db: (d) => join(d, "db.sqlite"),
    out: () => "up/db.sqlite",
    expectStderr: (d) => `Refused --output ${join(d, "up", "db.sqlite")}: it is the database file.\n`,
  },
  // hostile names: the product echoes the operator-supplied path as is
  {
    name: "ANSI in the output name (symlink to the DB)",
    setup: (d) => symlinkSync(join(d, "db.sqlite"), join(d, `ln${ESC}.dot`)),
    db: (d) => join(d, "db.sqlite"),
    out: () => `ln${ESC}.dot`,
    expectStderr: (d) => `Refused --output ${join(d, `ln${ESC}.dot`)}: it is the database file.\n`,
  },
  {
    name: "OSC title + BEL in the output name (symlink to the DB)",
    setup: (d) => symlinkSync(join(d, "db.sqlite"), join(d, OSC)),
    db: (d) => join(d, "db.sqlite"),
    out: () => OSC,
    expectStderr: (d) => `Refused --output ${join(d, OSC)}: it is the database file.\n`,
  },
  {
    name: "newline forging a second line (symlink to the DB)",
    setup: (d) => symlinkSync(join(d, "db.sqlite"), join(d, FORGE)),
    db: (d) => join(d, "db.sqlite"),
    out: () => FORGE,
    expectStderr: (d) => `Refused --output ${join(d, FORGE)}: it is the database file.\n`,
  },
  {
    name: "bidi override in a directory name",
    setup: (d) => mkdirSync(join(d, BIDI_DIR)),
    db: (d) => join(d, "db.sqlite"),
    out: () => BIDI_DIR,
    expectStderr: (d) => `Refused --output ${join(d, BIDI_DIR)}: it is a directory.\n`,
  },
  {
    name: "ANSI in the DB file name, output is the same path",
    db: (d) => join(d, `db${ESC}.sqlite`),
    out: (d) => join(d, `db${ESC}.sqlite`),
    expectStderr: (d) => `Refused --output ${join(d, `db${ESC}.sqlite`)}: it is the database file.\n`,
    dbFile: (d) => join(d, `db${ESC}.sqlite`),
  },
];

let n = 0;
for (const c of cases) {
  n++;
  const dir = join(base, `c${String(n).padStart(2, "0")}`);
  mkdirSync(dir, { recursive: true });
  smallDb(join(dir, "db.sqlite"));
  if (c.dbFile) smallDb(c.dbFile(dir));
  c.setup?.(dir);
  const dbFile = c.dbFile ? c.dbFile(dir) : join(dir, "db.sqlite");
  const h0 = sha(dbFile);
  const m0 = statSync(dbFile).mtimeMs;
  const listing0 = tree(dir);
  const r = runCli(["export-dot", c.db(dir), "-o", c.out(dir)], dir);
  const want = c.expectStderr(dir);
  const listing1 = tree(dir);
  const hashEqual = sha(dbFile) === h0;
  const mtimeEqual = statSync(dbFile).mtimeMs === m0;
  const listingEqual = JSON.stringify(listing0) === JSON.stringify(listing1);
  expect(
    c.name,
    r.code === 2 && r.stdout === "" && r.stderr === want && hashEqual && mtimeEqual && listingEqual,
    `exit=${r.code} stdoutEmpty=${r.stdout === ""} stderrExact=${r.stderr === want} dbHashEqual=${hashEqual} mtimeEqual=${mtimeEqual} listingEqual=${listingEqual} stderrLines=${r.stderr.split("\n").length - 1} rawInStderr=${rawKinds(r.stderr)}`,
  );
  if (r.stderr !== want) console.log(`     got : ${show(r.stderr, 400)}\n     want: ${show(want, 400)}`);
}

// spec text pattern: 'Refused --output <path>: it is the database file.' and '... it is a directory.'
{
  const dir = join(base, "spec");
  mkdirSync(dir);
  smallDb(join(dir, "db.sqlite"));
  const a = runCli(["export-dot", join(dir, "db.sqlite"), "-o", join(dir, "db.sqlite")], dir);
  const b = runCli(["export-dot", join(dir, "db.sqlite"), "-o", dir], dir);
  expect("spec text, database", /^Refused --output \S+: it is the database file\.\n$/.test(a.stderr), show(a.stderr, 200));
  expect("spec text, directory", /^Refused --output \S+: it is a directory\.\n$/.test(b.stderr), show(b.stderr, 200));
}

// echo sites for comparison: not changed by 9d83933
{
  const dir = join(base, "echo");
  mkdirSync(dir);
  smallDb(join(dir, "db.sqlite"));
  const nf = runCli(["export-dot", join(dir, `missing${ESC}.sqlite`)], dir);
  console.log(`info  Database not found echo: exit=${nf.code} stderr=${show(nf.stderr, 200)} rawInStderr=${rawKinds(nf.stderr)}`);
  const nm = runCli(["export-dot", join(dir, "db.sqlite"), "--from", `nomatch${ESC}`], dir);
  console.log(`info  (no matches) echo: exit=${nm.code} stderr=${show(nm.stderr, 200)} rawInStderr=${rawKinds(nm.stderr)}`);
}
console.log(`\nTOTAL FAILS=${fails}`);
