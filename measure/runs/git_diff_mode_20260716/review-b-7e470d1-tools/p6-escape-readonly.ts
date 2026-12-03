// P6: control chars, ANSI and bidi in warnings, stderr, human blast output and --json; shell quoting of the refresh command; DB read-only.
import { makeProject, commitAll, runDiff, runDiffTraced, anyTouch, join, writeFileSync, readFileSync, readdirSync, statSync, chmodSync, sha, spawnSync } from "./lib";

const cp = (n: number): string => String.fromCodePoint(n);
const names = ["o'k", "x$(id)", "y`id`", "t;u", "v w", `e${cp(0x1b)}[2Jx`, `n${cp(10)}l`, `b${cp(0x202e)}x`, `z${cp(0x200b)}w`, `bel${cp(7)}x`, `osc${cp(0x1b)}]0;pwned${cp(7)}y`, `c1${cp(0x85)}x`];
const files: Record<string, string> = {};
names.forEach((n, i) => {
  files[`src/${n}.ts`] = `export const v${i} = ${i};\n`;
  files[`src/imp${i}.ts`] = `import { v${i} } from ${JSON.stringify("./" + n)};\nexport const w${i} = v${i};\n`;
});
const p = makeProject("p6-escape", files);
for (const n of names) writeFileSync(join(p.root, `src/${n}.ts`), readFileSync(join(p.root, `src/${n}.ts`), "utf8") + "// changed\n");
commitAll(p.root, "change");

const listing = () => readdirSync(join(p.db, "..")).sort().join(",");
const before = { sha: sha(p.db), mtime: statSync(p.db).mtimeMs, listing: listing() };

// raw C0 (except LF), DEL, C1
const hasRawCtl = (t: string): boolean => [...t].some((c) => { const n = c.codePointAt(0)!; return (n < 0x20 && n !== 10) || (n >= 0x7f && n <= 0x9f); });
const hasBidi = (t: string): boolean => [...t].some((c) => { const n = c.codePointAt(0)!; return (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069) || (n >= 0x200b && n <= 0x200f) || n === 0x2028 || n === 0x2029 || n === 0xfeff; });

const human = runDiff(p.db, ["base", "--strict"], p.tmp, { cwd: p.root });
const json = runDiff(p.db, ["base", "--json", "--strict"], p.tmp, { cwd: p.root });
console.log("human: exit", human.code, "stdout lines", human.out.split("\n").length, "stderr lines", human.err.split("\n").length - 1, "(12 names: expect 12 stale-warning lines)");
console.log("  raw C0/DEL/C1 (excluding LF) in stdout:", hasRawCtl(human.out), "in stderr:", hasRawCtl(human.err));
console.log("  bidi/zero-width raw in stdout:", hasBidi(human.out), "in stderr:", hasBidi(human.err));
let valid = false;
let warn: string[] = [];
let fpaths: string[] = [];
try { const j = JSON.parse(json.out); valid = true; warn = j.warnings; fpaths = j.files.map((f: any) => f.path); } catch {}
console.log("json: exit", json.code, "valid JSON", valid, "files", fpaths.length, "all names exact:", names.every((n) => fpaths.includes(`src/${n}.ts`)));
console.log("  raw control char in JSON text:", hasRawCtl(json.out));
console.log("  stderr == warnings joined:", json.err === warn.map((w) => w + "\n").join(""));
// the refresh command in each warning: have bash parse it and print its arguments, to see whether a name can run code
const sample = warn.filter((w) => w.startsWith("Diff stale file"));
console.log("stale warnings", sample.length);
let anomalies = 0;
let wrongTarget = 0;
for (const w of sample) {
  const m = w.match(/Refresh with repo-graph update (.*)\.$/s);
  if (!m) { console.log("  no refresh command in:", JSON.stringify(w.slice(0, 80))); continue; }
  const r = spawnSync("bash", ["-c", `printf '[%s]\\n' ${m[1]}`], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  const args = r.stdout.split("\n").filter(Boolean);
  const nm = w.match(/Diff stale file (.*?);/s)![1]!;
  if (args.length !== 2) { anomalies++; console.log("  ARG COUNT", args.length, "for", JSON.stringify(nm)); }
  const target = args[args.length - 1] ?? "";
  const matchesReal = fpaths.some((fp) => target === `[${join(p.root, fp)}]`);
  if (!matchesReal) wrongTarget++;
  console.log(`  ${JSON.stringify(nm)} -> bash arg ${JSON.stringify(target.slice(-34))} names the real file: ${matchesReal}`);
}
console.log("refresh commands with wrong arg count:", anomalies, "| refresh commands whose path arg is not the real file:", wrongTarget);
// DB read-only
const after = { sha: sha(p.db), mtime: statSync(p.db).mtimeMs, listing: listing() };
console.log("DB unchanged: sha", before.sha === after.sha, "mtime", before.mtime === after.mtime, "listing", before.listing === after.listing, "|", after.listing);
const traceFile = join(p.base, "trace.txt");
const t = runDiffTraced(p.db, ["base", "--json"], p.tmp, traceFile, p.root, 30000);
const dbName = p.db.split("/").pop()!;
const dbOpens = t.trace.split("\n").filter((l) => l.includes(dbName) && /openat/.test(l));
const writeOpens = t.trace.split("\n").filter((l) => /openat/.test(l) && /O_WRONLY|O_RDWR|O_CREAT|O_TRUNC/.test(l) && !l.includes(p.tmp));
const mut = t.trace.split("\n").filter((l) => /^\d+\s+(unlink|rename|mkdir)/.test(l) && !l.includes("ENOENT") && !l.includes(p.tmp));
console.log("DB opens:", dbOpens.length, dbOpens.map((l) => l.replace(/^\d+\s+/, "").replace(p.base, "<base>").slice(0, 130)));
console.log("write-mode opens outside TMPDIR:", writeOpens.length, writeOpens.slice(0, 3).map((l) => l.slice(0, 160)));
console.log("unlink/rename/mkdir outside TMPDIR:", mut.length, mut.slice(0, 3).map((l) => l.slice(0, 160)));
console.log("sidecar touches:", anyTouch(t.trace, "-wal").length + anyTouch(t.trace, "-journal").length + anyTouch(t.trace, "-shm").length, "(stat ENOENT only expected)");
console.log("DB sha after traced run unchanged:", before.sha === sha(p.db));
// 0444 DB in 0555 dir
const q = makeProject("p6-ro", {});
writeFileSync(join(q.root, "src/a.ts"), readFileSync(join(q.root, "src/a.ts"), "utf8") + "// changed\n");
commitAll(q.root, "change");
chmodSync(q.db, 0o444);
chmodSync(join(q.db, ".."), 0o555);
const ro = runDiff(q.db, ["base", "--json"], q.tmp, { cwd: q.root });
console.log("0444 DB in 0555 dir: exit", ro.code, "valid", (() => { try { JSON.parse(ro.out); return true; } catch { return false; } })(), "listing", readdirSync(join(q.db, "..")).sort().join(","));
chmodSync(join(q.db, ".."), 0o755);
chmodSync(q.db, 0o644);
