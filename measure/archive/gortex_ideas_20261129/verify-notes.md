# Verify notes — gortex_ideas_20261129

## Baseline

Date: 2026-11-29. Goal: count High-severity caller-miss findings and review rounds on past tracks that touched exported symbols. Every count below comes from a named file. No number is estimated.

### Places searched

Bounded `grep -rl "Graph Caller Check"` with `--include=*.md --include=*.json`:

- `/home/daniebo/Desktop/repo-graph/measure` — no match. This includes `review-2026-06-19.md` and `runs/gortex_ideas_20261129/`. The current track is not a past track, so its two Phase 1 reviews are outside the sample.
- `/home/daniebo/Desktop/advantage-pr/measure` — 8 files. Every review in `runs/repo_hardening_20261017/`, `runs/video_spec_20261029/`, and `archive/video_spec_20261029/` skips the check. The reason is a bash or JavaScript change, not a TypeScript export.
- `/home/daniebo/Desktop/reading-advantage-monorepo/measure` — 11 files. Four files under `acceptance/measure_apk_evidence_integrity_gates_20260712/exports/` are session exports that quote the Measure skill. They are not reviews.

Files read in full: `phase-s3-review-correctness.json`, `phase-s4-review-correctness.json`, `review-2026-07-11.md`, and `plan.md` in `reading-advantage-monorepo/measure/archive/mastery_engine_v32_import_20260710/`; `review-phase3.md` in `archive/primary_ux_rework_20261003/`; `closeout-acceptance-20260711.md` in `archive/codecamp_knowledge_graph_apk_unit_20260710/`; the three `final-review-*.md` files in `archive/monorepo_package_review_20260907/`; the two Task 1 reviews in `tracks/durable_job_worker_platform_20260713/`; the three `review-a-*.json` files in `advantage-pr/measure/runs/repo_hardening_20261017/`; and the two Phase 2 reviews plus `review-a-42d0f6f.json` in `advantage-pr/measure/archive/video_spec_20261029/`.

### Tracks with a performed caller check

1. `mastery_engine_v32_import_20260710` (reading-advantage-monorepo, archive)
   - Phase S3. Source: `measure/archive/mastery_engine_v32_import_20260710/phase-s3-review-correctness.json`. The review says "Graph Caller Check passes" and ran `build-graph inspect/callers` for `commitMasteryEvidence`, `createDrizzleMasteryPersistence`, and `MasteryPersistencePort`. Those symbols are additive or new. High caller-miss findings in this review: 0. Review rounds: 2. Source for rounds: `measure/archive/mastery_engine_v32_import_20260710/plan.md` line 110 ("Remediate failed Phase S3 independent reviews") and line 134 ("Re-run Phase S3 reviews and acceptance"). The first failed review file is not in the bounded set.
   - Phase S4. Source: `measure/archive/mastery_engine_v32_import_20260710/phase-s4-review-correctness.json`. The review says "Graph Caller Check passes" for `runSyntheticCodecampProof`. That export is new and additive, with no pre-existing callers. High caller-miss findings in this review: 0. Review rounds: 2. Source for rounds: the same `plan.md` line 175 ("Re-run Phase S4 reviews and acceptance") and line 179 ("all three reviews pass after correcting..."). The two resolved High findings in this review are a proof-persistence defect and an immutable-record defect. Neither is a caller miss.

2. `primary_ux_rework_20261003` (reading-advantage-monorepo, archive)
   - Phase 3. Source: `measure/archive/primary_ux_rework_20261003/review-phase3.md`. The review says "Graph Caller Check: Pass by inspection". It lists changed exports as additive. `build-graph callers` was not run because `graph.db` indexes the main checkout, not that lane. High caller-miss findings: 0. Review rounds: 1 report in the bounded set. The archive folder holds no earlier Phase 3 review file.

3. `codecamp_knowledge_graph_apk_unit_20260710` (reading-advantage-monorepo, archive)
   - Closeout. Source: `measure/archive/codecamp_knowledge_graph_apk_unit_20260710/closeout-acceptance-20260711.md`. It reports "zero Critical, High, Medium, or Low findings and a passing Graph Caller Check". High caller-miss findings: 0. Review rounds: 1 documented in that file. The phase S1 and S2 correctness reviews in the same folder record no caller check.

