// Review A mutation runner. It edits only the scratch copy under ~/.cache and restores each file.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const COPY = "/home/daniebo/.cache/repo-graph-scratch/review-a-d60bd13/copy";
const TMP = "/home/daniebo/.cache/repo-graph-scratch/review-a-d60bd13/tmp";
const DOT = "graphing-tools/export-dot.ts";
const CLI = "graphing-tools/cli.ts";
const ENTRY = "graphing-tools/repo-graph.ts";

type Edit = { file: string; find: string; replace: string };
const mutants: Array<{ name: string; edits: Edit[] }> = [
  { name: "M9 default string sort of node ids", edits: [{ file: DOT, find: "[...graph.nodes].sort((a, b) => byteCompare(a.id, b.id))", replace: "[...graph.nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))" }] },
  { name: "M10 skip the backslash escape", edits: [{ file: DOT, find: '.replaceAll("\\\\", "\\\\\\\\")', replace: "" }] },
  { name: "M11 keep NUL everywhere", edits: [{ file: DOT, find: '.replaceAll("\\0", "")\n    .replaceAll', replace: "\n    .replaceAll" }, { file: DOT, find: '[...value.replaceAll("\\0", "")]', replace: "[...value]" }] },
  { name: "X NUL not dropped from ids (escapeDot only)", edits: [{ file: DOT, find: '.replaceAll("\\0", "")\n    .replaceAll', replace: "\n    .replaceAll" }] },
  { name: "M12a cut at 200 plus ellipsis", edits: [{ file: DOT, find: "points.slice(0, 199)", replace: "points.slice(0, 200)" }] },
  { name: "M12b split a surrogate pair (UTF-16 cut)", edits: [{ file: DOT, find: "function capLabel(value: string): string {", replace: "function capLabel(value: string): string {\n  const v = value.replaceAll(\"\\0\", \"\");\n  if ([...v].length > 200) return v.slice(0, 199) + \"…\";" }] },
  { name: "X label cap off by one (< 200)", edits: [{ file: DOT, find: "points.length <= 200", replace: "points.length < 200" }] },
  { name: "X line break not collapsed", edits: [{ file: DOT, find: ".replace(/\\r\\n|\\r|\\n/g, \"\\\\n\")", replace: ".replace(/\\r|\\n/g, \"\\\\n\")" }] },
  { name: "X cluster order reversed", edits: [{ file: DOT, find: ".sort(byteCompare);", replace: ".sort(byteCompare).reverse();" }] },
  { name: "X placeholders not last", edits: [{ file: DOT, find: "  for (const node of nodes.filter((candidate) => candidate.file_path === \"\")) {\n    lines.push(renderNode(node, \"  \"));\n  }\n", replace: "" }, { file: DOT, find: "  const lines = [\"digraph repo_graph {\"];", replace: "  const lines = [\"digraph repo_graph {\"];\n  for (const node of nodes.filter((candidate) => candidate.file_path === \"\")) lines.push(renderNode(node, \"  \"));" }] },
  { name: "X shape map wrong (class diamond, interface ellipse)", edits: [{ file: DOT, find: 'if (type === "class") return "ellipse";\n  if (type === "interface") return "diamond";', replace: 'if (type === "class") return "diamond";\n  if (type === "interface") return "ellipse";' }] },
  { name: "X edge sort without type tiebreak", edits: [{ file: DOT, find: " || byteCompare(a.type, b.type)", replace: "" }] },
  { name: "M17 Date.now text in the document", edits: [{ file: DOT, find: "  lines.push(\"}\");", replace: "  lines.push(`  label=\"${Date.now()}\";`);\n  lines.push(\"}\");" }] },
  { name: "X depth 0 accepted", edits: [{ file: CLI, find: "/^[1-9]\\d*$/", replace: "/^\\d+$/" }] },
  { name: "M13 process.stdout.write plus process.exit", edits: [{ file: ENTRY, find: "      console.log(document);\n      return ExitCode.Success;", replace: "      process.stdout.write(document + \"\\n\");\n      process.exit(0);" }] },
  { name: "M13b process.stdout.write only", edits: [{ file: ENTRY, find: "      console.log(document);\n      return ExitCode.Success;", replace: "      process.stdout.write(document + \"\\n\");\n      return ExitCode.Success;" }] },
  { name: "M13c process.exit only", edits: [{ file: ENTRY, find: "      console.log(document);\n      return ExitCode.Success;", replace: "      console.log(document);\n      process.exit(0);" }] },
  { name: "M14 string-equal path check only", edits: [{ file: ENTRY, find: "      if (realpathSync(outputPath) === dbRealPath) {", replace: "      if (false) {" }] },
  { name: "X --output allowed for the db path", edits: [{ file: ENTRY, find: "      if (realpathSync(outputPath) === dbRealPath) {", replace: "      if (false) {" }, { file: ENTRY, find: "    if (outputPath === resolve(args.dbPath)) {", replace: "    if (false) {" }] },
  { name: "M15 read-write open", edits: [{ file: ENTRY, find: "const db = new Database(args.dbPath, { readonly: true });\n  try {\n    const selection = selectExportGraph", replace: "const db = new Database(args.dbPath);\n  try {\n    const selection = selectExportGraph" }] },
  { name: "M16 usage error thrown from the handler", edits: [{ file: CLI, find: "  if (depth !== undefined && from === undefined) throw usageError(\"--depth requires --from\");\n", replace: "" }, { file: ENTRY, find: "async function handleExportDot(args: ExportDotCommandArgs): Promise<number> {\n", replace: "async function handleExportDot(args: ExportDotCommandArgs): Promise<number> {\n  if (args.depth !== undefined && args.from === undefined) throw new Error(\"Usage error: --depth requires --from\");\n" }] },
  { name: "X temp file not renamed", edits: [{ file: ENTRY, find: "      renameSync(temporaryPath, outputPath);\n", replace: "" }] },
  { name: "X direct write, no temp file", edits: [{ file: ENTRY, find: "      writeFileSync(temporaryPath, document, \"utf8\");\n      renameSync(temporaryPath, outputPath);", replace: "      writeFileSync(outputPath, document, \"utf8\");" }] },
  { name: "X temp file left on failure", edits: [{ file: ENTRY, find: "      rmSync(temporaryPath, { force: true });", replace: "" }] },
  { name: "X repeated --output accepted", edits: [{ file: CLI, find: "      if (list === undefined && seen.has(flag)) throw", replace: "      if (false) throw" }] },
  { name: "X value starting with '-' accepted", edits: [{ file: CLI, find: ' || value.startsWith("-")) throw usageError', replace: ") throw usageError" }] },
  { name: "X empty value accepted", edits: [{ file: CLI, find: ' || value === ""', replace: "" }] },
  { name: "N12b split a pair, probe only", edits: [{ file: DOT, find: "function capLabel(value: string): string {", replace: "function capLabel(value: string): string {\n  const v = value.replaceAll(\"\\0\", \"\");\n  if ([...v].length > 200) return v.slice(0, 199) + \"…\";" }] },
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
    if (!current.includes(edit.find)) {
      applied = false;
      break;
    }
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
const check = Bun.spawnSync(["tar", "-d", "-f", "/home/daniebo/.cache/repo-graph-scratch/review-a-d60bd13/head.tar", "-C", COPY, DOT, CLI, ENTRY]);
console.log(`restored (tar -d against HEAD): ${check.exitCode === 0 ? "true" : check.stdout.toString()}`);
