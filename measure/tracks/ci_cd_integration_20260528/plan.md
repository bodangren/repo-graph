# Implementation Plan: CI/CD Integration — GitHub Action

The Action reuses the shipped `repo-graph diff <db> <git-ref>` verb against the base ref; no new diff command is added and `graphing-tools/diff.ts` stays untouched. Testable logic lives in `graphing-tools/action-*.ts` with a fake GitHub client and injected env, so tests run offline. The thin entrypoint lives in `.github/actions/repo-graph-action/`.

Memory rule: every build or scan on a large input goes through TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "<cmd>".

---

## Phase 1 — Action core: inputs and report

- [ ] Task: Red Phase 1 — `graphing-tools/action-inputs.test.ts` and `graphing-tools/action-report.test.ts`
- [ ] Task: Green Phase 1 — `graphing-tools/action-inputs.ts` (read and validate `INPUT_*` from an injected env) and `graphing-tools/action-report.ts` (`buildImpactReport(report, options)`)
- [ ] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md)

---

## Phase 2 — Comment upsert and run logic

- [ ] Task: Red Phase 2 — `graphing-tools/action-github.test.ts` (fake client: create, update, no match, pagination; fork detection and the skip result; cache-miss path through the injected runner)
- [ ] Task: Green Phase 2 — `graphing-tools/action-github.ts` (`GitHubClient` with `listComments`, `createComment`, `updateComment`; `upsertComment(client, marker, body)`) and `graphing-tools/action-run.ts` (`runAction(deps)` with injected env, client, CLI runner, and file reader)
- [ ] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md)

---

## Phase 3 — Packaging: action, workflow, and wiring

- [ ] Task: Red Phase 3 — `graphing-tools/action-contract.test.ts` (action.yml inputs, outputs, and steps; permissions and the fork guard; workflow trigger and timeout)
- [ ] Task: Green Phase 3 — `.github/actions/repo-graph-action/action.yml`, the entrypoint, `.github/workflows/repo-graph.yml`, and the tsconfig and lint wiring for the entrypoint directory
- [ ] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md)

---

## Phase 4 — Docs, receipts, and gates

- [ ] Task: Red Phase 4 — `graphing-tools/action-docs.test.ts` (docs contract test for `docs/ci-cd.md` and the README pointer, modeled on `diff-docs.test.ts`)
- [ ] Task: Green Phase 4 — `docs/ci-cd.md` and the one-line README pointer; then `bun run generate`, commit the regenerated `measure/generated/architecture.json`, `git diff --exit-code measure/generated/`, `bun run check`, `bun test`, the build, and the receipts
- [ ] Task: Receipts (advisory two-minute run with the command and the number; the 'live runner receipt' later gate: referenced action, real comment, update on synchronize, Windows and macOS — needs a GitHub remote and is not claimed done)
- [ ] Task: Install the built binary and smoke-test the action steps
- [ ] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md)
