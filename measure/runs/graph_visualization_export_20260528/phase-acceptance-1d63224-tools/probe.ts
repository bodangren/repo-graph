// Independent live probe for Phase 2 acceptance. Own DOT checker; no import of the project test validator.
// Usage: bun probe.ts <repo> <scratch>   (scratch must be an empty folder under /home/daniebo/.cache/repo-graph-scratch/)
import { Database } from "bun:sqlite";
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";

const repo = process.argv[2]!;
const scratch = process.argv[3]!;
const cli = join(repo, "graphing-tools/repo-graph.ts");
let failed = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failed++;
    console.log(`FAIL ${name} ${detail}`);
  } else {
    console.log(`ok   ${name}`);
  }
}

function run(args: string[], cwd = scratch): { code: number; out: Buffer; err: string } {
  const r = spawnSync("bun", [cli, ...args], { cwd, encoding: "buffer", maxBuffer: 1 << 28 });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr.toString("utf8") };
}

function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// ---- own DOT checker -------------------------------------------------------
type Parsed = {
  clusters: Array<{ k: number; label: string; nodes: string[] }>;
  nodes: Map<string, { label: string; shape?: string }>;
  edges: Array<{ s: string; t: string; label: string }>;
  loose: string[];
};

function unq(s: string): string {
  if (s.length < 2 || s[0] !== '"' || s[s.length - 1] !== '"') throw new Error(`not quoted: ${s.slice(0, 40)}`);
  let out = "";
  for (let i = 1; i < s.length - 1; i++) {
    const c = s[i]!;
    if (c === "\\") {
      const n = s[++i];
      if (n === "\\") out += "\\";
      else if (n === '"') out += '"';
      else if (n === "n") out += "\n";
      else throw new Error(`bad escape \\${n}`);
    } else if (c === '"') throw new Error("raw quote inside string");
    else if (c === "\n" || c === "\r" || c === "\0") throw new Error("raw break or NUL inside string");
    else out += c;
  }
  return out;
}

function skeleton(line: string): { skel: string; strs: string[] } {
  let skel = "";
  const strs: string[] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') {
        if (line[j] === "\\") j++;
        j++;
      }
      if (j >= line.length) throw new Error("unterminated string");
      strs.push(line.slice(i, j + 1));
      skel += "S";
      i = j + 1;
    } else {
      skel += c;
      i++;
    }
  }
  return { skel, strs };
}