### Sample totals

- Tracks: 3. Reviewed artifacts: 4.
- High-severity caller-miss findings: 0.
- Review rounds: 6 (2 + 2 for mastery_engine S3 and S4, 1 for primary_ux Phase 3, 1 for codecamp closeout).

### Caller checks found but not counted

- Skipped on a stale `graph.db`: the two Task 1 reviews in `reading-advantage-monorepo/measure/tracks/durable_job_worker_platform_20260713/` and the three `final-review-*.md` files in `archive/monorepo_package_review_20260907/`.
- Skipped on a non-TypeScript change: the three `review-a-*.json` files in `advantage-pr/measure/runs/repo_hardening_20261017/` and the Phase 2 reviews in `advantage-pr/measure/archive/video_spec_20261029/`.
- Not a past track: `repo-graph/measure/runs/gortex_ideas_20261129/review-a-correctness-63a3b72.json` and `review-a-correctness-9d97582.json`. Both state that no non-additive signature change lacks a caller update. Both carry High findings about reach-table correctness, not caller misses.

## Real-graph check

Date: 2026-11-29. Graph: `/tmp/opencode/repo-graph/monorepo-final2.db`. No new scan. The verb only reads the database. The graph stores `project_root = /home/daniebo/Desktop/reading-advantage-monorepo` and a valid `reach_state`. No `verify-guards.json` sits beside the graph, so every run reports zero guard rules.

All commands ran from `/home/daniebo/Desktop/repo-graph`. Each command is the `bun graphing-tools/repo-graph.ts verify ...` call below, wrapped as `/usr/bin/time -f '%e' <command> --json > $OUT/<name>.json 2>$OUT/<name>.time`. Wall time comes from the last line of the time file. The nine runs use these shell settings and values:

```
cd /home/daniebo/Desktop/repo-graph
DB=/tmp/opencode/repo-graph/monorepo-final2.db
OUT=/tmp/opencode/repo-graph
set -f
```

Case (a) adds an optional trailing parameter. Case (b) adds a required trailing parameter and lists only the defining file in `--changed`. Case (c) uses the same required parameter and lists the defining file plus every file from the case (b) uncovered list. The case (c) file lists stay in `$OUT/low-changed.txt` (2 files), `$OUT/mid-changed.txt` (6 files), and `$OUT/high-changed.txt` (105 files).

### Symbol 1 — `requestIpAddress` in `./apps/accounts/lib/server/http.ts`

Current signature: `export async function requestIpAddress(): Promise<string>` at line 80. Direct callers in the graph: 1. Callers reported by verify at depth 3: 2.

```
# (a) additive
bun graphing-tools/repo-graph.ts verify $DB requestIpAddress --new-sig "(ipHeader?: string) => Promise<string>" --json
# (b) breaking, defining file only
bun graphing-tools/repo-graph.ts verify $DB requestIpAddress --new-sig "(ipHeader: string) => Promise<string>" --changed ./apps/accounts/lib/server/http.ts --json
# (c) breaking, defining file plus caller file
bun graphing-tools/repo-graph.ts verify $DB requestIpAddress --new-sig "(ipHeader: string) => Promise<string>" --changed $(cat $OUT/low-changed.txt) --json
```

### Symbol 2 — `assertLayoutRole` in `./apps/primary-advantage/lib/layout-guard.ts`

Current signature: `export async function assertLayoutRole(allowedRoles: readonly string[]): Promise<void>` at line 8. Direct callers in the graph: 5. Callers reported by verify at depth 3: 11.

```
# (a) additive
bun graphing-tools/repo-graph.ts verify $DB assertLayoutRole --new-sig "(allowedRoles: readonly string[], redirectTo?: string) => Promise<void>" --json
# (b) breaking, defining file only
bun graphing-tools/repo-graph.ts verify $DB assertLayoutRole --new-sig "(allowedRoles: readonly string[], redirectTo: string) => Promise<void>" --changed ./apps/primary-advantage/lib/layout-guard.ts --json
# (c) breaking, defining file plus five caller files
bun graphing-tools/repo-graph.ts verify $DB assertLayoutRole --new-sig "(allowedRoles: readonly string[], redirectTo: string) => Promise<void>" --changed $(cat $OUT/mid-changed.txt) --json
```

