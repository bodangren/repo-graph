# Test Strategy: CI/CD Integration — GitHub Action

Track: `ci_cd_integration_20260528`. Lane: light. Scope: Phases 1 to 4.
Role baseline: `e92cc92` (full `e92cc92c61ef1e9bb23eff00b9adc3327616aa89`), read with `git rev-parse HEAD`.
Spec and plan were read at that baseline. Spec review round 2 passed at `b072f13`; its findings F15 to F28 are applied in `spec.md` and `plan.md`.
Anti-patterns defended: A3, A4, A5, A6, A7, A9, A10, A11. A1, A2, and A8 target the supervisor and do not apply.
`measure/anti-patterns.md` lists A1 to A10. A11 (doc-to-code drift) comes from the canonical catalog. Section 16 maps each one.
All tests are offline. No test calls the network, holds a real GitHub token, or writes inside the repository working directory. Fixtures use `mkdtempSync(join(tmpdir(), "rg-action-"))`.

The gate phase argument is the exact plan heading. Phase 1 is `Phase 1 — Action core: inputs and report`.

## 1. What the tests prove and what they do not

- The tests prove input parsing, the report text, the marker upsert, the run decisions, the action and workflow structure, and the docs pins.
- The tests do not prove a real GitHub call, a real Action runner, a real comment, or a Windows or macOS run. Only the live runner receipt R4 (section 18) proves those.
- No test spawns a real Action runner or the real `repo-graph` binary. The diff JSON is a local fixture object that matches `diff.ts` (`DiffReport`). The CLI is an injected fake that records argv, cwd, and exit codes.
- The `action.yml` and workflow checks use a test-local YAML subset parser (block mappings, block lists, scalar strings). A pass proves the file text, not that GitHub accepts the file. R4 proves acceptance.
- A composite action cannot run one caller checkout between its own steps. The action owns steps 2 to 8 of `spec.md` C3: base checkout, build, base scan, head checkout, diff, upsert, fork guard. The workflow template owns step 1 (checkout), the trigger, the permissions, and the timeout. RA-6 records this split and the contract test pins it.
- All tests fail at Red because each module or file is absent. No test passes at Red by design. Mutation receipts prove that each test fails when its covered code is broken.
- Tests that read a file (`action-contract.test.ts`, `action-docs.test.ts`) read only and never write the repository. They fail with a named missing-file error at Red.

## 2. Gate commands

`H` is the heavy wrapper: `TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "<cmd>"`.
Tests use `tmpdir()`, never a literal `/tmp`.

`FULL` is `bun test` (no path filter). Baseline at `e92cc92`, run through `H`: `1492 pass`, `7 skip`, `0 fail`, `47002 expect() calls`, 74 files, 154.43 s. The `skip` count must stay `7` (A4: no new `it.skip`).

`EXISTING_SET` is the guard against collateral change:

```
bun test graphing-tools/diff.test.ts graphing-tools/diff-cli.test.ts \
  graphing-tools/diff-classify.test.ts graphing-tools/diff-blast.test.ts \
  graphing-tools/diff-guard.test.ts graphing-tools/diff-docs.test.ts \
  graphing-tools/contract.test.ts graphing-tools/cli.test.ts \
  graphing-tools/repo-graph.test.ts graphing-tools/benchmark-cli.test.ts \
  graphing-tools/verify.test.ts graphing-tools/verify-remediation.test.ts \
  graphing-tools/verify-type-coverage.test.ts graphing-tools/include.test.ts \
  graphing-tools/paths.test.ts
```

It covers the diff JSON, the contract union, the CLI, the glob matcher, and the path rules.

| Phase | Targeted Red command (through `H`) | Green gate | Closeout gate |
|-------|------------------------------------|------------|---------------|
| 1 | `bun test graphing-tools/action-inputs.test.ts graphing-tools/action-report.test.ts` | The Red command, then `EXISTING_SET` | `FULL`; `bun run typecheck`; `bun run typecheck:compat`; `bun run lint`; `bun run generate`; commit; `bun run doctor`; mutations MU1 to MU12 |
| 2 | `bun test graphing-tools/action-github.test.ts graphing-tools/action-run.test.ts` | The Phase 1 and Phase 2 files, then `EXISTING_SET` | Same as Phase 1; mutations MU13 to MU25 |
| 3 | `bun test graphing-tools/action-contract.test.ts` | The Phase 1 to Phase 3 files, then `EXISTING_SET` | Same as Phase 1; `bun run build`; mutations MU60 to MU75 |
| 4 | `bun test graphing-tools/action-docs.test.ts` (Red first, then the docs) | `FULL` | `bun run check`; `bun test --coverage`; `git diff --exit-code measure/generated/`; receipts R1 to R3; mutations MU42 to MU44 |

A targeted run alone never closes a task. A task becomes `[x]` only after `FULL` exits `0` with `skip` equal to `7` (A5).
Every test that spawns a process sets its own time limit (Bun default is 5000 ms). This track spawns no process in `bun test`; R2 and R3 are receipts with their own timeout.

## 3. Intentionally-red aggregate suite

- From a Red commit to the Green commit of a phase, `FULL` fails. The only failing files are the new test files of that phase.
- The aggregate check at the end of each Red role runs `FULL`. Every failing test must sit in a new file of the phase. Any other failure blocks the phase.
- All new tests fail at Red because the module or file is absent. Red uses a non-literal dynamic import for each new module (`await import("./" + "action-inputs")`) and a named missing-file error for each read file. `bun run typecheck` stays green at Red.
- Tests that could pass at Red by design: none. The default case IN-2 and the zero case RP-1 also fail, because `action-inputs.ts` and `action-report.ts` do not exist.
- No test of this track stays red after its own Green. A test that cannot turn green moves to `measure/tech-debt.md` with a reason. The orchestrator records the move in `metadata.json` `deviation_notes`.
- Phase 3 Green adds `@actions/core` to `dependencies` and updates `bun.lock`. Red adds no dependency.
- No other track has a task in progress at `e92cc92`. A concurrent session can still run tests, so each Red role records the full failing file list.

## 4. phase_base_sha capture points

The orchestrator captures `phase_base_sha` with `git rev-parse HEAD`, once for each phase. The value never predates the commit that adds this file. Do not embed a SHA in this file. Do not reuse a value.

- Phase 1: capture after the strategy commit, the log commit, and the plan commit that records the evidence. Capture before the Phase 1 Red role starts.
- Phase 2: capture after the Phase 1 checkpoint commit, before the Phase 2 Red role starts.
- Phase 3: capture after the Phase 2 checkpoint commit, before the Phase 3 Red role starts.
- Phase 4: capture after the Phase 3 checkpoint commit, before the Phase 4 Red role starts.

## 5. Fixtures, mocks, and live-behavior proof

- `DiffReportJson` fixture: one object that matches the shipped diff JSON (`ref`, `committed`, `files[]`, `unknown`, `ignored`, `totals`, `blastRadius[]`, `depth`, `scope`, `warnings[]`). Fields follow `diff.ts:20-52`. The fixture lives inside `action-report.test.ts`. No database and no git call.
- Report fixture variants: zero totals; five numbered rows; a null-count file with `deltaReason: "scan-current"`; a missing `blastRadius`; a `warnings` list; a Windows path; a hostile path; and a body above 60 000 characters.
- Fake GitHub client: an in-memory comment list, recorded calls, and pages of 100. The interface is `listComments({ per_page })`, `createComment(body)`, and `updateComment(id, body)`. No network.
- Fake CLI runner: `runCli(argv, { cwd })` returns `{ code, stdout }`. It records each call. The diff call returns the fixture JSON. The scan call succeeds or fails per test.
- Injected dependencies for `runAction`: `env`, `event` (`repository`, `headRepoFullName`, `baseSha`, `headSha`), `client`, `runCli`, `readFile`, `baseDbExists`, `setFailed`, `writeSummary`, and `runUrl`. Every test builds these in memory.
- Live-behavior proof of the run module: the real `runAction`, real `buildImpactReport`, and real `upsertComment` run in process over the fake client and fake CLI. The test proves the decisions and the text, not the network.
- End-to-end proof exists only as receipt R4, a later gate. No text may claim that a test posted a comment (A6).
- No test writes to a tracked path, calls `process.chdir`, or changes `process.env` without a `finally` restore. The run module takes `env` as a value, so no `process.env` change is needed.

## 6. Resolved ambiguities

These readings are the smallest that fit `spec.md` and the shipped code. "PM" marks a choice the PM can reverse. Each row names its test.

