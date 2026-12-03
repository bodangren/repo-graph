// Review A (4d24d55) mutation runner. One mutant at a time in a scratch copy of HEAD.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-4d24d55-tools/mutate.ts [mutant-id ...]
import { execFileSync, spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";

const REPO = "/home/daniebo/Desktop/repo-graph";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-a-4d24d55";
const COPY = join(SCRATCH, "copy");
const TMP = join(SCRATCH, "tmp-mut");

type Mutant = { id: string; file: string; from: string; to: string; note: string };
const D = "graphing-tools/diff.ts";
const mutants: Mutant[] = [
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
  { id: "X3", file: D, note: "scan-current ignored (counts computed)", from: "    if (file.status === \"modified\" && freshness === \"current\") {\n      nullCounts(file, \"scan-current\");\n      continue;\n    }", to: "" },
  { id: "X4", file: D, note: "totals include removed counts twice", from: "    totals.nodes.removed += file.nodes.removed;", to: "    totals.nodes.removed += file.nodes.removed * 2;" },
  { id: "X5", file: D, note: "unknown never counted", from: "      unknown++;\n      continue;", to: "      continue;" },
  { id: "X6", file: D, note: "changed detected by any field incl. absolute start (hash-like)", from: "  return storedSpan === freshSpan", to: "  return stored.line_start === (fresh.lineStart ?? null) && storedSpan === freshSpan" },
  { id: "X7", file: D, note: "removed edge count from node count", from: "file.edges = { added: 0, removed: stored.edges.length };", to: "file.edges = { added: 0, removed: stored.nodes.length };" },
  { id: "X8", file: D, note: "unknown files kept in files list", from: "    if (files[index]!.status === undefined) files.splice(index, 1);", to: "    if (files[index]!.status === undefined) files[index]!.status = \"removed\";" },
  { id: "X9", file: D, note: "parse budget not applied (all stale parse)", from: "      if (staleCount >= DIFF_PARSE_BUDGET) {", to: "      if (false) {" },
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
}
const restored = existsSync(COPY) ? sh("bash", ["-c", `cd ${COPY} && git -C ${REPO} archive HEAD graphing-tools/diff.ts | tar -xO | diff -q - graphing-tools/diff.ts && echo restored-ok`], COPY) : "";
console.log(results.join("\n"));
console.log(restored.trim());