function parseDot(doc: string): Parsed {
  if (doc.endsWith("\n")) throw new Error("trailing newline");
  const lines = doc.split("\n");
  if (lines[0] !== "digraph repo_graph {") throw new Error("bad first line");
  if (lines[lines.length - 1] !== "}") throw new Error("bad last line");
  const res: Parsed = { clusters: [], nodes: new Map(), edges: [], loose: [] };
  let cur: Parsed["clusters"][number] | null = null;
  let depth = 1;
  for (let li = 1; li < lines.length - 1; li++) {
    const line = lines[li]!.trim();
    const { skel, strs } = skeleton(line);
    let m: RegExpMatchArray | null;
    if ((m = skel.match(/^subgraph cluster_(\d+) \{$/))) {
      if (cur !== null) throw new Error("nested cluster");
      cur = { k: Number(m[1]), label: "", nodes: [] };
      res.clusters.push(cur);
      depth++;
    } else if (skel === "}") {
      if (cur === null) throw new Error("stray close");
      cur = null;
      depth--;
    } else if (skel === "label=S;") {
      if (cur === null) throw new Error("label outside cluster");
      cur.label = unq(strs[0]!);
    } else if ((m = skel.match(/^S \[label=S(?:, shape=(box|ellipse|diamond|hexagon))?\];$/))) {
      const id = unq(strs[0]!);
      const label = unq(strs[1]!);
      if (res.nodes.has(id)) throw new Error(`node repeated: ${id.slice(0, 30)}`);
      res.nodes.set(id, { label, shape: m[1] });
      if (cur !== null) cur.nodes.push(id);
      else res.loose.push(id);
    } else if (skel === "S -> S [label=S];") {
      if (cur !== null) throw new Error("edge inside cluster");
      res.edges.push({ s: unq(strs[0]!), t: unq(strs[1]!), label: unq(strs[2]!) });
    } else throw new Error(`unrecognised line ${li + 1}: ${line.slice(0, 80)}`);
  }
  if (depth !== 1 || cur !== null) throw new Error("brace imbalance");
  return res;
}

function bytecmp(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

// checker self-test (negative controls)
const GOOD =
  'digraph repo_graph {\n  subgraph cluster_0 {\n    label="./a.ts";\n    "x" [label="x", shape=box];\n  }\n  "x" -> "x" [label="calls"];\n}';
try {
  parseDot(GOOD);
  check("checker accepts a valid document", true);
} catch (e) {
  check("checker accepts a valid document", false, String(e));
}
const BAD: Array<[string, string]> = [
  ["unterminated", 'digraph repo_graph {\n  "x [label="x"];\n}'],
  ["raw quote", 'digraph repo_graph {\n  "x" [label="a"b"];\n}'],
  ["brace imbalance", 'digraph repo_graph {\n  subgraph cluster_0 {\n    label="a";\n}'],
  ["unquoted id", 'digraph repo_graph {\n  a:b [label="x"];\n}'],
  ["trailing newline", GOOD + "\n"],
  ["bad escape", 'digraph repo_graph {\n  "a\\q" [label="x"];\n}'],
  ["undirected", "graph repo_graph {\n}"],
];
for (const [n, d] of BAD) {
  let rejected = false;
  try {
    parseDot(d);
  } catch {
    rejected = true;
  }
  check(`checker rejects: ${n}`, rejected);
}

// ---- real scan -------------------------------------------------------------
const proj = join(scratch, "proj");
mkdirSync(join(proj, "src"), { recursive: true });
writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "root", version: "1.0.0" }));
writeFileSync(
  join(proj, "tsconfig.json"),
  JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", strict: true }, include: ["src"] }),
);
writeFileSync(
  join(proj, "src/a.ts"),
  'import { readFileSync } from "fs";\nimport { helper } from "./b";\nexport function alpha(): string { return helper() + readFileSync("x", "utf8"); }\nexport function beta(): string { return alpha(); }\nexport class Box { run(): string { return alpha(); } }\nexport interface Shape { id: string }\nexport type Id = string;\n',
);
writeFileSync(join(proj, "src/b.ts"), 'export function helper(): string { console.log("x"); return "h"; }\n');
const db = join(scratch, "scan.db");
const scan = run(["scan", proj, db]);
check("scan exit 0", scan.code === 0, scan.err.slice(0, 200));
check("scan db exists", existsSync(db));

const sql = new Database(db, { readonly: true });
const pkgRows = sql.query("select package_id, count(*) c from nodes group by package_id").all() as Array<{
  package_id: string | null;
  c: number;
}>;
console.log("package ids:", JSON.stringify(pkgRows));
const pkg = pkgRows.find((r) => r.package_id !== null)?.package_id ?? "";
check("scan has a non-null package id", pkg !== "");
const callsCount = (sql.query("select count(*) c from edges where type='calls'").get() as { c: number }).c;
check("scan has calls edges (precondition)", callsCount > 0, String(callsCount));
sql.close();

const dbHashBefore = sha(db);
const dbMtimeBefore = statSync(db).mtimeMs;

// Criterion 1: --package + --edge-type calls
const c1 = run(["export-dot", db, "--package", pkg, "--edge-type", "calls"]);
check("C1 exit 0", c1.code === 0, c1.err.slice(0, 300));
const c1doc = c1.out.toString("utf8");
check("C1 stdout ends with exactly one newline", c1doc.endsWith("}\n") && !c1doc.endsWith("}\n\n"));
let c1p: Parsed | null = null;
try {
  c1p = parseDot(c1doc.slice(0, -1));
  check("C1 valid DOT by own checker", true);
} catch (e) {
  check("C1 valid DOT by own checker", false, String(e));
}
if (c1p) {
  const p = c1p;
  check("C1 at least one edge", p.edges.length > 0, String(p.edges.length));
  check("C1 every edge label is calls", p.edges.every((e) => e.label === "calls"));
  check("C1 edge endpoints are declared nodes", p.edges.every((e) => p.nodes.has(e.s) && p.nodes.has(e.t)));
  check("C1 cluster ids are 0..n-1", p.clusters.every((c, i) => c.k === i));
  check(
    "C1 cluster labels are byte sorted",
    p.clusters.every((c, i) => i === 0 || bytecmp(p.clusters[i - 1]!.label, c.label) <= 0),
  );
  check(
    "C1 nodes in a cluster are byte sorted by id",
    p.clusters.every((c) => c.nodes.every((n, i) => i === 0 || bytecmp(c.nodes[i - 1]!, n) <= 0)),
  );
  check(
    "C1 edges sorted source,target,type in byte order",
    p.edges.every(
      (e, i) =>
        i === 0 ||
        (bytecmp(p.edges[i - 1]!.s, e.s) || bytecmp(p.edges[i - 1]!.t, e.t) || bytecmp(p.edges[i - 1]!.label, e.label)) <= 0,
    ),
  );
  check("C1 no timestamp text", !/\b20\d\d-\d\d-\d\d\b/.test(c1doc));
}
console.log("C1 stderr:", JSON.stringify(c1.err));
const c1b = run(["export-dot", db, "--package", pkg, "--edge-type", "calls"]);
check("C1 two runs byte-equal", Buffer.compare(c1.out, c1b.out) === 0);

