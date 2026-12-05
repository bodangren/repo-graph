/**
 * Review B round 3: HTML escaping and injection probe.
 *
 * Usage: bun h1-hostile.ts <outDir>
 * Writes <outDir>/hostile.html and checks the document statically.
 */
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { exportHtml } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-html";
import type { ExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/contract";

const outDir = process.argv[2] ?? "/home/daniebo/.cache/repo-graph-scratch/review-b-e4738e1/tmp/hostile";
mkdirSync(outDir, { recursive: true });

const payloads = [
  "</script><script>window.__pwned=1</script>",
  "<!-- comment --><img src=x onerror=window.__pwned2=1>",
  "line\u2028separator\u2029end",
  "& < > \" ' / \\ &amp;",
  "</style><img src=x onerror=window.__pwned3=1>",
  "</title><script>window.__pwned4=1</script>",
  "nul\u0000inside",
  "\uD83D\uDE00".repeat(150),
  "`template ${window.__pwned5=1}`",
];
const edgeTypes = [
  "</script><script>window.__pwned6=1</script>",
  "ca\"lls\\",
  "e\u2028dge",
];

const nodes: ExportGraph["nodes"] = payloads.map((payload, i) => ({
  id: `function:/${i}/x${payload.slice(0, 8)}`,
  type: payload,
  name: payload,
  file_path: `/${i}/${payload}`,
  package_id: i % 2 === 0 ? payload : null,
})) as ExportGraph["nodes"];

const edges: ExportGraph["edges"] = [];
for (let i = 0; i < nodes.length; i++) {
  edges.push({ source: nodes[i]!.id, target: nodes[(i + 1) % nodes.length]!.id, type: edgeTypes[i % edgeTypes.length]! });
}

const graph: ExportGraph = { nodes, edges };
const title = "</title><script>window.__pwned7=1</script>&\u2028";
const html = exportHtml(graph, { title });
const outPath = join(outDir, "hostile.html");
writeFileSync(outPath, html, "utf8");

function capLabel(value: string): string {
  const points = [...value.replaceAll("\0", "")];
  return (points.length <= 200 ? points : [...points.slice(0, 199), "…"]).join("");
}

const failures: string[] = [];
const check = (ok: boolean, name: string) => {
  if (!ok) failures.push(name);
};

// Exactly two script elements.
const openScript = (html.match(/<script\b/g) ?? []).length;
const closeScript = (html.match(/<\/script>/g) ?? []).length;
check(openScript === 2, `script open count ${openScript}`);
check(closeScript === 2, `script close count ${closeScript}`);

// Extract the data block.
const dataMatch = /<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/.exec(html);
check(dataMatch !== null, "data block present");
const dataText = dataMatch?.[1] ?? "";
check(!/[<>]/.test(dataText), "data block holds no raw angle bracket");
check(!/&/.test(dataText), "data block holds no raw ampersand");
check(!/[\u2028\u2029]/.test(dataText), "data block holds no raw line separator");
check(!dataText.includes("</"), "data block holds no closing tag");

let parsed: { nodes: Array<Record<string, unknown>>; edges: unknown[]; edgeTypes: string[] } | null = null;
try {
  parsed = JSON.parse(dataText);
} catch (error) {
  failures.push(`data block JSON.parse failed: ${String(error)}`);
}

if (parsed) {
  for (let i = 0; i < nodes.length; i++) {
    const got = parsed.nodes[i]!;
    check(got.label === capLabel(nodes[i]!.name), `label round trip ${i}`);
    check(got.file === nodes[i]!.file_path, `file round trip ${i}`);
    check(got.package === nodes[i]!.package_id, `package round trip ${i}`);
    check(got.type === nodes[i]!.type, `type round trip ${i}`);
  }
  check(parsed.edgeTypes.length === edgeTypes.length, "edge type count");
  for (let i = 0; i < edgeTypes.length; i++) {
    check(parsed.edgeTypes.includes(edgeTypes[i]!), `edge type round trip ${i}`);
  }
}

// Title escaping: no raw payload can start a tag in <title> or <h1>.
const titleMatch = /<title>([\s\S]*?)<\/title>/.exec(html);
const h1Match = /<h1>([\s\S]*?)<\/h1>/.exec(html);
check(titleMatch !== null && !/[<>]/.test(titleMatch[1]!), "title element escaped");
check(h1Match !== null && !/[<>]/.test(h1Match[1]!), "h1 element escaped");

// No remote URL, no eval of data, no dynamic element or attribute.
for (const token of ["http://", "https://", "eval(", "new Function", "Function(", "fetch(", "XMLHttpRequest", "WebSocket", "importScripts", "<img", "<iframe", "<link", "<object", "<embed", "<base"]) {
  check(!html.includes(token), `page holds token ${token}`);
}
check(!/<[a-zA-Z][^>]*\bsrc\s*=/i.test(html), "no tag carries a src attribute");
check(!/<[a-zA-Z][^>]*\bhref\s*=/i.test(html), "no tag carries an href attribute");
const tags = html.match(/<[a-zA-Z][^>]*>/g) ?? [];
check(!tags.some((tag) => /\son[a-z]+\s*=/i.test(tag)), "no tag carries an event handler attribute");

console.log(JSON.stringify({
  outPath,
  bytes: Buffer.byteLength(html, "utf8"),
  nodes: nodes.length,
  scriptOpen: openScript,
  scriptClose: closeScript,
  dataBytes: Buffer.byteLength(dataText, "utf8"),
  failures,
  verdict: failures.length === 0 ? "pass" : "fail",
}, null, 2));
if (failures.length > 0) process.exitCode = 1;
