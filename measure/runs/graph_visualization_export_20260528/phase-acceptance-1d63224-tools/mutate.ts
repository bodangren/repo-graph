import { readFileSync, writeFileSync } from "node:fs";

// Mutation runner for the Phase 2 acceptance. It mutates product files in a
// scratch copy only (argv[2]), runs the three Phase 1 and 2 test files, and always restores.
// Usage: bun mutate.ts <copy> <scratchTmp> [id,id,...]
const copy = process.argv[2]!;
const scratchTmp = process.argv[3]!;
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : undefined;
const TESTS = ["graphing-tools/export-dot.test.ts", "graphing-tools/export-cli.test.ts", "graphing-tools/export-filter.test.ts"];

interface Edit {
  file: string;
  from: string;
  to: string;
  all?: boolean;
}
interface Mutant {
  id: string;
  label: string;
  edits: Edit[];
  ids?: string[]; // extra per-test runs with -t <id>
}

const DOT = "graphing-tools/export-dot.ts";
const CLI = "graphing-tools/cli.ts";
const RG = "graphing-tools/repo-graph.ts";
const R = String.raw;

const mutants: Mutant[] = [
  { id: "M9", label: "all sorts use the default string comparator", edits: [{ file: DOT, from: 'return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));', to: "return a < b ? -1 : a > b ? 1 : 0;" }], ids: ["ED-5"] },
  { id: "M9a", label: "node sort only: default comparator", edits: [{ file: DOT, from: "[...graph.nodes].sort((a, b) => byteCompare(a.id, b.id))", to: "[...graph.nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))" }] },
  { id: "M9b", label: "cluster path sort only: default .sort()", edits: [{ file: DOT, from: '.filter((path) => path !== "").sort(byteCompare)', to: '.filter((path) => path !== "").sort()' }] },
  { id: "M9c", label: "edge sort only: default comparator on source", edits: [{ file: DOT, from: "byteCompare(a.source, b.source) || byteCompare(a.target, b.target) || byteCompare(a.type, b.type)", to: "(a.source < b.source ? -1 : a.source > b.source ? 1 : 0) || byteCompare(a.target, b.target) || byteCompare(a.type, b.type)" }] },
  { id: "M10", label: "skip the backslash escape", edits: [{ file: DOT, from: R`    .replaceAll("\\", "\\\\")` + "\n", to: "" }], ids: ["ED-2"] },
  { id: "M11a", label: "keep NUL in ids and edge types (escapeDot)", edits: [{ file: DOT, from: R`    .replaceAll("\0", "")` + "\n", to: "" }] },
  { id: "M11b", label: "keep NUL in labels (capLabel)", edits: [{ file: DOT, from: R`[...value.replaceAll("\0", "")]`, to: "[...value]" }] },
  { id: "M11c", label: "keep NUL everywhere", edits: [{ file: DOT, from: R`    .replaceAll("\0", "")` + "\n", to: "" }, { file: DOT, from: R`[...value.replaceAll("\0", "")]`, to: "[...value]" }], ids: ["ED-2"] },
  { id: "M12a", label: "cut at 200 plus an ellipsis (201 code points)", edits: [{ file: DOT, from: 'points.slice(0, 199), "…"', to: 'points.slice(0, 200), "…"' }], ids: ["ED-3"] },
  { id: "M12b", label: "cap counts UTF-16 units, splits pairs", edits: [{ file: DOT, from: R`const points = [...value.replaceAll("\0", "")];`, to: R`const points = value.replaceAll("\0", "").split("");` }], ids: ["ED-3"] },
  { id: "M12c", label: "cap threshold 199 (a 200 label truncates)", edits: [{ file: DOT, from: "points.length <= 200", to: "points.length <= 199" }] },
  { id: "M12d", label: "cap threshold 201 (a 201 label stays whole)", edits: [{ file: DOT, from: "points.length <= 200", to: "points.length <= 201" }] },
  { id: "M13", label: "stdout via process.stdout.write and process.exit", edits: [{ file: RG, from: "      console.log(document);\n      return ExitCode.Success;", to: '      process.stdout.write(document + "\\n");\n      process.exit(0);\n      return ExitCode.Success;' }], ids: ["CC-7", "ARC-1", "CC-4"] },
  { id: "M13b", label: "stdout via process.stdout.write, no exit", edits: [{ file: RG, from: "      console.log(document);\n      return ExitCode.Success;", to: '      process.stdout.write(document + "\\n");\n      return ExitCode.Success;' }], ids: ["CC-7", "ARC-1", "CC-4"] },
  {
    id: "M14",
    label: "output and database compared as strings only (no realpath)",
    edits: [{ file: RG, from: "      if (realpathSync(outputPath) === dbRealPath) {\n        console.error(`Refused --output ${outputPath}: it is the database file.`);\n        return ExitCode.Ambiguous;\n      }\n", to: "" }],
    ids: ["CC-6"],
  },
  { id: "M15", label: "database opened without { readonly: true }", edits: [{ file: RG, from: "  const db = new Database(args.dbPath, { readonly: true });\n  try {\n    const selection = selectExportGraph(db, args);", to: "  const db = new Database(args.dbPath);\n  try {\n    const selection = selectExportGraph(db, args);" }], ids: ["ARC-2", "CC-8"] },
  {
    id: "M16",
    label: "usage error thrown from the handler for depth without from",
    edits: [
      { file: CLI, from: '  if (depth !== undefined && from === undefined) throw usageError("--depth requires --from");\n', to: "" },
      { file: RG, from: "async function handleExportDot(args: ExportDotCommandArgs): Promise<number> {\n", to: 'async function handleExportDot(args: ExportDotCommandArgs): Promise<number> {\n  if (args.depth !== undefined && args.from === undefined) throw new Error("Usage error: --depth requires --from");\n' },
    ],
    ids: ["CC-7", "CC-2"],
  },
  { id: "M17a", label: "Date.now() text in the first cluster label (valid DOT)", edits: [{ file: DOT, from: 'lines.push(`    label="${escapeDot(path)}";`);', to: 'lines.push(`    label="${escapeDot(path)}${Date.now()}";`);' }], ids: ["ED-5"] },
  { id: "M17b", label: "Date.now() comment line before the closing brace", edits: [{ file: DOT, from: 'lines.push("}");\n  return lines.join("\\n");', to: 'lines.push("  // " + Date.now());\n  lines.push("}");\n  return lines.join("\\n");' }], ids: ["ED-5"] },
  // refusal text revert (Review A N6, Review C N10)
  { id: "MR1", label: "revert the three refusal literals to the pre-9d83933 text", edits: [{ file: RG, from: "Refused --output ${outputPath}: it is a directory.", to: "Refused --output: target is a directory: ${outputPath}" }, { file: RG, from: "Refused --output ${outputPath}: it is the database file.", to: "Refused --output: target is the database file: ${outputPath}", all: true }] },
  // extras
  { id: "X5", label: "no temp-file cleanup in finally", edits: [{ file: RG, from: "    } finally {\n      rmSync(temporaryPath, { force: true });\n    }", to: "    } catch (e) {\n      throw e;\n    }" }] },
  { id: "X6", label: "direct write instead of temp file plus rename", edits: [{ file: RG, from: '      writeFileSync(temporaryPath, document, "utf8");\n      renameSync(temporaryPath, outputPath);', to: '      writeFileSync(outputPath, document, "utf8");' }] },
  { id: "X7", label: "Wrote line prints the operator path, not the resolved one", edits: [{ file: RG, from: "console.error(`Wrote ${outputPath}:", to: "console.error(`Wrote ${args.output}:" }] },
  { id: "X8", label: "no match exits 2", edits: [{ file: RG, from: "      console.error(`(no matches): ${selection.query}`);\n      return ExitCode.NotFound;", to: "      console.error(`(no matches): ${selection.query}`);\n      return ExitCode.Ambiguous;" }] },
  { id: "X9", label: "ambiguous exits 1", edits: [{ file: RG, from: "      printDisambiguation(selection.candidates, undefined);\n      return ExitCode.Ambiguous;", to: "      printDisambiguation(selection.candidates, undefined);\n      return ExitCode.NotFound;" }] },
  { id: "X10", label: "no mkdir of the output folder", edits: [{ file: RG, from: "    mkdirSync(outputDir, { recursive: true });\n", to: "" }] },
  { id: "X11", label: "depth 0 accepted by the parser", edits: [{ file: CLI, from: '      else if (flag === "--from") from = value;\n      else {\n        if (!/^[1-9]\\d*$/.test(value) ||', to: '      else if (flag === "--from") from = value;\n      else {\n        if (!/^\\d+$/.test(value) ||' }] },
  { id: "M12e", label: "code-point count, but cut by a UTF-16 slice (splits a pair)", edits: [{ file: DOT, from: 'points.slice(0, 199), "…"', to: 'points.join("").slice(0, 199).split(""), "…"' }] },
  { id: "X18b", label: "help drops all six option description lines", edits: [{ file: RG, from: '    console.log("  --output <file>, -o <file>  Write DOT to a file instead of stdout.");\n    console.log("  --package <id>              Keep nodes from this package (repeatable).");\n    console.log("  --node-type <type>          Keep nodes of this type (repeatable).");\n    console.log("  --edge-type <type>          Keep edges of this type (repeatable).");\n    console.log("  --from <node>               Select the neighborhood of a node.");\n    console.log("  --depth <n>                 Set neighborhood depth from 1 to 10.");\n', to: "" }] },
  { id: "X23", label: "leading-dash value accepted for --package only (row not in the table)", edits: [{ file: CLI, from: ' || value.startsWith("-")) throw usageError(`${flag} needs a value`)', to: ' || (flag !== "--package" && value.startsWith("-"))) throw usageError(`${flag} needs a value`)' }] },
  { id: "X12", label: "leading-dash value accepted", edits: [{ file: CLI, from: ' || value.startsWith("-")) throw usageError(`${flag} needs a value`)', to: ') throw usageError(`${flag} needs a value`)' }] },
  { id: "X13", label: "loose nodes before the clusters", edits: [{ file: DOT, from: '  paths.forEach((path, index) => {', to: '  for (const node of nodesByPath.get("") ?? []) {\n    lines.push(renderNode(node, "  "));\n  }\n  paths.forEach((path, index) => {' }, { file: DOT, from: '  for (const node of nodesByPath.get("") ?? []) {\n    lines.push(renderNode(node, "  "));\n  }\n  for (const edge of edges) {', to: "  for (const edge of edges) {" }] },
  { id: "X14", label: "cluster index starts at 1", edits: [{ file: DOT, from: "subgraph cluster_${index} {", to: "subgraph cluster_${index + 1} {" }] },
  { id: "X15", label: "class shape swapped to diamond", edits: [{ file: DOT, from: 'if (type === "class") return "ellipse";', to: 'if (type === "class") return "diamond";' }] },
  { id: "X16", label: "undirected edge operator", edits: [{ file: DOT, from: '" -> "', to: '" -- "' }] },
  { id: "X17", label: "notes go to stdout", edits: [{ file: RG, from: "for (const note of selection.notes) console.error(note);", to: "for (const note of selection.notes) console.log(note);" }] },
  { id: "X18", label: "help drops the --depth line", edits: [{ file: RG, from: '    console.log("  --depth <n>                 Set neighborhood depth from 1 to 10.");\n', to: "" }] },
  { id: "X19", label: "Commands: row for export-dot removed", edits: [{ file: RG, from: '    console.log("  export-dot <db> [options]            Export a graph as Graphviz DOT");\n', to: "" }] },
  { id: "X20", label: "output equals database only checked when the file exists (string check removed)", edits: [{ file: RG, from: "    if (outputPath === resolve(args.dbPath)) {\n      console.error(`Refused --output ${outputPath}: it is the database file.`);\n      return ExitCode.Ambiguous;\n    }\n", to: "" }] },
  { id: "X21", label: "empty graph prints an extra blank statement", edits: [{ file: DOT, from: 'const lines = ["digraph repo_graph {"];', to: 'const lines = ["digraph repo_graph {", ""];' }] },
  { id: "X22", label: "directory refusal removed", edits: [{ file: RG, from: "      if (statSync(outputPath).isDirectory()) {\n        console.error(`Refused --output ${outputPath}: it is a directory.`);\n        return ExitCode.Ambiguous;\n      }\n", to: "" }] },
];

