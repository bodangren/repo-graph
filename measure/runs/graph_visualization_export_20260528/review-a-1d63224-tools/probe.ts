// Review A r2 real-process probes of the --output refusal lines. Each process runs with cwd in the scratch folder.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "fs";
import { createHash } from "crypto";
import { join, resolve } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-1d63224";
const W = join(S, "probe");
rmSync(W, { recursive: true, force: true });
mkdirSync(W, { recursive: true });
const ENTRY = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const DB = join(S, "repo.db");
const hash = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const before = { h: hash(DB), m: statSync(DB).mtimeMs };
let bad = 0;

function run(args: string[]) {
  const r = Bun.spawnSync([process.execPath, ENTRY, "export-dot", ...args], { cwd: W, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}
// Exact check: stderr is exactly the expected line plus one newline, stdout is empty.
function exact(name: string, args: string[], code: number, line: string) {
  const r = run(args);
  const ok = r.code === code && r.out === "" && r.err === line + "\n";
  if (!ok) bad++;
  console.log(`${ok ? "ok " : "BAD"} ${name}: exit ${r.code}; stdout ${r.out.length} B; stderr ${JSON.stringify(r.err)}`);
}

exact("-o the database (absolute)", [DB, "-o", DB], 2, `Refused --output ${DB}: it is the database file.`);
exact("-o the database (relative alias ../repo.db)", [DB, "-o", "../repo.db"], 2, `Refused --output ${resolve(W, "../repo.db")}: it is the database file.`);
exact("-o the database (alias ./../probe/../repo.db)", [DB, "-o", "./../probe/../repo.db"], 2, `Refused --output ${DB}: it is the database file.`);
symlinkSync(DB, join(W, "link.db"));
exact("-o a symlink to the database", [DB, "-o", "link.db"], 2, `Refused --output ${join(W, "link.db")}: it is the database file.`);
exact("database given as the symlink, -o the real file", [join(W, "link.db"), "-o", DB], 2, `Refused --output ${DB}: it is the database file.`);
mkdirSync(join(W, "dir"));
exact("-o an existing directory (relative)", [DB, "-o", "dir"], 2, `Refused --output ${join(W, "dir")}: it is a directory.`);
exact("-o an existing directory (absolute, trailing slash)", [DB, "-o", join(W, "dir") + "/"], 2, `Refused --output ${join(W, "dir")}: it is a directory.`);
exact("missing database", [join(W, "absent", "x.db")], 2, `Database not found: ${join(W, "absent", "x.db")}`);
exact("missing database with -o", [join(W, "absent", "x.db"), "-o", "out.dot"], 2, `Database not found: ${join(W, "absent", "x.db")}`);
console.log(`    absent folder created: ${existsSync(join(W, "absent"))}; out.dot created: ${existsSync(join(W, "out.dot"))}`);
const okRun = run([DB, "--package", "repo-graph", "--edge-type", "calls", "-o", "n/out.dot"]);
const wrote = okRun.err.trim().split("\n").slice(-1)[0];
const okWrote = okRun.code === 0 && okRun.out === "" && /^Wrote \/\S+\/n\/out\.dot: \d+ nodes, \d+ edges$/.test(wrote ?? "");
if (!okWrote) bad++;
console.log(`${okWrote ? "ok " : "BAD"} -o nested write: exit ${okRun.code}; last stderr ${JSON.stringify(wrote)}`);
writeFileSync(join(W, "blocker"), "x");
const w4 = run([DB, "-o", "blocker/out.dot"]);
if (w4.code !== 4 || w4.out !== "") bad++;
console.log(`${w4.code === 4 ? "ok " : "BAD"} write under a regular file: exit ${w4.code}`);
const same = hash(DB) === before.h && statSync(DB).mtimeMs === before.m;
if (!same) bad++;
console.log(`db unchanged: ${same}; wal/shm/journal: ${["-wal", "-shm", "-journal"].some((s) => existsSync(DB + s))}`);
console.log(`probe failures ${bad}`);
