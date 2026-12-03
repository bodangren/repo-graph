// p2: DOT injection. Calls exportDot directly with hostile values and checks the output with an
// independent tokenizer (own code, not the test's validator): every line must match a fixed
// skeleton and every quoted string must round-trip to the expected value.
import { exportDot } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-dot";
import type { ExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/contract";
import { show } from "./lib";

const Q = String.raw`"((?:[^"\\]|\\.)*)"`;
const RX_HEAD = /^digraph repo_graph \{$/;
const RX_CLUSTER = /^  subgraph cluster_(\d+) \{$/;
const RX_CLABEL = new RegExp(`^    label=${Q};$`);
const RX_NODE = new RegExp(`^( {2}| {4})${Q} \\[label=${Q}(?:, shape=(box|ellipse|diamond|hexagon))?\\];$`);
const RX_EDGE = new RegExp(`^  ${Q} -> ${Q} \\[label=${Q}\\];$`);
const RX_CLOSE = /^  \}$/;
const RX_END = /^\}$/;

function unescape(s: string): string {
  return s.replace(/\\(.)/g, (_m, c) => (c === "n" ? "\n" : c));
}

function expectStr(v: string): string {
  return v.replaceAll("\0", "").replace(/\r\n|\r/g, "\n");
}
function expectLabel(v: string): string {
  const pts = [...v.replaceAll("\0", "")];
  const capped = pts.length <= 200 ? pts : [...pts.slice(0, 199), "…"];
  return expectStr(capped.join(""));
}

interface Check {
  ok: boolean;
  problems: string[];
  nodeLines: number;
  edgeLines: number;
  clusters: number;
}

/** Validate a document against a graph. */
function validate(doc: string, g: ExportGraph): Check {
  const problems: string[] = [];
  const lines = doc.split("\n");
  let nodeLines = 0;
  let edgeLines = 0;
  let clusters = 0;
  const gotNodes: Array<{ id: string; label: string; cluster: string | null }> = [];
  const gotEdges: Array<[string, string, string]> = [];
  let cur: string | null = null;
  if (!RX_HEAD.test(lines[0] ?? "")) problems.push("bad header");
  if (!RX_END.test(lines[lines.length - 1] ?? "")) problems.push("bad footer");
  for (let i = 1; i < lines.length - 1; i++) {
    const l = lines[i]!;
    let m: RegExpMatchArray | null;
    if ((m = l.match(RX_CLUSTER))) {
      clusters++;
      cur = "";
    } else if ((m = l.match(RX_CLABEL))) {
      cur = unescape(m[1]!);
    } else if ((m = l.match(RX_NODE))) {
      nodeLines++;
      gotNodes.push({ id: unescape(m[2]!), label: unescape(m[3]!), cluster: m[1]!.length === 4 ? cur : null });
    } else if ((m = l.match(RX_EDGE))) {
      edgeLines++;
      gotEdges.push([unescape(m[1]!), unescape(m[2]!), unescape(m[3]!)]);
    } else if (RX_CLOSE.test(l)) {
      cur = null;
    } else {
      problems.push(`line ${i} matches no skeleton: ${show(l, 120)}`);
    }
  }
  if (nodeLines !== g.nodes.length) problems.push(`node lines ${nodeLines} != ${g.nodes.length}`);
  if (edgeLines !== g.edges.length) problems.push(`edge lines ${edgeLines} != ${g.edges.length}`);
  const wantIds = g.nodes.map((n) => expectStr(n.id)).sort();
  const gotIds = gotNodes.map((n) => n.id).sort();
  // compare as multisets using JS default string order (both sides identical transform)
  if (JSON.stringify(wantIds) !== JSON.stringify(gotIds)) problems.push("node id multiset differs after round trip");
  const wantLabels = g.nodes.map((n) => expectLabel(n.name)).sort();
  const gotLabels = gotNodes.map((n) => n.label).sort();
  if (JSON.stringify(wantLabels) !== JSON.stringify(gotLabels)) problems.push("node label multiset differs after round trip");
  const wantEdges = g.edges.map((e) => JSON.stringify([expectStr(e.source), expectStr(e.target), expectStr(e.type)])).sort();
  const gotE = gotEdges.map((e) => JSON.stringify(e)).sort();
  if (JSON.stringify(wantEdges) !== JSON.stringify(gotE)) problems.push("edge multiset differs after round trip");
  const wantClusterPaths = [...new Set(g.nodes.filter((n) => n.file_path !== "").map((n) => expectStr(n.file_path)))];
  if (clusters !== new Set(g.nodes.filter((n) => n.file_path !== "").map((n) => n.file_path)).size) {
    problems.push(`cluster count ${clusters} != distinct paths`);
  }
  void wantClusterPaths;
  return { ok: problems.length === 0, problems, nodeLines, edgeLines, clusters };
}

const HOSTILE: string[] = [
  `a"b`,
  `a\\b`,
  `a\\"b`,
  `trailing\\`,
  `\\`,
  `"`,
  `\\\\"`,
  `line1\nline2`,
  `crlf\r\nx`,
  `cr\rx`,
  `nul\0inside`,
  `\0`,
  `" ];\n  evil [label="x`,
  `" ]; "injected" -> "x" [label="y`,
  `"];}\nsubgraph cluster_9 { "z" ; }//`,
  `x" [shape=box, URL="http://evil", label="y`,
  `\\N \\G \\E \\T \\H \\L \\l \\r \\n`,
  `<b>x</b>`,
  `<`,
  `<<table>>`,
  `node`,
  `edge`,
  `graph`,
  `digraph`,
  `subgraph`,
  `strict`,
  `cluster_0`,
  `repo_graph`,
  `-> "a"`,
  `a:b:c`,
  `\x1b[31mred\x1b[0m`,
  `\x1b]0;title\x07`,
  `bidi‮evil‬`,
  `  \u0085\v\f`,
  `emoji 😀 ünïcode 日本語`,
  `\uD800lone`,
  ``,
  ` `,
  `/* c */ // d # e`,
  `x`.repeat(15000),
  `"`.repeat(15000),
  `\\`.repeat(15000),
  `\n`.repeat(15000),
];

function g(nodes: ExportGraph["nodes"], edges: ExportGraph["edges"]): ExportGraph {
  return { nodes, edges };
}

let failures = 0;
function report(name: string, doc: string, graph: ExportGraph) {
  const c = validate(doc, graph);
  console.log(`${c.ok ? "OK  " : "FAIL"} ${name}: bytes=${doc.length} nodeLines=${c.nodeLines} edgeLines=${c.edgeLines} clusters=${c.clusters}${c.ok ? "" : " problems=" + c.problems.slice(0, 4).join(" | ")}`);
  if (!c.ok) failures++;
}

// A. one hostile value in each field, one case per (field, value)
for (const field of ["id", "name", "file_path", "type", "edgeType", "package_id"] as const) {
  let bad = 0;
  let total = 0;
  for (const v of HOSTILE) {
    total++;
    const base = { id: "n1", type: "function", name: "n1", file_path: "", package_id: "p" };
    const n1 = { ...base };
    const n2 = { id: "n2", type: "class", name: "n2", file_path: "/f.ts", package_id: null };
    let edgeType = "calls";
    if (field === "id") n1.id = v || "empty-id-replaced";
    if (field === "name") n1.name = v;
    if (field === "file_path") n1.file_path = v;
    if (field === "type") n1.type = v;
    if (field === "package_id") n1.package_id = v;
    if (field === "edgeType") edgeType = v;
    const graph = g([n1, n2], [{ source: n1.id, target: n2.id, type: edgeType }]);
    const doc = exportDot(graph);
    const c = validate(doc, graph);
    if (!c.ok) {
      bad++;
      console.log(`FAIL field=${field} value=${show(v, 60)} problems=${c.problems.slice(0, 3).join(" | ")}`);
    }
  }
  console.log(`field ${field}: ${total - bad}/${total} hostile values round-trip`);
  failures += bad;
}

// B. all hostile values at once, as many nodes with a shared hostile file path
{
  const nodes = HOSTILE.map((v, i) => ({ id: `id${i}:` + v, type: "function", name: v, file_path: i % 2 ? v : "/p/" + (i % 5), package_id: v }));
  const edges = [];
  for (let i = 0; i < nodes.length - 1; i++) edges.push({ source: nodes[i]!.id, target: nodes[i + 1]!.id, type: HOSTILE[(i * 7) % HOSTILE.length]! });
  const graph = g(nodes, edges);
  report("B all-hostile", exportDot(graph), graph);
}

// C. seeded fuzz over a dangerous alphabet
{
  const alphabet = ['"', "\\", "\n", "\r", "\0", "<", ">", ";", "]", "[", "{", "}", " ", "-", "/", "*", "#", "é", "日", " ", "\u0085", "\v", "\f", "😀", "a", "n", "l"];
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const str = () => {
    const n = Math.floor(rnd() * 12);
    let s = "";
    for (let i = 0; i < n; i++) s += alphabet[Math.floor(rnd() * alphabet.length)];
    return s;
  };
  let bad = 0;
  for (let round = 0; round < 300; round++) {
    const nodes = [];
    for (let i = 0; i < 8; i++) nodes.push({ id: `r${i}` + str(), type: "function", name: str(), file_path: rnd() < 0.5 ? "" : str() || "p", package_id: null });
    const edges = [];
    for (let i = 0; i < 6; i++) edges.push({ source: nodes[i]!.id, target: nodes[(i + 3) % 8]!.id, type: str() });
    const graph = g(nodes, edges);
    const c = validate(exportDot(graph), graph);
    if (!c.ok) {
      bad++;
      if (bad <= 5) console.log(`FAIL fuzz round=${round} ${c.problems.slice(0, 3).join(" | ")}`);
    }
  }
  console.log(`fuzz: ${300 - bad}/300 rounds round-trip`);
  failures += bad;
}

// D. identity collisions: distinct ids that map to the same DOT string
{
  const nodes = [
    { id: "a\nb", type: "function", name: "x1", file_path: "", package_id: null },
    { id: "a\r\nb", type: "function", name: "x2", file_path: "", package_id: null },
    { id: "a\rb", type: "function", name: "x3", file_path: "", package_id: null },
    { id: "a\0b", type: "function", name: "x4", file_path: "", package_id: null },
    { id: "ab", type: "function", name: "x5", file_path: "", package_id: null },
  ];
  const doc = exportDot(g(nodes, []));
  const ids = [...doc.matchAll(/^  "((?:[^"\\]|\\.)*)" \[/gm)].map((m) => m[1]);
  console.log(`D collisions: ${nodes.length} distinct ids -> ${new Set(ids).size} distinct DOT ids: ${JSON.stringify([...new Set(ids)])}`);
}