| ID | Question | Resolution | Spec basis | Test | PM |
|----|----------|------------|------------|------|----|
| RA-1 | `action.yml` input defaults hold `${{ github.base_ref }}` and `${{ github.token }}`. A composite action default is a literal string; the runner does not evaluate it there. | The contract test pins the literal spec strings. The entrypoint also falls back to `GITHUB_BASE_REF` when `INPUT_BASE-REF` is empty, and the workflow template passes `github-token: ${{ github.token }}`. A missing token is an API failure (exit 4, RUN-10), not a usage error. | `spec.md:21-25`, `:40` | IN-2, RUN-5, RUN-10, AC-2, AC-8 | Yes |
| RA-2 | Which glob matcher, and where does it live? | Export `globToRegexSource` from `verify.ts` (additive export) and import it in `action-inputs.ts`. `verify.ts` keeps one implementation; `include.ts` is unchanged. | `spec.md:28` | IN-5, EXISTING_SET | No |
| RA-3 | Marker match rule and pagination bound. | A comment matches when its trimmed body starts with `<!-- repo-graph-impact -->` and its author type is `Bot` (a human-authored marker never matches; an id-less or non-string row is skipped). List with `per_page=100`; follow pages until a page holds fewer than 100 comments or 10 pages are read. Update the first match; create only when absent. | `spec.md:69`, `:91` | GH-1 to GH-8 | No |
| RA-4 | What is "a first PR with no base"? | Two cases. A cold cache (no base DB) runs the base scan; RUN-4 covers it. An empty `base-ref` with no `GITHUB_BASE_REF` fallback is a usage error (exit 2, no scan); RUN-5 covers it. | `spec.md:88` | RUN-4, RUN-5 | Yes |
| RA-5 | Diff exit 1 is the `--strict` stale signal. What does the action do? | The action never passes `--strict`. A diff exit 1 is a success with a warning. Any other nonzero exit or a JSON parse failure is exit 4. | `spec.md:40` | RUN-9, RUN-10 | No |
| RA-6 | The composite action cannot interleave a caller checkout. | The action owns C3 steps 2 to 8 (base checkout, build, base scan, head checkout, diff, upsert, fork guard). The workflow owns step 1 plus the trigger, permissions, timeout, and memory env. The contract test checks the order inside the action and the header in the workflow. | `spec.md:84-94` | AC-4, AC-6, AC-7 | Yes |
| RA-7 | Truncation shape at 60 000 characters. | Keep the marker, heading, metric table, and affected list. Cut detail rows. Append `_Report truncated; see the run log: <url>._` (a plain notice when `runUrl` is absent). Total length is at most 60 000. The marker stays first. | `spec.md:69` | RP-7 | No |
| RA-8 | Missing `totals` in the diff JSON. | Fail closed: `buildImpactReport` returns an error and `runAction` exits 4 with no comment. A report with no numbers is misleading. | `spec.md:44`, `:69` | RP-11, RUN-10 | Yes |
| RA-9 | YAML parsing without a new dependency. | `action-contract.test.ts` holds a test-local subset parser for block mappings, block lists, and scalar strings. It adds no dependency. | `spec.md:15`, `:94` | AC-1 to AC-12 | No |
| RA-10 | Coverage 80 percent is a receipt or a gate? | A receipt, not a gate. R1 records the per-file line coverage. The owner can add a threshold later. | `spec.md:116` | R1 | No |
| RA-11 | The 5k-file scan time and memory. | A receipt, not a unit test. R2 records the command, the wall time, the peak RSS, and the exit code against `REPO_GRAPH_MAX_RSS_MB=4096`. | `spec.md:112`, `:81` | R2 | No |
| RA-12 | `comment-on-pr: false`. | No list, create, or update call. The outputs are still set. A critical path still calls `setFailed`. | `spec.md:24`, `:91` | RUN-11 | Yes |
| RA-13 | Path display and match input. | Normalize `\` to `/` and strip a leading `./` before a match and before display. A Windows drive prefix stays. | `spec.md:28`, `:82` | IN-5, RP-8 | No |
| RA-14 | `setFailed` message on a critical match. | `repo-graph: critical impact in <n> path(s): <path>, <path>`. The entrypoint passes it to `core.setFailed`. `runAction` returns exit 1 and calls the injected callback once. | `spec.md:40`, `:127` | RUN-6, RUN-7 | Yes |

## 7. Observable pins

### 7.1 Modules and names

| Item | Pin |
|------|-----|
| `graphing-tools/action-inputs.ts` | `parseActionInputs(env: Record<string, string \| undefined>): ActionInputs`; `matchesCriticalPath(path: string, globs: string[]): boolean`; `ActionInputs` with `baseRef`, `workingDirectory`, `githubToken`, `commentOnPr`, `failOnImpact`, `criticalPaths`. A usage error is an `Error` whose message starts with `Usage:`. |
| `graphing-tools/action-report.ts` | `buildImpactReport(report: DiffReportJson, options?: { runUrl?: string; maxLength?: number }): string`; local `DiffReportJson` type; `summarizeChanges(report): { nodesChanged: string; edgesChanged: string }`. `diff.ts` stays unchanged. |
| `graphing-tools/action-github.ts` | `GitHubClient` with `listComments`, `createComment`, `updateComment`; `upsertComment(client, marker, body): Promise<"created" \| "updated">`; `MARKER = "<!-- repo-graph-impact -->"`. |
| `graphing-tools/action-run.ts` | `runAction(deps): Promise<ActionResult>`; `ActionResult` with `exitCode: 0 \| 1 \| 2 \| 4`, `outputs: { nodesChanged; edgesChanged; impactReport }`, `failed: boolean`, `summary?: string`. |
| `.github/actions/repo-graph-action/action.yml` | Composite action: six inputs, three outputs, setup-bun, install, build, base scan, head checkout, diff, comment, fork guard. |
| `.github/actions/repo-graph-action/entry.ts` | Thin entrypoint: reads the event JSON and env, builds the real client, calls `runAction`, sets outputs, calls `core.setFailed`, writes the job summary. Joins the `tsconfig.json` include and the lint path. |
| `.github/workflows/repo-graph.yml` | Reusable workflow template: trigger, permissions, timeout, memory env, checkout with `fetch-depth: 0`, one call to the action. |
| `docs/ci-cd.md` | The guide. `README.md` holds a one-line pointer. |

Red reaches each new module through a non-literal dynamic import. Red reads each file with a named missing-file error. Red type-imports nothing from the new modules.

### 7.2 Inputs and outputs

| Item | Pin |
|------|-----|
| Env keys | `INPUT_BASE-REF`, `INPUT_WORKING-DIRECTORY`, `INPUT_GITHUB-TOKEN`, `INPUT_COMMENT-ON-PR`, `INPUT_FAIL-ON-IMPACT`, `INPUT_CRITICAL-PATHS`. Hyphens stay. `INPUT_BASE_REF` is not read. |
| Defaults | `baseRef` `""` (then `GITHUB_BASE_REF` fallback); `workingDirectory` `"."`; `githubToken` `""`; `commentOnPr` `true`; `failOnImpact` `false`; `criticalPaths` `[]`. |
| Booleans | `true` and `false`, trimmed and case-insensitive. Any other value is a usage error. |
| `critical-paths` | Split on commas and newlines. Trim each entry. Drop empty entries. Preserve order. Empty means no critical path. |
| Matcher | `globToRegexSource` semantics: `**` any text, `*` any text except `/`, `?` one character except `/`, other characters literal. Anchored to the whole path. |
| Outputs | `nodes-changed`: decimal string of `totals.nodes.added + removed + changed`. `edges-changed`: decimal string of `totals.edges.added + removed`. `impact-report`: the report body. Null file counts are skipped. |
| Exits | `0` success; `1` critical impact through `setFailed`; `2` usage error; `4` scan, diff, or API failure. |

### 7.3 Report text

| Item | Pin |
|------|-----|
| First line | `<!-- repo-graph-impact -->` |
| Heading | `## 📊 repo-graph Impact Report` |
| Table | `\| Metric \| Count \|` then `Nodes added`, `Nodes removed`, `Nodes changed`, `Edges added`, `Edges removed`, in this order. Values are integers from `totals`, or `n/a` when absent. A file count never enters these rows. |
| Null file count | `n/a` in the file row. Never added to another number. The file row stays with its `deltaReason`. |
| Affected | `### 🔥 Affected Entry Points`, one bullet per `blastRadius[].dependents` file, source group before test group, each path in a code span. No section when `blastRadius` is absent or empty. |
| Details | `<details>` then `<summary>Full diff</summary>`, one row per changed file with status and counts, then the `warnings` list, then `</details>`. |
| Paths | Forward slashes. Windows `\` becomes `/`. A leading `./` is stripped. |
| Escaping | Show a path in a code span whose delimiter run is longer than the longest backtick run in the path, padded with one space each side when the path starts or ends with a backtick (a backslash never escapes inside a code span). Escape every C0 and C1 control character (CR, LF, NUL) as a visible escape such as `\uXXXX`. Outside a code span, neutralise `@`, `#`, `<`, `[`, `!` with a backslash; run warnings through the same function. |
| Cap | `maxLength` default 60 000. Above it, the detail rows are cut and the notice of RA-7 is appended. |

### 7.4 `action.yml` and workflow pins

