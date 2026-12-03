// Phase acceptance mutation runner for git_diff_mode Phase 3 (audited head 1defba0).
// Usage: bun <this> setup | bun <this> run [mutant-id...]
// The work copy and the pristine copy live under the scratch folder, never in the repository.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";

const REPO = "/home/daniebo/Desktop/repo-graph";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/acceptance-1defba0";
const WORK = join(SCRATCH, "work");
const PRISTINE = join(SCRATCH, "pristine");
const TMP = join(SCRATCH, "tmp");
const TESTS = ["graphing-tools/diff-blast.test.ts", "graphing-tools/diff-guard.test.ts"];

type Edit = { file: string; from: string; to: string };
type M = { id: string; strategy: string; edits: Edit[] };
const D = "graphing-tools/diff.ts";
const SELF_FILTER = ".filter((path) => path !== file.path && (scope === undefined || path.startsWith(scope)))";
const ADDED_SHORT = 'const dependents = file.status === "added" ? [] : computeAffected(';
const MUTANTS: M[] = [
  { id: "M16", strategy: "drop the self-entry filter", edits: [
    { file: D, from: SELF_FILTER, to: ".filter((path) => scope === undefined || path.startsWith(scope))" } ] },
  { id: "M16b", strategy: "drop the self-entry filter and the added-file short circuit", edits: [
    { file: D, from: SELF_FILTER, to: ".filter((path) => scope === undefined || path.startsWith(scope))" },
    { file: D, from: ADDED_SHORT, to: "const dependents = computeAffected(" } ] },
  { id: "M17", strategy: "classify tests with the bare word test", edits: [
    { file: D, from: "group: isTestFile(path) ?", to: "group: /test/i.test(path) ?" } ] },
  { id: "M18", strategy: "apply --scope to the changed files", edits: [
    { file: D, from: "  return files.map((file) => {\n    const dependents =", to: "  return files.filter((file) => scope === undefined || file.path.startsWith(scope)).map((file) => {\n    const dependents =" } ] },
  { id: "M19", strategy: "sort by path only", edits: [
    { file: D, from: "}).sort((a, b) => b.dependentCount - a.dependentCount || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));", to: "}).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));" } ] },
  { id: "M20a", strategy: "clamp at 11", edits: [
    { file: D, from: "if (effectiveDepth > 10) {\n    effectiveDepth = 10;", to: "if (effectiveDepth > 10) {\n    effectiveDepth = 11;" } ] },
  { id: "M20b", strategy: "warn twice on the clamp", edits: [
    { file: D, from: 'warnings.push("Diff depth exceeds 10; clamped to 10.");', to: 'warnings.push("Diff depth exceeds 10; clamped to 10.");\n    warnings.push("Diff depth exceeds 10; clamped to 10 (again).");' } ] },
  { id: "M21a", strategy: "--strict fails on scan-current", edits: [
    { file: D, from: "args.strict && staleFiles.length > 0", to: "args.strict && (staleFiles.length > 0 || currentFiles.length > 0)" } ] },
  { id: "M21b", strategy: "--strict fails on added or removed (missing)", edits: [
    { file: D, from: "args.strict && staleFiles.length > 0", to: 'args.strict && (staleFiles.length > 0 || report.files.some((f) => f.status === "added" || f.status === "removed"))' } ] },
  { id: "M22", strategy: "skip the traversal for a scan-current file", edits: [
    { file: D, from: ADDED_SHORT, to: 'const dependents = file.status === "added" || file.deltaReason === "scan-current" ? [] : computeAffected(' } ] },
  { id: "X6", strategy: "r3: D4 reads the disk again with isFileStale (the F1 defect class)", edits: [
    { file: D, from: 'if (file.status !== "modified") continue;\n    if (file.deltaReason === "unsafe-path") continue;', to: 'if (file.status !== "modified") continue;\n    isFileStale(db, resolve(projectRoot, file.path));\n    if (file.deltaReason === "unsafe-path") continue;' } ] },
  { id: "X7", strategy: "r3: stale file warning drops the repo-graph update command", edits: [
    { file: D, from: "The graph may miss other changes. Refresh with repo-graph update ${shellQuote(args.dbPath)} ${shellQuote(resolve(projectRoot, file.path))}.`);\n    }\n  }\n  if (currentFiles", to: "The graph may miss other changes.`);\n    }\n  }\n  if (currentFiles" } ] },
  { id: "R6", strategy: "review A survivor: drop the D4 line and the strict count for an over-budget file", edits: [
    { file: D, from: '} else if (file.deltaReason === "over-budget") {\n      staleFiles.push(file);', to: '} else if (file.deltaReason === "over-budget") {\n      continue;\n      staleFiles.push(file);' } ] },
  { id: "S1", strategy: "review A survivor: scope as a substring", edits: [
    { file: D, from: "(scope === undefined || path.startsWith(scope))", to: "(scope === undefined || path.includes(scope))" } ] },
  { id: "X8", strategy: "r3: --strict never exits 1 (stale file)", edits: [
    { file: D, from: "args.strict && staleFiles.length > 0 ? ExitCode.NotFound", to: "false ? ExitCode.NotFound" } ] },
];

