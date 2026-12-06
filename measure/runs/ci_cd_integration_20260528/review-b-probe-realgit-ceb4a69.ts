/**
 * Review B Phase 2 fix-round probe — real git checkout/restore and the
 * working-directory input through the real repo-graph CLI.
 *
 * Track: ci_cd_integration_20260528. Audited HEAD ceb4a69.
 */

import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const ROOT = "/home/daniebo/Desktop/repo-graph";
const CLI = `${ROOT}/graphing-tools/repo-graph.ts`;
const { runAction } = (await import(`${ROOT}/graphing-tools/action-run.ts`)) as {
  runAction: (deps: unknown) => Promise<{ exitCode: number; failed: boolean; outputs: { impactReport: string } }>;
};
const { buildImpactReport } = (await import(`${ROOT}/graphing-tools/action-report.ts`)) as {
  buildImpactReport: (report: Record<string, unknown>) => string;
};

type CliResult = { code: number; stdout: string; stderr: string };

function runGit(args: string[], cwd: string): CliResult {
  const p = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

function runReal(argv: string[], cwd: string): CliResult {
  // The Phase 3 entrypoint resolves a relative working directory against the
  // workspace root, not the action directory.
  const absCwd = isAbsolute(cwd) ? cwd : resolve(proj, cwd);
  if (argv[0] === "git") return runGit(argv.slice(1), absCwd);
  const p = Bun.spawnSync([process.execPath, CLI, ...argv.slice(1)], {
    cwd: absCwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, CI: "true" },
  });
  return { code: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

function headSha(project: string): string {
  return runGit(["rev-parse", "HEAD"], project).stdout.trim();
}

function countNodes(dbPath: string): number | "missing" {
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      return (db.query("SELECT COUNT(*) AS n FROM nodes").get() as { n: number }).n;
    } finally {
      db.close();
    }
  } catch {
    return "missing";
  }
}

const base = mkdtempSync(join(tmpdir(), "rg-review-b-real-"));
const proj = join(base, "proj");
mkdirSync(join(proj, "apps/x/src"), { recursive: true });
writeFileSync(join(proj, "tsconfig.json"), JSON.stringify({ include: ["**/*.ts"] }));
writeFileSync(join(proj, "apps/x/tsconfig.json"), JSON.stringify({ include: ["src/**/*.ts"] }));
writeFileSync(join(proj, "apps/x/src/a.ts"), "export const a = 1;\nexport function fa(): number { return a; }\n");
runGit(["init", "-q"], proj);
runGit(["config", "user.email", "probe@example.test"], proj);
runGit(["config", "user.name", "probe"], proj);
runGit(["add", "-A"], proj);
runGit(["commit", "-q", "-m", "base"], proj);
const baseSha = headSha(proj);
writeFileSync(
  join(proj, "apps/x/src/a.ts"),
  "export const a = 1;\nexport function fa(): number { return a + 1; }\nexport const added = 'changed';\n"
);
runGit(["add", "-A"], proj);
runGit(["commit", "-q", "-m", "head"], proj);
const headCommit = headSha(proj);

function deps(workingDirectory: string, baseDbPath: string, client: {
  created: string[];
  failed?: string[];
  calls?: Array<{ argv: string[]; cwd: string; code: number; stderr: string }>;
}): Record<string, unknown> {
  return {
    env: {
      "INPUT_GITHUB-TOKEN": "token",
      "INPUT_BASE-REF": baseSha,
      "INPUT_WORKING-DIRECTORY": workingDirectory,
    },
    event: { repository: "o/r", headRepoFullName: "o/r", baseSha, headSha: headCommit },
    client: {
      async listComments() {
        return [];
      },
      async createComment(body: string) {
        client.created.push(body);
        return { id: 1, body, user: { login: "github-actions[bot]", type: "Bot" } };
      },
      async updateComment(id: number, body: string) {
        return { id, body };
      },
    },
    runCli: async (argv: string[], opts: { cwd: string }) => {
      const r = runReal(argv, opts.cwd);
      client.calls?.push({ argv, cwd: opts.cwd, code: r.code, stderr: r.stderr });
      return r;
    },
    readFile: async () => "",
    baseDbExists: false,
    baseDbPath,
    binaryPath: "bun",
    setFailed: (m: string) => client.failed?.push(m),
    writeSummary: () => {},
  };
}

// 1: working directory apps/x, cache miss.
{
  const client = { created: [] as string[], failed: [] as string[], calls: [] as Array<{ argv: string[]; cwd: string; code: number; stderr: string }> };
  const db = join(base, "apps-x.db");
  const result = await runAction(deps("apps/x", db, client));
  console.log("APPS_X_EXIT", result.exitCode);
  console.log("APPS_X_HEAD_AFTER", headSha(proj) === headCommit);
  console.log("APPS_X_BASE_NODES", countNodes(db));
  console.log("APPS_X_CREATED", client.created.length);
  console.log("APPS_X_BODY_LEN", client.created[0]?.length ?? 0);
  console.log("APPS_X_FAILED", JSON.stringify(client.failed));
  for (const c of client.calls) {
    console.log("APPS_X_CALL", JSON.stringify(c.argv), "CWD", c.cwd, "CODE", c.code, "STDERR", JSON.stringify(c.stderr.slice(0, 200)));
  }
  const diff = runGit(["diff", "-z", "--name-status", "-M", "--relative", baseSha], join(proj, "apps/x"));
  console.log("APPS_X_GIT_DIFF", JSON.stringify(diff.stdout));
}

// 2: absolute working directory.
{
  const client = { created: [] as string[] };
  const db = join(base, "abs.db");
  const result = await runAction(deps(join(proj, "apps/x"), db, client));
  console.log("ABS_EXIT", result.exitCode);
  console.log("ABS_HEAD_AFTER", headSha(proj) === headCommit);
  console.log("ABS_BASE_NODES", countNodes(db));
}

// 3: parent traversal .. fails closed (the parent is not a git work tree).
{
  const client = { created: [] as string[] };
  const db = join(base, "parent.db");
  const result = await runAction(deps("..", db, client));
  console.log("PARENT_EXIT", result.exitCode, "FAILED", result.failed);
  console.log("PARENT_HEAD_AFTER", headSha(proj) === headCommit);
}

// 4: a symlink inside the workspace that points outside it is followed.
{
  const outside = join(base, "outside");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "tsconfig.json"), JSON.stringify({ include: ["**/*.ts"] }));
  writeFileSync(join(outside, "x.ts"), "export const x = 1;\n");
  const link = join(proj, "link");
  symlinkSync(outside, link);
  const client = { created: [] as string[], failed: [] as string[], calls: [] as Array<{ argv: string[]; cwd: string; code: number; stderr: string }> };
  const db = join(base, "link.db");
  const result = await runAction(deps("link", db, client));
  console.log("LINK_EXIT", result.exitCode);
  console.log("LINK_HEAD_AFTER", headSha(proj) === headCommit);
  console.log("LINK_BASE_NODES", countNodes(db));
  console.log("LINK_FAILED", JSON.stringify(client.failed));
  for (const c of client.calls) {
    console.log("LINK_CALL", JSON.stringify(c.argv), "CWD", c.cwd, "CODE", c.code, "STDERR", JSON.stringify(c.stderr.slice(0, 200)));
  }
}