function runTests(files: string[], filter?: string): { pass: number; fail: number; failed: string[]; summary: boolean; code: number } {
  const cmd = ["bun", "test", ...files, ...(filter ? ["-t", filter] : [])];
  const proc = Bun.spawnSync(cmd, { cwd: copy, env: { ...process.env, TMPDIR: scratchTmp, CI: "true" }, stdout: "pipe", stderr: "pipe" });
  const raw = proc.stdout.toString() + "\n" + proc.stderr.toString();
  const failed = [...raw.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]!);
  const passM = /^\s*(\d+) pass$/m.exec(raw);
  const failM = /^\s*(\d+) fail$/m.exec(raw);
  return { pass: Number(passM?.[1] ?? "-1"), fail: Number(failM?.[1] ?? "-1"), failed: [...new Set(failed)], summary: passM !== null && failM !== null, code: proc.exitCode ?? -1 };
}

function idsOf(failed: string[]): string {
  const counts = new Map<string, number>();
  for (const name of failed) {
    const id = (name.split(" > ").pop() ?? name).split(" ")[0]!;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts.entries()].map(([id, n]) => (n > 1 ? `${id}x${n}` : id)).join(" ");
}

const files = [...new Set(mutants.flatMap((m) => m.edits.map((e) => e.file)))];
const originals = new Map(files.map((f) => [f, readFileSync(`${copy}/${f}`, "utf8")] as const));
const baseline = runTests(TESTS);
console.log(`BASELINE pass=${baseline.pass} fail=${baseline.fail} summary=${baseline.summary} exit=${baseline.code}`);