| Item | Pin |
|------|-----|
| Inputs (action.yml) | Six names from `spec.md:21-25`, `required: false`, with the literal defaults from the spec. |
| Outputs (action.yml) | `nodes-changed`, `edges-changed`, `impact-report`, each with a `value:` expression from the steps that run the entrypoint. |
| Composite order | setup-bun (`bun-version: 1.3.14`) and `bun install --frozen-lockfile` and `bun run build` at `${{ github.action_path }}/../../..`; then the base DB cache restore with key `repo-graph-${{ runner.os }}-${{ github.event.pull_request.base.sha }}` and the cache save; then one call of the entrypoint, which owns the base checkout, the cache-miss scan, the head checkout, the diff, and the comment. The build runs before the entrypoint call with one binary path in a step output. |
| DB path | `${{ runner.temp }}/repo-graph/base.db` is the cache `path:`, the scan output, and the diff positional. |
| Workflow header | `on.pull_request.types: [opened, synchronize]`; `permissions: { contents: read, pull-requests: write }`; `timeout-minutes: 10`; `REPO_GRAPH_MAX_RSS_MB: "4096"`. |
| Workflow body | `actions/checkout` with `fetch-depth: 0`; one call to the action; no `pull_request_target`; no `secrets.`. |
| Windows | `bin/repo-graph.exe` on Windows. Every `run:` uses `shell: bash`. |

### 7.5 Upsert pins

| Item | Pin |
|------|-----|
| List | One call for each page with `per_page: 100`. Follow the next page up to 10 pages. |
| Match | Trimmed body starts with `<!-- repo-graph-impact -->`. |
| Hit | Update the first match with the new body. No create. |
| Miss | One create with the new body. |
| Duplicate markers | Update only the first. |

## 8. Phase 1 — Action core: inputs and report

Risk: `medium` (a wrong number or a null summed to zero misleads every reader; the report is the product).
Security: applies in part (report escaping of scanned file paths; no shell, no token). UX/API: applies (the report format). Adversarial: waived by the PM light lane. Browser: waived.