### Symbol 3 — `normalizeRole` in `./apps/primary-advantage/lib/authorization.ts`

Current signature: `export function normalizeRole(role: unknown): string` at line 19. Direct callers in the graph: 31. Callers reported by verify at depth 3: 267.

```
# (a) additive
bun graphing-tools/repo-graph.ts verify $DB normalizeRole --new-sig "(role: unknown, fallback?: string) => string" --json
# (b) breaking, defining file only
bun graphing-tools/repo-graph.ts verify $DB normalizeRole --new-sig "(role: unknown, fallback: string) => string" --changed ./apps/primary-advantage/lib/authorization.ts --json
# (c) breaking, defining file plus 104 caller files
bun graphing-tools/repo-graph.ts verify $DB normalizeRole --new-sig "(role: unknown, fallback: string) => string" --changed $(cat $OUT/high-changed.txt) --json
```

### Results

| Symbol | Case | Expected exit | Exit | Wall ms | Change | Verdict | Callers | Uncovered callers | Uncovered files |
|---|---|---|---|---|---|---|---|---|---|
| requestIpAddress | a additive | 0 | 0 | 670 | additive | pass | 2 | 2 | 1 |
| requestIpAddress | b breaking | 1 | 1 | 640 | breaking | fail | 2 | 2 | 1 |
| requestIpAddress | c breaking | 0 | 0 | 680 | breaking | pass | 2 | 0 | 0 |
| assertLayoutRole | a additive | 0 | 0 | 660 | additive | pass | 11 | 11 | 6 |
| assertLayoutRole | b breaking | 1 | 1 | 680 | breaking | fail | 11 | 10 | 5 |
| assertLayoutRole | c breaking | 0 | 0 | 660 | breaking | pass | 11 | 0 | 0 |
| normalizeRole | a additive | 0 | 0 | 690 | additive | pass | 267 | 267 | 105 |
| normalizeRole | b breaking | 1 | 1 | 690 | breaking | fail | 267 | 242 | 104 |
| normalizeRole | c breaking | 0 | 0 | 640 | breaking | pass | 267 | 0 | 0 |

Every exit code matches its expectation. Each run took less than one second of wall time on this 1.04 GB graph.

### First 40 lines of one JSON output (an incomplete text excerpt, not valid JSON)

The example below is the start of `$OUT/high-brk-b.json`. `sed` inserted line breaks at object and field borders so the 40-line excerpt fits. The excerpt stops inside the `callers` array, so it is incomplete text and not valid JSON. The stored CLI output is one minified JSON line.

