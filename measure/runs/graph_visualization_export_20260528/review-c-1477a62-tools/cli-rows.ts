// Review C Phase 3: CLI contract rows for export-html (exit codes, stdout/stderr, usage errors, refusals, help, parity with export-dot).
// Usage: bun cli-rows.ts <scratch-root>
import { existsSync, readFileSync, statSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const S = process.argv[2]!;
const CLI = join(S, "head/graphing-tools/repo-graph.ts");
const CWD = join(S, "cwd");
const env = { ...process.env, TMPDIR: join(S, "tmp") };
const W = join(S, "rows");
rmSync(W, { recursive: true, force: true });
mkdirSync(W, { recursive: true });

type R = { code: number; out: string; err: string };
function run(args: string[], cwd = CWD): R {
  const p = Bun.spawnSync(["bun", CLI, ...args], { cwd, env });
  return { code: p.exitCode ?? -1, out: p.stdout.toString(), err: p.stderr.toString() };
}
let fails = 0;
const log = (ok: boolean, name: string, detail: string) => {
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${detail}`);
};
const db = join(S, "small.db");
const HTML_USAGE = "Usage: repo-graph export-html <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>] [--title <title>]";
const DOT_USAGE = "Usage: repo-graph export-dot <db> [--output <file>|-o <file>] [--package <id>]... [--node-type <type>]... [--edge-type <type>]... [--from <node>] [--depth <n>]";

// ---- usage rows
const usageRows: Array<[string, string[], string]> = [
  ["no db", ["export-html"], "a database is required"],
  ["no db, option only", ["export-html", "--title", "x"], "a database is required"],
  ["extra positional", ["export-html", db, "extra"], "unexpected argument extra"],
  ["unknown option", ["export-html", db, "--nosuch"], "unknown option --nosuch"],
  ["--json", ["export-html", db, "--json"], "unknown option --json"],
  ["--output missing value", ["export-html", db, "--output"], ""],
  ["-o missing value", ["export-html", db, "-o"], ""],
  ["--title missing value", ["export-html", db, "--title"], ""],
  ["--title empty", ["export-html", db, "--title", ""], ""],
  ["--title -x", ["export-html", db, "--title", "-x"], ""],
  ["--title=x", ["export-html", db, "--title=x"], "does not take --flag=value"],
  ["--output=x", ["export-html", db, "--output=x"], "does not take --flag=value"],
  ["--title twice", ["export-html", db, "--title", "a", "--title", "b"], "--title was given more than once"],
  ["-o twice", ["export-html", db, "-o", "a", "--output", "b"], "--output was given more than once"],
  ["--from twice", ["export-html", db, "--from", "a", "--from", "b"], "--from was given more than once"],
  ["--depth twice", ["export-html", db, "--from", "alpha", "--depth", "1", "--depth", "2"], "--depth was given more than once"],
  ["--depth without --from", ["export-html", db, "--depth", "2"], "--depth requires --from"],
  ["--depth 0", ["export-html", db, "--from", "alpha", "--depth", "0"], "--depth needs a whole number of 1 or more"],
  ["--depth -1", ["export-html", db, "--from", "alpha", "--depth", "-1"], ""],
  ["--depth 1.5", ["export-html", db, "--from", "alpha", "--depth", "1.5"], "--depth needs a whole number of 1 or more"],
  ["--depth 1e1", ["export-html", db, "--from", "alpha", "--depth", "1e1"], "--depth needs a whole number of 1 or more"],
  ["--depth abc", ["export-html", db, "--from", "alpha", "--depth", "abc"], "--depth needs a whole number of 1 or more"],
  ["--from empty", ["export-html", db, "--from", ""], ""],
  ["--package empty", ["export-html", db, "--package", ""], ""],
  ["--node-type empty", ["export-html", db, "--node-type", ""], ""],
  ["--edge-type empty", ["export-html", db, "--edge-type", ""], ""],
  ["--output empty", ["export-html", db, "--output", ""], ""],
  ["--package -x", ["export-html", db, "--package", "-x"], ""],
];
let usageOk = 0;
for (const [name, args, reason] of usageRows) {
  const r = run(args);
  const lines = r.err.trimEnd().split("\n");
  const ok = r.code === 2 && r.out === "" && lines.length === 1 && lines[0]!.startsWith("Usage error: ") && lines[0]!.endsWith(` ${HTML_USAGE}`) && (reason === "" || lines[0]!.includes(reason));
  if (ok) usageOk++;
  else log(false, `usage row "${name}"`, `exit=${r.code} stdout=${r.out.length}B stderr=${JSON.stringify(r.err.slice(0, 220))}`);
}
log(usageOk === usageRows.length, "usage rows (exit 2, empty stdout, one 'Usage error: <reason>. Usage: ...' line)", `${usageOk} of ${usageRows.length}`);
// sample texts
for (const [name, args] of [usageRows[5]!, usageRows[10]!, usageRows[8]!, usageRows[16]!].map((x) => [x[0], x[1]] as [string, string[]])) {
  console.log(`  sample "${name}": ${run(args).err.trim().replace(HTML_USAGE, "<EXPORT_HTML_USAGE>")}`);
}
// export-dot does not take --title
{
  const r = run(["export-dot", db, "--title", "x"]);
  log(r.code === 2 && r.err.includes("unknown option --title") && r.err.includes(DOT_USAGE), "export-dot rejects --title", `exit=${r.code} ${r.err.trim().slice(0, 120)}`);
}
// options before <db>
{
  const r = run(["export-html", "--title", "T", db]);
  log(r.code === 0 && r.out.includes("<title>T</title>"), "options before <db>", `exit=${r.code}`);
}

// ---- missing db, no match, ambiguous, clamp, unknown type
{
  const nodb = join(S, "nosuch.db");
  const r = run(["export-html", nodb]);
  log(r.code === 2 && r.out === "" && r.err === `Database not found: ${nodb}\n`, "missing database", `exit=${r.code} stderr=${JSON.stringify(r.err)}`);
  log(!existsSync(nodb), "missing database not created", "no file");
  const r2 = run(["export-html", nodb, "-o", join(W, "x/y.html")]);
  log(r2.code === 2 && !existsSync(join(W, "x")), "missing database with -o: no folder created", `exit=${r2.code}`);
}
{
  const r = run(["export-html", db, "--from", "nosuch"]);
  log(r.code === 1 && r.out === "" && /\(no matches\)/.test(r.err) && r.err.includes("nosuch"), "--from no match", `exit=${r.code} stdout=${r.out.length}B stderr=${JSON.stringify(r.err)}`);
  const r2 = run(["export-html", db, "--from", "/abs/path.ts"]);
  log(r2.code === 1 && r2.out === "", "--from absolute path", `exit=${r2.code} stderr=${JSON.stringify(r2.err)}`);
  const r3 = run(["export-html", db, "--from", "dup"]);
  log(r3.code === 2 && r3.out === "" && r3.err.includes("Ambiguous name"), "--from ambiguous", `exit=${r3.code} stdout=${r3.out.length}B stderr=${JSON.stringify(r3.err.slice(0, 200))}`);
  const r4 = run(["export-html", db, "--from", "alpha", "--depth", "11"]);
  log(r4.code === 0 && /clamped to 10/.test(r4.err) && r4.out.startsWith("<!DOCTYPE html>"), "--depth 11 clamps", `exit=${r4.code} stderr=${JSON.stringify(r4.err.trim())}`);
  const r5 = run(["export-html", db, "--node-type", "nosuchtype"]);
  log(r5.code === 0 && r5.err.trim() === "Note: the selection is empty; the document holds no nodes and no edges" && r5.out.includes('data-rendered') === false, "unknown --node-type: empty page, exit 0, stderr note", `exit=${r5.code} stderr=${JSON.stringify(r5.err.trim())} stdout=${r5.out.length}B`);
}

// ---- default title, escaped title, stdout vs -o
{
  const r = run(["export-html", db]);
  log(r.code === 0 && r.out.includes("<title>repo-graph Visualization</title>") && r.out.includes("<h1>repo-graph Visualization</h1>"), "default title in <title> and <h1>", `exit=${r.code}`);
  const file = join(W, "a.html");
  const rf = run(["export-html", db, "-o", file]);
  const bytes = readFileSync(file, "utf8");
  log(rf.code === 0 && rf.out === "", "-o: stdout empty", `exit=${rf.code} stdout=${rf.out.length}B`);
  const errLines = rf.err.trimEnd().split("\n");
  log(errLines[errLines.length - 1] === `Wrote ${file}: 15 nodes, 18 edges`, "-o: last stderr line is Wrote <abs>: <n> nodes, <m> edges", JSON.stringify(rf.err));
  log(r.out === bytes + "\n", "stdout equals the -o file plus one newline (RA-9)", `stdout=${r.out.length}B file=${bytes.length}B endsWith </html>=${bytes.endsWith("</html>")}`);
  const noNote = run(["export-html", db]).err;
  log(noNote === "Dropped edges: dangling=1, filtered=2\n", "stdout mode: stderr holds the notes only (no Wrote line)", JSON.stringify(noNote));
  // determinism
  const again = run(["export-html", db]).out;
  log(again === r.out, "two runs, same bytes", `${r.out.length}B`);
  // relative -o and parent folders
  const rr = run(["export-html", db, "-o", "rel/deep/x.html"]);
  log(rr.code === 0 && existsSync(join(CWD, "rel/deep/x.html")) && rr.err.includes(`Wrote ${join(CWD, "rel/deep/x.html")}:`), "relative -o resolves against cwd and creates parents", `exit=${rr.code}`);
  rmSync(join(CWD, "rel"), { recursive: true, force: true });
  // overwrite
  writeFileSync(file, "old");
  const ro = run(["export-html", db, "-o", file]);
  log(ro.code === 0 && readFileSync(file, "utf8") === bytes, "-o overwrites an existing file", `exit=${ro.code}`);
  const left = readdirSync(W).filter((f) => f.startsWith(".repo-graph-"));
  log(left.length === 0, "no temp file left", `${left.length}`);
  // title escape through the CLI
  const rt = run(["export-html", db, "--title", `<b>&"'`]);
  log(rt.out.includes("<title>&lt;b&gt;&amp;&quot;&#39;</title>") && rt.out.includes("<h1>&lt;b&gt;&amp;&quot;&#39;</h1>"), "title escaped in <title> and <h1>", "");
  // title with CJK / emoji / Thai
  const rth = run(["export-html", db, "--title", "กราฟ 图 😀"]);
  log(rth.out.includes("<title>กราฟ 图 😀</title>") && rth.out.includes("<meta charset=\"utf-8\">"), "non-ASCII title kept, meta charset utf-8", "");
}

// ---- refusals, both verbs, exact spec text
{
  const dbCopy = join(W, "r.db");
  writeFileSync(dbCopy, readFileSync(db));
  const link = join(W, "link.html");
  symlinkSync(dbCopy, link);
  const dir = join(W, "adir");
  mkdirSync(dir);
  const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12);
  const before = sha(dbCopy);
  const rows: Array<[string, string[], string]> = [
    ["db path", ["-o", dbCopy], `Refused --output ${dbCopy}: it is the database file.`],
    ["symlink to db", ["-o", link], `Refused --output ${link}: it is the database file.`],
    ["--output form", ["--output", dbCopy], `Refused --output ${dbCopy}: it is the database file.`],
    ["directory", ["-o", dir], `Refused --output ${dir}: it is a directory.`],
  ];
  for (const verb of ["export-dot", "export-html"]) {
    for (const [name, extra, want] of rows) {
      const r = run([verb, dbCopy, ...extra]);
      log(r.code === 2 && r.out === "" && r.err === want + "\n", `refusal ${verb} ${name}`, `exit=${r.code} stdout=${r.out.length}B stderr=${JSON.stringify(r.err)}`);
    }
  }
  log(sha(dbCopy) === before, "database unchanged after the refusals", before);
}

