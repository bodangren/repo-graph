/**
 * Phase 4 acceptance probe: docs/ci-cd.md claims against the code and the YAML at 17d257d.
 *
 * Read-only. Each check reads a value or a behavior from the shipped files and
 * compares it with the guide. Prints one PASS or FAIL line for each claim.
 */
import { readFileSync } from "fs";

const repo = "/home/daniebo/Desktop/repo-graph";
const read = (rel: string): string => readFileSync(`${repo}/${rel}`, "utf8");
const guide = read("docs/ci-cd.md");
const action = read(".github/actions/repo-graph-action/action.yml");
const workflow = read(".github/workflows/repo-graph.yml");
const report = read("graphing-tools/action-report.ts");
const github = read("graphing-tools/action-github.ts");
const run = read("graphing-tools/action-run.ts");
const entry = read(".github/actions/repo-graph-action/entry.ts");
const pkg = read("package.json");

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

function labeled(label: string): string {
  const lines = guide.split("\n");
  const index = lines.findIndex((line) => line.startsWith(`${label}:`));
  if (index === -1) return "";
  const parts = [lines[index].slice(label.length + 1).trim()];
  for (let i = index + 1; i < lines.length && lines[i].trim() !== ""; i += 1) parts.push(lines[i].trim());
  return parts.join(" ");
}

// 1. Cache key form, in a code span, equals the restore and the save key.
const keys = [...action.matchAll(/key: (repo-graph-\$\{\{ runner\.os \}\}-\$\{\{ github\.event\.pull_request\.base\.sha \}\})/g)].map((m) => m[1]);
const form = keys[0]?.replace("${{ runner.os }}", "<os>").replace("${{ github.event.pull_request.base.sha }}", "<base-sha>") ?? "NONE";
check("cache key", keys.length === 2 && new Set(keys).size === 1 && labeled("Cache key").includes("`" + form + "`"), `restore and save keys: ${keys.length}; form ${form}; guide holds it in a code span`);

// 2. Comment cap.
const cap = /DEFAULT_MAX_LENGTH = (\d+)/.exec(report)?.[1];
check("comment cap", cap !== undefined && labeled("Comment cap").startsWith(`${cap} characters`), `action-report.ts ${cap}; guide '${labeled("Comment cap")}'`);

// 3. Memory limit.
const mem = /REPO_GRAPH_MAX_RSS_MB: "?(\d+)"?/.exec(workflow)?.[1];
check("memory limit", mem !== undefined && labeled("Memory limit").startsWith(`${mem} MiB`), `workflow ${mem}; guide '${labeled("Memory limit")}'`);

// 4. Marker constant, in a code span.
const marker = /export const MARKER = "([^"]+)"/.exec(github)?.[1];
check("marker", marker !== undefined && labeled("Marker").includes("`" + marker + "`"), `action-github.ts ${marker}; guide '${labeled("Marker")}'`);

// 5. Bun version.
const bun = /bun-version: (\S+)/.exec(action)?.[1];
check("bun version", bun !== undefined && labeled("Bun version") === bun, `action.yml ${bun}; guide '${labeled("Bun version")}'`);

// 6. Comment list cap: 10 pages of 100, marker within the first 1,000.
const pages = Number(/MAX_PAGES = (\d+)/.exec(github)?.[1]);
const perPage = Number(/COMMENTS_PER_PAGE = (\d+)/.exec(github)?.[1]);
const listCap = labeled("Comment list cap");
check("comment list cap", pages === 10 && perPage === 100 && listCap.includes("10 pages of 100") && listCap.includes("1,000"), `code ${pages} x ${perPage}; guide '${listCap}'`);

// 7. Exit codes: run module paths and the guide list.
const exits = [...new Set([...run.matchAll(/exitCode: (0|1|2|4)/g)].map((m) => m[1]))].sort().join(",");
check("exit codes", exits.split(",").every((c) => ["0", "1", "2", "4"].includes(c)) && /0 success; 1 critical impact; 2 usage error; 4 runtime error/.test(labeled("Exit codes")), `run module exit values ${exits}; guide '${labeled("Exit codes")}'`);

// 8. Save after the entry step, on a cache miss only.
const saveIdx = action.indexOf("actions/cache/save");
const entryIdx = action.indexOf("id: entry");
const missOnly = action.includes("if: steps.cache.outputs.cache-hit != 'true'");
const flat = guide.replace(/\s+/g, " ");
check("save after scan on a miss", saveIdx > entryIdx && missOnly && flat.includes("saves the base database after the scan") && flat.includes("only on a cache miss"), `save step after entry: ${saveIdx > entryIdx}; miss-only if: ${missOnly}; guide states the miss-only save`);

// 9. Inputs and outputs: ids of action.yml all appear in code spans on the Inputs and Outputs lines.
const section = (name: string): string[] => {
  const lines = action.split("\n");
  const start = lines.findIndex((l) => l === `${name}:`);
  const ids: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i])) break;
    const m = /^ {2}([a-z-]+):\s*$/.exec(lines[i]);
    if (m) ids.push(m[1]);
  }
  return ids;
};
const inputs = section("inputs");
const outputs = section("outputs");
check("inputs ids", inputs.length === 6 && inputs.every((id) => labeled("Inputs").includes("`" + id + "`")), `action.yml ${inputs.join(",")}; Inputs line names all in code spans`);
check("outputs ids", outputs.length === 3 && outputs.every((id) => labeled("Outputs").includes("`" + id + "`")), `action.yml ${outputs.join(",")}; Outputs line names all in code spans`);