```text
{"symbol":"normalizeRole","file":"./apps/primary-advantage/lib/authorization.ts","change":"breaking"
,"callers":[{"file":"./apps/primary-advantage/app/[locale]/(student)/settings/school-profile/page.tsx","symbol":"SchoolProfileData","depth":1},
{"file":"./apps/primary-advantage/app/[locale]/(student)/student/read/page.tsx","symbol":"ReadPage","depth":1},
{"file":"./apps/primary-advantage/app/api/classrooms/route.ts","symbol":"GET","depth":1},
{"file":"./apps/primary-advantage/app/api/users/[id]/route.ts","symbol":"PATCH","depth":1},
{"file":"./apps/primary-advantage/app/api/users/me/school/admins/[adminId]/route.ts","symbol":"DELETE","depth":1},
{"file":"./apps/primary-advantage/app/api/users/me/school/admins/route.ts","symbol":"POST","depth":1},
{"file":"./apps/primary-advantage/app/api/users/me/school/route.ts","symbol":"DELETE","depth":1},
{"file":"./apps/primary-advantage/app/api/users/me/school/route.ts","symbol":"GET","depth":1},
{"file":"./apps/primary-advantage/app/api/users/me/school/route.ts","symbol":"POST","depth":1},
{"file":"./apps/primary-advantage/app/api/users/search/route.ts","symbol":"GET","depth":1},
{"file":"./apps/primary-advantage/lib/authorization.ts","symbol":"canAccessSchoolResource","depth":1},
{"file":"./apps/primary-advantage/lib/authorization.ts","symbol":"canChangeRoleFor","depth":1},
{"file":"./apps/primary-advantage/lib/authorization.ts","symbol":"canOwnClassChallenges","depth":1},
{"file":"./apps/primary-advantage/lib/authorization.ts","symbol":"canRunContentTooling","depth":1},
{"file":"./apps/primary-advantage/lib/authorization.ts","symbol":"canSetPasswordFor","depth":1},
{"file":"./apps/primary-advantage/lib/authorization.ts","symbol":"effectiveRoleOf","depth":1},
{"file":"./apps/primary-advantage/lib/authorization.ts","symbol":"isAdminOrSystem","depth":1},
{"file":"./apps/primary-advantage/lib/authorization.ts","symbol":"role","depth":1},
{"file":"./apps/primary-advantage/lib/layout-guard.ts","symbol":"assertLayoutRole","depth":1},
{"file":"./apps/primary-advantage/lib/student-view.ts","symbol":"assertStudentWriter","depth":1},
{"file":"./apps/primary-advantage/lib/student-view.ts","symbol":"isStudentWriter","depth":1},
{"file":"./apps/primary-advantage/lib/student-view.ts","symbol":"roleHomeFor","depth":1},
{"file":"./apps/primary-advantage/lib/student-view.ts","symbol":"studentViewModeFor","depth":1},
{"file":"./apps/primary-advantage/proxy.ts","symbol":"middleware","depth":1},
{"file":"./apps/primary-advantage/server/controllers/articleController.ts","symbol":"fetchArticles","depth":1},
{"file":"./apps/primary-advantage/server/models/assignmentModel.ts","symbol":"getAssignmentById","depth":1},
{"file":"./apps/primary-advantage/server/models/teacherModel.ts","symbol":"updateTeacher","depth":1},
{"file":"./apps/primary-advantage/server/utils/assignment-access.ts","symbol":"canManageClassroom","depth":1},
{"file":"./apps/primary-advantage/server/utils/assignment-access.ts","symbol":"canReadStudentRecords","depth":1},
{"file":"./apps/primary-advantage/server/utils/assignment-access.ts","symbol":"isAssignmentManager","depth":1},
{"file":"./apps/primary-advantage/server/utils/school-access.ts","symbol":"canManageSchool","depth":1},
{"file":"./apps/primary-advantage/server/utils/school-admin-rows.ts","symbol":"withSchoolAdminRows","depth":1},
{"file":"./apps/primary-advantage/__tests__/storytime-removal-adversarial.test.ts","symbol":"proxyResponse","depth":2},
{"file":"./apps/primary-advantage/actions/article.ts","symbol":"getLessonSummaryData","depth":2},
{"file":"./apps/primary-advantage/actions/flashcard.ts","symbol":"getLessonFlashcards","depth":2},
{"file":"./apps/primary-advantage/actions/lesson-games.ts","symbol":"getLessonGameInputAction","depth":2},
{"file":"./apps/primary-advantage/actions/lesson-games.ts","symbol":"getLessonGameResultsAction","depth":2},
{"file":"./apps/primary-advantage/app/[locale]/(student)/settings/layout.tsx","symbol":"SettingsPageLayout","depth":2},
{"file":"./apps/primary-advantage/app/[locale]/(student)/settings/user-profile/page.tsx","symbol":"UserProfileSettingsPage","depth":2},
```

### Quoting mistake on the first case (c) attempt

The first case (c) attempt wrapped each changed path in double quotes inside `$OUT/*-changed.txt`. Bash kept the quotes as literal characters after expansion. No path matched a caller file. The three results were unchanged and are recorded here:

| Symbol | Exit | Verdict | Callers | Uncovered callers | Uncovered files |
|---|---|---|---|---|---|
| requestIpAddress | 1 | fail | 2 | 2 | 1 |
| assertLayoutRole | 1 | fail | 11 | 11 | 6 |
| normalizeRole | 1 | fail | 267 | 267 | 105 |

