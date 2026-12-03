// p6: parser and option probes. Direct parseExportDotArgs calls plus real CLI runs (compact output only).
import { join } from "path";
import { parseExportDotArgs } from "/home/daniebo/Desktop/repo-graph/graphing-tools/cli";
import { SCRATCH, runCli, show, smallDb, fill, makeDbAt } from "./lib";

function parse(args: string[]): string {
  try {
    const r = parseExportDotArgs(args);
    return `OK ${JSON.stringify({ ...r, packages: r.packages.length > 5 ? `[${r.packages.length}]` : r.packages, nodeTypes: r.nodeTypes.length > 5 ? `[${r.nodeTypes.length}]` : r.nodeTypes, edgeTypes: r.edgeTypes.length > 5 ? `[${r.edgeTypes.length}]` : r.edgeTypes })}`;
  } catch (e) {
    return `ERR ${(e as Error).message.split(". Usage:")[0]}`;
  }
}

console.log("== parser: depth values");
for (const d of ["0", "-1", "1", "10", "11", "1.5", "1e1", "010", "+1", " 1", "1 ", "1\n", "0x10", "١", "99999999999999999999", "9007199254740993", "NaN", "Infinity", ""]) {
  console.log(`  --from x --depth ${show(d)} -> ${parse(["db", "--from", "x", "--depth", d])}`);
}
console.log("== parser: value/flag shapes");
const shapes: Array<[string, string[]]> = [
  ["--from empty", ["db", "--from", ""]],
  ["--output empty", ["db", "-o", ""]],
  ["--package empty", ["db", "--package", ""]],
  ["--from -x", ["db", "--from", "-x"]],
  ["--package -x", ["db", "--package", "-x"]],
  ["--output -", ["db", "-o", "-"]],
  ["--output --from", ["db", "-o", "--from"]],
  ["flag=value", ["db", "--package=x"]],
  ["-o=x", ["db", "-o=x"]],
  ["-ofile", ["db", "-ofile"]],
  ["--", ["db", "--"]],
  ["dash db", ["-db"]],
  ["--output twice", ["db", "-o", "a", "--output", "b"]],
  ["-o twice", ["db", "-o", "a", "-o", "b"]],
  ["--from twice", ["db", "--from", "a", "--from", "b"]],
  ["--depth twice", ["db", "--from", "a", "--depth", "1", "--depth", "2"]],
  ["--package twice ok", ["db", "--package", "a", "--package", "b"]],
  ["no db", []],
  ["two db", ["a", "b"]],
  ["--depth no from", ["db", "--depth", "2"]],
  ["--json", ["db", "--json"]],
  ["--title (html only)", ["db", "--title", "x"]],
  ["unicode flag", ["db", "--paćkage", "x"]],
  ["space in value", ["db", "--from", "a b"]],
  ["--from missing value last", ["db", "--from"]],
  ["__proto__ package", ["db", "--package", "__proto__"]],
];
for (const [name, args] of shapes) console.log(`  ${name}: ${parse(args)}`);

console.log("== parser: huge repeated lists (direct)");
for (const n of [40000, 200000]) {
  const args = ["db"];
  for (let i = 0; i < n; i++) args.push("--package", `p${i}`);
  const t0 = performance.now();
  const r = parse(args);
  console.log(`  ${n} x --package: ${r.slice(0, 60)}... ${Math.round(performance.now() - t0)} ms`);
}

console.log("== CLI: exit codes, empty stdout on non-zero, usage text");
const dir = join(SCRATCH, "p6");
const db = join(dir, "db.sqlite");
smallDb(db);
const cliCases: Array<[string, string[]]> = [
  ["from empty", ["export-dot", db, "--from", ""]],
  ["from no match", ["export-dot", db, "--from", "zzz"]],
  ["depth 11 clamp", ["export-dot", db, "--from", "alpha", "--depth", "11"]],
  ["depth 0", ["export-dot", db, "--from", "alpha", "--depth", "0"]],
  ["unknown option", ["export-dot", db, "--nope"]],
  ["missing db", ["export-dot", join(dir, "absent.sqlite")]],
  ["db is a directory", ["export-dot", dir]],
  ["db is a text file", ["export-dot", join(dir, "notadb.txt")]],
  ["help", ["help", "export-dot"]],
  ["hostile --from text", ["export-dot", db, "--from", "x'; DROP TABLE nodes; --"]],
  ["--from percent", ["export-dot", db, "--from", "%"]],
  ["--from control chars", ["export-dot", db, "--from", "\x1b[31mred‮\nFAKE-LINE"]],
];
require("fs").writeFileSync(join(dir, "notadb.txt"), "this is not a database");
for (const [name, args] of cliCases) {
  const r = runCli(args, dir);
  console.log(`  ${name}: exit=${r.code} stdoutLen=${r.stdout.length} stderr=${show(r.stderr, 220)}`);
}

console.log("== CLI: huge repeated options through argv");
function bigRun(label: string, opt: string, n: number, extra: string[] = []) {
  const args = ["export-dot", db];
  for (let i = 0; i < n; i++) args.push(opt, `v${i}`);
  args.push(...extra);
  let r;
  try {
    r = runCli(args, dir, { timeoutMs: 60000 });
    console.log(`  ${label} x${n}: exit=${r.code} signal=${r.signal} ${r.ms} ms stdoutLen=${r.stdout.length} stderr=${show(r.stderr, 140)}`);
  } catch (e) {
    console.log(`  ${label} x${n}: spawn error ${(e as Error).message.slice(0, 120)}`);
  }
}
bigRun("--package", "--package", 40000);
bigRun("--edge-type", "--edge-type", 40000);
bigRun("--node-type", "--node-type", 40000);
bigRun("--package", "--package", 120000); // beyond ARG_MAX (2 MB)
