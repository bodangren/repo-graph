// q1: byte-identity of exportDot at d60bd13 (old) and 1d63224 (new), plus prototype-key safety of the new Map grouping.
// The old file comes from `git show` into the scratch folder. Nothing is copied into the repository.
import { exportDot as newDot } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-dot";
import type { ExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/contract";
import { oldExportDotPath, shaOf, show } from "./lib";

const oldPath = oldExportDotPath();
const { exportDot: oldDot } = (await import(oldPath)) as { exportDot: (g: ExportGraph) => string };
console.log(`old export-dot source sha256=${shaOf(await Bun.file(oldPath).text()).slice(0, 16)} new function distinct from old: ${oldDot !== newDot}`);

type N = ExportGraph["nodes"][number];
type E = ExportGraph["edges"][number];
const g = (nodes: N[], edges: E[]): ExportGraph => ({ nodes, edges });

let cases = 0;
let diffs = 0;
let throwsBoth = 0;
let throwsDiffer = 0;
let bytes = 0;
function same(name: string, graph: ExportGraph): string | null {
  cases++;
  let a: string | undefined;
  let b: string | undefined;
  let ea: unknown;
  let eb: unknown;
  try {
    a = oldDot(structuredClone(graph));
  } catch (e) {
    ea = e;
  }
  try {
    b = newDot(structuredClone(graph));
  } catch (e) {
    eb = e;
  }
  if (ea !== undefined || eb !== undefined) {
    if (ea !== undefined && eb !== undefined && String(ea) === String(eb)) {
      throwsBoth++;
      return null;
    }
    throwsDiffer++;
    console.log(`DIFF(throw) ${name}: old=${String(ea)} new=${String(eb)}`);
    return null;
  }
  bytes += a!.length;
  if (a !== b) {
    diffs++;
    if (diffs <= 5) console.log(`DIFF ${name}: old len=${a!.length} new len=${b!.length}`);
  }
  return b!;
}

// ---- hostile value list (same as r1 probe p2) ----
const HOSTILE: string[] = [
  `a"b`, `a\\b`, `a\\"b`, `trailing\\`, `\\`, `"`, `\\\\"`, `line1\nline2`, `crlf\r\nx`, `cr\rx`, `nul\0inside`, `\0`,
  `" ];\n  evil [label="x`, `" ]; "injected" -> "x" [label="y`, `"];}\nsubgraph cluster_9 { "z" ; }//`,
  `x" [shape=box, URL="http://evil", label="y`, `\\N \\G \\E \\T \\H \\L \\l \\r \\n`, `<b>x</b>`, `<`, `<<table>>`,
  `node`, `edge`, `graph`, `digraph`, `subgraph`, `strict`, `cluster_0`, `repo_graph`, `-> "a"`, `a:b:c`,
  `\x1b[31mred\x1b[0m`, `\x1b]0;title\x07`, `bidi‮evil‬`, `  \u0085\v\f`, `emoji 😀 ünïcode 日本語`, `\uD800lone`, ``, ` `,
  `/* c */ // d # e`, `x`.repeat(15000), `"`.repeat(15000), `\\`.repeat(15000), `\n`.repeat(15000),
];

// A. one hostile value in each field
for (const field of ["id", "name", "file_path", "type", "edgeType", "package_id"] as const) {
  for (const v of HOSTILE) {
    const n1 = { id: "n1", type: "function", name: "n1", file_path: "", package_id: "p" as string | null };
    const n2 = { id: "n2", type: "class", name: "n2", file_path: "/f.ts", package_id: null as string | null };
    let edgeType = "calls";
    if (field === "id") n1.id = v || "empty-id-replaced";
    if (field === "name") n1.name = v;
    if (field === "file_path") n1.file_path = v;
    if (field === "type") n1.type = v;
    if (field === "package_id") n1.package_id = v;
    if (field === "edgeType") edgeType = v;
    same(`A ${field} ${show(v, 30)}`, g([n1, n2], [{ source: n1.id, target: n2.id, type: edgeType }]));
  }
}
console.log(`after A (6 fields x ${HOSTILE.length} values): cases=${cases} diffs=${diffs}`);

// B. all-hostile graph (same construction as p2)
{
  const nodes = HOSTILE.map((v, i) => ({ id: `id${i}:` + v, type: "function", name: v, file_path: i % 2 ? v : "/p/" + (i % 5), package_id: v as string | null }));
  const edges: E[] = [];
  for (let i = 0; i < nodes.length - 1; i++) edges.push({ source: nodes[i]!.id, target: nodes[i + 1]!.id, type: HOSTILE[(i * 7) % HOSTILE.length]! });
  const doc = same("B all-hostile", g(nodes, edges));
  console.log(`B all-hostile: bytes=${doc?.length} clusters=${doc?.match(/subgraph cluster_/g)?.length}`);
}

// C. seeded fuzz: same generator and seed as p2 (300 rounds), then extra seeds
const alphabet = ['"', "\\", "\n", "\r", "\0", "<", ">", ";", "]", "[", "{", "}", " ", "-", "/", "*", "#", "é", "日", " ", "\u0085", "\v", "\f", "😀", "a", "n", "l"];
function fuzz(seed0: number, rounds: number, nodesPerRound: number, pathRate: number) {
  let seed = seed0;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const str = () => {
    const n = Math.floor(rnd() * 12);
    let s = "";
    for (let i = 0; i < n; i++) s += alphabet[Math.floor(rnd() * alphabet.length)];
    return s;
  };
  for (let round = 0; round < rounds; round++) {
    const nodes: N[] = [];
    for (let i = 0; i < nodesPerRound; i++) nodes.push({ id: `r${i}` + str(), type: ["function", "class", "interface", "type_alias", "file", str()][Math.floor(rnd() * 6)]!, name: str(), file_path: rnd() < pathRate ? "" : str() || "p", package_id: null });
    const edges: E[] = [];
    for (let i = 0; i < nodesPerRound - 2; i++) edges.push({ source: nodes[i]!.id, target: nodes[(i + 3) % nodesPerRound]!.id, type: str() });
    same(`C fuzz seed=${seed0} round=${round}`, g(nodes, edges));
  }
}
fuzz(12345, 300, 8, 0.5); // the r1 rounds
const afterC1 = cases;
fuzz(777, 2000, 12, 0.3);
fuzz(424242, 2000, 30, 0.1);
fuzz(99, 500, 60, 0.6);
console.log(`after C (300 r1 rounds + 4500 extra): cases=${cases} (+${cases - afterC1} extra) diffs=${diffs}`);

// D. structure-heavy: few shared paths, shuffled input order, duplicate ids, placeholder-only, no-path-only, single node, empty graph
{
  let seed = 31337;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const paths = ["", "", "a.ts", "./b.ts", "b.ts", "ä.ts", "z/y.ts", "A.ts", "日本.ts", "a.ts ", " a.ts", "a\0.ts", "\0", "\\", '"'];
  for (let round = 0; round < 1500; round++) {
    const n = Math.floor(rnd() * 40);
    const nodes: N[] = [];
    for (let i = 0; i < n; i++) {
      const id = `id${Math.floor(rnd() * Math.max(1, n * 0.8))}`; // duplicates on purpose
      nodes.push({ id, type: "function", name: `nm${i % 7}`, file_path: paths[Math.floor(rnd() * paths.length)]!, package_id: null });
    }
    for (let i = nodes.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [nodes[i], nodes[j]] = [nodes[j]!, nodes[i]!];
    }
    same(`D structure round=${round}`, g(nodes, []));
  }
  same("D empty graph", g([], []));
  same("D single no-path", g([{ id: "x", type: "function", name: "x", file_path: "", package_id: null }], []));
  same("D single path", g([{ id: "x", type: "function", name: "x", file_path: "p", package_id: null }], []));
  same("D placeholders only", g(["a", "b", "c"].map((id) => ({ id, type: "function", name: id, file_path: "", package_id: null })), [{ source: "a", target: "b", type: "calls" }]));
}
console.log(`after D: cases=${cases} diffs=${diffs}`);

// E. order and placeholders-last in the new output (read the document, not only compare)
{
  const nodes: N[] = [
    { id: "p2", type: "function", name: "p2", file_path: "", package_id: null },
    { id: "b", type: "function", name: "b", file_path: "b.ts", package_id: null },
    { id: "a", type: "class", name: "a", file_path: "a.ts", package_id: null },
    { id: "p1", type: "function", name: "p1", file_path: "", package_id: null },
    { id: "a2", type: "function", name: "a2", file_path: "a.ts", package_id: null },
  ];
  const doc = newDot(g(nodes, [{ source: "a", target: "p1", type: "calls" }]));
  console.log("E document:\n" + doc);
  const lines = doc.split("\n");
  const firstTopNode = lines.findIndex((l) => /^ {2}"/.test(l) && !l.includes("->"));
  const lastCluster = lines.map((l, i) => (/^ {2}\}$/.test(l) ? i : -1)).filter((i) => i >= 0).pop() ?? -1;
  console.log(`E placeholders-last: first top-level node line ${firstTopNode} > last cluster close ${lastCluster}: ${firstTopNode > lastCluster}`);
}

// F. prototype-key paths: the Map must group each key as an ordinary string
const objProtoBefore = JSON.stringify(Object.getOwnPropertyNames(Object.prototype).sort());
const objProtoDesc = JSON.stringify(Object.entries(Object.getOwnPropertyDescriptors(Object.prototype)).map(([k, d]) => [k, typeof d.value, typeof d.get, typeof d.set]).sort());
const arrProtoBefore = JSON.stringify(Object.getOwnPropertyNames(Array.prototype).sort());
const mapProtoBefore = JSON.stringify(Object.getOwnPropertyNames(Map.prototype).sort());
const protoOfObj = Object.getPrototypeOf({});
const KEYS = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "prototype", "length", "", "a\0b", "\0", "__proto__\0", "\0__proto__", "__proto__ ", "proto", "then", "toJSON"];
let protoProblems = 0;
function checkProto(name: string, graph: ExportGraph) {
  const doc = same(name, graph);
  if (doc === null) return;
  const distinct = new Set(graph.nodes.map((n) => n.file_path).filter((p) => p !== ""));
  const clusters = doc.match(/^ {2}subgraph cluster_\d+ \{$/gm)?.length ?? 0;
  const nodeLines = doc.split("\n").filter((l) => /^( {2}| {4})"/.test(l) && !l.includes(" -> ")).length;
  if (clusters !== distinct.size) {
    protoProblems++;
    console.log(`PROTO PROBLEM ${name}: clusters ${clusters} != distinct ${distinct.size}`);
  }
  if (nodeLines !== graph.nodes.length) {
    protoProblems++;
    console.log(`PROTO PROBLEM ${name}: node lines ${nodeLines} != ${graph.nodes.length}`);
  }
}
for (const key of KEYS) {
  checkProto(`F single ${show(key)}`, g([{ id: "n1", type: "function", name: "n1", file_path: key, package_id: null }, { id: "n2", type: "function", name: "n2", file_path: key, package_id: null }, { id: "n3", type: "function", name: "n3", file_path: "other.ts", package_id: null }], []));
}
checkProto("F all keys, one node each", g(KEYS.map((k, i) => ({ id: `k${i}`, type: "function", name: `k${i}`, file_path: k, package_id: null })), []));
checkProto("F all keys, three nodes each", g(KEYS.flatMap((k, i) => [0, 1, 2].map((j) => ({ id: `k${i}_${j}`, type: "function", name: `n${j}`, file_path: k, package_id: null }))), []));
checkProto("F all keys plus placeholders, edges", g([...KEYS.map((k, i) => ({ id: `k${i}`, type: "function", name: `k${i}`, file_path: k, package_id: null })), { id: "ph", type: "function", name: "ph", file_path: "", package_id: null }], KEYS.map((_k, i) => ({ source: `k${i}`, target: "ph", type: "calls" }))));
// ids that are themselves prototype keys
checkProto("F ids as proto keys", g(KEYS.filter((k) => k !== "").map((k) => ({ id: k, type: "function", name: k, file_path: k, package_id: null })), []));
// exact document for the __proto__ case
{
  const doc = newDot(g([{ id: "n1", type: "function", name: "n1", file_path: "__proto__", package_id: null }, { id: "n2", type: "function", name: "n2", file_path: "", package_id: null }], []));
  console.log("F __proto__ document:\n" + doc);
  console.log(`F ({}).polluted=${(({}) as Record<string, unknown>).polluted} ({}).n1=${(({}) as Record<string, unknown>).n1} Object.keys(Object.prototype)=${JSON.stringify(Object.keys(Object.prototype))}`);
}
const objProtoAfter = JSON.stringify(Object.getOwnPropertyNames(Object.prototype).sort());
const objProtoDescAfter = JSON.stringify(Object.entries(Object.getOwnPropertyDescriptors(Object.prototype)).map(([k, d]) => [k, typeof d.value, typeof d.get, typeof d.set]).sort());
console.log(`F prototype checks: Object.prototype names equal=${objProtoBefore === objProtoAfter} descriptors equal=${objProtoDesc === objProtoDescAfter} Object.getPrototypeOf({}) same=${Object.getPrototypeOf({}) === protoOfObj} Array.prototype equal=${arrProtoBefore === JSON.stringify(Object.getOwnPropertyNames(Array.prototype).sort())} Map.prototype equal=${mapProtoBefore === JSON.stringify(Object.getOwnPropertyNames(Map.prototype).sort())} proto problems=${protoProblems}`);

console.log(`\nTOTAL cases=${cases} bytes compared=${bytes} byte-diffs=${diffs} throwsBoth=${throwsBoth} throwsDiffer=${throwsDiffer} protoProblems=${protoProblems}`);
