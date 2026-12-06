/**
 * Review A probe: the entrypoint exit code for a working-directory escape.
 *
 * C1 pins exit 2 for a usage error. createRunDeps throws before runAction,
 * so the entrypoint process shows the real exit code here.
 */
import { spawnSync } from "child_process";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const dir = "/home/daniebo/.cache/repo-graph-scratch/review-a-p3/exit-probe";
mkdirSync(dir, { recursive: true });
const eventPath = join(dir, "event.json");
writeFileSync(
  eventPath,
  JSON.stringify({
    repository: { full_name: "owner/repo" },
    pull_request: {
      number: 7,
      base: { sha: "b".repeat(40) },
      head: { sha: "c".repeat(40), repo: { full_name: "owner/repo" } },
    },
  })
);

const run = spawnSync("bun", [".github/actions/repo-graph-action/entry.ts"], {
  cwd: "/home/daniebo/Desktop/repo-graph",
  env: {
    ...process.env,
    GITHUB_WORKSPACE: dir,
    GITHUB_EVENT_PATH: eventPath,
    "INPUT_WORKING-DIRECTORY": "../outside",
    "INPUT_BASE-REF": "b".repeat(40),
    GITHUB_REPOSITORY: "owner/repo",
  },
  encoding: "utf8",
});
console.log("status:", run.status);
console.log("stdout:", JSON.stringify(run.stdout.slice(0, 400)));
console.log("stderr:", JSON.stringify(run.stderr.slice(0, 600)));
