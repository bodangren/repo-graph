// Phase acceptance mutation runner for git_diff_mode Phase 1 (audited head 7ca59ec).
// It mutates only the scratch copy, runs the Phase 1 tests, and restores the file.
// Run: bun measure/runs/git_diff_mode_20260716/phase-acceptance-7ca59ec-tools/mutate.ts [mutant-id...]
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/acceptance-7ca59ec";
const WORK = join(SCRATCH, "work");
const PRISTINE = join(SCRATCH, "pristine");
const TMP = join(SCRATCH, "tmp");

type M = { id: string; strategy: string; file: string; from: string; to: string; extra?: { file: string; from: string; to: string } };
const MUTANTS: M[] = [
  { id: "M1", strategy: "remove -M", file: "graphing-tools/diff.ts", from: `"--name-status", "-M", "--relative"`, to: `"--name-status", "--relative"` },
  { id: "M2", strategy: "remove -z", file: "graphing-tools/diff.ts", from: `["diff", "-z", "--name-status"`, to: `["diff", "--name-status"` },
  { id: "M3a", strategy: "drop --relative", file: "graphing-tools/diff.ts", from: `"-M", "--relative", resolved.sha`, to: `"-M", resolved.sha` },
  { id: "M3b", strategy: "run the diff call from another cwd", file: "graphing-tools/diff.ts", from: `const names = runGit(gitArgs, projectRoot);`, to: `const names = runGit(gitArgs, projectRoot + "/..");` },
  {
    id: "M4",
    strategy: "git call built as one shell string",
    file: "graphing-tools/git.ts",
    from: `return execFileSync("git", args, {`,
    to: `return execSync("git " + args.join(" "), {`,
    extra: { file: "graphing-tools/git.ts", from: `import { execFileSync } from "child_process";`, to: `import { execSync } from "child_process";` },
  },
  { id: "M5", strategy: "ignore --committed", file: "graphing-tools/diff.ts", from: `if (args.committed) gitArgs.push("HEAD");`, to: `` },
  {
    id: "M6",
    strategy: "resolveGitRef before the work-tree check",
    file: "graphing-tools/diff.ts",
    from: `  const inside = runGit(["rev-parse", "--is-inside-work-tree"], projectRoot);`,
    to: `  const early = resolveGitRef(args.ref, projectRoot);\n  if ("error" in early) return { output: "", error: early.error, exitCode: ExitCode.Ambiguous };\n  const inside = runGit(["rev-parse", "--is-inside-work-tree"], projectRoot);`,
  },
  {
    id: "M7",
    strategy: "open the DB without { readonly: true }",
    file: "graphing-tools/repo-graph.ts",
    from: `const db = new Database(args.dbPath, { readonly: true });\n  try {\n    const result = runDiff(db, args);`,
    to: `const db = new Database(args.dbPath);\n  try {\n    const result = runDiff(db, args);`,
  },
];

const only = process.argv.slice(2);
const results: string[] = [];
const touched = new Set<string>();
for (const m of MUTANTS) {
  if (only.length > 0 && !only.includes(m.id)) continue;
  const abs = join(WORK, m.file);
  const original = readFileSync(abs, "utf8");
  if (!original.includes(m.from)) {
    results.push(`${m.id} (${m.strategy}): PATTERN NOT FOUND`);
    continue;
  }
  let mutated = original.replace(m.from, m.to);
  if (m.extra) {
    if (!mutated.includes(m.extra.from)) {
      results.push(`${m.id} (${m.strategy}): EXTRA PATTERN NOT FOUND`);
      continue;
    }
    mutated = mutated.replace(m.extra.from, m.extra.to);
  }
  touched.add(m.file);
  writeFileSync(abs, mutated);
  try {
    const proc = Bun.spawnSync([process.execPath, "test", "graphing-tools/diff.test.ts", "graphing-tools/diff-cli.test.ts"], {
      cwd: WORK,
      env: { ...process.env, TMPDIR: TMP, CI: "true" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const text = proc.stdout.toString() + proc.stderr.toString();
    const fails = [...new Set([...text.matchAll(/^\(fail\) (.*)$/gm)].map((x) => x[1]!.replace(/ \[[\d.]+ms\]$/, "")))];
    const ids = [...new Set(fails.map((f) => (/\b(D1-\d+|CLI-\d+|ARC-\d+|FX-\d+)\b/.exec(f)?.[1] ?? f.slice(0, 60))))];
    const pass = /^\s*(\d+) pass$/m.exec(text)?.[1];
    const fail = /^\s*(\d+) fail$/m.exec(text)?.[1];
    results.push(`${m.id} (${m.strategy}): exit=${proc.exitCode} pass=${pass} fail=${fail} failing ids: ${ids.join(", ") || "none"}`);
  } finally {
    writeFileSync(abs, original);
  }
}
for (const file of touched) {
  const same = readFileSync(join(WORK, file), "utf8") === readFileSync(join(PRISTINE, file), "utf8");
  results.push(`restore check ${file}: ${same ? "identical to pristine" : "DIFFERS FROM PRISTINE"}`);
}
console.log(results.join("\n"));
