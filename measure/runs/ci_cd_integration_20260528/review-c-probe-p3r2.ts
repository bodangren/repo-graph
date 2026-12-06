/**
 * Review C re-review probe for the Phase 3 fix round (audited HEAD 70d15b7).
 * Checks the user-facing text of the fixed entrypoint paths:
 *  1. setFailed passes the raw message to the callback and escapes only the summary.
 *  2. A GitHub API failure message as the user reads it (checks the prefix shape).
 *  3. The working-directory escape message.
 * Run from the repo root: bun measure/runs/ci_cd_integration_20260528/review-c-probe-p3r2.ts
 */
import { createRunDeps } from "../../../.github/actions/repo-graph-action/entry";
import { runAction } from "../../../graphing-tools/action-run";

const baseEvent = {
  repository: { full_name: "owner/repo" },
  pull_request: {
    number: 7,
    base: { sha: "b".repeat(40) },
    head: { sha: "c".repeat(40), repo: { full_name: "owner/repo" } },
  },
};

function deps(overrides: Record<string, unknown> = {}) {
  const failures: string[] = [];
  const summaries: string[] = [];
  const built = createRunDeps({
    env: {
      "INPUT_BASE-REF": "b".repeat(40),
      GITHUB_REPOSITORY: "owner/repo",
      "INPUT_GITHUB-TOKEN": "token-value",
      GITHUB_STEP_SUMMARY: "/runner/summary.md",
      REPO_GRAPH_BASE_DB: "/nonexistent/base.db",
      REPO_GRAPH_BINARY: "/bin/repo-graph",
    },
    event: baseEvent,
    exec: async () => ({
      code: 0,
      stdout: JSON.stringify({
        totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
        files: [],
        blastRadius: [],
        warnings: [],
      }),
      stderr: "",
    }),
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    append: (_path: string, text: string) => {
      summaries.push(text);
    },
    setFailed: (message: string) => {
      failures.push(message);
    },
    repoRoot: "/workspace/project",
    ...overrides,
  });
  return { built, failures, summaries };
}

// 1. setFailed: raw to the callback, escaped to the summary.
{
  const { built, failures, summaries } = deps();
  built.setFailed("first\nsecond::x");
  console.log("PROBE1 callback-raw:", JSON.stringify(failures[0]));
  console.log("PROBE1 summary-escaped:", JSON.stringify(summaries[0]));
}

// 2. API failure message shape through runAction (comment-on-pr true, same repo).
{
  const { built, failures } = deps();
  const result = await runAction(built);
  console.log("PROBE2 exit:", result.exitCode);
  console.log("PROBE2 setFailed:", JSON.stringify(failures[0]));
}

// 3. working-directory escape message.
{
  try {
    createRunDeps({
      env: { "INPUT_WORKING-DIRECTORY": "../outside" },
      event: baseEvent,
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => [] }),
      append: () => undefined,
      setFailed: () => undefined,
      repoRoot: "/workspace/project",
    });
    console.log("PROBE3 no throw (unexpected)");
  } catch (error) {
    console.log("PROBE3 throw:", JSON.stringify((error as Error).message));
  }
}
