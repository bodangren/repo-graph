# Verification notes — CI/CD Integration

## Phase 1 — Action core: inputs and report

This section records mechanical verification. It claims no human sign-off.

Base HEAD is `485ba74`. Green built `action-inputs.ts` and `action-report.ts` in `c898468`. The tree held the Red role's uncommitted `measure/tracks.md` `[~]` marker, kept and committed here. Scratch root is `/home/daniebo/.cache/repo-graph-scratch/ci-p1`. No file went to `/tmp`, nothing was written into the repo root, and repo-graph never ran on the Reading Advantage monorepo.

| Check | Result | Receipt |
|---|---|---|
| Red command `bun test graphing-tools/action-inputs.test.ts graphing-tools/action-report.test.ts` through heavy-run | Pass | 18 pass, 0 fail, 106 expect calls, 2 files |
| `EXISTING_SET` (15 strategy files) through heavy-run | Pass | 372 pass, 0 fail, 15 files |
| `FULL bun test` through heavy-run | Pass | 1,510 pass, 7 skip, 0 fail, 47,116 expect calls, 76 files |
| `bun run typecheck`, `typecheck:compat`, `lint` through heavy-run | Pass | All exit 0 |
| Real-data probe: scratch git project, scan, shipped `diff --json`, Green modules | Pass | Scan exit 0 (31 nodes, 36 edges). Diff exit 0. Probe exit 0; no throw; counts equal the JSON totals; null counts render `n/a`; hyphenated keys parse; Windows path matches |
| `git diff e92cc92..HEAD --stat -- graphing-tools/diff.ts graphing-tools/verify.ts` | Pass | Empty output: both files unchanged (Green kept its glob matcher local to `action-inputs.ts`) |

Probe detail. The scratch project holds 10 `.ts` files with imports plus a `tsconfig.json`, committed once as `df6e834`, then `cli.ts` edited and `newfile.ts` added (uncommitted, untracked). The scan of the working tree found 31 nodes and 36 edges. `repo-graph diff <db> HEAD --json` (run from the repo directory) exited 0 and reported 1 file, `cli.ts`, `gitStatus: M`, `status: modified`, with null node and edge counts and `deltaReason: scan-current`, plus the `warnings` line naming the refresh command; `totals` are all zero; `blastRadius` holds one entry with zero dependents. The JSON is saved at `/home/daniebo/.cache/repo-graph-scratch/ci-p1/diff.json`; the probe script is `/home/daniebo/.cache/repo-graph-scratch/ci-p1/probe.ts` (outside the repo; it imports the two Green modules by absolute path).

Probe output (verbatim):

```markdown
<!-- repo-graph-impact -->
## 📊 repo-graph Impact Report

| Metric | Count |
|--------|-------|
| Nodes added | 0 |
| Nodes removed | 0 |
| Nodes changed | 0 |
| Edges added | 0 |
| Edges removed | 0 |

<details>
<summary>Full diff</summary>
| `cli.ts` | modified | n/a | n/a |
- Diff scan-current files cli.ts; counts are null. Refresh with repo-graph update '/home/daniebo/.cache/repo-graph-scratch/ci-p1/graph.db' '/home/daniebo/.cache/repo-graph-scratch/ci-p1/repo/cli.ts'.
</details>
```

`summarizeChanges` gives `{"nodesChanged":"0","edgesChanged":"0"}`, equal to the JSON totals. `parseActionInputs` with hyphenated keys gives `baseRef: main`, `workingDirectory: proj`, `githubToken: t`, `commentOnPr: false`, `failOnImpact: true`, `criticalPaths: ["src/api/**", "src/cli.ts"]`; with an empty env it gives the defaults (`baseRef: ""`, `workingDirectory: "."`, `githubToken: ""`, `commentOnPr: true`, `failOnImpact: false`, `criticalPaths: []`). `matchesCriticalPath("src\\api\\router.ts", ["src/api/**"])` is `true`. The real JSON shape fits the report: no throw, the `n/a` row and the warning appear, and the marker stays first.

Notes on the rows. The null counts come from the `scan-current` freshness rule, which is exactly the F19 case the report code handles: the file row renders `n/a` and the outputs use the diff `totals`. `newfile.ts` is untracked, so `git diff HEAD` does not list it and it appears in neither `files` nor `unknown`. The `heavy-run.sh` null-byte warnings on the bun runs are wrapper noise; the exit codes come from the commands.

Results match the Phase 1 plan. No row failed, none skipped.