// shapes through --node-type function
const nf = run(["export-dot", db, "--node-type", "function"]);
check("node-type function exit 0", nf.code === 0);
try {
  const p = parseDot(nf.out.toString("utf8").slice(0, -1));
  check("node-type function: >0 nodes, all shape=box", p.nodes.size > 0 && [...p.nodes.values()].every((n) => n.shape === "box"));
} catch (e) {
  check("node-type function valid", false, String(e));
}

// -o rows
const out1 = join(scratch, "o/p/q/out.dot");
const o1 = run(["export-dot", db, "--package", pkg, "--edge-type", "calls", "-o", out1]);
check("-o exit 0 with missing folders", o1.code === 0, o1.err);
check("-o stdout empty", o1.out.length === 0);
check(
  "-o file equals stdout doc minus the newline",
  existsSync(out1) && Buffer.compare(readFileSync(out1), c1.out.subarray(0, c1.out.length - 1)) === 0,
);
const errLines = o1.err.trimEnd().split("\n");
const wm = errLines[errLines.length - 1]!.match(/^Wrote (.+): (\d+) nodes, (\d+) edges$/);
check(
  "-o last stderr line is Wrote <abs>: n nodes, m edges",
  wm !== null && wm[1] === out1 && Number(wm[2]) === c1p?.nodes.size && Number(wm[3]) === c1p?.edges.length,
  errLines[errLines.length - 1],
);
check("-o folder holds only the target", readdirSync(join(scratch, "o/p/q")).join(",") === "out.dot");
const o2 = run(["export-dot", db, "--package", pkg, "--edge-type", "calls", "-o", out1]);
check("-o second run replaces, equal bytes, no temp", o2.code === 0 && Buffer.compare(readFileSync(out1), c1.out.subarray(0, c1.out.length - 1)) === 0 && readdirSync(join(scratch, "o/p/q")).join(",") === "out.dot");

// five --output refusal rows, compared with the spec text (spec.md:205-206)
mkdirSync(join(scratch, "adir"), { recursive: true });
symlinkSync(db, join(scratch, "link.db"));
const scratchName = scratch.split("/").pop()!;
const refusals: Array<{ name: string; args: string[]; want: string }> = [
  { name: "database path", args: ["-o", db], want: `Refused --output ${db}: it is the database file.` },
  { name: "alias ./", args: ["-o", `${scratch}/./scan.db`], want: `Refused --output ${db}: it is the database file.` },
  { name: "alias ../", args: ["-o", `${scratch}/../${scratchName}/scan.db`], want: `Refused --output ${db}: it is the database file.` },
  { name: "symlink to database", args: ["-o", join(scratch, "link.db")], want: `Refused --output ${join(scratch, "link.db")}: it is the database file.` },
  { name: "existing directory", args: ["-o", join(scratch, "adir")], want: `Refused --output ${join(scratch, "adir")}: it is a directory.` },
];
const listing = (d: string) => readdirSync(d).sort().join(",");
const before = listing(scratch);
for (const r of refusals) {
  const x = run(["export-dot", db, ...r.args]);
  check(`refusal ${r.name}: exit 2`, x.code === 2, `code=${x.code}`);
  check(`refusal ${r.name}: stdout empty`, x.out.length === 0);
  check(`refusal ${r.name}: stderr is the spec line`, x.err.trimEnd() === r.want, JSON.stringify(x.err));
}
check("refusals: folder listing unchanged", listing(scratch) === before);
check("refusals: database hash unchanged", sha(db) === dbHashBefore);
const viaLink = run(["export-dot", join(scratch, "link.db"), "-o", db]);
check("db via symlink, -o real db: exit 2, stdout empty", viaLink.code === 2 && viaLink.out.length === 0, `code=${viaLink.code} ${viaLink.err}`);
console.log("  db via symlink stderr:", JSON.stringify(viaLink.err.trimEnd()));
check("db via symlink: hash unchanged", sha(db) === dbHashBefore);
const dirSlash = run(["export-dot", db, "-o", join(scratch, "adir") + "/"]);
check("directory with trailing slash: exit 2, stdout empty", dirSlash.code === 2 && dirSlash.out.length === 0, dirSlash.err);
console.log("  dir-with-slash stderr:", JSON.stringify(dirSlash.err.trimEnd()));
const miss = run(["export-dot", join(scratch, "nope/missing.db"), "-o", join(scratch, "nope2/out.dot")]);
check(
  "missing database: exit 2, spec text, stdout empty, no output folder",
  miss.code === 2 &&
    miss.err.trimEnd() === `Database not found: ${join(scratch, "nope/missing.db")}` &&
    miss.out.length === 0 &&
    !existsSync(join(scratch, "nope2")),
  JSON.stringify(miss.err),
);

