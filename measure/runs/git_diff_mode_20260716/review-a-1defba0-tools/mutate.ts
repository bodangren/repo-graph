// Review A r2 (1defba0) mutation runner. One mutant at a time in a scratch copy of HEAD.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-1defba0-tools/mutate.ts [mutant-id ...]
import { execFileSync, spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";

const REPO = "/home/daniebo/Desktop/repo-graph";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-a-1defba0";
const COPY = join(SCRATCH, "copy");
const TMP = join(SCRATCH, "t-mut");

type Mutant = { id: string; file: string; from: string; to: string; note: string };
const D = "graphing-tools/diff.ts";
const SORT = ".sort((a, b) => b.dependentCount - a.dependentCount || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));";
// The r2 D4 loop body, between the modified-only guard and the scan-current block.
const LOOP_START = "    if (file.status !== \"modified\") continue;\n";
const LOOP_END = "\n  }\n  if (currentFiles.length > 0) {";
const OLD_BODY = [
  "    const freshness = isFileStale(db, resolve(projectRoot, file.path));",
  "    if (freshness === \"stale\") {",
  "      staleFiles.push(file);",
  "      const nodes = file.nodes!;",
  "      const edges = file.edges!;",
  "      warnings.push(`Diff stale file ${safeHumanPath(file.path)}; counts: nodes added ${nodes.added}, removed ${nodes.removed}, changed ${nodes.changed}; edges added ${edges.added}, removed ${edges.removed}. The graph may miss other changes. Refresh with repo-graph update ${shellQuote(args.dbPath)} ${shellQuote(resolve(projectRoot, file.path))}.`);",
  "    } else if (freshness === \"current\") {",
  "      currentFiles.push(file);",
  "    }",
].join("\n");
const REGION = "@@LOOP_BODY@@";
const mutants: Mutant[] = [
  { id: "M16", file: D, note: "drop the self-entry (seed) filter", from: ".filter((path) => path !== file.path && (scope", to: ".filter((path) => (scope" },
  { id: "M17", file: D, note: "bare-word test classifier", from: "group: isTestFile(path) ? \"test\"", to: "group: /test/.test(path) ? \"test\"" },
  { id: "M18", file: D, note: "--scope filters the changed files", from: "  report.blastRadius = blastRadius(", to: "  if (args.scope !== undefined) report.files = report.files.filter((f) => f.path.startsWith(args.scope!));\n  report.blastRadius = blastRadius(" },
  { id: "M19", file: D, note: "sort entries by path only", from: SORT, to: ".sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));" },
  { id: "M19b", file: D, note: "sort ties by path descending", from: SORT, to: ".sort((a, b) => b.dependentCount - a.dependentCount || (a.file < b.file ? 1 : a.file > b.file ? -1 : 0));" },
  { id: "M19c", file: D, note: "dependents not sorted by path", from: "      .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);", to: "      .sort((a, b) => a.path < b.path ? 1 : a.path > b.path ? -1 : 0);" },
  { id: "M20a", file: D, note: "clamp at 11", from: "    effectiveDepth = 10;", to: "    effectiveDepth = 11;" },
  { id: "M20b", file: D, note: "depth warning twice", from: "    warnings.push(\"Diff depth exceeds 10; clamped to 10.\");", to: "    warnings.push(\"Diff depth exceeds 10; clamped to 10.\");\n    warnings.push(\"Diff depth exceeds 10; clamped to 10.\");" },
  { id: "M20c", file: D, note: "clamp off by one (>= 10 warns at 10)", from: "if (effectiveDepth > 10) {", to: "if (effectiveDepth >= 10) {" },
  { id: "M21a", file: D, note: "--strict fails on any changed file (missing)", from: "args.strict && staleFiles.length > 0", to: "args.strict && report.files.length > 0" },
  { id: "M21b", file: D, note: "--strict fails on scan-current", from: "args.strict && staleFiles.length > 0", to: "args.strict && staleFiles.length + currentFiles.length > 0" },
  { id: "M22", file: D, note: "no traversal for a scan-current file", from: "file.status === \"added\" ? [] :", to: "file.status === \"added\" || file.deltaReason === \"scan-current\" ? [] :" },
  // r2 mutants for the F1 fix and S19.
  { id: "R1", file: D, note: "restore the 7e470d1 isFileStale D4 loop", from: REGION, to: OLD_BODY },
  { id: "R1b", file: D, note: "restore isFileStale but skip unsafe-path", from: REGION, to: "    if (file.deltaReason === \"unsafe-path\") continue;\n" + OLD_BODY },
  { id: "R2", file: D, note: "treat scan-current as stale (strict counts it)", from: "      currentFiles.push(file);\n    } else if (file.deltaReason === \"over-budget\")", to: "      currentFiles.push(file);\n      staleFiles.push(file);\n    } else if (file.deltaReason === \"over-budget\")" },
  { id: "R2b", file: D, note: "scan-current gets a stale line instead of the scan-current line", from: "    if (file.deltaReason === \"scan-current\") {\n      currentFiles.push(file);\n    } else if", to: "    if (file.deltaReason === \"scan-current\") {\n      staleFiles.push(file);\n      warnings.push(`Diff stale file ${safeHumanPath(file.path)}; counts: null.`);\n    } else if" },
  { id: "R3", file: D, note: "warn for unsafe-path (stale line, no strict)", from: "    if (file.deltaReason === \"unsafe-path\") continue;", to: "    if (file.deltaReason === \"unsafe-path\") { warnings.push(`Diff stale file ${safeHumanPath(file.path)}; counts: null.`); continue; }" },
  { id: "R4", file: D, note: "count unsafe-path for --strict (no line)", from: "    if (file.deltaReason === \"unsafe-path\") continue;", to: "    if (file.deltaReason === \"unsafe-path\") { staleFiles.push(file); continue; }" },
  { id: "R5", file: D, note: "recompute reach readiness per file (pre-S19)", from: "      reachTableReady,\n", to: "      reachTableReady: undefined,\n" },
  { id: "R5b", file: D, note: "never use the reach table in diff", from: "  const reachTableReady = files.some((file) => file.status !== \"added\") && canUseReachTable(db, depth);", to: "  const reachTableReady = false;" },
  { id: "R5c", file: D, note: "always claim the reach table is ready", from: "  const reachTableReady = files.some((file) => file.status !== \"added\") && canUseReachTable(db, depth);", to: "  const reachTableReady = true;" },
  { id: "R6", file: D, note: "over-budget gets no D4 line and no strict", from: "    } else if (file.deltaReason === \"over-budget\") {\n      staleFiles.push(file);\n      warnings.push(", to: "    } else if (file.deltaReason === \"over-budget\") {\n      if (Math.random() < 2) {} else warnings.push(" },
  { id: "R7", file: D, note: "real-count branch dropped (stale files silent)", from: "      && typeof file.edges.removed === \"number\") {\n      staleFiles.push(file);", to: "      && typeof file.edges.removed === \"number\" && false) {\n      staleFiles.push(file);" },
  { id: "W1", file: D, note: "D4 warnings before the budget and unsafe lines (both channels)", from: "  const warnings = classified.warnings.slice();", to: "  const warnings: string[] = [];" + "\n  const lateWarnings = classified.warnings.slice();" },
  { id: "W2", file: D, note: "stderr in reverse order, warnings array unchanged", from: "  for (const warning of warnings) console.error(warning);", to: "  for (const warning of warnings.slice().reverse()) console.error(warning);" },
  { id: "W3", file: D, note: "warnings array omits the depth line", from: "  report.warnings = warnings;", to: "  report.warnings = warnings.filter((w) => !w.includes(\"depth\"));" },
  { id: "G1", file: D, note: "stale warning without the update command", from: "edges added ${edges.added}, removed ${edges.removed}. The graph may miss other changes. Refresh with repo-graph update ${shellQuote(args.dbPath)} ${shellQuote(resolve(projectRoot, file.path))}.", to: "edges added ${edges.added}, removed ${edges.removed}. The graph may miss other changes." },
  { id: "G2", file: D, note: "no scan-current warning", from: "  if (currentFiles.length > 0) {", to: "  if (false) {" },
  { id: "G3", file: D, note: "--strict ignored", from: "args.strict && staleFiles.length > 0", to: "false" },
  { id: "H1", file: D, note: "human tests block count off by one", from: "lines.push(`tests (${tests.length}):`);", to: "lines.push(`tests (${tests.length + 1}):`);" },
  { id: "S1", file: D, note: "scope as substring, not prefix", from: "path.startsWith(scope)", to: "path.includes(scope)" },
  { id: "S2", file: D, note: "dependentCount before the scope filter", from: "    return { file: file.path, dependentCount: dependents.length, dependents };", to: "    return { file: file.path, dependentCount: dependents.length + (scope === undefined ? 0 : 1), dependents };" },
  { id: "D1", file: D, note: "default depth 3", from: "let effectiveDepth = args.depth ?? 1;", to: "let effectiveDepth = args.depth ?? 3;" },
];
const W1_TAIL = { from: "  for (const warning of warnings) console.error(warning);", to: "  warnings.push(...lateWarnings);\n  for (const warning of warnings) console.error(warning);" };

function sh(cmd: string, args: string[], cwd: string) { return execFileSync(cmd, args, { cwd, encoding: "utf8" }); }
function fresh() {
  rmSync(COPY, { recursive: true, force: true });
  mkdirSync(COPY, { recursive: true });
  const tar = join(SCRATCH, "head.tar");
  sh("git", ["archive", "-o", tar, "HEAD"], REPO);
  sh("tar", ["-xf", tar, "-C", COPY], SCRATCH);
  rmSync(tar);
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
  let mutated: string;
  if (m.from === REGION) {
    const a = orig.indexOf(LOOP_START);
    const b = orig.indexOf(LOOP_END, a);
    if (a < 0 || b < 0 || orig.split(LOOP_START).length !== 2) { results.push(`${m.id} REGION-NOT-FOUND (skipped)`); continue; }
    mutated = orig.slice(0, a + LOOP_START.length) + m.to + orig.slice(b);
  } else {
    const count = orig.split(m.from).length - 1;
    if (count !== 1) { results.push(`${m.id} ANCHOR-COUNT=${count} (skipped)`); continue; }
    mutated = orig.replace(m.from, m.to);
  }
  if (m.id === "W1") mutated = mutated.replace(W1_TAIL.from, W1_TAIL.to);
  writeFileSync(path, mutated);
  const t = Date.now();
  const run = spawnSync("timeout", ["900", "bun", "test", "graphing-tools/diff-blast.test.ts", "graphing-tools/diff-guard.test.ts", "graphing-tools/diff-classify.test.ts", "graphing-tools/diff.test.ts", "graphing-tools/diff-cli.test.ts"], {
    cwd: COPY, encoding: "utf8", env: { ...process.env, TMPDIR: TMP, CI: "true" }, maxBuffer: 1 << 28,
  });
  writeFileSync(path, orig);
  const text = `${run.stdout}\n${run.stderr}`;
  const failed = [...new Set([...text.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map((x) => x[1]!.replace(/^.*? > /, "").split(" ").slice(0, 2).join(" ")))];
  const pass = /^\s*(\d+) pass/m.exec(text)?.[1];
  const fail = /^\s*(\d+) fail/m.exec(text)?.[1];
  results.push(`${m.id} (${m.note}): exit=${run.status} pass=${pass} fail=${fail} ${Number(fail) > 0 ? "KILLED" : "SURVIVED"} ${Math.round((Date.now() - t) / 1000)}s :: ${failed.join("; ")}`);
  console.error(results[results.length - 1]);
}
const restored = existsSync(COPY) ? sh("bash", ["-c", `cd ${COPY} && git -C ${REPO} archive HEAD graphing-tools/diff.ts | tar -xO | diff -q - graphing-tools/diff.ts && echo restored-ok`], COPY) : "";
console.log(results.join("\n"));
console.log(restored.trim());
