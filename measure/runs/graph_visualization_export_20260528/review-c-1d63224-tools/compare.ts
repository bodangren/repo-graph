// Review C r2 scratch: run the same rows against the d60bd13 CLI (base) and the 1d63224 CLI (head)
// and compare exit code, stdout bytes, stderr text and the -o file bytes.
// Usage: bun compare.ts <scratch-root>
import { join, resolve, dirname, basename } from "node:path";
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, symlinkSync, linkSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";

const S = process.argv[2]!;
const BASE = join(S, "base/graphing-tools/repo-graph.ts");
const HEAD = process.env.HEAD_CLI ?? "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const cwdBase = join(S, "cwd-base");
const cwdHead = join(S, "cwd-head");
for (const d of [cwdBase, cwdHead]) mkdirSync(d, { recursive: true });
const sha = (b: Uint8Array | Buffer) => createHash("sha256").update(b).digest("hex").slice(0, 16);

type Res = { code: number; out: Buffer; err: string; file?: string };
function run(cli: string, cwd: string, args: string[], outRel?: string): Res {
  const r = Bun.spawnSync(["bun", cli, ...args], { cwd, env: { ...process.env, TMPDIR: join(S, "tmp") } });
  const err = r.stderr.toString().split(cwd).join("<CWD>");
  const res: Res = { code: r.exitCode ?? -1, out: Buffer.from(r.stdout), err };
  if (outRel !== undefined && existsSync(join(cwd, outRel))) res.file = readFileSync(join(cwd, outRel)).toString("utf8");
  return res;
}

let rows = 0;
let identical = 0;
const headCodes = new Map<number, number>();
const codeExamples = new Map<number, string>();
const nonzeroWithStdout: string[] = [];
const diffs: string[] = [];
function pair(label: string, args: string[], outRel?: string) {
  rows++;
  const a = run(BASE, cwdBase, args, outRel);
  const b = run(HEAD, cwdHead, args, outRel);
  const same = a.code === b.code && a.out.equals(b.out) && a.err === b.err && a.file === b.file;
  headCodes.set(b.code, (headCodes.get(b.code) ?? 0) + 1);
  if (b.code !== 0 && b.out.length !== 0) nonzeroWithStdout.push(label);
  if (b.code !== 0 && !codeExamples.has(b.code)) codeExamples.set(b.code, label);
  if (b.code === 0 && !codeExamples.has(0)) codeExamples.set(0, label);
  if (same) identical++;
  else {
    diffs.push(label);
    console.log(`DIFF ${label}\n  base exit=${a.code} out=${a.out.length}B sha=${sha(a.out)} file=${a.file === undefined ? "-" : sha(Buffer.from(a.file))}\n   err: ${a.err.trim().replace(/\n/g, " | ")}\n  head exit=${b.code} out=${b.out.length}B sha=${sha(b.out)} file=${b.file === undefined ? "-" : sha(Buffer.from(b.file))}\n   err: ${b.err.trim().replace(/\n/g, " | ")}`);
  }
  return { a, b, same };
}

const dbs = { repo: join(S, "repo.db"), root: join(S, "synth-root.db"), noroot: join(S, "synth-noroot.db"), real: join(S, "real.db") };

