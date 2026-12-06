# Spec: CI/CD Integration — GitHub Action

## Overview

`repo-graph` ships a `repo-graph diff <db> <git-ref>` verb: it compares the working tree with a git ref and reports per-file counts and blast radius. This track adds a GitHub Action that runs `repo-graph scan` on each pull request, reuses the shipped diff against the base ref, and posts a Markdown dependency impact report as a PR comment. No new diff command is added: `graphing-tools/diff.ts` and `runDiff` stay untouched, and no two-database verb named `diff` is introduced.

---

## Functional Requirements

### C1 — GitHub Action Definition

A reusable composite GitHub Action in `.github/actions/repo-graph-action/`, referenced as `bodangren/repo-graph/.github/actions/repo-graph-action@<sha>`.

The action builds the binary on the runner (Path A): `oven-sh/setup-bun@v2` with `bun-version: 1.3.14` (matching `bun-types` ^1.3.14; the value moves with the lockfile), `bun install --frozen-lockfile` (cached by lockfile hash), then `bun run build`, and uses the built `bin/repo-graph` (`bin/repo-graph.exe` on Windows). The setup-bun, install, and build steps run at the action repository root with `working-directory: ${{ github.action_path }}/../../..`; the `working-directory` input applies only to the scan and the diff. A release workflow with platform assets is out of scope.

**Action inputs:**

| Input | Required | Default | Description |
|-------|----------|---------|-------------|
| `base-ref` | No | `${{ github.base_ref }}` | Base ref for the diff; the action wiring sets `INPUT_BASE-REF` from `github.event.pull_request.base.sha` (the entrypoint reads that value) |
| `working-directory` | No | `.` | Project directory to scan |
| `github-token` | No | `${{ github.token }}` | Token for the PR comment; no personal token by default |
| `comment-on-pr` | No | `true` | Whether to post a comment on the PR |
| `fail-on-impact` | No | `false` | Call `setFailed` when a critical path matches |
| `critical-paths` | No | `` (empty) | Newline or comma list of project-relative globs, matched with `globToRegexSource` |

`action-inputs.ts` reads the runner env with the hyphenated uppercase keys (`process.env['INPUT_BASE-REF']`); hyphens are preserved, so `INPUT_BASE_REF` is undefined. `critical-paths` splits on commas and newlines, trims each entry, and treats empty as no critical path. Matching normalizes `\\` to `/` and strips a leading `./`, then applies `**`, `*`, `?`, and literal segments through `globToRegexSource` (exported from `verify.ts`, or copied into `action-inputs.ts`). Add match and no-match cases.

Scan auto-discovers every `tsconfig.json` under the project, so there is no `tsconfig-path` input. `--config` stays for custom edge types.

**Action outputs:**

| Output | Description |
|--------|-------------|
| `nodes-changed` | Decimal string: added plus removed plus changed nodes; the string `unknown` when every contributing file count is null |
| `edges-changed` | Decimal string: added plus removed edges; the string `unknown` when every contributing file count is null |
| `impact-report` | The Markdown report body |

The action exits 0 on success, 1 on critical impact (through `setFailed`), 2 on a usage or missing input error, and 4 on a scan, diff, or GitHub API failure. It never reads the diff exit code 1 (the `--strict` stale-file signal) as impact. The failure mechanism is `@actions/core`: `core.setFailed(paths)` in the entrypoint (add `@actions/core` to `dependencies` and commit the updated `bun.lock`); `runAction` takes an injected `setFailed` callback so tests need no network. The entrypoint falls back to `GITHUB_BASE_REF` when `INPUT_BASE-REF` is empty. A diff JSON object without `totals` is an exit 4 with no comment.

### C2 — Dependency Impact Report

The data source is `repo-graph diff <db> <base-sha> --json`: the `totals`, `files`, `blastRadius`, and `warnings` fields of the documented JSON. The report tables use `totals.nodes.added/removed/changed` and `totals.edges.added/removed` plus `files[].nodes/edges`. The details block lists each changed file with its status and counts, capped with a truncation notice. Affected entry points are the `blastRadius[].dependents` files at `--depth 1`, grouped source and test. A modified node is a node with the same id where the line span, summary, documentation, or tags differ; edge changes count only in the edge rows. The report never claims node names: the diff JSON holds no node ids or names.

