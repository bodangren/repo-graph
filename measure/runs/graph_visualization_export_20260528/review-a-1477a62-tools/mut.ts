// Review A Phase 3 mutation runner. It edits only the scratch copy under ~/.cache and restores each file.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-1477a62";
const COPY = join(S, "copy");
const TMP = join(S, "tmp");
const HTML = "graphing-tools/export-html.ts";
const CLIENT = "graphing-tools/export-html-client.ts";
const LAYOUT = "graphing-tools/export-layout.ts";
const ENTRY = "graphing-tools/repo-graph.ts";
const OUT = "graphing-tools/export-output.ts";

type Edit = { file: string; find: string; replace: string };
const mutants: Array<{ name: string; edits: Edit[] }> = [
  { name: "M18 no < escape in the data block", edits: [{ file: HTML, find: '    .replaceAll("<", "\\\\u003c")\n', replace: "" }] },
  { name: "M19 no title escape", edits: [{ file: HTML, find: "const title = escapeTitle(options.title ?? DEFAULT_TITLE);", replace: "const title = options.title ?? DEFAULT_TITLE;" }] },
  { name: "M20 innerHTML in CLIENT_BOOT", edits: [{ file: CLIENT, find: "  legend.textContent = items.map(", replace: "  legend.innerHTML = items.map(" }] },
  { name: "M21 changed copy of CLIENT_LOGIC in the page", edits: [{ file: HTML, find: "<script>${CLIENT_LOGIC}${CLIENT_BOOT}</script>", replace: "<script>${CLIENT_LOGIC.replace(\"return found;\", \"return found.slice();\")}${CLIENT_BOOT}</script>" }] },
  { name: "M22 repel every pair (bound exceeded)", edits: [{ file: LAYOUT, find: "          const neighbors = cells.get(`${cellX[i]! + dx},${cellY[i]! + dy}`);\n          if (!neighbors) continue;", replace: "          if (dx !== -1 || dy !== -1) continue;\n          const neighbors = Array.from({ length: count }, (_, k) => k);" }] },
  { name: "M23 zoom about the origin", edits: [{ file: CLIENT, find: "  var world = screenToWorld(view, sx, sy);\n  return { x: sx - world.x * k, y: sy - world.y * k, k: k };", replace: "  return { x: view.x, y: view.y, k: k };" }] },
  { name: "M24 dataset.rendered not set", edits: [{ file: CLIENT, find: "    document.body.dataset.rendered = String(data.nodes.length);\n", replace: "" }] },
  { name: "M25 CDN stylesheet link", edits: [{ file: HTML, find: "<style>${STYLE}</style>", replace: "<link rel=\"stylesheet\" href=\"https://cdn.example/x.css\"><style>${STYLE}</style>" }] },
  { name: "M26a Math.random in the layout", edits: [{ file: LAYOUT, find: "    const angle = i * 2.399963229728653;", replace: "    const angle = i * 2.399963229728653 + Math.random();" }] },
  { name: "M26b no coordinate rounding", edits: [{ file: LAYOUT, find: "    x: Array.from(x, (value) => Math.round(value * 10) / 10),\n    y: Array.from(y, (value) => Math.round(value * 10) / 10),", replace: "    x: Array.from(x),\n    y: Array.from(y)," }] },
  { name: "B1 no U+2028 escape in the data block", edits: [{ file: HTML, find: '    .replaceAll("\\u2028", "\\\\u2028")\n', replace: "" }] },
  { name: "B1b no & escape in the data block", edits: [{ file: HTML, find: '    .replaceAll("&", "\\\\u0026")\n', replace: "" }] },
  { name: "B2 extra script element", edits: [{ file: HTML, find: "</body>\n</html>`;", replace: "<script></script>\n</body>\n</html>`;" }] },
  { name: "B3 title not escaped in <h1> only", edits: [{ file: HTML, find: "<header><h1>${title}</h1></header>", replace: "<header><h1>${options.title ?? DEFAULT_TITLE}</h1></header>" }] },
  { name: "B4a label cap off by one (cut at 201)", edits: [{ file: HTML, find: "points.length <= 200 ? points : [...points.slice(0, 199), \"…\"]", replace: "points.length <= 201 ? points : [...points.slice(0, 200), \"…\"]" }] },
  { name: "B4b label cap 200 plus ellipsis", edits: [{ file: HTML, find: "[...points.slice(0, 199), \"…\"]", replace: "[...points.slice(0, 200), \"…\"]" }] },
  { name: "B5 cap applied to edge types", edits: [{ file: HTML, find: "const edgeTypes = [...new Set(graph.edges.map((edge) => edge.type))].sort(byteCompare);\n  const edgeTypeIndexes = new Map(edgeTypes.map((type, index) => [type, index] as const));", replace: "const edgeTypes = [...new Set(graph.edges.map((edge) => edge.type))].sort(byteCompare).map(capLabel);\n  const edgeTypeIndexes = new Map(edgeTypes.map((type, index) => [type, index] as const));\n  for (const edge of graph.edges) if (!edgeTypeIndexes.has(edge.type)) edgeTypeIndexes.set(edge.type, edgeTypes.indexOf(capLabel(edge.type)));" }] },
  { name: "B5b cap applied to ids", edits: [{ file: HTML, find: "      id: node.id,\n", replace: "      id: capLabel(node.id),\n" }] },
  { name: "B6 Date in the layout", edits: [{ file: LAYOUT, find: "  const radius = Math.sqrt(count) * 14;", replace: "  const radius = Math.sqrt(count) * 14 + (new Date().getTime() % 2);" }] },
  { name: "B7 counter skips repulsion (undercount)", edits: [{ file: LAYOUT, find: "            if (j === i) continue;\n            interactions++;", replace: "            if (j === i) continue;" }] },
  { name: "B8 global leak in CLIENT_LOGIC", edits: [{ file: CLIENT, find: "export const CLIENT_LOGIC = `\n", replace: "export const CLIENT_LOGIC = `\nvar rgLeak = 1;\n" }] },
  { name: "B9 nodes not sorted", edits: [{ file: HTML, find: "const nodes = [...graph.nodes].sort((a, b) => byteCompare(a.id, b.id));", replace: "const nodes = [...graph.nodes];" }] },
  { name: "B9b nodes in UTF-16 order", edits: [{ file: HTML, find: "const nodes = [...graph.nodes].sort((a, b) => byteCompare(a.id, b.id));", replace: "const nodes = [...graph.nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));" }] },
  { name: "B10 edges not sorted", edits: [{ file: HTML, find: "  const orderedEdges = [...graph.edges].sort(\n    (a, b) => byteCompare(a.source, b.source) || byteCompare(a.target, b.target) || byteCompare(a.type, b.type),\n  );", replace: "  const orderedEdges = [...graph.edges];" }] },
  { name: "B11 hit at radius excluded", edits: [{ file: CLIENT, find: "    if (distance <= bestDistance && (best === -1 || distance < bestDistance)) {\n      best = i; bestDistance = distance;\n    }\n  }\n  return best;\n}\nfunction hitTestEdge", replace: "    if (distance < bestDistance) {\n      best = i; bestDistance = distance;\n    }\n  }\n  return best;\n}\nfunction hitTestEdge" }] },
  { name: "B12 handler opens read-write", edits: [{ file: ENTRY, find: "  const db = new Database(args.dbPath, { readonly: true });\n  try {\n    const selection = selectExportGraph(db, args);\n    if (selection.kind === \"none\") {\n      console.error(`(no matches): ${selection.query}`);\n      return ExitCode.NotFound;\n    }\n    if (selection.kind === \"ambiguous\") {\n      printDisambiguation(selection.candidates, undefined);\n      return ExitCode.Ambiguous;\n    }\n    for (const note of selection.notes) console.error(note);\n    const document = exportHtml(", replace: "  const db = new Database(args.dbPath);\n  try {\n    const selection = selectExportGraph(db, args);\n    if (selection.kind === \"none\") {\n      console.error(`(no matches): ${selection.query}`);\n      return ExitCode.NotFound;\n    }\n    if (selection.kind === \"ambiguous\") {\n      printDisambiguation(selection.candidates, undefined);\n      return ExitCode.Ambiguous;\n    }\n    for (const note of selection.notes) console.error(note);\n    const document = exportHtml(" }] },
  { name: "B13 refusal without realpath (string compare)", edits: [{ file: OUT, find: "    if (realpathSync(outputPath) === databasePath) {", replace: "    if (outputPath === dbResolvedPath) {" }] },
  { name: "B14 title dropped by the parser", edits: [{ file: "graphing-tools/cli.ts", find: "      } else title = value;", replace: "      }" }] },
  { name: "R1 r1 refusal wording restored", edits: [
    { file: OUT, find: "refusal: `Refused --output ${outputPath}: it is a directory.`", replace: "refusal: `Refused --output: target is a directory: ${outputPath}`" },
    { file: OUT, find: "    if (realpathSync(outputPath) === databasePath) {\n      return { path: outputPath, refusal: `Refused --output ${outputPath}: it is the database file.` };", replace: "    if (realpathSync(outputPath) === databasePath) {\n      return { path: outputPath, refusal: `Refused --output: target is the database file: ${outputPath}` };" }] },
  { name: "R2 path dropped from the directory refusal", edits: [{ file: OUT, find: "refusal: `Refused --output ${outputPath}: it is a directory.`", replace: "refusal: `Refused --output: it is a directory.`" }] },
];

