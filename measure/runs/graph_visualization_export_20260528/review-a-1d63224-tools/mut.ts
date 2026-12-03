// Review A r2 mutation runner. It edits only the scratch copy under ~/.cache and restores each file.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-1d63224";
const COPY = join(S, "copy");
const TMP = join(S, "tmp");
const DOT = "graphing-tools/export-dot.ts";
const ENTRY = "graphing-tools/repo-graph.ts";

type Edit = { file: string; find: string; replace: string };
const LOOSE_LOOP = '  for (const node of nodesByPath.get("") ?? []) {\n    lines.push(renderNode(node, "  "));\n  }\n';
const mutants: Array<{ name: string; edits: Edit[] }> = [
  { name: "G1 group by package_id, not file_path", edits: [
    { file: DOT, find: "const group = nodesByPath.get(node.file_path) ?? [];", replace: "const group = nodesByPath.get(node.package_id ?? \"\") ?? [];" },
    { file: DOT, find: "nodesByPath.set(node.file_path, group);", replace: "nodesByPath.set(node.package_id ?? \"\", group);" }] },
  { name: "G1b group by type, not file_path", edits: [
    { file: DOT, find: "const group = nodesByPath.get(node.file_path) ?? [];", replace: "const group = nodesByPath.get(node.type) ?? [];" },
    { file: DOT, find: "nodesByPath.set(node.file_path, group);", replace: "nodesByPath.set(node.type, group);" }] },
  { name: "G2 lose the loose nodes", edits: [{ file: DOT, find: LOOSE_LOOP, replace: "" }] },
  { name: "G2b skip empty-path nodes while grouping", edits: [{ file: DOT, find: "  for (const node of nodes) {\n    const group", replace: "  for (const node of nodes) {\n    if (node.file_path === \"\") continue;\n    const group" }] },
  { name: "G3 group order = insertion order (no path sort)", edits: [{ file: DOT, find: ".filter((path) => path !== \"\").sort(byteCompare);", replace: ".filter((path) => path !== \"\");" }] },
  { name: "G3b group from unsorted input nodes", edits: [{ file: DOT, find: "  for (const node of nodes) {\n    const group", replace: "  for (const node of graph.nodes) {\n    const group" }] },
  { name: "G4 empty path kept as a cluster", edits: [{ file: DOT, find: ".filter((path) => path !== \"\").sort(byteCompare);", replace: ".sort(byteCompare);" }] },
  { name: "G4b empty path kept as a cluster, loose loop removed", edits: [
    { file: DOT, find: ".filter((path) => path !== \"\").sort(byteCompare);", replace: ".sort(byteCompare);" },
    { file: DOT, find: LOOSE_LOOP, replace: "" }] },
  { name: "G5 drop the first path group", edits: [{ file: DOT, find: ".filter((path) => path !== \"\").sort(byteCompare);", replace: ".filter((path) => path !== \"\").sort(byteCompare).slice(1);" }] },
  { name: "G6 cluster order reversed", edits: [{ file: DOT, find: ".filter((path) => path !== \"\").sort(byteCompare);", replace: ".filter((path) => path !== \"\").sort(byteCompare).reverse();" }] },
  { name: "G7 loose nodes before the clusters", edits: [
    { file: DOT, find: LOOSE_LOOP, replace: "" },
    { file: DOT, find: "  const lines = [\"digraph repo_graph {\"];", replace: "  const lines = [\"digraph repo_graph {\"];\n  for (const node of nodesByPath.get(\"\") ?? []) lines.push(renderNode(node, \"  \"));" }] },
  { name: "G8 last node of each group dropped", edits: [{ file: DOT, find: "for (const node of nodesByPath.get(path) ?? []) {", replace: "for (const node of (nodesByPath.get(path) ?? []).slice(0, -1)) {" }] },
  { name: "G9 group keeps only the last node", edits: [{ file: DOT, find: "const group = nodesByPath.get(node.file_path) ?? [];", replace: "const group: ExportGraph[\"nodes\"] = [];" }] },
  { name: "X edge sort without type tiebreak (r1 survivor)", edits: [{ file: DOT, find: " || byteCompare(a.type, b.type)", replace: "" }] },
  { name: "R1 r1 refusal wording restored (all three)", edits: [
    { file: ENTRY, find: "console.error(`Refused --output ${outputPath}: it is a directory.`);", replace: "console.error(`Refused --output: target is a directory: ${outputPath}`);" },
    { file: ENTRY, find: "        console.error(`Refused --output ${outputPath}: it is the database file.`);", replace: "        console.error(`Refused --output: target is the database file: ${outputPath}`);" },
    { file: ENTRY, find: "      console.error(`Refused --output ${outputPath}: it is the database file.`);\n      return", replace: "      console.error(`Refused --output: target is the database file: ${outputPath}`);\n      return" }] },
  { name: "R2 refusal path dropped", edits: [{ file: ENTRY, find: "console.error(`Refused --output ${outputPath}: it is a directory.`);", replace: "console.error(`Refused --output: it is a directory.`);" }] },
  { name: "R3 database text on the directory refusal", edits: [{ file: ENTRY, find: "console.error(`Refused --output ${outputPath}: it is a directory.`);", replace: "console.error(`Refused --output ${outputPath}: it is the database file.`);" }] },
];

const only = process.argv[2];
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
    const run = Bun.spawnSync(
      [process.execPath, "test", "graphing-tools/export-dot.test.ts", "graphing-tools/export-cli.test.ts"],
      { cwd: COPY, env: { ...process.env, TMPDIR: TMP, CI: "true" }, stdout: "pipe", stderr: "pipe" },
    );
    const text = run.stdout.toString() + run.stderr.toString();
    const fails = [...new Set(text.split("\n").filter((l) => l.startsWith("(fail)")).map((l) => l.replace(/^\(fail\) /, "").replace(/ \[[\d.]+m?s\]$/, "")))];
    const summary = (text.match(/^\s*(\d+) pass\s*$/m)?.[1] ?? "?") + " pass, " + (text.match(/^\s*(\d+) fail\s*$/m)?.[1] ?? "?") + " fail";
    line = `${mutant.name}: exit=${run.exitCode} ${summary} :: ${fails.length === 0 ? "SURVIVED" : fails.join(" | ")}`;
  }
  for (const [path, text] of originals) writeFileSync(path, text);
  console.log(line);
}
const check = Bun.spawnSync(["tar", "-d", "-f", join(S, "head.tar"), "-C", COPY, DOT, ENTRY]);
console.log(`restored (tar -d against HEAD): ${check.exitCode === 0 ? "true" : check.stdout.toString()}`);