// exit codes
const nomatch = run(["export-dot", db, "--from", "no-such-node-xyz"]);
check(
  "--from no match: exit 1, stdout empty, (no matches) and value",
  nomatch.code === 1 && nomatch.out.length === 0 && nomatch.err.includes("(no matches)") && nomatch.err.includes("no-such-node-xyz"),
  nomatch.err,
);
const amb = run(["export-dot", db, "--from", "a"]);
check("--from ambiguous: exit 2, stdout empty, Ambiguous name", amb.code === 2 && amb.out.length === 0 && amb.err.includes("Ambiguous name"), `code=${amb.code} ${amb.err.slice(0, 200)}`);
const clamp = run(["export-dot", db, "--from", "alpha", "--depth", "11"]);
check(
  "--depth 11: exit 0, one clamp line",
  clamp.code === 0 && clamp.err.split("\n").filter((l) => /depth/i.test(l) && l.includes("clamped to 10")).length === 1,
  clamp.err,
);
const depthNoFrom = run(["export-dot", db, "--depth", "2"]);
check("--depth without --from: exit 2, stdout empty, Usage line", depthNoFrom.code === 2 && depthNoFrom.out.length === 0 && depthNoFrom.err.startsWith("Usage"), depthNoFrom.err);
for (const bad of [
  ["--bogus"], ["--title", "x"], ["--json"], ["-x"], ["extra"], ["--output"], ["--output=x"], ["--from=a"], ["--depth=2"], ["--package=a"],
  ["--from", "alpha", "--depth", "0"], ["--from", "alpha", "--depth", "-1"], ["--from", "alpha", "--depth", "1e1"], ["--from", "alpha", "--depth", "2.5"], ["--from", "alpha", "--depth", "abc"], ["--from", "alpha", "--depth", ""],
  ["--from", ""], ["--package", ""], ["--node-type", ""], ["--edge-type", ""], ["--output", ""],
  ["--output", "--package", "a"], ["--from", "--depth", "2"],
  ["--output", "a", "--output", "b"], ["-o", "a", "--output", "b"], ["--from", "alpha", "--from", "beta"], ["--from", "alpha", "--depth", "1", "--depth", "1"],
]) {
  const x = run(["export-dot", db, ...bad]);
  check(`usage error ${JSON.stringify(bad)}: exit 2, stdout empty, Usage, no output file`, x.code === 2 && x.out.length === 0 && x.err.startsWith("Usage"), `code=${x.code} ${x.err.slice(0, 120)}`);
}
const nodb = run(["export-dot"]);
check("missing <db>: exit 2, Usage", nodb.code === 2 && nodb.out.length === 0 && nodb.err.startsWith("Usage"), nodb.err);
const onlyOut = run(["export-dot", "--output", "x"]);
check("only --output x (no db): exit 2, Usage", onlyOut.code === 2 && onlyOut.out.length === 0 && onlyOut.err.startsWith("Usage"), onlyOut.err);
const emptyRes = run(["export-dot", db, "--node-type", "widget"]);
check(
  "unknown node type: exit 0, empty document, note",
  emptyRes.code === 0 && emptyRes.out.toString("utf8") === "digraph repo_graph {\n}\n" && emptyRes.err.includes("selection is empty"),
  JSON.stringify(emptyRes.out.toString()),
);