// E. keyword / html-like ids are quoted (never bare)
{
  const nodes = ["node", "edge", "graph", "digraph", "subgraph", "strict", "<b>x</b>", "<x>"].map((id) => ({ id, type: "function", name: id, file_path: "", package_id: null }));
  const doc = exportDot(g(nodes, [{ source: "node", target: "edge", type: "strict" }]));
  const bare = doc.split("\n").filter((l) => /^ {2}[^" }]/.test(l) && !/^ {2}subgraph cluster_/.test(l));
  console.log(`E keyword ids: bare-statement lines=${bare.length} ${bare.length ? JSON.stringify(bare) : ""}`);
}

// F. label cap and truncation edge cases
{
  const long = "x".repeat(199) + "😀" + "tail";
  const doc = exportDot(g([{ id: "i", type: "function", name: long, file_path: "", package_id: null }], []));
  const label = doc.match(/label="((?:[^"\\]|\\.)*)"/)![1]!;
  console.log(`F cap: label code points=${[...label].length} endsWith…=${label.endsWith("…")} (surrogate pair split? ${/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(label)})`);
  const nl = exportDot(g([{ id: "i", type: "function", name: "\n".repeat(300), file_path: "", package_id: null }], []));
  console.log(`F cap of newlines: DOT label length=${nl.length} (cap counts raw code points: 199 newlines + ellipsis expand to ${nl.match(/label="(.*)"/)![1]!.length} chars)`);
}

// G. control: the validator must reject documents that a broken escaper would produce
{
  const graph = g([{ id: 'a"b', type: "function", name: 'x" ];\n evil [', file_path: "", package_id: null }], []);
  const good = exportDot(graph);
  const unescapedQuote = good.replaceAll('\\"', '"');
  const rawNewline = good.replaceAll("\\n", "\n");
  const extraStatement = good.replace("\n}", '\n  "injected" [label="x"];\n}');
  const c1 = validate(unescapedQuote, graph);
  const c2 = validate(rawNewline, graph);
  const c3 = validate(extraStatement, graph);
  console.log(`G control: good ok=${validate(good, graph).ok}; unescaped quote rejected=${!c1.ok}; raw newline rejected=${!c2.ok}; extra statement rejected=${!c3.ok}`);
  if (c1.ok || c2.ok || c3.ok) failures++;
}

console.log(`\nTOTAL FAILURES=${failures}`);
