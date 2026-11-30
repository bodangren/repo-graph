# Implementation Plan: Fix incremental update edge loss (persistPartialGraph)

## Phase 1

Phase 1 status: closed 2026-11-30. Core defect fixed and reviewed (Review A r1 a16908f, r2 f11d960, r3 a78def5: F1, F2, F5 withdrawn). Round limit reached; F7 and F8 (custom edge configuration cases) stay in tech-debt.md. Not independently accepted by a Review A pass.

- [x] Task: Red: failing test with the seven-file chain: update at n0 equals a clean scan (edge set and reach rows) — Evidence: 00e4c49d135db71d288e6cc2b14b3ce51a77f833 — Gate: mid-red role gate passed
- [x] Task: Green: fix persistPartialGraph so edges into reconciled nodes survive; full suite and light gates — Evidence: 48a791bbeaf224558bc314733875526cebf3cb7e — Fix evidence r2: 3e0cfb7 — Fix evidence r3: 9ce40b7