| ID | File | Asserts | Red now | Falsified by |
|----|------|---------|---------|--------------|
| IN-1 | action-inputs.test.ts | All six env keys map to `ActionInputs` with the exact fields. A present `working-directory` value wins over the default. | fails (module absent) | MU8: a default wins over a set value. |
| IN-2 | action-inputs.test.ts | Defaults with an empty env: `baseRef ""`, `workingDirectory "."`, `githubToken ""`, `commentOnPr true`, `failOnImpact false`, `criticalPaths []`. `GITHUB_BASE_REF=main` fills `baseRef`. | fails | MU8: `commentOnPr` defaults false. |
| IN-3 | action-inputs.test.ts | `true`/`false` parse; case and padding are ignored; `yes` and `1` are usage errors (message starts `Usage:`); an empty string and an absent key use the default. | fails | MU8: a boolean is not parsed strictly. |
| IN-4 | action-inputs.test.ts | `a.ts,b.ts\nc.ts` gives `["a.ts","b.ts","c.ts"]`; `" , \n "` gives `[]`; order is kept. | fails | MU7: newline is not a separator. |
| IN-5 | action-inputs.test.ts | Match cases: `src/**/*.ts` matches `src/a.ts` and `src/x/y.ts`; `*.ts` does not match `src/a.ts`; `src/?.ts` matches `src/a.ts` but not `src/ab.ts`; `a[1].ts` is literal; `src\\api\\router.ts` matches `src/api/router.ts`; `./src/a.ts` matches `src/a.ts`. No-match cases: `src/a.js`, `web/src/a.ts`. | fails | MU5: `*` matches `/`; MU10: `\\` is not normalized. |
| IN-6 | action-inputs.test.ts | `INPUT_BASE-REF=main` is read. `INPUT_BASE_REF=dev` alone leaves `baseRef ""` (proves the hyphen is preserved). | fails | MU6: reads `INPUT_BASE_REF`. |
| IN-7 | action-inputs.test.ts | An invalid non-empty boolean (`yes`, `1`) is a usage error whose message starts `Usage:`. | fails | MU8: no usage validation. |
| RP-1 | action-report.test.ts | Zero totals: the first characters are the marker, then the heading, then the five rows with `0`. | fails (module absent) | MU3: the marker is not first. |
| RP-2 | action-report.test.ts | The five rows equal `totals.nodes.added/removed/changed` and `totals.edges.added/removed` (labeled integers parsed from the rows, A3). | fails | MU2: rows are summed from `files`. |
| RP-3 | action-report.test.ts | Details list each changed file with its status and counts; order follows `files[]`; a truncation notice appears when the rows exceed the budget. | fails | MU2: file rows are dropped. |
| RP-4 | action-report.test.ts | A file with `nodes: {null,null,null}` and `deltaReason: "scan-current"` renders `n/a` in every cell, stays in the file list, and adds nothing to the totals rows. | fails | MU1: null is summed as 0. |
| RP-5 | action-report.test.ts | A missing `blastRadius` gives no affected section. A present one lists `dependents` at depth 1, source before test, each in a code span. | fails | MU2: a test dependent is shown as source. |
| RP-6 | action-report.test.ts | `warnings` lines appear inside the details block, after the file rows, in order. | fails | MU2: warnings are dropped. |
| RP-7 | action-report.test.ts | A fixture above 60 000 characters gives a body of at most 60 000; the marker stays first; the truncation notice with the run URL appears; the heading and metric table stay. | fails | MU4: no cap or no notice. |
| RP-8 | action-report.test.ts | `src\\api\\router.ts` renders `src/api/router.ts`. A Windows drive path keeps its prefix and uses `/`. | fails | MU11: a raw backslash is shown. |
| RP-9 | action-report.test.ts | Hostile paths keep the table structure and render inert: `a\|b.ts`, backtick runs (`a`b.ts`, `a``b.ts`, a leading and a trailing backtick), `a<b>.ts`, `@org/team.md`, `<!--x.md`, `[l](u).md`, `![i](u).md`, `#1.md`, a lone CR, and a path with a newline. The unescaped or single-backtick form is absent. | fails | MU9: a pipe breaks the row; MU52: a single-backtick delimiter closes the span early. |
| RP-10 | action-report.test.ts | Two calls on one fixture give equal bytes. `Date.now` and `Math.random` are not used (static check after comment stripping). | fails | MU12: a timestamp in the body. |
| RP-11 | action-report.test.ts | A report with no `totals` returns an error (RA-8); the body is not built. | fails | MU1: a missing total renders 0. |
| RP-12 | action-report.test.ts | Warnings are neutralised: a warning with `@org/team`, `</details>`, `![i](url)`, `[l](url)`, `#123`, and a marker line renders no live mention, tag, link, image, heading, or marker. The raw warning text is absent. | fails | MU45: warnings print raw. |
| RP-13 | action-report.test.ts | Control characters are neutralised: a lone CR, CRLF, NUL, and other C0/C1 characters render as visible escapes (for example `\u000d`) and never split a row. | fails | MU46: a lone CR splits the row. |
| RP-14 | action-report.test.ts | The details block renders: a blank line after `</summary>`, then a header row and a delimiter row, then the file rows. | fails | MU47: no blank line, header, or delimiter row. |
| RP-15 | action-report.test.ts | All-null counts read unknown, not zero: the metric rows show `n/a`, and `nodes-changed` and `edges-changed` are the string `unknown`. | fails | MU1: null is summed as 0; MU48: unknown renders as 0. |
| RP-16 | action-report.test.ts | The affected list has no duplicate entries: shared dependents appear once, source group before test group. | fails | MU49: duplicates are listed. |
| RP-17 | action-report.test.ts | Exact cap boundary and arithmetic: a body of exactly 60000 is untouched; 60001 gets the notice and the result is at most 60000 characters including the notice; at least one detail row remains. | fails | MU50: `<=` becomes `<`; MU51: `available` replaces the row budget. |

Mutation receipts (Green runs each once, then reverts; `git diff` must be empty after each revert; the log records the failing IDs):
MU1 sum null counts as 0 (RP-4, RP-11, RP-15 fail). MU2 build the rows from `files` and drop warnings (RP-2, RP-3, RP-5, RP-6 fail). MU3 put the heading before the marker (RP-1 fails). MU4 skip the cap (RP-7 fails). MU5 let `*` match `/` (IN-5 fails). MU6 read `INPUT_BASE_REF` (IN-6 fails). MU7 split on commas only (IN-4 fails). MU8 default `commentOnPr` false and skip validation (IN-2, IN-3, IN-7 fail). MU9 leave `|` unescaped (RP-9 fails). MU10 skip the `\\` to `/` normalization before the match (IN-5 fails). MU11 display the raw backslash path (RP-8 fails). MU12 add `Date.now()` to the body (RP-10 fails). MU45 print warnings raw (RP-12 fails). MU46 leave a lone CR and C0/C1 controls raw (RP-13 fails). MU47 drop the blank line, header row, or delimiter row (RP-14 fails). MU48 render `unknown` as 0 (RP-15 fails). MU49 skip affected-list dedup (RP-16 fails). MU50 change `<=` to `<` at the complete-length check (RP-17 fails). MU51 use the full `maxLength` as the row budget (RP-17 loses its rows). MU52 use a single-backtick delimiter for every path (RP-9 fails on a backtick path).

### 8.1 Phase 1 fix round (report neutralisation)

Round 1 reviews found blockers in the report text path (Review A B1, Review B F1 to F3, Review C N1, N2). The fix round rewrites RP-9 and adds RP-12 (warnings neutralised), RP-13 (CR and control characters), RP-14 (details block renders: blank line after the summary, a header and delimiter row), RP-15 (all-null counts read unknown, not zero; outputs are the string `unknown`), RP-16 (no duplicate affected entries), and RP-17 (exact cap boundary and arithmetic) with falsifiers MU45 to MU52. Spec C2 carries the corrected code-span rule, the control-escape rule, the warning neutralisation rule, and the `unknown` outputs.

### 8.2 Phase 1 fix round 2 (leading-star matcher, warning pipe, notice separation)

Round 2 re-reviews at 5371133 failed all three lanes on one blocker: the fix-round DP matcher never seeds position 0 for the `star` token, so `*.ts` misses `a.ts` and `**/*.ts` misses a root-level file (Review A N3, Review B F11, Review C C1; the MU5 survivor and the star-seed control both survive). Review C adds C2 (a warning with a pipe becomes a details-table row) and C3 (the truncation notice joins the last warning bullet). The fix round adds IN-8, RP-18, and RP-19 with no change to any existing assertion.

| ID | File | Asserts | Red now | Falsified by |
|----|------|---------|---------|--------------|
| IN-8 | action-inputs.test.ts | Leading-star exact pairs (positive: `*.ts` vs `a.ts`, `*.tsx` vs `App.tsx`, `*.md` vs `readme.md`, `*/router.ts` vs `src/router.ts`, `**/*.ts` vs `a.ts`, `**/*.ts` vs `src/deep/a.ts`, `src/**` vs `src/a.ts`; negative: `*.ts` vs `src/a.ts`, `*/router.ts` vs `a/b/router.ts`, `*.ts` vs `a.tsx`) plus a differential property: an independent naive recursive matcher in the test file (star holds any text except `/`, globstar holds any text, `?` holds one character except `/`, `**/` is an optional directory prefix; both sides normalized per spec) compared against `matchesCriticalPath` over thousands of pattern/path combinations, deterministic, under 2 seconds. | fails | star seed removed (IN-8 fails); MU5: `*` matches `/` (IN-5 fails, IN-8 fires). |
| RP-18 | action-report.test.ts | A warning with a pipe keeps the details table at five columns: `Diff stale file src/a\|b.ts` renders as a code span with an escaped pipe, `Diff stale file a\|b.ts` renders escaped outside a span; every `|` line between the details header and `</details>` splits on unescaped pipes into exactly the header column count, and no warning line holds a raw pipe. | fails | pipe escape dropped (RP-18 fails). |
| RP-19 | action-report.test.ts | The truncation notice sits on its own paragraph: a blank line separates it from the last row or bullet, in a rows-at-cap body and in a warnings-only body. | fails | blank line dropped (RP-19 fails). |

Proof ran against a spec-conformant reference in scratch (star seeded, warning pipe escaped, blank line before the notice): all 27 pass. The same tests against the committed code fail only IN-8, RP-18, and RP-19. Reference mutations: removing the star seed fails IN-8; MU5 (star matches `/`) fails IN-5 (and IN-8); dropping the pipe escape fails RP-18; dropping the blank line fails RP-19; no survivors. Pinned choices: pipes escape as `\|` in both warning shapes; the notice is preceded by exactly one blank line; the naive matcher covers only spec-pinned normalization (leading `./`, backslash) and spec-pinned tokens (`**`, `*`, `?`, literals).

## 9. Phase 2 — Comment upsert and run logic

Risk: `high` (a token, a fork PR, a duplicate comment, and a wrong failure decision touch every consumer repository).
Security: applies (token use, fork guard, comment body escaping, no network in tests, no secret in the body). UX/API: applies (the Action interface, the exit codes, the outputs). Adversarial: waived by the PM light lane. Browser: waived.

| ID | File | Asserts | Red now | Falsified by |
|----|------|---------|---------|--------------|
| GH-1 | action-github.test.ts | `upsertComment` lists with `per_page: 100`; a fake with two pages is read to the last page; the call count equals the page count. | fails (module absent) | MU13: one page only. |
| GH-2 | action-github.test.ts | Marker on page 1: one `updateComment` with the new body, zero `createComment`. Returns `updated`. | fails | MU14: create always. |
| GH-3 | action-github.test.ts | Marker on page 2: update the page 2 id. | fails | MU13: page 2 is not read. |
| GH-4 | action-github.test.ts | No marker: one `createComment` with the body. Returns `created`. | fails | MU14: no create. |
| GH-5 | action-github.test.ts | A body that holds the marker after other text does not match. A body that starts with the marker after leading whitespace matches. | fails | MU15: a substring match anywhere. |
| GH-6 | action-github.test.ts | Two marker comments: update the first in list order, zero create. | fails | MU15: update the last. |
| RUN-1 | action-run.test.ts | Same-repo head: the scan, diff, and upsert calls happen in order; outputs equal the fixture totals; exit 0. | fails (module absent) | MU13: the comment call is skipped. |
| RUN-2 | action-run.test.ts | Fork head (`headRepoFullName !== repository`): zero client calls, a job summary notice, exit 0. | fails | MU16: the fork check is inverted. |
| RUN-3 | action-run.test.ts | `baseDbExists` true: no scan call; the diff call runs with the DB path. | fails | MU17: scan always. |
| RUN-4 | action-run.test.ts | `baseDbExists` false: the scan call runs before the diff call, in the working directory. | fails | MU18: no scan. |
| RUN-5 | action-run.test.ts | An empty base ref with no `GITHUB_BASE_REF`, a whitespace-only ref, or a ref that starts with `-`: exit 2, no scan, no client call. | fails | MU18: a scan with no base. |
| RUN-6 | action-run.test.ts | A changed file matches `critical-paths`: `setFailed` is called once with the message of RA-14, exit 1. | fails | MU19: no `setFailed`. |
| RUN-7 | action-run.test.ts | A dependent file from `blastRadius` matches: `setFailed` is called. | fails | MU19: changed files only. |
| RUN-8 | action-run.test.ts | No critical match: `setFailed` is not called, exit 0. | fails | MU19: `setFailed` on any change. |
| RUN-9 | action-run.test.ts | Diff exit 1 (`--strict` stale signal): no `setFailed`, no exit 4, warning kept in the report. | fails | MU21: exit 1 counts as impact. |
| RUN-10 | action-run.test.ts | Scan exit 4, diff exit 4, and an API failure each give exit 4, no comment, and one `setFailed` with the failure message. | fails | MU24: a failure is swallowed. |
| RUN-11 | action-run.test.ts | `comment-on-pr: false`: zero client calls; outputs still set; a critical match still calls `setFailed`. | fails | MU22: a comment posts. |
| RUN-12 | action-run.test.ts | `working-directory: "apps/x"`: the scan and diff calls receive that cwd; the build is not a run call. | fails | MU23: the cwd is ignored. |
| OUT-1 | action-run.test.ts | `nodes-changed` equals the labeled sum of `totals.nodes` as a decimal string; a null file count is skipped. | fails | MU20: null counts as 0. |
| OUT-2 | action-run.test.ts | `edges-changed` equals the labeled sum of `totals.edges` as a decimal string. | fails | MU20: a wrong field. |
| OUT-3 | action-run.test.ts | `impact-report` equals `buildImpactReport(...)`; zero totals give `"0"`. | fails | MU25: a body before the cap. |

Mutation receipts: MU13 ignore pagination (GH-1, GH-3, RUN-1 fail). MU14 create always (GH-2, GH-4 fail). MU15 match the marker anywhere (GH-5, GH-6 fail). MU16 invert the fork check (RUN-2 fails). MU17 scan always (RUN-3 fails). MU18 never scan (RUN-4, RUN-5 fail). MU19 call `setFailed` on any change or never (RUN-6, RUN-7, RUN-8 fail). MU20 sum a null count or read the wrong field (OUT-1, OUT-2 fail). MU21 read diff exit 1 as impact (RUN-9 fails). MU22 comment when `comment-on-pr` is false (RUN-11 fails). MU23 ignore `working-directory` (RUN-12 fails). MU24 drop a failure exit (RUN-10 fails). MU25 output the body before the cap (OUT-3 fails on a large fixture).

## 9.1 Phase 2 fix round

Why: all three Phase 2 reviews failed at `ea416ab`: A F1 and B F1 and C C1 (the scan doubles the working directory), A F2 (no base checkout and head restore in `runAction`), B F2 (no author identity on the upsert), B F3 (a throwing summary write rejects), B F4 (an id-less row reaches `updateComment`), C C2 (the fork summary lacks the report), C C3 (the failure text drops the CLI stderr).
Risk stays `high`. Security and UX/API apply as in section 9. Adversarial and browser stay waived.

| ID | File | Asserts | Red now (ea416ab Green) | Falsified by |
|----|------|---------|------------------------|--------------|
| GH-7 | action-github.test.ts | Only `user?.type === "Bot"` rows match the marker: a human marker first is skipped for a later bot marker; a human-only marker creates; a userless marker row creates. | fails (body-only match) | MU30 |
| GH-8 | action-github.test.ts | A row with a missing or non-numeric id, or a non-string body, is skipped and never passed to `updateComment`; the valid bot marker still updates; an id-less-only marker creates. | fails (id trusted) | MU31 |
| RUN-12 rewritten | action-run.test.ts | One permitted rewrite of the old RUN-12 (it pinned the doubled `apps/x` target; reviews A F1, B F1, C C1 prove the real CLI resolves the path twice): the scan argv is `[binary, "scan", ".", db]` with every CLI cwd equal to the working directory; no argv element holds the working directory; no build call. | fails (doubled target) | MU26 |
| RUN-13 | action-run.test.ts | Cache-miss order is base checkout, scan, head checkout, diff: exact argv arrays `["git", "checkout", "--detach", baseSha]`, `[binary, "scan", ".", db]`, `["git", "checkout", "--detach", headSha]`, `[binary, "diff", db, baseRef, "--json"]`. A failing base checkout is exit 4 with no scan. A scan exit or throw still restores the head in a `finally` and the run still reports the scan failure. | fails (no checkout calls) | MU27, MU28, MU29 |
| RUN-14 | action-run.test.ts | Event SHAs must match `/^[0-9a-f]{7,40}$/i`: a missing, malformed, or dash-led base or head SHA is exit 2 with zero CLI calls and zero client calls. A 7-character SHA and an uppercase 40-character SHA pass. | fails (no validation) | MU35 |
| RUN-15 | action-run.test.ts | The fork summary and `result.summary` equal the notice plus `"\n\n"` plus the full `buildImpactReport` body. A fork cache miss still scans and diffs with zero client calls so the summary carries the report. | fails (notice only) | MU32 |
| RUN-16 | action-run.test.ts | The scan and diff failure text carries the trimmed CLI stderr with every C0/C1 control character escaped as `\uXXXX`, cut at 2000 characters, falling back to stdout when stderr is empty. | fails (stderr dropped) | MU33 |
| RUN-17 | action-run.test.ts | A throwing `writeSummary` does not reject `runAction`: the fork run still reports exit 0 with outputs and summary. | fails (rejects) | MU34 |

Fixture changes forced by the spec change: `sameRepoEvent` SHAs become 40-hex (`base-sha` and `head-sha` fail the new rule); the RUN-4 diff assertion reads the hex base; GH-2, GH-3, GH-5 (whitespace case), GH-6, and GH-1 (cap case) marker fixtures gain the bot `user`. `user` stays optional in the test-local `GhComment` so a malformed row is representable, and the match rule reads `user?.type`. RUN-1 gains a bot-update integration case and RUN-14 an accept case for short and uppercase SHAs; both pass before and after (compatibility controls, recorded in the Red log).

Mutation receipts (each run on the reference, then reverted; no survivors): MU26 doubled scan target (RUN-12 fails). MU27 missing base checkout (RUN-1, RUN-4, RUN-12, RUN-13, RUN-15 fail). MU28 swapped checkout order (RUN-1, RUN-4, RUN-12, RUN-13, RUN-15 fail). MU29 restore only on success (RUN-13 fails). MU30 no author check (GH-7 fails). MU31 undefined id through (GH-8 fails). MU32 summary without report (RUN-15, RUN-17 fail). MU33 stdout-only failure text (RUN-16 fails). MU34 `writeSummary` throw propagates (RUN-17 fails). MU35 accept any SHA (RUN-14 fails).

Numbering record: MU26 to MU35 here collided with the Phase 3 labels MU26 to MU41 in section 10, so section 10 now uses MU60 to MU75 (mapping table at the end of section 10). The fix round keeps MU26 and up per the round brief.

## 10. Phase 3 — Packaging: action, workflow, and wiring

Risk: `high`. CI security covers token permissions, a fork checkout, shell injection, a floating Bun version, and a cache path mismatch.
Security: applies (permissions, no `pull_request_target`, no secrets, shell quoting of inputs, pinned Bun). UX/API: applies (the Action inputs and outputs, the CLI-less interface). Adversarial: waived by the PM light lane. Browser: waived.

| ID | File | Asserts | Red now | Falsified by |
|----|------|---------|---------|--------------|
| AC-1 | action-contract.test.ts | `action.yml` exists at the pinned path; `name` and `description` are non-empty; `runs.using` is `composite`. | fails (file absent) | MU60: a Docker action. |
| AC-2 | action-contract.test.ts | The six input ids exist with `required: false` and the literal defaults. | fails | MU61: a missing input. |
| AC-3 | action-contract.test.ts | The three output ids exist, each with a `value:`. | fails | MU62: a missing output. |
| AC-4 | action-contract.test.ts | The composite steps hold `oven-sh/setup-bun` with `bun-version: 1.3.14`, then `bun install --frozen-lockfile`, then `bun run build`, then the cache restore and save, then one call of the entrypoint. The build index is below the entrypoint-call index. One step output holds the binary path. | fails | MU63: no pin; MU64: build after the entrypoint call. |
| AC-5 | action-contract.test.ts | The setup-bun, install, and build steps hold `working-directory: ${{ github.action_path }}/../../..`. The entrypoint receives the `working-directory` input as an `INPUT_WORKING-DIRECTORY` env value; no `run:` step scans or diffs. | fails | MU65: the build uses the project dir. |
| AC-6 | action-contract.test.ts | The cache `path:` is `${{ runner.temp }}/repo-graph/base.db`, the same base-db path the entrypoint scans and diffs (three-way string equality across the cache step and the entrypoint call). The cache key holds the base sha and `runner.os`. | fails | MU66: one path differs. |
| AC-7 | action-contract.test.ts | The workflow holds `pull_request` with `opened` and `synchronize`, no other trigger; `permissions` has exactly `contents: read` and `pull-requests: write`; `timeout-minutes: 10`; `REPO_GRAPH_MAX_RSS_MB: "4096"`. | fails (file absent) | MU67: `write-all`; MU68: no timeout. |
| AC-8 | action-contract.test.ts | The workflow holds no `pull_request_target`, no `secrets.`, and one `uses:` of the action. It passes `github-token: ${{ github.token }}`. The action holds the fork guard (event head repo compared with `github.repository`). | fails | MU69: `pull_request_target`; MU70: no fork guard; MU71: `secrets.GITHUB_TOKEN`. |
| AC-9 | action-contract.test.ts | The action or entrypoint names `bin/repo-graph.exe` for Windows; every `run:` holds `shell: bash`; no `run:` script interpolates `${{ inputs.* }}` or `${{ github.event.pull_request.title }}` (inputs reach the entrypoint as `INPUT_*` env). | fails | MU72: a PowerShell step or an input interpolated into a `run:`. |
| AC-10 | action-contract.test.ts | The cap constant is 60 000 in `action-report.ts`; the workflow and action hold no second, different cap. | fails | MU73: a second cap. |
| AC-11 | action-contract.test.ts | `tsconfig.json` `include` holds the entrypoint path; `package.json` `lint` covers it; the entrypoint imports the run module by a relative path that resolves. | fails | MU74: the entrypoint is left out. |
| AC-12 | action-contract.test.ts | `package.json` `dependencies` holds `@actions/core`; `bun.lock` names it; the entrypoint imports `@actions/core`. | fails | MU75: the dependency is dev-only. |

Mutation receipts: MU60 turn the action into a Docker action (AC-1 fails). MU61 drop an input (AC-2 fails). MU62 drop an output (AC-3 fails). MU63 remove the `bun-version` pin (AC-4 fails). MU64 move the build after the entrypoint call (AC-4 fails). MU65 build in the project dir (AC-5 fails). MU66 change the cache path only (AC-6 fails). MU67 set `permissions: write-all` (AC-7 fails). MU68 drop the timeout (AC-7 fails). MU69 use `pull_request_target` (AC-8 fails). MU70 drop the fork guard (AC-8 fails). MU71 read `secrets.GITHUB_TOKEN` (AC-8 fails). MU72 replace a `shell: bash` step with PowerShell, or interpolate `${{ inputs.working-directory }}` into a `run:` (AC-9 fails). MU73 add a second cap of 50 000 (AC-10 fails). MU74 remove the entrypoint from `tsconfig.json` (AC-11 fails). MU75 move `@actions/core` to `devDependencies` and drop it from the lock (AC-12 fails).

Renumbering record: the Phase 2 fix round took MU26 to MU35, which collided with the original Phase 3 labels MU26 to MU41. Phase 3 now uses MU60 to MU75 (MU60 and up sits above MU42 to MU44 for Phase 4 and MU45 to MU52 for the Phase 1 fix round). The mapping is old to new in order:

| Old | New | Old | New |
|-----|-----|-----|-----|
| MU26 | MU60 | MU34 | MU68 |
| MU27 | MU61 | MU35 | MU69 |
| MU28 | MU62 | MU36 | MU70 |
| MU29 | MU63 | MU37 | MU71 |
| MU30 | MU64 | MU38 | MU72 |
| MU31 | MU65 | MU39 | MU73 |
| MU32 | MU66 | MU40 | MU74 |
| MU33 | MU67 | MU41 | MU75 |

### 10.1 Phase 3 fix round (cache order, token isolation, and entrypoint failure paths)

Why: all three Phase 3 reviews failed at `801726a`. Review A F1 and Review C F1 and Review B F2 pin the cache save before the entrypoint that creates `base.db`; Review B F1 (blocker) proves a pull-request `bunfig.toml` preload runs with the token in the entry process and in the compiled binary child. Six more findings cover the untested `runProcess` (A F2), the Windows binary name (A F3), the missing top-level catch (A F4, C F6, B F5), the double escape (C F3), the `mapComment` id coercion (A F6), and the action and workflow text (C F2, C F4). Risk stays `high`. Security and UX/API apply as in section 10.

Two existing assertions are rewritten, and each rewrite is the only permitted change: AC-4 now pins the save after the entrypoint (old AC-4 pinned the wrong order; reviews A F1, B F2, C F1), and EN-7 now pins the raw failure message with the escaped summary text (old EN-7 pinned the double escape; Review C F3). EN-2 stays unchanged because it pins `escapeCoreText` alone, not the double escape.

| ID | File | Asserts | Red now (801726a Green) | Falsified by |
|----|------|---------|------------------------|--------------|
| AC-13 | action-contract.test.ts | The cache restore step holds an `id`; the cache save step holds `if: steps.<restore id>.outputs.cache-hit != 'true'` and runs only on a cache miss. | fails (no condition) | MU82 |
| AC-14 | action-contract.test.ts | The entrypoint step holds `working-directory: ${{ github.action_path }}`, so bun reads the action bunfig and not the pull-request tree. | fails (no cwd) | MU83 |
| AC-15 | action-contract.test.ts | The workflow checkout holds `persist-credentials: false`, so the pull-request tree holds no token in `.git/config`. | fails (no pin) | MU85 |
| AC-16 | action-contract.test.ts | The build step names a `runner.os`/`RUNNER_OS` condition and the `.exe` name, so the Windows `REPO_GRAPH_BINARY` is right. | fails (no `.exe`) | MU86 |
| AC-17 | action-contract.test.ts | A workflow comment block says to replace `<sha>`, a comment names the fork note, and `github-token: ${{ github.token }}` stays. | fails (no comments) | MU-AC17 |
| AC-18 | action-contract.test.ts | The `nodes-changed` and `edges-changed` descriptions name the `unknown` sentinel; the `github-token` description names the default workflow token and that a personal token never matches its own comment. | fails (text) | MU-AC18 |
| AC-19 | action-contract.test.ts | The `package.json` build script holds `--no-compile-autoload-bunfig`, the chosen compiled-binary mitigation. | fails (no flag) | MU90 |
| EN-10 | action-contract.test.ts | The exported `runProcess(command, args, options)` returns the exit code, stdout, and stderr of a real child (exit 3). | fails (not exported) | MU91 |
| EN-11 | action-contract.test.ts | `runProcess` gives the child no `INPUT_GITHUB-TOKEN`, `GITHUB_TOKEN`, or `*TOKEN*` variable, and keeps `PATH`, `HOME`, `REPO_GRAPH_MAX_RSS_MB`, and other non-secret variables; a real child prints its env. | fails (not exported) | MU84 |
| EN-12 | action-contract.test.ts | The exported `main` catches every throw and reports the cause through `setFailed` with no raw stack: event path unset exits 2, a missing event file exits 2, invalid event JSON exits 4, and `working-directory: ../outside` exits 2. | fails (no export, no catch) | MU87 (code) |
| EN-13 | action-contract.test.ts | A comment with a missing or non-numeric id maps to a non-finite id; the run module skips it and updates the valid id 42, never id 0. | fails (coerced to 0) | MU89 |
| EN-14 | action-contract.test.ts | The real `core.setFailed` receives the raw text, so the raw annotation line holds `%0A` once and never `%250A`; the summary keeps the neutralised text. | fails (`%250A`) | MU88 (code) |

Proof: a spec-conformant reference in scratch passes 36 of 36. The committed tree fails only AC-4, AC-13 to AC-19, EN-7, and EN-10 to EN-14 (22 pass, 14 fail). The bunfig probe on pinned bun 1.3.14: an interpreted `bun` and the default compiled binary both run a pull-request `preload` from the cwd, and a binary built with `--no-compile-autoload-bunfig` runs none.

Mutation receipts (each on the reference, then reverted; no survivors): MU81 save before entry (AC-4 fails). MU82 no cache-miss condition (AC-13 fails). MU83 no entry cwd (AC-14 fails). MU84 token kept in the child env (EN-11 fails). MU85 `persist-credentials: true` (AC-15 fails). MU86 no `.exe` path (AC-16 fails). MU87 no top-level catch (EN-12 fails). MU88 double escape (EN-7, EN-14 fail). MU89 id coerced to 0 (EN-13 fails). MU90 the bunfig mitigation is removed (AC-19 fails). MU91 `runProcess` drops stdout and stderr (EN-10 fails, and EN-11 fires). MU-AC17 removes the workflow comment block (AC-17 fails). MU-AC18 removes the `unknown` sentinel from the `nodes-changed` description (AC-18 fails).

Phase 3 Red brief notes. The entrypoint must resolve the working directory relative to the repo root: a relative scan or diff target is resolved against `path.resolve(inputs.workingDirectory)` (or the equivalent of the repo root), never against the action directory, and the contract test pins the resolved form. The entrypoint must use `core.setFailed`-style escaping: CR becomes `%0D`, LF becomes `%0A`, and `::` sequences in a matched path are escaped or split before any `setFailed` or summary write, so a hostile path cannot inject a workflow command. The entrypoint passes the base sha as `INPUT_BASE-REF` (PA2), so the diff positional equals the checked-out base sha rather than a branch name. The entrypoint's real `RunDeps` shape is: `runCli` dispatches `git`, `bun`, and the built binary and returns `{ code, stdout, stderr }`; the GitHub client (over `fetch` or the built-in client) authenticates with the token from the environment and maps each comment to `{ id, body, user: { login, type } }`, paging with `per_page: 100`; the file writer and the summary writer are injected; `setFailed` applies core-style escaping to CR, LF, and `::` (A-F7). On failure the entrypoint writes the `setFailed` text to `GITHUB_STEP_SUMMARY` as well, because `runAction`'s `failure()` writes no summary (C5). The token input default stays `${{ github.token }}`: only a Bot-authored comment matches, so the docs tell the user to keep the default workflow token — a personal token (type `User`) never matches its own comment (B-F6, A-F5; enforced in the Phase 4 docs). The Phase 4 docs state that `fetch-depth: 0` is required and show what a failed base checkout looks like (C6).

## 11. Phase 4 — Docs, receipts, and gates

Risk: `medium`. The guide is the only user path. Wrong values break a reader's setup. The receipts run a real build and a 5k-file scan.
Security: applies in part (no token or secret in the guide; no unsafe shell copy). UX/API: applies (the guide and the CLI-less Action interface). Adversarial: waived by the PM light lane. Browser: waived.

| ID | File | Asserts | Red now | Falsified by |
|----|------|---------|---------|--------------|
| DOC-1 | action-docs.test.ts | `docs/ci-cd.md` exists and holds anchored sections for: add the action, install and build, the cache key and first PR and fork rule, the report and marker, `fail-on-impact` and `critical-paths`, and troubleshooting (exits 0, 1, 2, 4; the exit 4 memory stop; the comment cap). Each section has at least one anchored line. | fails (file absent) | MU42: a section is removed. |
| DOC-2 | action-docs.test.ts | `README.md` holds exactly one line that starts with a pointer to `docs/ci-cd.md`. | fails | MU42: the pointer is removed. |
| DOC-3 | action-docs.test.ts | Doc values equal the code: `bun-version` from `action.yml`; the marker from `action-github.ts`; `60000` from `action-report.ts`; `4096` and the cache key form from the action. The test parses the labeled values (A3, A11). | fails | MU43: a doc value differs from the code. |
| DOC-4 | action-docs.test.ts | The guide makes no live claim: no "verified on Windows", no "runs in 2 minutes", no "posted on PR" without the later-gate wording. A named later-gate paragraph holds `later gate`. | fails | MU44: a live claim is added. |
| DOC-5 | action-docs.test.ts | The guide holds a security-posture section that names the trusted same-repo `pull_request` posture and the true token residual: the child holds no token variable, but injected child code can read the parent process environment through `/proc` on Linux, so the token is not isolated from a same-repo pull request; it names `core.fsmonitor` and `GIT_CONFIG_GLOBAL`, `persist-credentials: false`, and the `--no-compile-autoload-bunfig` build flag; the guide never says pull-request code cannot execute and never claims no token is reachable. | fails | MU92: the section is removed; MU97: the overstated sentence returns; MU98: the fsmonitor mention is dropped. |
| DOC-6 | action-docs.test.ts | The guide tells the reader to pin the action reference by sha and says a floating tag can move (B-F3); it names the default workflow token as the only safe token, because a personal token creates a duplicate comment on every run (B-F6, A-F5). | fails | MU93: the sha-pin advice is removed. |

Mutation receipts: MU42 remove the cache and fork section and the README pointer (DOC-1, DOC-2 fail). MU43 change `4096` to `8192` in the guide (DOC-3 fails). MU44 add "Verified on Windows and macOS" to the guide (DOC-4 fails). MU92 remove the security-posture section (DOC-5 fails). MU93 remove the sha-pin advice (DOC-6 fails).

### 11.1 Phase 4 fix round (token residual, render safety, inputs and outputs, repair clauses)

Why: all three Phase 4 reviews at `671a959` failed two lanes. Review B F9 (blocker) proves the `no token is reachable` residual sentence overstated: a scrubbed child reads the parent environment through `/proc` on Linux. Review C F1 (blocker) proves three labeled values render invisible in GFM. Review A F1 and Review C F2 note the missing inputs and outputs reference, and Review C F4 notes the missing repair clauses. The round rewrites two assertions, and each rewrite is the only permitted change: DOC-5 no longer pins `no token`, and DOC-3 reads the Marker and the Cache key from inside a code span. The round adds DOC-7 to DOC-9 with falsifiers MU97 to MU103. MU97 is the next free id after MU96.

| ID | File | Asserts | Red now (671a959 Green) | Falsified by |
|----|------|---------|--------------------------|--------------|
| DOC-7 | action-docs.test.ts | Every labeled value that holds an angle bracket sits inside a backtick code span (`Action reference`, `Cache key`, `Marker`); the visible guide (fenced blocks and code spans removed) holds no raw HTML-like tag or comment. | fails (raw brackets) | MU99 |
| DOC-8 | action-docs.test.ts | The guide names every input id and every output id of `action.yml`, parsed from the file (six inputs, three outputs), each inside a code span; one line holds `base-ref` and `no effect`. | fails (no ids) | MU100, MU101 |
| DOC-9 | action-docs.test.ts | The memory-stop entry names `REPO_GRAPH_MAX_RSS_MB` and a repair verb (`raise` or `narrow`); the failed-base-checkout entry names `base sha`, `before the scan`, and `fetch-depth: 0`. | fails (no repair) | MU102, MU103 |

Mutation receipts (each on the reference, then reverted; no survivors): MU97 restore the overstated `no token is reachable` sentence (DOC-5 fails). MU98 drop the `core.fsmonitor` mention (DOC-5 fails). MU99 unwrap the cache key code span (DOC-3 and DOC-7 fail). MU100 drop the `` `working-directory` `` id (DOC-8 fails). MU101 remove the consumer-set `base-ref` sentence (DOC-8 fails). MU102 remove the memory-stop repair verb (DOC-9 fails). MU103 remove `fetch-depth: 0` from the failed-base-checkout entry (DOC-9 fails).

The residual bullet of the Phase 4 Red brief notes below is superseded by the DOC-5 row above (Review B F9). ASD-STE100 line splits (Review C F3), DOC-4 tightening, and the blank-body weak spots (Review A F2) go to tech-debt, not to this round.

Phase 4 Red brief notes. The docs test and the guide must cover the items below. Each item names the fact to state, not the wording.

- The guide must not claim that pull-request code never executes. It states the trusted same-repo `pull_request` posture: a same-repo branch can read the token, and a fork cannot.
- The compiled scan and diff children autoload a pull-request `.env` from their working directory (B-F8). A `.env` can set `GIT_CONFIG_GLOBAL` to a committed config whose `core.fsmonitor` hook git then runs, or set `GIT_DIR`, `GIT_WORK_TREE`, or `REPO_GRAPH_MAX_RSS_MB`. No token is reachable, because `runProcess` drops every variable that matches `/TOKEN/i`; the child is credential-less. The guide states this residual plainly and names the safe child cwd as the robust later fix.
- The checkout holds `persist-credentials: false`, so the pull-request tree holds no token in `.git/config`.
- The build uses `--no-compile-autoload-bunfig`, so the compiled binary runs no pull-request `bunfig.toml` preload.
- `fetch-depth: 0` is required. The guide states what a failed base checkout looks like (C6): the checkout error names the base sha, and the run stops before the scan.
- Use the default workflow token only. A personal token has user type `User` and never matches its own Bot comment, so each run creates a new comment (B-F6, A-F5).
- The action reference is a floating tag today. The guide recommends a sha pin (B-F3) and says a floating tag can move.
- The cache key form is `repo-graph-<os>-<base-sha>`. The cache saves after the scan and only on a miss, so a cache hit skips the base checkout and the base scan.
- The comment upsert stops after 10 pages of 100 comments, so the marker must sit within the first 1,000 comments. A marker past that cap gives a duplicate comment.
- A fork pull request gets the report in the job summary and no comment, because its read-only token cannot write to the base repo.
- The exit codes are 0 for success, 1 for `fail-on-impact`, 2 for a usage error, and 4 for a runtime error or the memory stop. The guide states the memory stop and the `REPO_GRAPH_MAX_RSS_MB` limit.
- The live runner receipt (R4) stays a later gate. The guide holds the later-gate wording and no live claim.

Receipts (commands, not tests). Run through `H`. Record the exit code and output in the role log.

| ID | Pass condition |
|----|----------------|
| R1 | `bun test --coverage` records per-file line coverage for `action-inputs.ts`, `action-report.ts`, `action-github.ts`, and `action-run.ts`. Each file is at least 80 percent (advisory receipt, RA-10). |
| R2 | Build a 5 000-file synthetic project with a throwaway generator under `/home/daniebo/.cache/repo-graph-scratch/` (not `/tmp`, not the repo). Run `repo-graph scan <fixture> <db>` with `REPO_GRAPH_MAX_RSS_MB=4096`. Record the generator command, the scan command, the wall time, the peak RSS, and the exit code. Exit 0 and under 2 minutes are advisory. This is a receipt, not a unit test (RA-11). |
| R3 | `bun run build`; `bin/repo-graph --version` prints `0.1.0`; a scan of a small temp project exits 0; a diff against a small temp git repository exits 0 with JSON. Record the binary path, mtime, and sha256. |
| R4 | Live runner receipt gate. Open later gate. Section 18 lists the steps. Not claimed done. |

## 12. Architecture guardrails and changed-contract risks

- `graphing-tools/diff.ts` and `runDiff` stay untouched. The diff JSON is the contract. `EXISTING_SET` guards it. A need to change `diff.ts` stops the phase and goes to the orchestrator.
- `contract.ts` gains no subcommand and no new exit code. `ExitCode` stays `{ Success: 0, NotFound: 1, Ambiguous: 2, Misuse: 3, RuntimeError: 4 }`. The action maps its own failures to 4 and does not reuse `ExitCode.Misuse`.
- `verify.ts` gains one export: `globToRegexSource`. Red imports it with `import type` or a dynamic import. `include.ts` is unchanged. `EXISTING_SET` runs the verify tests.
- `@actions/core` is a new runtime dependency at Phase 3 Green. `bun.lock` changes. The track commits both. `node_modules/@actions` is absent at Red.
- The entrypoint joins `tsconfig.json` `include` and the lint path. The eslint boundaries plugin needs an element type for `.github/actions/**` (or an ignore). AC-11 pins the wiring. `bun run typecheck` must cover the entrypoint.
- `package.json` `lint` currently is `eslint graphing-tools/`. Green extends it to the entrypoint directory and keeps the boundaries rules.
- `bin/` stays ignored. No binary is committed.
- New public names: the six inputs, the three outputs, `REPO_GRAPH_MAX_RSS_MB` in the workflow, and the `<!-- repo-graph-impact -->` marker. The docs match the code (A11).
- The comment body neutralises scanned text. A file path can hold `|`, a backtick, `<`, `>`, `@`, `#`, `[`, `!`, or a control character. Paths render in code spans with a longer delimiter run; controls render as visible escapes; `@`, `#`, `<`, `[`, `!` outside code spans take a backslash; warnings run through the same function. RP-9, RP-12, and RP-13 pin the neutralisation.
- The action never interpolates a PR title or a branch name into a shell command. The base and head SHAs come from the trusted `github.event` context and are quoted. A fork PR changes only `head.repo.full_name`; the guard reads it before a checkout of untrusted code.
- The workflow uses `pull_request`, not `pull_request_target`. A PR checkout under `pull_request_target` would expose the token. AC-8 and the security review check this.
- `bun run generate` runs before each phase commit. `generated_at` changes every run, so judge by moved paths (A10).
- The audit script `measure/doctor.sh` Check 5 needs the refreshed `measure/generated/` facts.

## 13. Adversarial and boundary cases (input for the later gate)

The PM light lane waives the adversarial-testing role. These rows stay in the strategy as the boundary list for the security review and for a later round.

| ID | Case | Expected result | Covered by |
|----|------|-----------------|------------|
| B-1 | A file path with `|`, a backtick, `<`, `>`, `@`, `#`, `[`, `!`, or a control character | The table and details stay valid and render inert (longer delimiter run, visible control escapes, backslash neutralisation); the raw text is escaped | RP-9, RP-12, RP-13 |
| B-2 | A 200 000-character body | At most 60 000 characters; the marker and table stay | RP-7 |
| B-3 | A comment list of 1 000+ comments | Ten pages read at most; the first marker updated | GH-1 |
| B-4 | Two comments with the marker | One update of the first; no create | GH-6 |
| B-5 | A fork PR with a critical path | No comment; job summary; `setFailed` still runs | RUN-2, RUN-6 |
| B-6 | A base checkout with a path outside the workspace | The DB path stays under `runner.temp`; the scan uses the project dir | AC-6 |
| B-7 | A PR title with `$(...)`, a quote, or a newline | The title never reaches a `run:`; the entrypoint reads the event JSON | AC-8, AC-9 |
| B-8 | A workflow that holds a secret | AC-8 fails on `secrets.` | AC-8 |
| B-9 | A `base-ref` that is empty, holds whitespace, or starts with `-` | A usage error (exit 2), no git call | RUN-5 |
| B-10 | A diff JSON with `totals` absent | Exit 4, no comment | RP-11, RUN-10 |
| B-11 | A cache hit with a stale DB | The action skips the scan by design; the later gate records the risk | R4 |
| B-12 | A Windows runner | `bin/repo-graph.exe`; `shell: bash`; forward slashes | AC-9, R4 |

## 14. Risk and review summary

| Phase | Risk | Security | UX/API | Adversarial | Browser |
|-------|------|----------|--------|-------------|---------|
| 1 | medium | applies in part (report escaping) | applies (report format) | waived (light lane) | waived (light lane) |
| 2 | high | applies (token, fork, comment body) | applies (Action interface) | waived (light lane) | waived (light lane) |
| 3 | high | applies (permissions, fork checkout, shell injection, pinned Bun) | applies (inputs and outputs) | waived (light lane) | waived (light lane) |
| 4 | medium | applies in part (no secret in docs) | applies (docs) | waived (light lane) | waived (light lane) |

## 15. Plan amendments owed

The strategy role edits `plan.md` only for its own evidence line. The orchestrator applies these edits. If an edit stays undone, this file records the decision.

| ID | Edit | Due before |
|----|------|------------|
| P1 | Mark the strategy task `[x]` with `Evidence: measure/tracks/ci_cd_integration_20260528/test-strategy.md; measure/runs/ci_cd_integration_20260528/strategy-e92cc92.log; commit <sha>`. | Phase 1 closeout |
| P2 | Phase 1 Red: name `graphing-tools/action-inputs.test.ts` and `graphing-tools/action-report.test.ts`; add IN-1 to IN-7 and RP-1 to RP-11 with mutations MU1 to MU12. | Phase 1 Red |
| P3 | Phase 2 Red: name `graphing-tools/action-github.test.ts` and `graphing-tools/action-run.test.ts`; add GH-1 to GH-8, RUN-1 to RUN-17, and OUT-1 to OUT-3 with mutations MU13 to MU25 and MU26 to MU35. | Phase 2 Red |
| P4 | Phase 3 Red: name `graphing-tools/action-contract.test.ts`; add AC-1 to AC-12 with mutations MU60 to MU75; name the action and workflow paths. | Phase 3 Red |
| P5 | Phase 4 Red: name `graphing-tools/action-docs.test.ts`; add DOC-1 to DOC-4 and receipts R1 to R4 with mutations MU42 to MU44. | Phase 4 |
| P6 | `spec.md` C1 and C3: state the `GITHUB_BASE_REF` fallback (RA-1), the base-DB existence rule (RA-4), the diff exit 1 rule (RA-5), the action and workflow split (RA-6), and the missing-`totals` failure (RA-8). | Phase 2 Red (advisory) |

## 16. Anti-pattern coverage per phase

| Anti-pattern | Phase 1 | Phase 2 | Phase 3 | Phase 4 |
|--------------|---------|---------|---------|---------|
| A1 substring supervisor | n/a | n/a | n/a | n/a |
| A2 consent-blind publish | n/a | n/a | n/a | n/a |
| A3 digit-only count | IN-1 to IN-7 read named env keys. RP-2 parses labeled table rows into integers. | OUT-1 to OUT-3 parse labeled decimal outputs; no bare digit search. | AC tests parse named YAML keys and scalar values. | DOC-3 parses labeled doc values. |
| A4 vacuous pass | IN-2 and RP-1 are controls; mutations MU1, MU3, MU8 prove them. | GH-4 is the create control; MU13 to MU25 prove each decision. | AC-1 is the file control; MU60 to MU75 prove each check. | DOC-1 to DOC-4 fail on a removed or changed line; MU42 to MU44 prove them. |
| A5 false claim | No claim of a run before R4. | The Red log lists the real failing IDs. | The Red log lists the real failing IDs. | A task is `[x]` only after `FULL` exits 0 with `skip` 7. |
| A6 registry overstatement | `tracks.md` is not edited by this role. | No text claims a real comment. | No text claims the Action ran. | DOC-4 forbids a live claim. |
| A7 over-broad filter | Input and row parses use named keys. | The upsert match uses the exact marker prefix, not a bare word. | YAML checks use anchored block keys. | DOC lines use anchored patterns, not a bare English word. |
| A8 legacy marker | n/a | n/a | n/a | n/a |
| A9 archived path | Fixtures use `tmpdir()`. | Same. | The contract test reads `.github/` and `package.json`, not `measure/tracks/`. | The docs test reads `docs/` and `README.md`; it survives the archive move. |
| A10 generated drift | `bun run generate` before each commit. | Same. | Same; the new files move `architecture.json`. | `git diff --exit-code measure/generated/`. |
| A11 doc-to-code drift | The matcher and defaults are pinned to the code names. | The marker constant is pinned once. | AC-10 and AC-12 compare the action and the package to the code constants. | DOC-3 compares each doc value to the code. |

## 17. Artifact tests, live-behavior tests, and receipts

| Kind | Tests | What a pass proves |
|------|-------|--------------------|
| Live behavior (in process) | IN-1 to IN-7, RP-1 to RP-11, GH-1 to GH-8, RUN-1 to RUN-17, OUT-1 to OUT-3 | The real modules parse, render, upsert through the fake client, and decide, with no network. |
| Static or artifact | AC-1 to AC-12, DOC-1 to DOC-6 | A file holds a structure or an anchored line. A pass does not prove that GitHub accepts the file or that a user follows the guide. Mutations MU60 to MU75, MU42 to MU44, and MU92 to MU93 give the proof. |
| Control | IN-2, RP-1, GH-4, AC-1 | The fixture or file holds its preconditions. |
| Receipt | R1 to R4, MU1 to MU44 | A recorded command result. A receipt does not run in `bun test`. |

## 18. Live runner receipt gate (later gate)

This gate needs a GitHub remote. It stays open. Nothing in this track claims it done. The plan holds it as a `[b]` line with `deferred:pm` until the PM provides a remote.

Exact steps:

1. Create or name a test repository with `master` and a feature branch. Add `.github/workflows/repo-graph.yml` from the template.
2. Reference the action as `bodangren/repo-graph/.github/actions/repo-graph-action@<sha>` with the committed head sha.
3. Set `critical-paths` to a file that the PR changes. Set `fail-on-impact: true` for one run.
4. Open a pull request. Confirm one comment with the marker and the metric table. Record the run URL and the head sha.
5. Push a new commit to the PR. Confirm the job runs on `synchronize`, updates the same comment, and creates no second comment.
6. Open a PR from a fork. Confirm the job succeeds, posts no comment, and writes the job summary notice.
7. Confirm the `fail-on-impact` run fails the job and names the matched paths.
8. Repeat steps 4 and 5 on `windows-latest` and `macos-latest`.
9. Record each run URL, the runner, the head sha, the comment id, and the result in `plan.md` and `verify-notes.md`.

A failure at any step goes back to Green with the run URL. The gate is not part of `bun test` and is not part of a phase closeout.

## 19. Falsification summary

Every test in sections 8 to 11 names its falsifying condition, directly or through the mutation set of its phase. The controls (IN-2, RP-1, GH-4, AC-1) get their proof from mutations MU8, MU3, MU14, and MU60. A test without a falsifying condition is a defect of this strategy and goes back to the Strategy role.

The tests prove the offline behavior and the file structure. R4 alone proves the live behavior. No phase closeout claims R4.
