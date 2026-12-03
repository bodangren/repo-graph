// Review A mutation runner for git_diff_mode Phase 1 (audited head 7ca59ec).
// It mutates only the scratch copy, runs the Phase 1 tests, and restores the file.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-7ca59ec-tools/mutate.ts [mutant-id...]
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-a-7ca59ec";
const ROOT = join(SCRATCH, "head");
const T = join(SCRATCH, "t3");

type M = { id: string; file: string; from: string; to: string };
const MUTANTS: M[] = [
  { id: "M1-drop-M", file: "graphing-tools/diff.ts", from: `"--name-status", "-M", "--relative"`, to: `"--name-status", "--relative"` },
  { id: "M2-drop-z", file: "graphing-tools/diff.ts", from: `["diff", "-z", "--name-status"`, to: `["diff", "--name-status"` },
  { id: "M3-drop-relative", file: "graphing-tools/diff.ts", from: `"-M", "--relative", resolved.sha`, to: `"-M", resolved.sha` },
  { id: "M5-ignore-committed", file: "graphing-tools/diff.ts", from: `if (args.committed) gitArgs.push("HEAD");`, to: `` },
  {
    id: "M6-ref-before-worktree",
    file: "graphing-tools/diff.ts",
    from: `  const inside = runGit(["rev-parse", "--is-inside-work-tree"], projectRoot);`,
    to: `  const early = resolveGitRef(args.ref, projectRoot);\n  if ("error" in early) return { output: "", error: early.error, exitCode: ExitCode.Ambiguous };\n  const inside = runGit(["rev-parse", "--is-inside-work-tree"], projectRoot);`,
  },
  { id: "M6b-worktree-exitcode-only", file: "graphing-tools/diff.ts", from: `if (inside?.trim() !== "true") {`, to: `if (inside === undefined) {` },
  {
    id: "M7-readwrite-open",
    file: "graphing-tools/repo-graph.ts",
    from: `const db = new Database(args.dbPath, { readonly: true });\n  try {\n    const result = runDiff(db, args);`,
    to: `const db = new Database(args.dbPath);\n  try {\n    const result = runDiff(db, args);`,
  },
  { id: "M8-sort-reverse", file: "graphing-tools/diff.ts", from: `(a.path < b.path ? -1 : a.path > b.path ? 1 : 0)`, to: `(a.path < b.path ? 1 : a.path > b.path ? -1 : 0)` },
  { id: "M8b-no-sort", file: "graphing-tools/diff.ts", from: `  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));`, to: `` },
  { id: "M9-count-js", file: "graphing-tools/diff.ts", from: `/\\.(?:ts|tsx)$/`, to: `/\\.(?:ts|tsx|js)$/` },
  { id: "M9b-ts-only", file: "graphing-tools/diff.ts", from: `/\\.(?:ts|tsx)$/`, to: `/\\.ts$/` },
  { id: "M10-badref-exit1", file: "graphing-tools/diff.ts", from: `error: resolved.error, exitCode: ExitCode.Ambiguous`, to: `error: resolved.error, exitCode: ExitCode.NotFound` },
  { id: "M10b-usage-catch-dropped", file: "graphing-tools/repo-graph.ts", from: `if (argv[2] === "diff" && err instanceof Error`, to: `if (argv[2] === "diffx" && err instanceof Error` },
  {
    id: "M10c-missing-db-exit1",
    file: "graphing-tools/repo-graph.ts",
    from: "console.error(`Database not found: ${args.dbPath}`);\n    return ExitCode.Ambiguous;\n  }\n  const db = new Database(args.dbPath, { readonly: true });",
    to: "console.error(`Database not found: ${args.dbPath}`);\n    return ExitCode.NotFound;\n  }\n  const db = new Database(args.dbPath, { readonly: true });",
  },
  { id: "M10d-noroot-exit0", file: "graphing-tools/diff.ts", from: `error: "no project root", exitCode: ExitCode.Ambiguous`, to: `error: "no project root", exitCode: ExitCode.Success` },
  { id: "M10e-worktree-exit4", file: "graphing-tools/diff.ts", from: "error: `not inside a git work tree: ${projectRoot}`,\n      exitCode: ExitCode.Ambiguous,", to: "error: `not inside a git work tree: ${projectRoot}`,\n      exitCode: ExitCode.RuntimeError," },
  { id: "M11-ignored-zero", file: "graphing-tools/diff.ts", from: `    ignored: discovered.ignored,`, to: `    ignored: 0,` },
  { id: "M12-renamedFrom-dropped", file: "graphing-tools/diff.ts", from: `addPath(newPath, "A", projectRelativePath(projectRoot, oldPath));`, to: `addPath(newPath, "A");` },
  {
    id: "M12b-rename-as-M",
    file: "graphing-tools/diff.ts",
    from: `      addPath(oldPath, "D");\n      addPath(newPath, "A", projectRelativePath(projectRoot, oldPath));`,
    to: `      addPath(newPath, "M", projectRelativePath(projectRoot, oldPath));`,
  },
  { id: "M13-committed-key-false", file: "graphing-tools/diff.ts", from: `    committed: args.committed,`, to: `    committed: false,` },
  { id: "M14-shell-string", file: "graphing-tools/git.ts", from: `return execFileSync("git", args, {`, to: `return execSync("git " + args.join(" "), {` },
  { id: "M15-human-ignored-label", file: "graphing-tools/diff.ts", from: "lines.push(`Ignored: ${report.ignored}`, `Unknown: ${report.unknown}`);", to: "lines.push(`Ignored ${report.ignored}`, `Unknown: ${report.unknown}`);" },
  { id: "M16-delete-dropped", file: "graphing-tools/diff.ts", from: `if (code === "A" || code === "M" || code === "D" || code === "T") addPath(path, code);`, to: `if (code === "A" || code === "M" || code === "T") addPath(path, code);` },
  { id: "M17-unknown-1", file: "graphing-tools/diff.ts", from: `    unknown: 0,`, to: `    unknown: 1,` },
  { id: "M18-ref-resolved-sha", file: "graphing-tools/diff.ts", from: `    ref: args.ref,`, to: `    ref: resolved.sha,` },
];

