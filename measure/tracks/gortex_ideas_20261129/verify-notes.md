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