try {
  for (const mutant of mutants) {
    if (only && !only.has(mutant.id)) continue;
    const texts = new Map(originals);
    let applicable = true;
    for (const edit of mutant.edits) {
      const text = texts.get(edit.file)!;
      const count = text.split(edit.from).length - 1;
      if ((edit.all ? count < 1 : count !== 1)) {
        console.log(`${mutant.id} ${mutant.label}: EDIT NOT APPLIED (file=${edit.file} matches=${count})`);
        applicable = false;
        break;
      }
      texts.set(edit.file, edit.all ? text.split(edit.from).join(edit.to) : text.replace(edit.from, () => edit.to));
    }
    if (!applicable) continue;
    for (const [f, t] of texts) writeFileSync(`${copy}/${f}`, t);
    const result = runTests(TESTS);
    const extra: string[] = [];
    for (const id of mutant.ids ?? []) {
      const r = runTests(TESTS, id);
      extra.push(`-t ${id}: pass=${r.pass} fail=${r.fail} summary=${r.summary} exit=${r.code}`);
    }
    for (const [f, t] of originals) writeFileSync(`${copy}/${f}`, t);
    const killed = result.fail > 0 || !result.summary;
    const status = killed ? "KILLED" : "SURVIVED";
    console.log(`${mutant.id} ${mutant.label}: ${status} pass=${result.pass} fail=${result.fail} summary=${result.summary} exit=${result.code}`);
    console.log(`   failing (${result.failed.length}): ${idsOf(result.failed)}`);
    for (const line of extra) console.log(`   ${line}`);
  }
} finally {
  for (const [f, t] of originals) writeFileSync(`${copy}/${f}`, t);
  console.log(`RESTORED=${[...originals].every(([f, t]) => readFileSync(`${copy}/${f}`, "utf8") === t)}`);
}