const only = process.argv.slice(2);
const results: string[] = [];
for (const m of MUTANTS) {
  if (only.length > 0 && !only.includes(m.id)) continue;
  const abs = join(ROOT, m.file);
  const original = readFileSync(abs, "utf8");
  if (!original.includes(m.from)) {
    results.push(`${m.id}: PATTERN NOT FOUND`);
    continue;
  }
  let mutated = original.replace(m.from, m.to);
  if (m.id === "M14-shell-string") {
    mutated = mutated.replace(`import { execFileSync } from "child_process";`, `import { execSync } from "child_process";`);
  }
  writeFileSync(abs, mutated);
  try {
    const proc = Bun.spawnSync([process.execPath, "test", "graphing-tools/diff.test.ts", "graphing-tools/diff-cli.test.ts"], {
      cwd: ROOT,
      env: { ...process.env, TMPDIR: T, CI: "true", NODE_PATH: "/home/daniebo/Desktop/repo-graph/node_modules" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const text = proc.stdout.toString() + proc.stderr.toString();
    const fails = [...text.matchAll(/^\(fail\) (.*)$/gm)].map((x) => {
      const name = x[1]!.replace(/ \[[\d.]+ms\]$/, "");
      const leaf = name.split(" > ").pop() ?? name;
      return leaf.split(" ").slice(0, 2).join(" ");
    });
    const pass = /^\s*(\d+) pass$/m.exec(text)?.[1];
    const fail = /^\s*(\d+) fail$/m.exec(text)?.[1];
    results.push(`${m.id}: exit=${proc.exitCode} pass=${pass} fail=${fail} :: ${fails.join(", ")}`);
  } finally {
    writeFileSync(abs, original);
  }
}
console.log(results.join("\n"));
