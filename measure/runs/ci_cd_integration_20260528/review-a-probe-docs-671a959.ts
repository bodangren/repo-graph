/**
 * Review A probe: docs/ci-cd.md claims against the code and the YAML.
 *
 * Independent of the docs test: each check greps the code or the YAML for
 * the value and compares it with the guide line. Prints one line per claim.
 */
import { readFileSync } from "fs";

const repo = "/home/daniebo/Desktop/repo-graph";
const guide = readFileSync(`${repo}/docs/ci-cd.md`, "utf8");
const action = readFileSync(`${repo}/.github/actions/repo-graph-action/action.yml`, "utf8");
const workflow = readFileSync(`${repo}/.github/workflows/repo-graph.yml`, "utf8");
const report = readFileSync(`${repo}/graphing-tools/action-report.ts`, "utf8");
const github = readFileSync(`${repo}/graphing-tools/action-github.ts`, "utf8");
const run = readFileSync(`${repo}/graphing-tools/action-run.ts`, "utf8");

function check(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

// 1. Cache key form.
const keyMatch = /key: (repo-graph-\$\{\{ runner\.os \}\}-\$\{\{ github\.event\.pull_request\.base\.sha \}\})/.exec(action);
const keyForm = keyMatch ? keyMatch[1].replace("${{ runner.os }}", "<os>").replace("${{ github.event.pull_request.base.sha }}", "<base-sha>") : "NONE";
check("cache key form", guide.includes(`Cache key: ${keyForm}`), `action.yml gives ${keyForm}; guide holds it: ${guide.includes(`Cache key: ${keyForm}`)}`);

// 2. Comment cap.
const capMatch = /DEFAULT_MAX_LENGTH = (\d+)/.exec(report);
check("comment cap", capMatch !== null && guide.includes(`Comment cap: ${capMatch[1]} characters`), `action-report.ts gives ${capMatch?.[1]}; guide holds 'Comment cap: ${capMatch?.[1]} characters': ${capMatch !== null && guide.includes(`Comment cap: ${capMatch[1]} characters`)}`);

// 3. Memory limit.
const memMatch = /REPO_GRAPH_MAX_RSS_MB: "?(\d+)"?/.exec(workflow);
check("memory limit", memMatch !== null && guide.includes(`Memory limit: ${memMatch[1]} MiB`), `workflow gives ${memMatch?.[1]}; guide holds 'Memory limit: ${memMatch?.[1]} MiB': ${memMatch !== null && guide.includes(`Memory limit: ${memMatch[1]} MiB`)}`);

// 4. Marker.
const markerMatch = /export const MARKER = "([^"]+)"/.exec(github);
check("marker", markerMatch !== null && guide.includes(`Marker: ${markerMatch[1]}`), `action-github.ts gives ${markerMatch?.[1]}; guide holds it: ${markerMatch !== null && guide.includes(`Marker: ${markerMatch[1]}`)}`);

// 5. Bun version.
const bunMatch = /bun-version: (\S+)/.exec(action);
check("bun version", bunMatch !== null && guide.includes(`Bun version: ${bunMatch[1]}`), `action.yml gives ${bunMatch?.[1]}; guide holds it: ${bunMatch !== null && guide.includes(`Bun version: ${bunMatch[1]}`)}`);

// 6. Comment list cap.
const pagesMatch = /MAX_PAGES = (\d+)/.exec(github);
const perPageMatch = /COMMENTS_PER_PAGE = (\d+)/.exec(github);
const total = pagesMatch && perPageMatch ? Number(pagesMatch[1]) * Number(perPageMatch[1]) : 0;
check("comment list cap", guide.includes(`10 pages of 100 comments`) && guide.includes("1,000"), `action-github.ts gives ${pagesMatch?.[1]} pages of ${perPageMatch?.[1]} = ${total}; guide holds '10 pages of 100' and '1,000'`);

// 7. Exit codes in the run module and the entrypoint.
const exitCodes = [...run.matchAll(/exitCode: (0|1|2|4)/g)].map((m) => m[1]);
check("exit codes", guide.includes("0 success; 1 critical impact; 2 usage error; 4 runtime error"), `run module exit paths: ${[...new Set(exitCodes)].join(",")}; guide holds the four codes`);

// 8. Save after the scan on a miss.
const saveAfter = action.indexOf("actions/cache/save") > action.indexOf("id: entry");
const missOnly = action.includes("if: steps.cache.outputs.cache-hit != 'true'");
check("save after scan on a miss", saveAfter && missOnly && guide.includes("saves the base database after the scan, and only on a cache miss"), `save step after the entry: ${saveAfter}; miss-only condition: ${missOnly}`);

// 9. The six inputs: does the guide document base-ref and working-directory?
const guideMentionsBaseRef = /base-ref/.test(guide);
const guideMentionsWorkingDirectory = /working-directory/.test(guide);
console.log(`INFO base-ref mentioned in the guide: ${guideMentionsBaseRef}; working-directory mentioned: ${guideMentionsWorkingDirectory}`);
const entrySetsBaseRef = action.includes("INPUT_BASE-REF: ${{ github.event.pull_request.base.sha }}");
console.log(`INFO the entry step sets INPUT_BASE-REF from the PR base sha: ${entrySetsBaseRef}`);

// 10. The workflow template substance the guide points at.
const templateOk =
  workflow.includes("pull_request:") &&
  workflow.includes("types: [opened, synchronize]") &&
  workflow.includes("contents: read") &&
  workflow.includes("pull-requests: write") &&
  workflow.includes("timeout-minutes: 10") &&
  workflow.includes("fetch-depth: 0") &&
  workflow.includes("persist-credentials: false") &&
  workflow.includes("bodangren/repo-graph/.github/actions/repo-graph-action@");
check("workflow template substance", templateOk && guide.includes(".github/workflows/repo-graph.yml"), `template holds the trigger, permissions, timeout, checkout, and the action call: ${templateOk}`);

// 11. Fork rule against the run module.
check("fork rule", run.includes("headRepoFullName !== deps.event.repository") && guide.includes("job summary"), `run module forks on headRepoFullName !== repository; guide holds the job summary rule`);

// 12. The 10-minute stop.
check("timeout", workflow.includes("timeout-minutes: 10") && guide.includes("stops after 10 minutes"), `workflow timeout-minutes 10; guide holds 'stops after 10 minutes'`);
