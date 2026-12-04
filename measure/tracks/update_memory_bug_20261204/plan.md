# Implementation Plan: update memory bug fix

The track fixes the OOM growth in `repo-graph update` and adds a hard memory guard.

---

## Phase 1 — Investigation

Root cause and fix design come first.

- [x] Task: Investigation report (measure/runs/oom_update_20261204/investigation.md by Build session ses_dbee68b67ffeglXjmYA5qyHOP2) with root cause and fix design — b76f5e2
    - Evidence: root cause: fallback builds one ts-morph Project over 7,210 files; see spec Root cause.
- [ ] Task: Strategy for the bug track (test-strategy.md by the strategy role)
- [ ] Task: Measure - User Manual Verification 'Phase 1' (Protocol in workflow.md)

---

## Phase 2 — Fix the unbounded growth

The fix removes the growth found in Phase 1.

- [ ] Task: Red Phase 2 — regression test measuring peak RSS of a child process on a generated project plus unit tests of the changed function
- [ ] Task: Green Phase 2 — the fix for the unbounded growth
- [ ] Task: Measure - User Manual Verification 'Phase 2' (Protocol in workflow.md)

---

## Phase 3 — Memory guard

The binary stops before it exhausts memory.

- [ ] Task: Red Phase 3 — guard tests (limit reached stops with exit 4 and the message, database unchanged, the variable read and validated, a bad value is a usage error)
- [ ] Task: Green Phase 3 — guard in scan, update and long verbs
- [ ] Task: Measure - User Manual Verification 'Phase 3' (Protocol in workflow.md)

---

## Phase 4 — Receipts and install

Receipts prove the fix on the monorepo and install the binary.

- [ ] Task: Receipts R1 (update of 7 files on the monorepo copy under a 4G cap, peak RSS below 1 GB), R2 (full scan under a 4G cap, below 3 GB), R3 (guard with a tiny limit), R4 compiled binary rebuilt and installed with smoke test
- [ ] Task: Docs (README.md, graphing-tools/README.md, build-graph SKILL.md) and the docs test
- [ ] Task: Measure - User Manual Verification 'Phase 4' (Protocol in workflow.md)