// write failure exit 4: parent is a regular file
writeFileSync(join(scratch, "afile"), "x");
const wf = run(["export-dot", db, "-o", join(scratch, "afile/out.dot")]);
check("write failure: exit 4, stdout empty, not Usage", wf.code === 4 && wf.out.length === 0 && !wf.err.startsWith("Usage") && wf.err.length > 0, `code=${wf.code} ${wf.err.slice(0, 200)}`);

// help
const h1 = run(["help", "export-dot"]);
const h2 = run(["export-dot", "--help"]);
check("help export-dot exit 0 and lists every option", h1.code === 0 && ["--output", "-o", "--package", "--node-type", "--edge-type", "--from", "--depth"].every((f) => h1.out.toString().includes(f)));
console.log("  export-dot --help: exit", h2.code, "first stdout line:", JSON.stringify(h2.out.toString().split("\n")[0]), "stderr:", JSON.stringify(h2.err.slice(0, 120)));
const h3 = run(["help"]);
check("help Commands holds an anchored export-dot row", /^  export-dot\s+\S/m.test(h3.out.toString()));
console.log("  help lists an export-html row:", /^  export-html\s+\S/m.test(h3.out.toString()));
const eh = run(["export-html", db]);
console.log("  export-html at this HEAD: exit", eh.code, "stderr head:", JSON.stringify(eh.err.split("\n")[0]), "stdout bytes:", eh.out.length);

// read-only proof
check("database hash unchanged after all runs", sha(db) === dbHashBefore);
check("database mtime unchanged after all runs", statSync(db).mtimeMs === dbMtimeBefore);
check("no -wal/-shm/-journal beside the database", !existsSync(db + "-wal") && !existsSync(db + "-shm") && !existsSync(db + "-journal"));

// pipe scale: a 3 000-node database through a real process pipe
const big = join(scratch, "big.db");
{
  const b = new Database(big);
  b.exec(
    "create table nodes(id text primary key,type text,name text,file_path text,line_start int,line_end int,summary text,tags text,package_id text,layer_id text);create table edges(id integer primary key autoincrement,source text,target text,type text,direction text,weight real);create table meta(key text primary key,value text);",
  );
  const ins = b.prepare("insert into nodes(id,type,name,file_path,package_id) values(?,?,?,?,?)");
  const ine = b.prepare("insert into edges(source,target,type,direction,weight) values(?,?,?,?,?)");
  b.exec("begin");
  const dirPad = "d".repeat(60);
  const idOf = (i: number): string => `function:/r/src/${dirPad}/f${i % 50}.ts:n${i}`;
  for (let i = 0; i < 3000; i++) ins.run(idOf(i), "function", `n${i}` + "x".repeat(190), `/r/src/${dirPad}/f${i % 50}.ts`, "root");
  for (let j = 0; j < 4000; j++) {
    const t = (j * 31 + 17) % 3000;
    ine.run(idOf(j % 3000), idOf(t), "calls", "forward", 1);
  }
  b.exec("commit");
  b.close();
}
const bigFile = join(scratch, "big.dot");
const bf = run(["export-dot", big, "-o", bigFile]);
check("big -o exit 0", bf.code === 0, bf.err.slice(0, 200));
const fileBytes = statSync(bigFile).size;
const bp = run(["export-dot", big]);
check(`big pipe: file >= 1 MiB (${fileBytes}) and stdout = file + 1 (${bp.out.length})`, fileBytes >= 1048576 && bp.out.length === fileBytes + 1, `file=${fileBytes} out=${bp.out.length}`);
try {
  const p = parseDot(readFileSync(bigFile, "utf8"));
  check("big document valid by own checker (3000 nodes)", p.nodes.size === 3000, String(p.nodes.size));
} catch (e) {
  check("big document valid by own checker", false, String(e));
}

rmSync(join(scratch, "adir"), { recursive: true, force: true });
console.log(`CHECKS=${checks} FAILED=${failed}`);
process.exit(failed === 0 ? 0 : 1);