// ---- exit 4
{
  const blocker = join(W, "isfile");
  writeFileSync(blocker, "x");
  const r = run(["export-html", db, "-o", join(blocker, "x.html")]);
  log(r.code === 4 && r.out === "", "write failure (parent is a file): exit 4, stdout empty", `exit=${r.code} stderr=${JSON.stringify(r.err.trim().slice(0, 160))}`);
  const dirDb = join(W, "dirdb");
  mkdirSync(dirDb);
  const r2 = run(["export-html", dirDb]);
  log(r2.code === 4 && r2.out === "", "directory as <db>: exit 4", `exit=${r2.code} stderr=${JSON.stringify(r2.err.trim().slice(0, 160))}`);
  const txt = join(W, "text.db");
  writeFileSync(txt, "not a database");
  const r3 = run(["export-html", txt]);
  log(r3.code === 4 && r3.out === "", "text file as <db>: exit 4", `exit=${r3.code} stderr=${JSON.stringify(r3.err.trim().slice(0, 160))}`);
  const ro = join(W, "ro");
  mkdirSync(ro);
  Bun.spawnSync(["chmod", "555", ro]);
  const r4 = run(["export-html", db, "-o", join(ro, "x.html")]);
  Bun.spawnSync(["chmod", "755", ro]);
  log(r4.code === 4 && r4.out === "" && readdirSync(ro).length === 0, "read-only parent: exit 4, no temp file", `exit=${r4.code} stderr=${JSON.stringify(r4.err.trim().slice(0, 160))}`);
}

