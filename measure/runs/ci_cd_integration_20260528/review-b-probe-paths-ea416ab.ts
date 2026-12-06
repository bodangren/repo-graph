/**
 * Review B Phase 2 probe — the working-directory path reaches the real CLI.
 *
 * Track: ci_cd_integration_20260528. Audited HEAD ea416ab.
 * Builds a scratch git project with a nested `apps/x` package, then runs the
 * real `repo-graph` CLI the way `runAction` calls it:
 *   scan <workingDirectory> <db>  with cwd = <workingDirectory>
 * and compares it with the `scan . <db>` form that spec.md C3 step 4 shows.
 */

import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = "/home/daniebo/Desktop/repo-graph";
const CLI = `${ROOT}/graphing-tools/repo-graph.ts`;

function runGit(args: string[], cwd: string): void {
  const p = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${p.stderr.toString()}`);
}

function runCli(args: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync([process.execPath, CLI, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, CI: "true" },
  });
  return { code: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

function countNodes(dbPath: string): number | "missing" {
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      const row = db.query("SELECT COUNT(*) AS n FROM nodes").get() as { n: number };
      return row.n;
    } finally {
      db.close();
    }
  } catch {
    return "missing";
  }
}

function projectRoot(dbPath: string): string | "missing" {
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      const row = db.query("SELECT value FROM meta WHERE key = 'project_root'").get() as
        | { value: string }
        | null;
      return row?.value ?? "none";
    } finally {
      db.close();
    }
  } catch {
    return "missing";
  }
}

const base = mkdtempSync(join(tmpdir(), "rg-review-b-p2-"));
const proj = join(base, "proj");
mkdirSync(join(proj, "apps/x/src"), { recursive: true });
writeFileSync(
  join(proj, "tsconfig.json"),
  JSON.stringify({ compilerOptions: { strict: true }, include: ["**/*.ts"] })
);
writeFileSync(join(proj, "root.ts"), "export const root = 1;\n");
writeFileSync(
  join(proj, "apps/x/tsconfig.json"),
  JSON.stringify({ compilerOptions: { strict: true }, include: ["src/**/*.ts"] })
);
writeFileSync(join(proj, "apps/x/src/a.ts"), "export const a = 1;\nexport function fa(): number { return a; }\n");
writeFileSync(join(proj, "apps/x/src/b.ts"), "import { fa } from './a';\nexport const b = fa();\n");
runGit(["init", "-q"], proj);
runGit(["config", "user.email", "probe@example.test"], proj);
runGit(["config", "user.name", "probe"], proj);
runGit(["add", "-A"], proj);
runGit(["commit", "-q", "-m", "base"], proj);

const cwd = join(proj, "apps/x");
const dbDot = join(base, "dot.db");
const dbRel = join(base, "rel.db");

const scanDot = runCli(["scan", ".", dbDot], cwd);
const scanRel = runCli(["scan", "apps/x", dbRel], cwd);

// Edit the project after the base scan, so the diff has one file to report.
writeFileSync(
  join(proj, "apps/x/src/a.ts"),
  "export const a = 1;\nexport function fa(): number { return a + 1; }\nexport const extra = 'changed';\n"
);

console.log("PROJ", proj);
console.log("SCAN_DOT_EXIT", scanDot.code);
console.log("SCAN_DOT_NODES", countNodes(dbDot));
console.log("SCAN_DOT_ROOT", projectRoot(dbDot));
console.log("SCAN_REL_EXIT", scanRel.code);
console.log("SCAN_REL_NODES", countNodes(dbRel));
console.log("SCAN_REL_ROOT", projectRoot(dbRel));
console.log("SCAN_REL_STDERR", JSON.stringify(scanRel.stderr.trim().slice(0, 300)));

for (const [name, db] of [
  ["DOT", dbDot],
  ["REL", dbRel],
] as const) {
  const diff = runCli(["diff", db, "HEAD", "--json"], cwd);
  console.log(`DIFF_${name}_EXIT`, diff.code);
  console.log(`DIFF_${name}_ERR`, JSON.stringify(diff.stderr.trim().slice(0, 200)));
  if (diff.code === 0 || diff.code === 1) {
    const parsed = JSON.parse(diff.stdout) as { totals?: unknown; files?: unknown[] };
    console.log(`DIFF_${name}_FILES`, parsed.files?.length);
    console.log(`DIFF_${name}_TOTALS`, JSON.stringify(parsed.totals));
  }
}