**Report format (Markdown):**
```markdown
<!-- repo-graph-impact -->
## 📊 repo-graph Impact Report

| Metric | Count |
|--------|-------|
| Nodes added | 3 |
| Nodes removed | 1 |
| Nodes changed | 1 |
| Edges added | 5 |
| Edges removed | 2 |

### 🔥 Affected Entry Points
- `src/api/router.ts`
- `src/cli.ts`

<details>
<summary>Full diff</summary>
...
</details>
```

The comment body starts with the marker `<!-- repo-graph-impact -->`. The comment is capped at 60,000 characters (under the 65,536-character comment limit); overflow becomes a truncation notice with a run-log link. A null count renders `n/a` and never enters a sum (`null + 0` would report zero changes for an unknown file); the `warnings` array is listed under the details block. The `nodes-changed` and `edges-changed` outputs use the diff `totals`, which skip null-count files. When every contributing file count is null, the report says the counts are unknown, not zero: the metric rows show `n/a` and both outputs are the string `unknown`.

Every path and every warning is neutralised before it reaches Markdown. Show a path in a code span whose delimiter run is longer than the longest backtick run in the path, padded with one space on each side when the path starts or ends with a backtick (a backslash before a backtick does not escape inside a code span). Escape every C0 and C1 control character, including CR, LF, and NUL, as a visible escape such as `\uXXXX` (or a replacement character); a lone CR never reaches the output, so it cannot split a table row. Run every text that comes from the PR author through the same neutralising function, including the diff `warnings`, so `@mentions`, `#numbers`, HTML tags, `<!--`, and link or image syntax cannot act live: outside a code span, insert a backslash before `@`, `#`, `<`, `[`, and `!`. Paths, and warnings that embed paths, use the code span form. A warning with no path in it is still passed through the same function, so its text cannot act live either.

### C3 — Workflow Template

A reusable workflow template `.github/workflows/repo-graph.yml` that consumers copy.

**Workflow triggers:**
- `pull_request` (opened, synchronize)

**Permissions, timeout, and memory:**
- `permissions: contents: read` and `pull-requests: write`.
- `timeout-minutes: 10`.
- `REPO_GRAPH_MAX_RSS_MB: 4096`; an exit 4 lands in the job summary with the memory message.
- Every `run:` step uses `shell: bash` with forward-slash relative paths; `\\` is normalized before comparisons.

**Steps:**
1. `actions/checkout` with `fetch-depth: 0` and `persist-credentials: false`.
2. Check out `github.event.pull_request.base.sha` in the same `github.workspace` (the DB stores the project root, so the base scan must run in the same path).
3. Build the binary: setup-bun, `bun install --frozen-lockfile`, and `bun run build` at the action root, keeping the binary path in a step output (the base scan needs the built binary on the runner path). The build emits `bin/repo-graph.exe` on Windows and disables bunfig autoload in the compiled binary.
4. Scan the base: `repo-graph scan . ${{ runner.temp }}/repo-graph/base.db`. Restore `actions/cache` with `path: ${{ runner.temp }}/repo-graph/base.db` and key `repo-graph-<os>-<base-sha>` before the scan to skip it. Save the DB after the scan: the save step comes after the entrypoint step that owns the scan, and it runs only on a cache miss (`if: steps.<restore id>.outputs.cache-hit != 'true'`). The cache path, the scan output, and the diff positional are the same file. On a cache miss or a first PR, always scan the base. Do not scan the PR: the shipped diff uses the DB as the base and the working tree as the new state.
5. Check out the PR head at `github.event.pull_request.head.sha`.
6. Run `repo-graph diff ${{ runner.temp }}/repo-graph/base.db <base-sha> --json`.
7. Upsert the comment with the marker (list with `per_page=100`, follow pagination, update the first match, create only when absent); set the outputs; call `setFailed` with the matched paths on a critical path.
8. Fork guard: read `github.event.pull_request.head.repo.full_name`; when it differs from `github.repository`, skip the comment, write a job summary notice, and still succeed. Never use `pull_request_target` with a PR checkout.

