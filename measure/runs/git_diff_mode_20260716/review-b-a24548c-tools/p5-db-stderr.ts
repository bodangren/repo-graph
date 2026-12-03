// P5: DB stays read-only (hash, mtime, directory listing, strace write-mode opens) and the stderr line for unsafe paths escapes control characters.
// Unsafe names are symlinks (added), so every one reaches the 'Diff skipped unsafe path' line. A 0444 DB in a 0555 directory is also run.
import { makeProject, commitAll, runDiff, runDiffTraced, SCRATCH, join, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, readdirSync, statSync, chmodSync, sha } from "./lib";

const p = makeProject("p5", { "src/c.ts": "export function cc(): number { return 1; }\n" });
const names: Record<string, string> = {
  newline: "src/n\nforged.ts",
  esc: "src/e\u001b[2Jx.ts",
  bel: "src/bel\u0007.ts",
  del: "src/del\u007f.ts",
  c1: "src/c1\u0085.ts",
  literal: "src/lit\\u001b.ts",
  rlo: "src/b‮gnp.ts",
  isolate: "src/iso⁦x.ts",
  zwsp: "src/z​w.ts",
  lsep: "src/ls x.ts",
  bom: "src/bom﻿x.ts",
  osc: "src/osc\u001b]0;pwned\u0007.ts",
};
for (const rel of Object.values(names)) symlinkSync("/etc/hostname", join(p.root, rel));
// a real changed file as well, so a parse also runs
writeFileSync(join(p.root, "src/c.ts"), "export function cc(): number { return 1; }\nexport function cd(): number { return 2; }\n");
commitAll(p.root, "change");

const listing = () => readdirSync(p.base).sort().join(",");
const before = { hash: sha(p.db), mtime: statSync(p.db).mtimeMs, ls: listing() };
const json = runDiff(p.db, ["base", "--json"], p.tmp, { cwd: p.root });
const human = runDiff(p.db, ["base"], p.tmp, { cwd: p.root });
const after = { hash: sha(p.db), mtime: statSync(p.db).mtimeMs, ls: listing() };
console.log("exit json", json.code, "human", human.code);
console.log("DB hash equal:", before.hash === after.hash, "mtime equal:", before.mtime === after.mtime, "listing equal:", before.ls === after.ls, `(${after.ls})`);

const rawCtl = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/; // newline allowed as a line break only
const bidiCodes = [0x200b,0x200c,0x200d,0x200e,0x200f,0x2028,0x2029,0x202a,0x202b,0x202c,0x202d,0x202e,0x2066,0x2067,0x2068,0x2069,0xfeff];
const bidi = new RegExp("[" + bidiCodes.map((c) => "\\u" + c.toString(16).padStart(4, "0")).join("") + "]");
const errLines = json.err.split("\n").filter((l) => l.length);
console.log("stderr lines:", errLines.length, "expected", Object.keys(names).length);
console.log("stderr raw C0/DEL/C1 (excluding LF):", rawCtl.test(json.err), "| raw ESC:", json.err.includes("\u001b"), "| raw BEL:", json.err.includes("\u0007"));
for (const [label, rel] of Object.entries(names)) {
  const inErr = json.err.includes(rel);
  const inHuman = human.out.includes(rel) || human.err.includes(rel);
  console.log(`  ${label.padEnd(8)} raw-in-stderr=${inErr} raw-in-human=${inHuman}`);
}
console.log("stderr has raw bidi/zero-width:", bidi.test(json.err), "| human stdout has raw bidi/zero-width:", bidi.test(human.out));
console.log("stderr sample:\n" + JSON.stringify(json.err));
const rep = JSON.parse(json.out);
const exact = Object.values(names).every((rel) => rep.files.some((f: any) => f.path === rel));
console.log("--json holds all paths exactly:", exact, "| deltaReason values:", [...new Set(rep.files.map((f: any) => f.deltaReason ?? "-"))].join(","));

// strace for write-mode access to the DB
const traceFile = join(p.base, "trace.txt");
const t = runDiffTraced(p.db, ["base", "--json"], p.tmp, traceFile, p.root, 30000);
const dbName = "work/p5/proj.db";
const wr = t.trace.split("\n").filter((l) => l.includes(dbName) && /O_WRONLY|O_RDWR|O_CREAT|unlink|rename/.test(l));
const dbOpens = t.trace.split("\n").filter((l) => l.includes(dbName) && /openat/.test(l) && !/ENOENT/.test(l));
console.log("strace: DB write-mode opens/unlink/rename:", wr.length, "| DB opens:", dbOpens.map((l) => l.replace(/^\d+\s+/, "").replace(/^.*work\/p5\//, "").slice(0, 70)).join(" ; "));
console.log("after traced run DB hash equal:", sha(p.db) === before.hash);

// 0444 DB in a 0555 directory
const ro = join(SCRATCH, "work", "p5ro");
rmSync(ro, { recursive: true, force: true });
mkdirSync(ro, { recursive: true });
const roDb = join(ro, "ro.db");
writeFileSync(roDb, readFileSync(p.db));
chmodSync(roDb, 0o444);
chmodSync(ro, 0o555);
const roRun = runDiff(roDb, ["base", "--json"], p.tmp, { cwd: p.root });
console.log("0444 DB in 0555 dir: exit", roRun.code, "listing", readdirSync(ro).join(","), "hash equal", sha(roDb) === before.hash);
chmodSync(ro, 0o755);