// 10. Consumer-set base-ref has no effect: the entry step sets INPUT_BASE-REF from the PR base sha and never reads inputs.base-ref.
const setsBase = action.includes("INPUT_BASE-REF: ${{ github.event.pull_request.base.sha }}");
const readsInputBase = action.includes("inputs.base-ref");
check("base-ref no effect", setsBase && !readsInputBase && /base-ref. has no effect/.test(guide), `entry sets INPUT_BASE-REF from PR base sha: ${setsBase}; action.yml reads inputs.base-ref: ${readsInputBase}`);

// 11. Workflow template substance named by the guide.
const templateOk = ["pull_request:", "types: [opened, synchronize]", "contents: read", "pull-requests: write", "timeout-minutes: 10", "fetch-depth: 0", "persist-credentials: false", "bodangren/repo-graph/.github/actions/repo-graph-action@"].every((s) => workflow.includes(s));
check("workflow template", templateOk && guide.includes(".github/workflows/repo-graph.yml") && guide.includes("The job stops after 10 minutes"), "trigger, permissions, timeout, checkout depth, no persisted credentials, action call");

// 12. Fork rule: the run module forks on a head repo that differs and writes the job summary, no comment.
check("fork rule", /headRepoFullName\s*!==\s*deps\.event\.repository/.test(run) && /Fork pull request:.*job summary.*no comment/i.test(labeled("Fork pull request").replace(/\.\s/g, ". ").replace(/^/, "Fork pull request:")), "run module forks on headRepoFullName !== repository");

// 13. Personal token never matches its own comment: the upsert needs a Bot author.
check("personal token", /\["type"\]\s*===\s*"Bot"/.test(github) && /personal token/.test(labeled("Token")) && /duplicate/.test(labeled("Token")), "action-github.ts matches author type Bot only");

// 14. Build flag, frozen install, setup-bun, exe name, cwd.
check("build flag", pkg.includes("--no-compile-autoload-bunfig") && labeled("Build flag").includes("--no-compile-autoload-bunfig"), "package.json build script and guide");
check("install and build", action.includes("oven-sh/setup-bun@v2") && action.includes("bun install --frozen-lockfile") && action.includes("bun run build") && action.includes("repo-graph.exe") && guide.includes("bun install --frozen-lockfile") && guide.includes("bin/repo-graph.exe"), "setup-bun, frozen install, build, exe name");
check("build at action root", (action.match(/working-directory: \$\{\{ github\.action_path \}\}\/\.\.\/\.\.\/\.\.$/gm) ?? []).length === 3 && /build runs at the action repository root/.test(guide.replace(/\n/g, " ")), "three steps use the action root");

// 15. Token scrub: runProcess drops every variable whose name matches /TOKEN/i.
check("token scrub", /\/TOKEN\/i/.test(entry) && guide.includes("`/TOKEN/i`") && guide.includes("`runProcess`"), "entry.ts scrubs TOKEN-named variables; guide names runProcess and /TOKEN/i");

// 16. Failure messages: the failed base checkout names the base sha; scan exit 4 on memory stop (binary smoke covers the binary side).
check("failed base checkout", /base\s+sha/i.test(labeled("Failed base checkout")) && /Checkout failed/.test(run) , "guide says the error names the base sha; run module has a checkout failure path");
check("memory stop exit 4", /exit/i.test(labeled("Memory stop")) && labeled("Memory stop").includes("code 4") && /failure\(deps, 4,\s*`Scan failed/.test(run), "scan failure exits 4 in the run module");

// 17. Critical paths: changed files and dependents both match; exit 1 via setFailed.
check("critical paths", /files/.test(run) && /dependents/.test(run) && /exitCode: 1/.test(run) && /Each failure uses exit code 1/.test(guide.replace(/\n/g, " ")), "matchedCriticalPaths reads files and blastRadius dependents");

// 18. First marker comment is updated: trimmed body starts with the marker.
check("marker update rule", /\.trim\(\)\.startsWith\(marker\)/.test(github) && /first comment whose body starts with the marker/.test(guide.replace(/\n/g, " ")), "upsert updates the first Bot comment whose trimmed body starts with the marker");

// 19. Live-claim sweep: no live claim outside the later-gate paragraph.
const liveHits = guide.split("\n").map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => /verified|tested on|windows|macos|posted|live run/i.test(l));
console.log(`INFO live-claim sweep lines: ${liveHits.map(({ n, l }) => `${n}: ${l.slice(0, 80)}`).join(" | ")}`);
check("live-claim sweep", liveHits.every(({ l }) => /bin\/repo-graph\.exe|reports no live run|stays a later gate/.test(l)), "every hit is the exe name or the later-gate wording");

// 20. Glob semantics: the guide says nothing about the `**/` reconciliation that the debt row hands to Phase 4 docs (N11).
console.log(`INFO guide mentions '**': ${guide.includes("**")}; mentions globstar or '**/': ${/globstar|\*\*\//.test(guide)}`);

console.log(failures === 0 ? "ALL PASS" : `FAILURES: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