This was a harness quoting error, not a verify defect. I reran the same three commands with bare paths and `set -f`. All three then returned the expected exit code 0.

## Text for the Measure skill (the Measure session wires it)

**A. Implement step.** After the pre-edit inspect for an exported symbol, record its current signature. Before the commit, run the safe call: `repo-graph verify <db> <symbol> --diff <pre-edit-commit-sha> --json`. Record the exit code and the verdict in the commit body. Exit codes: 0 pass; 1 fail verdict (an uncovered direct caller or implementor, or a failed guard) or, with the JSON error object, a missing database; 2 no verdict could be established (usage error, unknown symbol, ambiguity, unknown baseline, stale file, or type consumers not in the graph). Only exit 0 allows the commit. Exit 2 is never a pass. Read the message first. Run `repo-graph update <db> <files>` only when the message says the graph is stale. For a usage error, an ambiguous symbol, a bad guard file, or an unknown old signature, fix the command line or use `--diff <ref>`. For type consumers not in the graph, check the consumers with the compiler (`tsc --noEmit`) before the commit.

**B. Review step.** For each changed exported symbol, run `repo-graph verify <db> <symbol> --diff <pre-edit-commit-sha> --json`. The reviewer confirms the machine verdict. Exit 1 with a verdict is a High finding. Exit 1 with the JSON error object is a missing database, not a verdict. Add `Verify: Pass`, `Verify: Fail`, or `Verify: Skipped` to the report block. Exit 2 means no verdict could be established (usage error, unknown symbol, ambiguity, unknown baseline, stale file, or type consumers not in the graph). Exit 2 is never a pass. Run `repo-graph update <db> <files>` only when the message says the graph is stale. Fix the command line or use `--diff <ref>` for the other exit 2 reasons. For type consumers not in the graph, the reviewer checks the consumers with the compiler (`tsc --noEmit`).

### Re-check after review

Date: 2026-11-29. Code: remediation commits `61a54cc` and `c5731ac`. Database: `/tmp/opencode/repo-graph/monorepo-final2.db`, opened read-only. No scan ran. The database size and mtime were the same before and after the runs.

The two re-run commands use `assertLayoutRole` from `./apps/primary-advantage/lib/layout-guard.ts`. The old runs in the Results table above used the pre-review rules: every caller at depth 3 was an obligation.

```
# (a) additive
bun graphing-tools/repo-graph.ts verify $DB assertLayoutRole --new-sig "(allowedRoles: readonly string[], redirectTo?: string) => Promise<void>" --json
# (b) breaking, defining file only
bun graphing-tools/repo-graph.ts verify $DB assertLayoutRole --new-sig "(allowedRoles: readonly string[], redirectTo: string) => Promise<void>" --changed ./apps/primary-advantage/lib/layout-guard.ts --json
```

| Case | Exit | Wall s | Change | Verdict | Callers | Direct (depth 1) | Transitive (depth 2-3) | Uncovered (direct) | Uncovered transitive |
|---|---|---|---|---|---|---|---|---|---|
| a additive | 0 | 1.01 | additive | pass | 11 | 6 | 5 | 5 | 5 |
| b breaking | 1 | 0.52 | breaking | fail | 11 | 6 | 5 | 5 | 5 |

- The old signature came from git HEAD (or the clean working tree), not from the proposal. The defining file counts as changed, so its own parameter node (one of the six direct entries) is covered.
- The verdict in case (b) uses the five uncovered direct callers. The five transitive callers are listed as possible impact. They do not change the exit code.
- Case (a) lists the same uncovered callers as case (b) and passes, because the change is additive.

Strict parser and database checks on the same graph (`requestIpAddress ... --json`):

| Arguments | Exit | Result |
|---|---|---|
| `--bogus` | 2 | JSON error `unknown option --bogus` |
| `--depth` (value is the next flag) | 2 | JSON error `--depth needs a value` |
| `--diff=-bad` | 2 | JSON error, `--flag=value` form not accepted |
| missing database path | 1 | JSON error `Database not found`; no file created |
