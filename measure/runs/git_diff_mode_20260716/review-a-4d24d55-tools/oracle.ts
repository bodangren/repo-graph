// Review A (4d24d55) oracle: compute the expected D2 delta independently of diff.ts.
// Run: TMPDIR=<scratch> bun measure/runs/git_diff_mode_20260716/review-a-4d24d55-tools/oracle.ts
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import { readFileSync, statSync, symlinkSync, writeFileSync, existsSync, mkdtempSync, mkdirSync } from "fs";
import { join, resolve } from "path";
import { tmpdir } from "os";
import { makeDiffFixture, runMain, runFixtureGit, writeRepoFile, cleanupFixture } from "../../../../graphing-tools/diff-fixtures";

type Row = { id: string; line_start: number | null; line_end: number | null; summary: string | null; documentation: string | null; tags: string | null };

function nodes(db: Database, abs: string): Map<string, Row> {
  const rows = db.query("SELECT id, line_start, line_end, summary, documentation, tags FROM nodes WHERE file_path = ?").all(abs) as Row[];
  return new Map(rows.map((r) => [r.id, r]));
}
function edges(db: Database, abs: string): Set<string> {
  const rows = db.query("SELECT e.source, e.target, e.type, e.direction, e.weight, e.metadata FROM edges e JOIN nodes n ON n.id = e.source WHERE n.file_path = ?").all(abs) as Array<Record<string, unknown>>;
  return new Set(rows.map((r) => [r.source, r.target, r.type, r.direction, r.weight ?? 0.5, r.metadata ?? ""].join("|")));
}
function span(r: Row): number | null { return r.line_start === null || r.line_end === null ? null : r.line_end - r.line_start; }
function expected(oldDb: Database, refDb: Database, abs: string) {
  const o = nodes(oldDb, abs); const n = nodes(refDb, abs);
  let added = 0, removed = 0, changed = 0;
  for (const [id, row] of n) {
    const p = o.get(id);
    if (!p) added++;
    else if (span(p) !== span(row) || p.summary !== row.summary || p.documentation !== row.documentation || p.tags !== row.tags) changed++;
  }
  for (const id of o.keys()) if (!n.has(id)) removed++;
  const oe = edges(oldDb, abs); const ne = edges(refDb, abs);
  let ea = 0, er = 0;
  for (const k of ne) if (!oe.has(k)) ea++;
  for (const k of oe) if (!ne.has(k)) er++;
  return { nodes: { added, removed, changed }, edges: { added: ea, removed: er } };
}
function stamp(p: string) { return { sha: createHash("sha256").update(readFileSync(p)).digest("hex"), mtime: statSync(p).mtimeMs }; }

const out: string[] = [];
const fx = await makeDiffFixture();
try {
  const refPath = join(fx.base, "ref.db");
  await runMain(["bun", "repo-graph", "scan", fx.root, refPath]);
  const before = stamp(fx.dbPath);
  for (const mode of [[], ["--committed"]]) {
    const cap = await runMain(["bun", "repo-graph", "diff", fx.dbPath, "HEAD~2", ...mode, "--json"]);
    const report = JSON.parse(cap.stdout.join("\n"));
    const oldDb = new Database(fx.dbPath, { readonly: true });
    const refDb = new Database(refPath, { readonly: true });
    let mismatches = 0;
    for (const f of report.files) {
      const abs = resolve(fx.root, f.path);
      let exp: unknown;
      if (f.status === "removed") exp = { nodes: { added: 0, removed: nodes(oldDb, abs).size, changed: 0 }, edges: { added: 0, removed: edges(oldDb, abs).size } };
      else exp = expected(oldDb, refDb, abs);
      const got = { nodes: f.nodes, edges: f.edges };
      const same = JSON.stringify(got) === JSON.stringify(exp);
      if (!same) mismatches++;
      out.push(`[${mode.join(" ") || "worktree"}] ${f.path} ${f.status} got=${JSON.stringify(got)} exp=${JSON.stringify(exp)} ${same ? "OK" : "MISMATCH"}`);
    }
    out.push(`[${mode.join(" ") || "worktree"}] files=${report.files.length} mismatches=${mismatches} totals=${JSON.stringify(report.totals)} unknown=${report.unknown}`);
    oldDb.close(); refDb.close();
  }
  const after = stamp(fx.dbPath);
  out.push(`readonly sha equal=${before.sha === after.sha} mtime equal=${before.mtime === after.mtime} sidecars=${["-wal", "-shm", "-journal"].filter((s) => existsSync(fx.dbPath + s)).join(",") || "none"}`);
} finally {
  cleanupFixture(fx);
}

// Symlink and syntax-error probes.
const base = mkdtempSync(join(tmpdir(), "rg-review-a-sym-"));
try {
  const root = join(base, "repo"); mkdirSync(join(root, "src"), { recursive: true });
  writeRepoFile(root, "tsconfig.json", `{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n`);
  writeRepoFile(root, "src/real.ts", `export function real(): number {\n  return 1;\n}\n`);
  writeRepoFile(root, "src/syn.ts", `export function syn(): number {\n  return 1;\n}\n`);
  runFixtureGit(root, "init", "-q"); runFixtureGit(root, "add", "-A"); runFixtureGit(root, "commit", "-q", "-m", "c1");
  // Second commit adds the symlink-in-DB set; scan sees link.ts.
  symlinkSync("real.ts", join(root, "src/link.ts"));
  writeRepoFile(root, "src/other.ts", `export function other(): number {\n  return 2;\n}\n`);
  runFixtureGit(root, "add", "-A"); runFixtureGit(root, "commit", "-q", "-m", "c2");
  const db = join(base, "g.db");
  await runMain(["bun", "repo-graph", "scan", root, db]);
  const d = new Database(db, { readonly: true });
  out.push(`sym: DB link.ts nodes=${(d.query("SELECT COUNT(*) n FROM nodes WHERE file_path = ?").get(join(root, "src/link.ts")) as { n: number }).n}`);
  const { isFileStale } = await import("../../../../graphing-tools/meta");
  out.push(`sym: isFileStale(link.ts)=${isFileStale(d, join(root, "src/link.ts"))}`);
  d.close();
  // Working tree: add a new symlink (not in DB), break syn.ts syntax.
  symlinkSync("other.ts", join(root, "src/newlink.ts"));
  runFixtureGit(root, "add", "src/newlink.ts");
  writeFileSync(join(root, "src/syn.ts"), `export function syn(: number {\n  return ;\n`);
  const cap = await runMain(["bun", "repo-graph", "diff", db, "HEAD~1"]);
  out.push(`sym human exit=${cap.exitCode}`, ...cap.stdout.map((l) => `  out: ${l}`), ...cap.stderr.map((l) => `  err: ${l}`));
  const capj = await runMain(["bun", "repo-graph", "diff", db, "HEAD~1", "--json"]);
  out.push(`sym json: ${capj.stdout.join("")}`);
} finally {
  cleanupFixture({ base });
}
console.log(out.join("\n"));
