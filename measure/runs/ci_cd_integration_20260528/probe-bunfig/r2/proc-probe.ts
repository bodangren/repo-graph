// Probes whether a scrubbed child can read the parent process environment via /proc.
// Mirrors the action: the entry process holds INPUT_GITHUB-TOKEN; runProcess scrubs the
// child env; the child then reads /proc/$PPID/environ (the parent env, unscrubbed).
import { runProcess } from "/home/daniebo/Desktop/repo-graph/.github/actions/repo-graph-action/entry.ts";

const result = await runProcess(
  "sh",
  [
    "-c",
    "tr '\\0' '\\n' < /proc/$PPID/environ | grep -c 'INPUT_GITHUB-TOKEN=proc-canary-123' || true",
  ],
  {
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    cwd: "/home/daniebo/Desktop/repo-graph/measure/runs/ci_cd_integration_20260528/probe-bunfig/r2",
  }
);
console.log("child exit: " + result.code);
console.log("parent-environ canary matches: " + result.stdout.trim());
console.log("child stderr: " + result.stderr.trim());
const own = Object.keys(process.env).filter((key) => /TOKEN/i.test(key));
console.log("parent token-like keys present in this process: " + JSON.stringify(own));
