// p7: hostile rows in a real-schema DB, exported through the real CLI. Checks the DOT skeleton and the stderr echo.
import { join } from "path";
import { SCRATCH, fill, makeDbAt, runCli, show } from "./lib";

const dir = join(SCRATCH, "p7");
const dbPath = join(dir, "db.sqlite");
const db = makeDbAt(dbPath, "/rg-probe");
const H = [
  `a"b`,
  `a\\b`,
  `trailing\\`,
  `line1\nline2`,
  `crlf\r\nx`,
  `" ];\n  evil [label="x`,
  `x" [shape=box, URL="http://evil", label="y`,
  `\x1b[31mred\x1b[0m`,
  `\x1b]0;pwned\x07`,
  `bidi‮evil`,
  `node`,
  `<b>x</b>`,
  `😀日本語`,
];
const nodes = H.map((v, i) => ({
  id: `function:/rg-probe/${i}.ts:${v}`,
  type: "function",
  name: "dup",
  file_path: `/rg-probe/${i}${v}.ts`,
  package_id: v,
}));
const edges = nodes.slice(0, -1).map((n, i) => ({ source: n.id, target: nodes[i + 1]!.id, type: H[i]! }));
fill(db, nodes, edges);
db.close();

const Q = String.raw`"((?:[^"\\]|\\.)*)"`;
const skeletons = [
  /^digraph repo_graph \{$/,
  /^  subgraph cluster_\d+ \{$/,
  new RegExp(`^    label=${Q};$`),
  new RegExp(`^ {2}| {4}${Q} \\[label=${Q}(?:, shape=(box|ellipse|diamond|hexagon))?\\];$`),
  new RegExp(`^  ${Q} -> ${Q} \\[label=${Q}\\];$`),
  /^  \}$/,
  /^\}$/,
];

const r = runCli(["export-dot", dbPath], dir);
const lines = r.stdout.replace(/\n$/, "").split("\n");
const bad = lines.filter((l) => !skeletons.some((rx) => rx.test(l)));
console.log(`stdout export: exit=${r.code} lines=${lines.length} nonSkeletonLines=${bad.length} ${bad.length ? show(bad[0]!, 160) : ""}`);
console.log(`stderr: ${show(r.stderr, 200)}`);
const nodeLines = lines.filter((l) => /\[label=.*\];$/.test(l) && !l.includes(" -> ")).length;
const edgeLines = lines.filter((l) => l.includes(" -> ") && /\];$/.test(l)).length;
console.log(`node statements=${nodeLines} (expected ${nodes.length}) edge statements=${edgeLines} (expected ${edges.length})`);

// ambiguous --from: stderr echo of DB-derived strings
const a = runCli(["export-dot", dbPath, "--from", "dup"], dir);
console.log(`ambiguous: exit=${a.code} stdoutLen=${a.stdout.length} stderrLines=${a.stderr.split("\n").length}`);
console.log(`ambiguous stderr contains raw ESC byte=${a.stderr.includes("\x1b")} raw bidi override=${a.stderr.includes("‮")} raw BEL=${a.stderr.includes("\x07")}`);
console.log(`ambiguous stderr (first 600): ${show(a.stderr, 700)}`);