// 1. DOT output rows: stdout, stderr and exit equal on both CLIs.
let dotBytes = 0;
const filters: Array<[string, string[]]> = [
  ["default", []],
  ["unresolved", ["--node-type", "unresolved"]],
  ["function+unresolved", ["--node-type", "function", "--node-type", "unresolved"]],
  ["function", ["--node-type", "function"]],
  ["class+interface+type_alias", ["--node-type", "class", "--node-type", "interface", "--node-type", "type_alias"]],
  ["function+calls", ["--node-type", "function", "--edge-type", "calls"]],
  ["calls", ["--edge-type", "calls"]],
  ["calls+implements+unresolved", ["--edge-type", "calls", "--edge-type", "implements", "--node-type", "unresolved"]],
  ["p1", ["--package", "p1"]],
  ["p2", ["--package", "p2"]],
  ["p1+p2 function", ["--package", "p1", "--package", "p2", "--node-type", "function"]],
];
for (const name of ["repo", "root", "noroot"] as const) {
  for (const [fl, fa] of filters) {
    const r = pair(`${name}: ${fl}`, ["export-dot", dbs[name], ...fa]);
    dotBytes += r.b.out.length;
  }
}
const fromRows: Array<[string, string[]]> = [
  ["repo --from alpha", [dbs.repo, "--from", "alpha"]],
  ["repo --from alpha --depth 2", [dbs.repo, "--from", "alpha", "--depth", "2"]],
  ["repo --from alpha --depth 11", [dbs.repo, "--from", "alpha", "--depth", "11"]],
  ["repo --from a.ts", [dbs.repo, "--from", "a.ts"]],
  ["repo --from dup (ambiguous)", [dbs.repo, "--from", "dup"]],
  ["repo --from Shape2 (ambiguous)", [dbs.repo, "--from", "Shape2"]],
  ["repo --from nosuch", [dbs.repo, "--from", "nosuch"]],
  ["repo --from readFileSync", [dbs.repo, "--from", "readFileSync"]],
  ["repo --from readFileSync unresolved", [dbs.repo, "--from", "readFileSync", "--node-type", "unresolved"]],
  ["repo --from alpha --node-type nosuchtype (empty)", [dbs.repo, "--from", "alpha", "--node-type", "nosuchtype"]],
  ["repo --package nosuch (empty)", [dbs.repo, "--package", "nosuch"]],
  ["root --from alpha depth 3 unresolved", [dbs.root, "--from", "function:/proj/src/a.ts:alpha", "--depth", "3", "--node-type", "unresolved"]],
  ["noroot --from alpha depth 3 unresolved", [dbs.noroot, "--from", "function:src/a.ts:alpha", "--depth", "3", "--node-type", "unresolved"]],
  ["root --from zed depth 10", [dbs.root, "--from", "zed", "--depth", "10", "--node-type", "unresolved"]],
];
for (const [label, a] of fromRows) pair(label, ["export-dot", ...a]);
// Real graph: two filters.
for (const [fl, fa] of [["default", []], ["function+calls", ["--node-type", "function", "--edge-type", "calls"]], ["--from runDeps", ["--from", "runDeps", "--depth", "2"]]] as Array<[string, string[]]>) {
  const r = pair(`real: ${fl}`, ["export-dot", dbs.real, ...fa]);
  dotBytes += r.b.out.length;
}
console.log(`DOT rows done: identical=${identical}/${rows}, head stdout bytes compared (sum, filtered rows)=${dotBytes}`);

// 2. -o file rows: the file bytes and the Wrote line (path normalised) are equal.
for (const name of ["repo", "root", "noroot"] as const) {
  pair(`-o ${name} default`, ["export-dot", dbs[name], "-o", `o/${name}.dot`], `o/${name}.dot`);
  pair(`-o ${name} unresolved nested`, ["export-dot", dbs[name], "--node-type", "unresolved", "-o", `o/n/${name}-u.dot`], `o/n/${name}-u.dot`);
}
pair("-o real default", ["export-dot", dbs.real, "-o", "o/real.dot"], "o/real.dot");
pair("-o empty selection", ["export-dot", dbs.repo, "--package", "nosuch", "-o", "o/empty.dot"], "o/empty.dot");
pair("-o --from nosuch (no file)", ["export-dot", dbs.repo, "--from", "nosuch", "-o", "o/none.dot"], "o/none.dot");
pair("-o --from dup ambiguous (no file)", ["export-dot", dbs.repo, "--from", "dup", "-o", "o/amb.dot"], "o/amb.dot");