// ---- help
{
  const h1 = run(["help", "export-html"]);
  const h2 = run(["export-html", "--help"]);
  const h3 = run(["export-html", "-h"]);
  const h4 = run(["export-html", db, "--help"]);
  log(h1.code === 0 && h1.out === h2.out && h2.out === h3.out && h3.out === h4.out, "help export-html: four forms print the same text", `exit=${h1.code}`);
  console.log(h1.out.split("\n").map((l) => "    | " + l).join("\n"));
  log(h1.out.split("\n")[0] === HTML_USAGE, "help line 1 is EXPORT_HTML_USAGE", "");
  for (const opt of ["--output <file>, -o <file>", "--package <id>", "--node-type <type>", "--edge-type <type>", "--from <node>", "--depth <n>", "--title <title>"]) {
    log(h1.out.includes(opt), `help lists ${opt}`, "");
  }
  const top = run(["--help"]);
  const row = top.out.split("\n").filter((l) => /^  export-(dot|html)\s+\S/.test(l));
  console.log(row.map((l) => "    | " + l).join("\n"));
  log(row.length === 2, "Commands: rows for export-dot and export-html", `${row.length}`);
  const col = (l: string) => l.search(/\S/) + l.slice(2).search(/\s\S/);
  const cols = top.out.split("\n").filter((l) => /^  [a-z-]+\s{2,}\S/.test(l)).map((l) => l.match(/^(  [a-z-]+\s+)\S/)![1]!.length);
  console.log(`  Commands description columns: ${cols.join(",")}`);
  const helpWords = h1.out.toLowerCase();
  console.log(`  help mentions exit codes=${/exit/.test(helpWords)} mentions default title=${/default|repo-graph visualization/.test(helpWords)} mentions unresolved=${/unresolved/.test(helpWords)} describes <node>=${/id|name/.test(helpWords.split("\n").filter((l) => l.includes("--from"))[0] ?? "")}`);
}

