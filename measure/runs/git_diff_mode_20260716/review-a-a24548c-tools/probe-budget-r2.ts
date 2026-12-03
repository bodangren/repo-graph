// Review A r2 (a24548c) probe: the over-budget file imports a parsed file, so the closure pulls it in as context.
// Check: its label stays over-budget, the closure counts it, and the 500 parsed entries equal a fresh-scan oracle.
// Run: TMPDIR=<scratch> bun measure/runs/git_diff_mode_20260716/review-a-a24548c-tools/probe-budget-r2.ts
import { Database } from "bun:sqlite";
import { appendFileSync, mkdirSync, mkdtempSync } from "fs";
import { join, resolve } from "path";
import { tmpdir } from "os";
import { runMain, runFixtureGit, writeRepoFile, cleanupFixture } from "../../../../graphing-tools/diff-fixtures";

type Row = { id: string; line_start: number | null; line_end: number | null; summary: string | null; documentation: string | null; tags: string | null };
const nodes = (db: Database, abs: string) => new Map((db.query("SELECT id, line_start, line_end, summary, documentation, tags FROM nodes WHERE file_path = ?").all(abs) as Row[]).map((r) => [r.id, r]));
const edges = (db: Database, abs: string) => new Set((db.query("SELECT e.source, e.target, e.type, e.direction, e.weight, e.metadata FROM edges e JOIN nodes n ON n.id = e.source WHERE n.file_path = ?").all(abs) as Array<Record<string, unknown>>).map((r) => [r.source, r.target, r.type, r.direction, r.weight ?? 0.5, r.metadata ?? ""].join("|")));
const span = (r: Row) => (r.line_start === null || r.line_end === null ? null : r.line_end - r.line_start);
function expected(o: Database, n: Database, abs: string) {
  const on = nodes(o, abs); const nn = nodes(n, abs);
  let added = 0, removed = 0, changed = 0;
  for (const [id, row] of nn) { const p = on.get(id); if (!p) added++; else if (span(p) !== span(row) || p.summary !== row.summary || p.documentation !== row.documentation || p.tags !== row.tags) changed++; }
  for (const id of on.keys()) if (!nn.has(id)) removed++;
  const oe = edges(o, abs); const ne = edges(n, abs);
  let ea = 0, er = 0; for (const k of ne) if (!oe.has(k)) ea++; for (const k of oe) if (!ne.has(k)) er++;
  return { nodes: { added, removed, changed }, edges: { added: ea, removed: er } };
}

const base = mkdtempSync(join(tmpdir(), "rg-review-a-b2-"));
try {
  const root = join(base, "repo");
  mkdirSync(join(root, "src"), { recursive: true });
  writeRepoFile(root, "tsconfig.json", `{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n`);
  const name = (i: number) => `src/f${String(i).padStart(5, "0")}.ts`;
  for (let i = 0; i < 501; i++) {
    const body = i === 500
      ? `import { f0 } from "./f00000";\nexport function f500(): number {\n  return f0();\n}\n`
      : `export function f${i}(): number {\n  return ${i};\n}\n`;
    writeRepoFile(root, name(i), body);
  }
  runFixtureGit(root, "init", "-q"); runFixtureGit(root, "add", "-A"); runFixtureGit(root, "commit", "-q", "-m", "base");
  const db = join(base, "g.db");
  await runMain(["bun", "repo-graph", "scan", root, db]);
  // Each parsed file gets a real change: one new exported function that calls a neighbour.
  for (let i = 0; i < 501; i++) appendFileSync(join(root, name(i)), `/** Extra ${i}. */\nexport function g${i}(): number {\n  return ${i} + 1;\n}\n`);
  const ref = join(base, "ref.db");
  await runMain(["bun", "repo-graph", "scan", root, ref]);
  const cap = await runMain(["bun", "repo-graph", "diff", db, "HEAD", "--json"]);
  console.log(`diff exit=${cap.exitCode}`);
  console.log(`stderr: ${cap.stderr.filter((l) => l.trim()).join(" | ")}`);
  if (cap.exitCode === 0) {
    const r = JSON.parse(cap.stdout.join("\n"));
    const o = new Database(db, { readonly: true }); const n = new Database(ref, { readonly: true });
    let ok = 0, bad = 0; const sample: string[] = [];
    for (const f of r.files) {
      if (f.deltaReason) continue;
      const exp = expected(o, n, resolve(root, f.path));
      if (JSON.stringify({ nodes: f.nodes, edges: f.edges }) === JSON.stringify(exp)) ok++;
      else { bad++; if (sample.length < 3) sample.push(`${f.path} got=${JSON.stringify({ nodes: f.nodes, edges: f.edges })} exp=${JSON.stringify(exp)}`); }
    }
    const last = r.files.find((f: { path: string }) => f.path === "src/f00500.ts");
    console.log(`parsed match=${ok} mismatch=${bad} ${sample.join(" ; ")}`);
    console.log(`f00500=${JSON.stringify(last)}`);
    console.log(`sample f00000=${JSON.stringify(r.files.find((f: { path: string }) => f.path === "src/f00000.ts"))}`);
    console.log(`totals=${JSON.stringify(r.totals)}`);
    o.close(); n.close();
  }
} finally {
  cleanupFixture({ base });
}