function sh(cmd: string[], cwd: string, env?: Record<string, string>): { code: number; out: string } {
  const r = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...(env ?? {}) } });
  return { code: r.exitCode ?? -1, out: r.stdout.toString() + r.stderr.toString() };
}

function setup(): void {
  mkdirSync(SCRATCH, { recursive: true });
  for (const dir of [WORK, PRISTINE]) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const tarPath = join(SCRATCH, "head.tar");
    const a = sh(["git", "archive", "--format=tar", "-o", tarPath, "HEAD", "graphing-tools", "benchmark", "package.json", "tsconfig.json", "bunfig.toml"], REPO);
    if (a.code !== 0) throw new Error("git archive failed: " + a.out);
    const t = sh(["tar", "-xf", tarPath, "-C", dir], SCRATCH);
    if (t.code !== 0) throw new Error("tar failed: " + t.out);
    symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
  }
  mkdirSync(TMP, { recursive: true });
  console.log("setup done; HEAD:", sh(["git", "rev-parse", "HEAD"], REPO).out.trim());
}

function same(file: string): boolean {
  return readFileSync(join(WORK, file), "utf8") === readFileSync(join(PRISTINE, file), "utf8");
}

function runTests(): { code: number; failed: string[]; summary: string } {
  const r = sh(["bun", "test", ...TESTS], WORK, { TMPDIR: TMP, CI: "true" });
  const names = new Set();
  for (const m of r.out.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/gm)) names.add(m[1]);
  const failed = [...names] as string[];
  const pass = r.out.match(/^\s*(\d+) pass/m)?.[1] ?? "?";
  const fail = r.out.match(/^\s*(\d+) fail/m)?.[1] ?? "?";
  return { code: r.code, failed, summary: `exit ${r.code}, ${pass} pass, ${fail} fail` };
}

function run(only: string[]): void {
  if (!existsSync(WORK)) throw new Error("run setup first");
  for (const m of MUTANTS) {
    if (only.length !== 0 && !only.includes(m.id)) continue;
    const originals = new Map();
    let ok = true;
    for (const e of m.edits) {
      const abs = join(WORK, e.file);
      const cur = readFileSync(abs, "utf8");
      if (!originals.has(e.file)) originals.set(e.file, cur);
      if (!cur.includes(e.from)) { console.log(`${m.id} (${m.strategy}): PATTERN NOT FOUND`); ok = false; break; }
      writeFileSync(abs, cur.replace(e.from, e.to));
    }
    if (ok) {
      const res = runTests();
      console.log(`${m.id} (${m.strategy}): ${res.summary}; ${res.failed.length === 0 ? "SURVIVES" : "KILLED by " + res.failed.join(" | ")}`);
    }
    for (const [file, text] of originals) writeFileSync(join(WORK, file), text as string);
    for (const file of originals.keys()) if (!same(file as string)) console.log(`${m.id}: RESTORE MISMATCH ${file}`);
  }
  const base = runTests();
  console.log(`BASELINE unmutated work copy: ${base.summary}`);
  console.log(`diff.ts identical to pristine: ${same(D)}`);
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "setup") setup();
else if (cmd === "run") run(rest);
else console.log("usage: setup | run [ids]");
