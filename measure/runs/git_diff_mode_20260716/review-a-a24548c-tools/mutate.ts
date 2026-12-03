// Review A r2 (a24548c) mutation runner. One mutant at a time in a scratch copy of HEAD.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-a24548c-tools/mutate.ts [mutant-id ...]
import { execFileSync, spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";

const REPO = "/home/daniebo/Desktop/repo-graph";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-a-a24548c";
const COPY = join(SCRATCH, "copy");
const TMP = join(SCRATCH, "t-mut");

type Mutant = { id: string; file: string; from: string; to: string; note: string };
const D = "graphing-tools/diff.ts";
const UNSAFE = "    if (!safeDiskPath(projectRoot, absolutePath)) {\n      nullCounts(file, \"unsafe-path\");\n      unsafePaths.push(file.path);\n      continue;\n    }\n";
const FRESH = "    if (file.status === \"modified\") {\n      const current = symbolicLink";
const mutants: Mutant[] = [
  // r1 set M8 to M15, X1 to X9 (X3 re-anchored to the new freshness block).
  { id: "M8", file: D, note: "compare absolute line_start/line_end", from: "return storedSpan === freshSpan", to: "return stored.line_start === (fresh.lineStart ?? null) && stored.line_end === (fresh.lineEnd ?? null)" },
  { id: "M9", file: D, note: "drop documentation and tags from compare", from: "&& stored.documentation === documentation\n    && stored.tags === tags;", to: ";" },
  { id: "M10", file: D, note: "parse changed files only, no closure context", from: "for (const path of closure.scannedFiles) {", to: "for (const path of [] as string[]) {" },
  { id: "M11", file: D, note: "parse budget 501", from: "const DIFF_PARSE_BUDGET = 500;", to: "const DIFF_PARSE_BUDGET = 501;" },
  { id: "M12a", file: D, note: "write to the DB through a second handle", from: "  let classified: ReturnType<typeof classifyFiles>;", to: "  { const w = new Database(db.filename); w.exec(\"CREATE TABLE IF NOT EXISTS zz_mut(x)\"); w.exec(\"INSERT INTO zz_mut VALUES (random())\"); w.close(); }\n  let classified: ReturnType<typeof classifyFiles>;" },
  { id: "M12b", file: D, note: "name a persist routine in diff.ts", from: "const DIFF_PARSE_BUDGET = 500;", to: "const DIFF_PARSE_BUDGET = 500; const persistGraph = 0; void persistGraph;" },
  { id: "M13", file: D, note: "added files take a budget slot", from: "    if (file.status === \"modified\") {\n      if (staleCount", to: "    if (file.status === \"modified\" || file.status === \"added\") {\n      if (staleCount" },
  { id: "M14", file: D, note: "status table: on disk with nodes -> added", from: "file.status = onDisk ? (stored.nodes.length > 0 ? \"modified\" : \"added\") : \"removed\";", to: "file.status = onDisk ? (file.gitStatus === \"A\" ? \"added\" : \"modified\") : \"removed\";" },
  { id: "M15", file: D, note: "closure over budget exits 0", from: "return { output: \"\", error: error.message, exitCode: ExitCode.Ambiguous };", to: "return { output: \"\", error: error.message, exitCode: ExitCode.Success };" },
  { id: "X1", file: D, note: "edge key without metadata and weight", from: "const oldEdgeKeys = new Set(stored.edges.map((edge) => edgeKey(edge)));", to: "const oldEdgeKeys = new Set(stored.edges.map((edge) => edgeKey({ ...edge, weight: 7, metadata: 'x' })));" },
  { id: "X2", file: D, note: "edges counted by target file instead of source", from: "FROM edges e JOIN nodes n ON n.id = e.source", to: "FROM edges e JOIN nodes n ON n.id = e.target" },
  { id: "X3", file: D, note: "scan-current ignored (counts computed)", from: "      if (current) {\n        nullCounts(file, \"scan-current\");", to: "      if (false) {\n        nullCounts(file, \"scan-current\");" },
  { id: "X4", file: D, note: "totals include removed counts twice", from: "    totals.nodes.removed += file.nodes.removed;", to: "    totals.nodes.removed += file.nodes.removed * 2;" },
  { id: "X5", file: D, note: "unknown never counted", from: "      unknown++;\n      continue;", to: "      continue;" },
  { id: "X6", file: D, note: "changed detected by absolute start too", from: "  return storedSpan === freshSpan", to: "  return stored.line_start === (fresh.lineStart ?? null) && storedSpan === freshSpan" },
  { id: "X7", file: D, note: "removed edge count from node count", from: "file.edges = { added: 0, removed: stored.edges.length };", to: "file.edges = { added: 0, removed: stored.nodes.length };" },
  { id: "X8", file: D, note: "unknown files kept in files list", from: "    if (files[index]!.status === undefined) files.splice(index, 1);", to: "    if (files[index]!.status === undefined) files[index]!.status = \"removed\";" },
  { id: "X9", file: D, note: "parse budget not applied (all stale parse)", from: "      if (staleCount >= DIFF_PARSE_BUDGET) {", to: "      if (false) {" },
  // r2 fix mutants.
  { id: "R1", file: D, note: "swap precedence: unsafe check before freshness", from: FRESH, to: UNSAFE + FRESH },
  { id: "R2", file: D, note: "closure seeded with over-budget and unsafe files again", from: "const changedForClosure = [...parseFiles].map(", to: "const changedForClosure = [...parseFiles, ...overBudget.map((p) => resolve(projectRoot, p)), ...unsafePaths.map((p) => resolve(projectRoot, p))].map(" },
  { id: "R2b", file: D, note: "closure seeded with over-budget files only", from: "const changedForClosure = [...parseFiles].map(", to: "const changedForClosure = [...parseFiles, ...overBudget.map((p) => resolve(projectRoot, p))].map(" },
  { id: "R3", file: D, note: "label unsafe as over-budget", from: "      nullCounts(file, \"unsafe-path\");", to: "      nullCounts(file, \"over-budget\");" },
  { id: "R3b", file: D, note: "unsafe paths also listed in the budget line", from: "      unsafePaths.push(file.path);", to: "      unsafePaths.push(file.path);\n      overBudget.push(file.path);" },
  { id: "R4", file: D, note: "drop the isFile check", from: "if (stats.isSymbolicLink() || !stats.isFile()) return false;", to: "if (stats.isSymbolicLink()) return false;" },
  { id: "R5", file: D, note: "drop the escape in the unsafe-path line", from: "console.error(`Diff skipped unsafe path: ${safeHumanPath(path)}`);", to: "console.error(`Diff skipped unsafe path: ${path}`);" },
  { id: "R6", file: D, note: "drop the unsafe-path stderr line", from: "console.error(`Diff skipped unsafe path: ${safeHumanPath(path)}`);", to: "void path;" },
  { id: "R7", file: D, note: "a current symlink is never current", from: "return stored !== undefined && Math.floor(stats.mtimeMs)", to: "return false && stored !== undefined && Math.floor(stats.mtimeMs)" },
  { id: "R8", file: D, note: "a dangling symlink counts as gone (existsSync)", from: "      lstatSync(absolutePath);\n      onDisk = true;", to: "      onDisk = existsSync(absolutePath);" },
  { id: "R9", file: D, note: "budget line printed whenever any file is null", from: "const skippedFiles = [...new Set(overBudget)].sort();", to: "const skippedFiles = [...new Set([...overBudget, ...unsafePaths])].sort();" },
];

function sh(cmd: string, args: string[], cwd: string) { return execFileSync(cmd, args, { cwd, encoding: "utf8" }); }
function fresh() {
  rmSync(COPY, { recursive: true, force: true });
  mkdirSync(COPY, { recursive: true });
  const tar = join(SCRATCH, "head.tar");
  sh("git", ["archive", "-o", tar, "HEAD"], REPO);
  sh("tar", ["-xf", tar, "-C", COPY], SCRATCH);
  symlinkSync(join(REPO, "node_modules"), join(COPY, "node_modules"));
}

const wanted = process.argv.slice(2);
fresh();
mkdirSync(TMP, { recursive: true });
const results: string[] = [];
for (const m of mutants) {
  if (wanted.length > 0 && !wanted.includes(m.id)) continue;
  const path = join(COPY, m.file);
  const orig = readFileSync(path, "utf8");
  const count = orig.split(m.from).length - 1;
  if (count !== 1) { results.push(`${m.id} ANCHOR-COUNT=${count} (skipped)`); continue; }
  writeFileSync(path, orig.replace(m.from, m.to));
  const run = spawnSync("bun", ["test", "graphing-tools/diff-classify.test.ts", "graphing-tools/diff.test.ts", "graphing-tools/diff-cli.test.ts"], {
    cwd: COPY, encoding: "utf8", env: { ...process.env, TMPDIR: TMP, CI: "true" }, maxBuffer: 1 << 28,
  });
  writeFileSync(path, orig);
  const text = `${run.stdout}\n${run.stderr}`;
  const failed = [...new Set([...text.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map((x) => x[1]!.replace(/^.*? > /, "").split(" ").slice(0, 2).join(" ")))];
  const pass = /^\s*(\d+) pass/m.exec(text)?.[1];
  const fail = /^\s*(\d+) fail/m.exec(text)?.[1];
  results.push(`${m.id} (${m.note}): pass=${pass} fail=${fail} ${Number(fail) > 0 ? "KILLED" : "SURVIVED"} :: ${failed.join("; ")}`);
  console.error(results[results.length - 1]);
}
const restored = existsSync(COPY) ? sh("bash", ["-c", `cd ${COPY} && git -C ${REPO} archive HEAD graphing-tools/diff.ts | tar -xO | diff -q - graphing-tools/diff.ts && echo restored-ok`], COPY) : "";
console.log(results.join("\n"));
console.log(restored.trim());
