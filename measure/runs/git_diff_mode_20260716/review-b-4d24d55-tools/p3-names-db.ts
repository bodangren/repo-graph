// P3: hostile file names in human and JSON output, DB read-only proof, and a hostile DB (paths with .. or absolute).
// Special characters are built with String.fromCharCode so the file holds only ASCII.
import { Database } from "bun:sqlite";
import { makeProject, commitAll, runDiff, runDiffTraced, sha, join, mkdirSync, writeFileSync, readdirSync, statSync, chmodSync, rmSync, SCRATCH } from "./lib";
import { copyFileSync } from "fs";

const U = (n: number): string => String.fromCharCode(n);
const NL = U(10);
const names = [
  `src/nl${NL}forged.ts: removed${NL}fake.ts`,
  `src/esc${U(0x1b)}[2Jx.ts`,
  `src/bel${U(7)}.ts`,
  `src/del${U(0x7f)}.ts`,
  `src/c1${U(0x85)}nel.ts`, // C1 NEL
  `src/rlo${U(0x202e)}gnp.ts`, // right-to-left override: renders as st.png
  `src/lri${U(0x2066)}x.ts`, // isolate
  `src/zw${U(0x200b)}x.ts`, // zero-width space
  `src/ls${U(0x2028)}x.ts`, // line separator
  `src/q"b\\s.ts`,
  `src/tab${U(9)}x.ts`,
  `src/uni${U(0xe9)}${U(0x4e2d)}.ts`,
];
const p = makeProject("p3");
for (const n of names) writeFileSync(join(p.root, n), "export const x = 1;\n");
commitAll(p.root, "names");
const human = runDiff(p.db, ["base"], p.tmp, { cwd: p.root });
const json = runDiff(p.db, ["base", "--json"], p.tmp, { cwd: p.root });
console.log("human exit", human.code, "json exit", json.code);
const humanLines = human.out.split("\n");
console.log("human line count", humanLines.length, "(expect 12 files + Ignored + Unknown + Totals = 15)");
const ctlRe = new RegExp("[\\u0000-\\u0009\\u000b-\\u001f\\u007f-\\u009f]");
const rawCtl = [...human.out].filter((c) => ctlRe.test(c));
console.log("raw C0/DEL/C1 chars in human output (excluding LF):", rawCtl.length);
const bidiRe = new RegExp("[\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069]");
const bidi = [...human.out].filter((c) => bidiRe.test(c)).map((c) => "U+" + c.codePointAt(0)!.toString(16));
console.log("raw bidi / zero-width / line-separator chars in human output:", bidi);
for (const l of humanLines) console.log("  H|", JSON.stringify(l));
const parsed = JSON.parse(json.out);
const gotPaths = parsed.files.map((f: { path: string }) => f.path).sort();
const wantPaths = [...names].sort();
console.log("json valid, paths exact:", JSON.stringify(gotPaths) === JSON.stringify(wantPaths), "count", gotPaths.length);
console.log("stderr:", JSON.stringify(human.err.slice(0, 200)), JSON.stringify(json.err.slice(0, 200)));

// ---------- invalid UTF-8 name ----------
const p2 = makeProject("p3b");
writeFileSync(Buffer.concat([Buffer.from(join(p2.root, "src/lat")), Buffer.from([0xe9]), Buffer.from(".ts")]), "export const y = 1;\n");
commitAll(p2.root, "latin1");
const l1 = runDiff(p2.db, ["base", "--json"], p2.tmp, { cwd: p2.root });
console.log("latin1 name: exit", l1.code, l1.out.slice(0, 400), l1.err.slice(0, 200));

