// Review A real-process CLI probes. Each process runs with cwd in the scratch folder.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync, linkSync, rmSync } from "fs";
import { createHash } from "crypto";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-d60bd13";
const W = join(S, "probe");
rmSync(W, { recursive: true, force: true });
mkdirSync(W, { recursive: true });
const ENTRY = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const DB = join(S, "repo.db");
const hash = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const before = { h: hash(DB), m: statSync(DB).mtimeMs };

function run(args: string[]) {
  const r = Bun.spawnSync([process.execPath, ENTRY, "export-dot", ...args], { cwd: W, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}
function show(name: string, args: string[], want: number) {
  const r = run(args);
  const errLine = r.err.split("\n").filter((l) => l.trim() !== "").slice(-1)[0] ?? "";
  console.log(`${r.code === want ? "ok " : "BAD"} ${name}: exit ${r.code} (want ${want}); stdout ${Buffer.byteLength(r.out)} B; stderr: ${errLine.slice(0, 140)}`);
  return r;
}

const crit = show("criterion 1 to stdout", [DB, "--package", "repo-graph", "--edge-type", "calls"], 0);
show("-o nested file", [DB, "--package", "repo-graph", "--edge-type", "calls", "-o", "n/a/out.dot"], 0);
const file = readFileSync(join(W, "n/a/out.dot"), "utf8");
console.log(`    stdout equals file + newline: ${crit.out === file + "\n"}; listing n/a: ${JSON.stringify(readdirSync(join(W, "n/a")))}`);
show("from no match", [DB, "--from", "zz_no_such_node"], 1);
show("from ambiguous main", [DB, "--from", "main"], 2);
show("missing database", [join(W, "absent", "x.db")], 2);
console.log(`    absent folder created: ${existsSync(join(W, "absent"))}`);
show("unknown --bogus", [DB, "--bogus"], 2);
show("--title rejected", [DB, "--title", "x"], 2);
show("-o the database", [DB, "-o", DB], 2);
symlinkSync(DB, join(W, "link.db"));
show("-o a symlink to the database", [DB, "-o", join(W, "link.db")], 2);
show("-o through a relative alias", [DB, "-o", "../review-a-d60bd13/repo.db"], 2);
mkdirSync(join(W, "dir"));
show("-o an existing directory", [DB, "-o", "dir"], 2);
show("database given through the symlink, -o the real file", [join(W, "link.db"), "-o", DB], 2);
show("depth 0", [DB, "--from", "exportDot", "--depth", "0"], 2);
show("depth 1e1", [DB, "--from", "exportDot", "--depth", "1e1"], 2);
show("depth huge", [DB, "--from", "exportDot", "--depth", "99999999999999999999"], 2);
show("depth without from", [DB, "--depth", "2"], 2);
show("repeated --output", [DB, "--output", "a", "--output", "b"], 2);
show("repeated -o and --output", [DB, "-o", "a", "--output", "b"], 2);
show("value starts with '-'", [DB, "--from", "-x"], 2);
show("empty --package", [DB, "--package", ""], 2);
show("equals form", [DB, "--package=repo-graph"], 2);
show("-o= form", [DB, "-o=x"], 2);
show("two positionals", [DB, DB], 2);
show("repeated --package is allowed", [DB, "--package", "repo-graph", "--package", "nosuch"], 0);
show("depth 11 clamps", [DB, "--from", "parseExportDotArgs", "--depth", "11"], 0);
writeFileSync(join(W, "blocker"), "x");
show("write under a regular file", [DB, "-o", "blocker/out.dot"], 4);
mkdirSync(join(W, "ro"));
Bun.spawnSync(["chmod", "555", join(W, "ro")]);
show("write into a read-only folder", [DB, "-o", "ro/out.dot"], 4);
console.log(`    ro listing: ${JSON.stringify(readdirSync(join(W, "ro")))}`);
Bun.spawnSync(["chmod", "755", join(W, "ro")]);
linkSync(DB, join(W, "hard.db"));
const hard = show("-o a hard link of the database (not in spec)", [DB, "-o", "hard.db"], 0);
console.log(`    database intact after hard-link replace: ${hash(DB) === before.h}`);
const h = Bun.spawnSync([process.execPath, ENTRY, "export-dot", "--help"], { cwd: W, stdout: "pipe", stderr: "pipe" });
console.log(`help: exit ${h.exitCode}; first line ${h.stdout.toString().split("\n")[0]}`);
const helpAll = Bun.spawnSync([process.execPath, ENTRY, "help"], { cwd: W, stdout: "pipe", stderr: "pipe" }).stdout.toString();
console.log(`Commands rows: ${helpAll.split("\n").filter((l) => /^  export-/.test(l)).join(" || ")}`);
const html = Bun.spawnSync([process.execPath, ENTRY, "export-html", DB], { cwd: W, stdout: "pipe", stderr: "pipe" });
console.log(`export-html (listed in help, Phase 3 verb): exit ${html.exitCode}; stderr ${html.stderr.toString().split("\n")[0]}`);
console.log(`db unchanged: ${hash(DB) === before.h && statSync(DB).mtimeMs === before.m}; wal/shm/journal: ${["-wal", "-shm", "-journal"].some((s) => existsSync(DB + s))}`);
void hard;