The entrypoint's `runAction` owns steps 2, 4, 5, 6, 7, and 8: it checks out the base SHA, scans the base on a cache miss, checks out the PR head again, diffs, upserts the comment, and applies the fork guard. The YAML owns step 1 (the `actions/checkout` of the PR head with `fetch-depth: 0`), the cache restore and save of `base.db`, the build, and the call of the entrypoint. The binary arrives through Path A on the runner. Testable logic lives in `graphing-tools/action-*.ts`; the thin entrypoint lives in `.github/actions/repo-graph-action/` and joins the `tsconfig.json` include and the lint path. The action owns steps 2 to 8 above; the workflow template owns step 1 plus the trigger, permissions, and timeout.

The entrypoint step runs with `working-directory: ${{ github.action_path }}`, so bun reads the action's own bunfig and never a pull-request bunfig. The checkout keeps no credentials (`persist-credentials: false`). The entrypoint runs the scan and diff children through a process runner that drops `INPUT_GITHUB-TOKEN`, `GITHUB_TOKEN`, and every variable whose name contains `TOKEN` from the child environment. The build adds `--no-compile-autoload-bunfig`, so the compiled scan and diff binary never loads a pull-request bunfig too.

### C4 — Documentation

Add `docs/ci-cd.md` plus a one-line pointer in `README.md`, covering:
- How to add the action to a repository.
- Install and build (setup-bun, lockfile cache, binary path).
- The cache key, the first PR, and the fork PR rule.
- How to interpret the impact report and the marker.
- How to configure `fail-on-impact` and `critical-paths`.
- Troubleshooting (exit codes, exit 4 memory stop, comment cap).

A docs contract test modeled on `diff-docs.test.ts` pins the guide.

---

## Non-Functional Requirements

- Advisory receipt, not a gate: under 2 minutes for repositories up to 5k files (recorded with the command and the number).
- The comment is idempotent through the marker: a second run on the same head produces exactly one comment with the new body.
- The action runs on `ubuntu-latest`, `windows-latest`, and `macos-latest` (one acceptance criterion per runner; Windows and macOS runs are human or later gates). Use `bin/repo-graph.exe` on Windows.
- All tests that exist before this track pass without modification (1,492 pass, 7 skip, 0 fail at 3afdbd0; `bun test` reports 0 failures).
- New modules keep at least 80% line coverage (a receipt, not a gate unless the owner adds a threshold): `bun test --coverage` records the per-file line coverage of `action-inputs.ts`, `action-report.ts`, `action-github.ts`, and `action-run.ts`.
- Tests run offline only: no network calls, no secrets; a fake GitHub client covers create, update, no match, and pagination.

---

## Acceptance Criteria

- [ ] Referenced action runs on a PR (live runner receipt — a documented later gate that needs a GitHub remote; not claimed done).
- [ ] A real comment posts, and a re-push on synchronize updates it (live runner receipt — same gate).
- [ ] Windows and macOS runs (live runner receipt — same gate).
- [x] Offline: the report body, input parsing, marker upsert, critical-path rule, fork detection, and the cache-miss path pass in `bun test` with a fake client and injected env.
- [x] `fail-on-impact: true` calls `setFailed` with the matched paths when a changed file or dependent file matches `critical-paths`.
- [x] `bun test` reports 0 failures.

---

## Out of Scope

- GitLab CI / Bitbucket Pipelines support (GitHub only for this track).
- Automatic graph.db artifact storage in GitHub Packages or external S3.
- Semantic diffing of node bodies (AST-level diff) — structural graph diff only.
- Integration with GitHub Code Scanning or SARIF output.
- A release workflow with `linux-x64`, `windows-x64`, and `darwin-arm64` assets (Path B); the action builds on the runner.
- `pull_request_target` with a PR checkout.
- A `--tsconfig <path>` scan option (a separate product change with its own Red and Green tests).