// ---- parity with export-dot for the same filters
function dotUnesc(s: string) {
  return s.replace(/\\(.)/g, (_m, c) => (c === "n" ? "\n" : c));
}
function dotGraph(text: string) {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  for (const line of text.split("\n")) {
    let m = line.match(/^\s*"((?:[^"\\]|\\.)*)" -> "((?:[^"\\]|\\.)*)" \[label="((?:[^"\\]|\\.)*)"\];$/);
    if (m) {
      edges.add(`${dotUnesc(m[1]!)}\t${dotUnesc(m[2]!)}\t${dotUnesc(m[3]!)}`);
      continue;
    }
    m = line.match(/^\s*"((?:[^"\\]|\\.)*)" \[label=/);
    if (m) nodes.add(dotUnesc(m[1]!));
  }
  return { nodes, edges };
}
function htmlGraph(text: string) {
  const m = text.match(/<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/)!;
  const d = JSON.parse(m[1]!);
  return {
    nodes: new Set<string>(d.nodes.map((n: any) => n.id)),
    edges: new Set<string>(d.edges.map((e: number[]) => `${d.nodes[e[0]!].id}\t${d.nodes[e[1]!].id}\t${d.edgeTypes[e[2]!]}`)),
  };
}
const parityCases: Array<[string, string, string[]]> = [
  ["small default", db, []],
  ["small function+calls", db, ["--node-type", "function", "--edge-type", "calls"]],
  ["small unresolved", db, ["--node-type", "unresolved"]],
  ["small from alpha d2", db, ["--from", "alpha", "--depth", "2"]],
  ["small package root", db, ["--package", "root"]],
  ["small from a.ts depth 3", db, ["--from", "a.ts", "--depth", "3"]],
  ["real from runDeps d2", join(S, "real.db"), ["--from", "runDeps", "--depth", "2"]],
  ["real function+calls", join(S, "real.db"), ["--node-type", "function", "--edge-type", "calls"]],
  ["real default", join(S, "real.db"), []],
  ["empty selection", db, ["--node-type", "nosuch"]],
];
for (const [name, dbp, extra] of parityCases) {
  const a = run(["export-dot", dbp, ...extra]);
  const b = run(["export-html", dbp, ...extra]);
  const ga = dotGraph(a.out), gb = htmlGraph(b.out);
  const same = (x: Set<string>, y: Set<string>) => x.size === y.size && [...x].every((v) => y.has(v));
  log(a.code === b.code && a.err === b.err && same(ga.nodes, gb.nodes) && same(ga.edges, gb.edges), `parity export-dot vs export-html: ${name}`, `exit ${a.code}/${b.code}; nodes ${ga.nodes.size}/${gb.nodes.size}; edges ${ga.edges.size}/${gb.edges.size}; stderr equal=${a.err === b.err}`);
}
// read-only: the db is unchanged by an html export
{
  const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12);
  const before = sha(db), m0 = statSync(db).mtimeMs;
  run(["export-html", db, "-o", join(W, "ro-check.html")]);
  log(sha(db) === before && statSync(db).mtimeMs === m0 && !existsSync(db + "-wal") && !existsSync(db + "-shm") && !existsSync(db + "-journal"), "database untouched by export-html (hash, mtime, no -wal/-shm/-journal)", before);
}
console.log(`CLI rows done, ${fails} FAIL`);
