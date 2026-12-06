# Spec Review: ci_cd_integration_20260528

Author model: opencode-go/muse-spark-1.3-contributor#high

Date: 2026-12-05

Reviewer: spec-review round 1 at f86eabf (`measure/runs/ci_cd_integration_20260528/spec-review-f86eabf.json` and `.log`; status fail with blockers F1 to F5 and nonblocking F6 to F14).

Author Response: all five blockers are accepted and fixed by this edit pass. The track now reuses the shipped `repo-graph diff <db> <git-ref>` verb (Option A) instead of a colliding two-database command, builds the binary on the runner with setup-bun plus `bun install --frozen-lockfile` plus `bun run build` (Path A), scans the base commit in the same workspace with a sha-keyed cache, guards fork PRs with a read-only skip plus job summary, and tests offline with an injected GitHub client. The nine nonblocking findings are accepted into spec.md, plan.md, and the tech-debt flow: no `tsconfig-path` input, shipped-data report tables, named inputs and exit codes, subdirectory action with tsconfig and lint wiring, timeout plus memory guard plus comment cap, the `<!-- repo-graph-impact -->` upsert rule, four Red/Green phases, the current 1,492-test count, and `docs/ci-cd.md` with a docs contract test. The live-runner criteria move to one documented later gate named 'live runner receipt'; nothing live is claimed done.

Accepted Risks: the base-scan cost on the first PR of a large repo (mitigated by the sha-keyed cache and the advisory time receipt); Windows path drift in the thin entrypoint (covered by forward-slash rules, `\\` normalization, and the Windows human gate); the 60,000-character comment cap hiding detail (the truncation notice links the run log).

## What this track proposes

The track adds a GitHub Action that runs repo-graph on each pull request, compares the pull request graph with the base branch graph, and posts a Markdown dependency impact report as a pull request comment. The action takes `base-ref`, `working-directory`, `github-token`, `comment-on-pr`, `fail-on-impact`, and `critical-paths` inputs, and it outputs decimal `nodes-changed` and `edges-changed` plus the report body. The report builder (`graphing-tools/action-report.ts`) consumes the shipped diff JSON; the Action logic (`graphing-tools/action-run.ts`) runs with an injected GitHub client, so tests need no network. The plan runs four light-lane phases: action core, comment upsert, packaging, docs and gates.

## How the current system works, per this spec

Per this spec, repo-graph scans a project into graph.db with auto-discovered tsconfigs, and the shipped `repo-graph diff <db> <git-ref>` compares the working tree with a git ref and reports per-file counts and blast radius as JSON (`totals`, `files`, `blastRadius`, `warnings`) with exits 0, 1, 2, or 4. The suite last closed with 1,492 pass, 7 skip, and 0 fail. The binary builds locally with `bun run build` into the ignored `bin/`; the repository has no `.github` directory and no release artifact, so the Action builds on the runner.

## Round 2 amendments

Round 2 (spec-review-b072f13, 0 blockers, gate PASS) added fourteen nonblocking findings; all are applied. F15: `action-run.test.ts` joins Phase 2 Red with the fork, skip, cache-hit, cache-miss, `setFailed`, and no-match cases. F16: Phase 1 Red lists the input and report cases. F17: the build runs at `${{ github.action_path }}/../../..`, checked by the contract test. F18: the 'Nodes changed' row and file-path example. F19: null renders `n/a`, warnings listed, outputs use diff `totals`, cases in Phase 1 Red. F20: `globToRegexSource` with token, normalization, and split rules, cases in Phase 1 Red. F21: base DB `${{ runner.temp }}/repo-graph/base.db`, triple-match contract check. F22: Option 1, `@actions/core` plus an injected `setFailed` callback (with `bun.lock` updated at Green). F23: coverage receipt for the four action modules. F24: `bun-version: 1.3.14`, contract-checked. F25: checkout at `github.event.pull_request.head.sha`. F26: hyphenated `INPUT_*` read form. F27: build step before the base scan with one binary path, contract-checked. F28: local `DiffReportJson` in `action-report.ts`, `diff.ts` unchanged.

## Findings

- F1 [Blocker, fixed]: the two-database `repo-graph diff <base.db> <pr.db>` is gone. Spec C3 and the plan reuse the shipped verb (Option A); `diff.ts` and `runDiff` stay untouched and the `GraphDiff`, `AffectedEntryPoint`, and `DiffOptions` types are deleted.
- F2 [Blocker, fixed]: the binary arrives through Path A (setup-bun with a pinned version, frozen lockfile install, `bun run build`); a release workflow is out of scope.
- F3 [Blocker, fixed]: the base graph algorithm is stated (same-workspace checkout, sha-keyed cache, first PR and cache miss always scan, PR never scanned); Red tests cover the cache-miss path through the injected runner.
- F4 [Blocker, fixed]: the fork guard and permissions are stated (`contents: read`, `pull-requests: write`, token `${{ github.token }}`, skip plus job summary on forks); `pull_request_target` with a PR checkout is out of scope; Red tests cover fork detection and the skip result.
- F5 [Blocker, fixed]: the modules are `action-inputs.ts`, `action-report.ts`, `action-github.ts`, and `action-run.ts` with `action-*.test.ts` on a fake client; the `or shell tests` choice is gone; the live run is the 'live runner receipt' later gate.
- F6 [Major, fixed]: the `tsconfig-path` input is deleted; scan auto-discovery is documented.
- F7 [Major, fixed]: C2 uses the shipped `totals` and `files` fields; a modified node means same id with different line span, summary, documentation, or tags; affected entry points are `blastRadius[].dependents`; no node names are claimed.
- F8 [Major, fixed]: `base-ref`, `github-token`, `working-directory`, and `critical-paths` inputs are added; affected entry points and critical paths are defined with the existing glob matcher; `fail-on-impact` calls `setFailed` and never reads diff exit 1; the action exits are 0, 1, 2, 4.
- F9 [Major, fixed]: the action lives in `.github/actions/repo-graph-action/`; logic stays in `graphing-tools/action-*.ts`; the entrypoint joins tsconfig and lint; `shell: bash`, forward slashes, `\\` normalization, and `bin/repo-graph.exe` are stated; one criterion per runner, Windows and macOS as human gates.
- F10 [Major, fixed]: `timeout-minutes: 10`, `REPO_GRAPH_MAX_RSS_MB: 4096` with exit 4 handling, and the 60,000-character cap are stated; the two-minute target is an advisory receipt.
- F11 [Major, fixed]: the marker is `<!-- repo-graph-impact -->` with list, paginate, update-first-match, create-only-when-absent; Red tests cover create, update, no match, and pagination.
- F12 [Major, fixed]: four phases with one Red and one Green task each; Phase 4 commits the regenerated architecture facts before the generated check and names `action-docs.test.ts`.
- F13 [Nit, fixed]: the count reads 1,492 pass, 7 skip, 0 fail at 3afdbd0.
- F14 [Nit, fixed]: the guide is `docs/ci-cd.md` with a README pointer and a docs contract test; `estimated_tasks` is 15.
