// h6b: field-by-field diff of the dot-old and dot-new records written by h6-refusal.ts.
import { readFileSync } from "fs";
import { join } from "path";
import { SCRATCH } from "./lib";

const all = JSON.parse(readFileSync(join(SCRATCH, "h6-full.json"), "utf8")) as Record<string, Record<string, Record<string, unknown>>>;
const uuid = /\.repo-graph-[0-9a-f-]{36}\.tmp/g;
let identical = 0;
let different = 0;
const diffs: string[] = [];
for (const name of Object.keys(all["dot-old"]!)) {
  const o = all["dot-old"]![name]!;
  const n = all["dot-new"]![name]!;
  const keys = new Set([...Object.keys(o), ...Object.keys(n)]);
  const fieldDiffs: string[] = [];
  for (const k of keys) {
    if (k === "ms") continue;
    let a = JSON.stringify(o[k]);
    let b = JSON.stringify(n[k]);
    a = a?.replace(uuid, ".repo-graph-<uuid>.tmp");
    b = b?.replace(uuid, ".repo-graph-<uuid>.tmp");
    if (a !== b) fieldDiffs.push(`${k}: old=${a?.slice(0, 200)} new=${b?.slice(0, 200)}`);
  }
  if (fieldDiffs.length === 0) identical++;
  else {
    different++;
    diffs.push(`${name}: ${fieldDiffs.join(" | ")}`);
  }
}
// html-new against dot-new: same exit, stderr (uuid and counts normalised), tree (sizes normalised), DB state
let htmlSame = 0;
const htmlDiffs: string[] = [];
const sizes = (s: string) => s.replace(/file\(\d+\)/g, "file(*)");
for (const name of Object.keys(all["dot-new"]!)) {
  const n = all["dot-new"]![name]!;
  const h = all["html-new"]![name]!;
  const f = (r: Record<string, unknown>) =>
    JSON.stringify({
      exit: r.exit,
      stderr: String(r.stderr).replace(uuid, ".repo-graph-<uuid>.tmp"),
      tree: sizes(JSON.stringify(r.tree)),
      dbHashEqual: r.dbHashEqual,
      dbMtimeEqual: r.dbMtimeEqual,
      stdoutZero: r.stdoutBytes === 0,
    });
  if (f(n) === f(h)) htmlSame++;
  else htmlDiffs.push(name);
}
console.log(JSON.stringify({ identical, different, diffs, htmlSameAsDotNew: htmlSame, htmlDiffs }, null, 1));
// mode and size facts for html
for (const name of ["10-fifo", "12-link-to-victim", "13-mode-0400", "28-existing-0600", "21-nested-new", "22-umask077", "23-umask000", "17-hardlink-db", "25-longname-rename-fail", "14-readonly-folder"]) {
  const h = all["html-new"]![name]!;
  console.log(name, "exit", h.exit, "victim", h.victim ?? "", "tree", JSON.stringify(h.tree));
}