// 3. Usage rows (36): same text and exit on both.
const db = dbs.repo;
const usage: Array<[string, string[]]> = [
  ["missing db: none", []],
  ["missing db: only --output x", ["--output", "x"]],
  ["extra positional", [db, "extra"]],
  ["unknown --bogus", [db, "--bogus"]],
  ["unknown -x", [db, "-x"]],
  ["unknown --json", [db, "--json"]],
  ["unknown --title x", [db, "--title", "x"]],
  ["missing value --output last", [db, "--output"]],
  ["missing value -o last", [db, "-o"]],
  ["missing value --package last", [db, "--package"]],
  ["missing value --node-type last", [db, "--node-type"]],
  ["missing value --edge-type last", [db, "--edge-type"]],
  ["missing value --from last", [db, "--from"]],
  ["missing value --depth last", [db, "--depth"]],
  ["--output --package a", [db, "--output", "--package", "a"]],
  ["--from --depth 2", [db, "--from", "--depth", "2"]],
  ["empty --output", [db, "--output", ""]],
  ["empty --package", [db, "--package", ""]],
  ["empty --node-type", [db, "--node-type", ""]],
  ["empty --edge-type", [db, "--edge-type", ""]],
  ["empty --from", [db, "--from", ""]],
  ["bad depth abc", [db, "--from", "alpha", "--depth", "abc"]],
  ["bad depth 0", [db, "--from", "alpha", "--depth", "0"]],
  ["bad depth -1", [db, "--from", "alpha", "--depth", "-1"]],
  ["bad depth 2.5", [db, "--from", "alpha", "--depth", "2.5"]],
  ["bad depth 1e1", [db, "--from", "alpha", "--depth", "1e1"]],
  ["bad depth empty", [db, "--from", "alpha", "--depth", ""]],
  ["depth without from", [db, "--depth", "2"]],
  ["repeat --output", [db, "--output", "a", "--output", "b"]],
  ["repeat -o/--output", [db, "-o", "a", "--output", "b"]],
  ["repeat --from", [db, "--from", "a", "--from", "b"]],
  ["repeat --depth", [db, "--from", "a", "--depth", "1", "--depth", "1"]],
  ["equals --output=x", [db, "--output=x"]],
  ["equals --from=a", [db, "--from=a"]],
  ["equals --depth=2", [db, "--depth=2"]],
  ["equals --package=a", [db, "--package=a"]],
];
let usageOk = 0;
const identBefore = identical;
for (const [label, rest] of usage) {
  const r = pair(`usage: ${label}`, ["export-dot", ...rest]);
  const styleOk = /^Usage error: .+\. Usage: repo-graph export-dot /.test(r.b.err.trim()) && r.b.err.trim().split("\n").length === 1;
  if (r.b.code === 2 && r.b.out.length === 0 && styleOk) usageOk++;
}
console.log(`usage rows=${usage.length} head exit2+empty stdout+one Usage-error line=${usageOk}; identical to base=${identical - identBefore}`);

// 4. Help rows and error exits.
const textFile = join(S, "textfile.txt");
writeFileSync(textFile, "not a database\n");
const dirDb = join(S, "tmp");
const other: Array<[string, string[]]> = [
  ["help export-dot", ["help", "export-dot"]],
  ["export-dot --help", ["export-dot", "--help"]],
  ["export-dot -h", ["export-dot", "-h"]],
  ["export-dot <db> --help", ["export-dot", db, "--help"]],
  ["help (top level)", ["help"]],
  ["no args", []],
  ["--help", ["--help"]],
  ["help export-html", ["help", "export-html"]],
  ["export-html <db> (exit 4 unknown)", ["export-html", db]],
  ["missing database", ["export-dot", join(S, "nosuch.db")]],
  ["missing database with -o", ["export-dot", join(S, "nosuch.db"), "-o", "o/missing.dot"]],
  ["directory as db", ["export-dot", dirDb]],
  ["text file as db", ["export-dot", textFile]],
];
for (const [label, a] of other) pair(label, a);

// 5. Write failures (exit 4): same on both.
const sandbox = join(S, "wf");
mkdirSync(sandbox, { recursive: true });
const afile = join(sandbox, "afile");
writeFileSync(afile, "x");
pair("write failure: parent is a regular file", ["export-dot", db, "-o", join(afile, "child.dot")]);

console.log(`\nTOTAL rows=${rows} identical=${identical} differing=${diffs.length}`);
for (const d of diffs) console.log("  differs:", d);
console.log("head exit-code histogram:", JSON.stringify([...headCodes.entries()].sort((x, y) => x[0] - y[0])));
console.log("example row per exit code:", JSON.stringify([...codeExamples.entries()].sort((x, y) => x[0] - y[0])));
console.log("non-zero rows with stdout bytes:", nonzeroWithStdout.length === 0 ? "none" : nonzeroWithStdout.join("; "));

// 6. Sample of the head output on the synthetic database, to show the cluster regroup is exercised.
const sample = run(HEAD, cwdHead, ["export-dot", dbs.root, "--node-type", "function", "--node-type", "class", "--node-type", "interface", "--node-type", "type_alias", "--node-type", "unresolved"]);
const sampleLines = sample.out.toString().split("\n");
console.log(`sample (synth-root, all types + unresolved): ${sampleLines.length} lines, clusters=${sampleLines.filter((l) => l.includes("subgraph cluster_")).length}, top-level node lines (2-space indent)=${sampleLines.filter((l) => /^  "[^"]*" \[label=/.test(l)).length}`);
console.log(sampleLines.slice(0, 22).join("\n"));
const helpHead = run(HEAD, cwdHead, ["help", "export-dot"]);
console.log("help export-dot (head):\n" + helpHead.out.toString());