// ---------- DB read-only ----------
const p3 = makeProject("p3c");
writeFileSync(join(p3.root, "src/a.ts"), "export function a(): number { return 5; }\nexport const z = 1;\n");
commitAll(p3.root, "chg");
const dirOf = (): string => readdirSync(p3.base).filter((f) => f.startsWith("proj.db")).join(",");
const before = { h: sha(p3.db), m: statSync(p3.db).mtimeMs, d: dirOf() };
const tr = runDiffTraced(p3.db, ["base", "--json"], p3.tmp, join(p3.base, "trace.txt"), p3.root);
const after = { h: sha(p3.db), m: statSync(p3.db).mtimeMs, d: dirOf() };
console.log("DB unchanged: hash", before.h === after.h, "mtime", before.m === after.m, "files", before.d, "->", after.d);
const writes = tr.trace.split("\n").filter((l) => /proj\.db/.test(l) && /(O_WRONLY|O_RDWR|O_CREAT|unlink|rename)/.test(l));
console.log("DB write-mode opens / unlink / rename in trace:", writes.length, "exit", tr.code);
const rdonlyDir = join(SCRATCH, "work", "p3d");
rmSync(rdonlyDir, { recursive: true, force: true });
mkdirSync(rdonlyDir, { recursive: true });
copyFileSync(p3.db, join(rdonlyDir, "ro.db"));
chmodSync(join(rdonlyDir, "ro.db"), 0o444);
chmodSync(rdonlyDir, 0o555);
const ro = runDiff(join(rdonlyDir, "ro.db"), ["base", "--json"], p3.tmp, { cwd: p3.root });
console.log("read-only dir + 0444 db: exit", ro.code, "files", readdirSync(rdonlyDir).join(","));
chmodSync(rdonlyDir, 0o755);

// ---------- hostile DB ----------
const p4 = makeProject("p4");
const outside = join(p4.base, "outside");
mkdirSync(outside, { recursive: true });
writeFileSync(join(outside, "secret.ts"), 'export const SECRET_MARKER = "OUTSIDE-SECRET";\n');
writeFileSync(join(p4.root, "src/a.ts"), "export function a(): number { return 42; }\n");
commitAll(p4.root, "chg");
const hdb = join(p4.base, "hostile.db");
copyFileSync(p4.db, hdb);
{
  const w = new Database(hdb);
  const aNode = (w.prepare("SELECT id FROM nodes WHERE file_path = ? LIMIT 1").get(join(p4.root, "src/a.ts")) as { id: string }).id;
  const hostile = [join(outside, "secret.ts"), "../outside/secret.ts", "/etc/hostname", "src/../../outside/secret.ts", join(p4.root, "src/a.ts") + "/../../../outside/secret.ts"];
  let i = 0;
  for (const hp of hostile) {
    const id = `function:${hp}:evil${i++}`;
    w.prepare("INSERT INTO nodes (id, type, name, file_path) VALUES (?, 'function', ?, ?)").run(id, "evil", hp);
    w.prepare("INSERT INTO edges (source, target, type, direction, weight) VALUES (?, ?, 'calls', 'forward', 1.0)").run(id, aNode);
    w.prepare("INSERT INTO edges (source, target, type, direction, weight) VALUES (?, ?, 'imports', 'forward', 1.0)").run(aNode, id);
    try { w.prepare("INSERT INTO files (path, modified_at, indexed_at, size, content_hash) VALUES (?, 0, 0, 0, 'x')").run(hp); } catch (e) { console.log("files insert failed:", String(e).slice(0, 80)); }
  }
  w.close();
}
const hh = sha(hdb);
const ht = runDiffTraced(hdb, ["base", "--json"], p4.tmp, join(p4.base, "trace.txt"), p4.root);
console.log("hostile DB: exit", ht.code, "ms", ht.ms, "db unchanged", sha(hdb) === hh);
console.log("  out:", ht.out.slice(0, 500));
console.log("  err:", ht.err.slice(0, 300));
const tl = ht.trace.split("\n");
for (const needle of ["/etc/hostname", "outside/secret.ts"]) {
  const reads = tl.filter((l) => l.includes(needle) && /openat/.test(l) && !/O_PATH|O_DIRECTORY/.test(l));
  const stats = tl.filter((l) => l.includes(needle) && /(stat|access)/.test(l));
  console.log(`  ${needle}: read-opens ${reads.length}, stat/access ${stats.length}`);
  for (const l of reads.slice(0, 4)) console.log("     ", l.replace(/^\d+\s+/, "").slice(0, 140));
}
console.log("  secret marker in output:", (ht.out + ht.err).includes("OUTSIDE-SECRET"));
