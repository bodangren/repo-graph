// q6: cluster order when distinct JS strings share one UTF-8 byte form (lone surrogates and U+FFFD all encode to EF BF BD).
// The sort sees ties, so the order follows insertion order. Old (Set) and new (Map) must give the same document.
import type { ExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/contract";
import { exportDot as newDot } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-dot";
import { oldExportDotPath } from "./lib";

const { exportDot: oldDot } = (await import(oldExportDotPath())) as { exportDot: (g: ExportGraph) => string };
const TIE = [String.fromCharCode(0xd800), String.fromCharCode(0xdc00), String.fromCharCode(0xfffd), String.fromCharCode(0xdbff), "ok"];
console.log(`byte forms equal: ${TIE.slice(0, 4).map((s) => Buffer.from(s, "utf8").toString("hex")).join(",")}`);
let seed = 2024;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
let diffs = 0;
let total = 0;
let orderVaried = new Set<string>();
for (let round = 0; round < 3000; round++) {
  const n = 2 + Math.floor(rnd() * 10);
  const nodes = Array.from({ length: n }, (_, i) => ({
    id: `id${String.fromCharCode(97 + Math.floor(rnd() * 26))}${i}`,
    type: "function",
    name: `n${i}`,
    file_path: TIE[Math.floor(rnd() * TIE.length)]!,
    package_id: null as string | null,
  }));
  const g: ExportGraph = { nodes, edges: [] };
  const a = oldDot(structuredClone(g));
  const b = newDot(structuredClone(g));
  total++;
  if (a !== b) diffs++;
  orderVaried.add(b.split("\n").filter((l) => /^ {4}label=/.test(l)).join("|"));
}
console.log(`tie rounds=${total} byte-diffs=${diffs} distinct cluster-label sequences seen=${orderVaried.size}`);