const only = process.argv[2];
const files = "graphing-tools/export-html.test.ts graphing-tools/export-html-cli.test.ts graphing-tools/export-cli.test.ts".split(" ");
for (const mutant of mutants) {
  if (only !== undefined && !mutant.name.startsWith(only)) continue;
  const originals = new Map<string, string>();
  let applied = true;
  for (const edit of mutant.edits) {
    const path = join(COPY, edit.file);
    const current = readFileSync(path, "utf8");
    if (!originals.has(path)) originals.set(path, current);
    if (!current.includes(edit.find)) { applied = false; break; }
    writeFileSync(path, current.replace(edit.find, edit.replace));
  }
  let line: string;
  if (!applied) {
    line = `${mutant.name}: NOT APPLIED (find text missing)`;
  } else {
    const run = Bun.spawnSync([process.execPath, "test", ...files], { cwd: COPY, env: { ...process.env, TMPDIR: TMP, CI: "true" }, stdout: "pipe", stderr: "pipe" });
    const text = run.stdout.toString() + run.stderr.toString();
    const fails = [...new Set(text.split("\n").filter((l) => l.startsWith("(fail)")).map((l) => l.replace(/^\(fail\) /, "").replace(/ \[[\d.]+m?s\]$/, "")))];
    const pass = text.match(/^\s*(\d+) pass\s*$/m)?.[1] ?? "?";
    const fail = text.match(/^\s*(\d+) fail\s*$/m)?.[1] ?? "?";
    line = `${mutant.name}: exit=${run.exitCode} ${pass} pass, ${fail} fail :: ${fails.length === 0 ? "SURVIVED" : fails.slice(0, 6).join(" | ") + (fails.length > 6 ? ` | (+${fails.length - 6})` : "")}`;
  }
  for (const [path, text] of originals) writeFileSync(path, text);
  console.log(line);
}
const check = Bun.spawnSync(["tar", "-d", "-f", join(S, "head.tar"), "-C", COPY, HTML, CLIENT, LAYOUT, ENTRY, OUT, "graphing-tools/cli.ts"]);
console.log(`restored (tar -d against HEAD): ${check.exitCode === 0 ? "true" : check.stdout.toString()}`);
