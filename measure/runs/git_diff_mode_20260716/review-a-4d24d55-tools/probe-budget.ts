// Review A (4d24d55) probe: do files that lose their parse to the 500 budget still drive the closure budget?
// Run: TMPDIR=<scratch> bun measure/runs/git_diff_mode_20260716/review-a-4d24d55-tools/probe-budget.ts <fileCount> [synthImporters]
import { Database } from "bun:sqlite";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { runMain, runFixtureGit, writeRepoFile, cleanupFixture } from "../../../../graphing-tools/diff-fixtures";

const count = Number(process.argv[2] ?? "501");
const synth = Number(process.argv[3] ?? "0");
const base = mkdtempSync(join(tmpdir(), "rg-review-a-budget-"));
try {
  const root = join(base, "repo");
  mkdirSync(join(root, "src"), { recursive: true });
  writeRepoFile(root, "tsconfig.json", `{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n`);
  const name = (i: number) => `src/f${String(i).padStart(5, "0")}.ts`;
  for (let i = 0; i < count; i++) writeRepoFile(root, name(i), `export function f${i}(): number {\n  return ${i};\n}\n`);
  runFixtureGit(root, "init", "-q"); runFixtureGit(root, "add", "-A"); runFixtureGit(root, "commit", "-q", "-m", "base");
  const db = join(base, "g.db");
  const t0 = Date.now();
  const scan = await runMain(["bun", "repo-graph", "scan", root, db]);
  console.log(`scan exit=${scan.exitCode} files=${count} ms=${Date.now() - t0}`);
  for (let i = 0; i < count; i++) appendFileSync(join(root, name(i)), "// churn\n");
  let target = db;
  if (synth > 0) {
    // Synthetic importers of the LAST file only. That file is over the 500 parse budget, so it gets no parse.
    target = join(base, "synth.db");
    copyFileSync(db, target);
    const w = new Database(target);
    const last = join(root, name(count - 1));
    for (let i = 0; i < synth; i++) {
      const s = join(root, `src/synth${i}.ts`);
      w.run("INSERT INTO nodes (id, type, name, file_path) VALUES (?, 'file', ?, ?)", [`file:${s}`, `synth${i}`, s]);
      w.run("INSERT INTO edges (source, target, type, direction, weight, metadata) VALUES (?, ?, 'imports', 'forward', 1, NULL)", [`file:${s}`, `file:${last}`]);
    }
    w.close();
  }
  const t1 = Date.now();
  const cap = await runMain(["bun", "repo-graph", "diff", target, "HEAD", "--json"]);
  console.log(`diff exit=${cap.exitCode} ms=${Date.now() - t1}`);
  console.log(`stderr: ${cap.stderr.filter((l) => l.trim()).map((l) => l.slice(0, 200)).join(" | ")}`);
  if (cap.exitCode === 0) {
    const r = JSON.parse(cap.stdout.join("\n"));
    const over = r.files.filter((f: { deltaReason?: string }) => f.deltaReason === "over-budget").length;
    console.log(`files=${r.files.length} overBudget=${over}`);
  }
} finally {
  cleanupFixture({ base });
}
