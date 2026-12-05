// h9: export-html parser and handler edge cases through the real CLI.
import { join } from "path";
import { SCRATCH, runCli, show, smallDb, sha } from "./lib";

const dir = join(SCRATCH, "h9");
const db = join(dir, "db.sqlite");
smallDb(db);
const before = sha(db);
const cases: Array<[string, string[]]> = [
  ["title no value", ["export-html", db, "--title"]],
  ["title empty", ["export-html", db, "--title", ""]],
  ["title dash", ["export-html", db, "--title", "-x"]],
  ["title twice", ["export-html", db, "--title", "a", "--title", "b"]],
  ["title equals", ["export-html", db, "--title=x"]],
  ["dot with title", ["export-dot", db, "--title", "x"]],
  ["html unknown opt", ["export-html", db, "--bogus"]],
  ["html two dbs", ["export-html", db, db]],
  ["html no db", ["export-html"]],
  ["html missing db", ["export-html", join(dir, "absent.db")]],
  ["html missing db newline", ["export-html", join(dir, "ab\nWrote fake: 1 nodes, 0 edges")]],
  ["html from none", ["export-html", db, "--from", "nope-nothing"]],
  ["html from ambiguous", ["export-html", db, "--from", "a"]],
  ["html depth w/o from", ["export-html", db, "--depth", "2"]],
  ["html help", ["help", "export-html"]],
  ["html default title ok", ["export-html", db, "--title", "ok title"]],
  ["html unicode title", ["export-html", db, "--title", "日本語 🚀 ‮"]],
];
for (const [name, args] of cases) {
  const r = runCli(args, dir);
  console.log(JSON.stringify({ name, exit: r.code, stdoutBytes: r.stdout.length, stderr: show(r.stderr, 220), titleInDoc: (r.stdout.match(/<title>([\s\S]*?)<\/title>/) ?? [])[1] ?? null }));
}
console.log("dbHashEqual", sha(db) === before);
