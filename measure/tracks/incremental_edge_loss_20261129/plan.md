# Implementation Plan: Fix incremental update edge loss (persistPartialGraph)

## Phase 1

- [~] Task: Red: failing test with the seven-file chain: update at n0 equals a clean scan (edge set and reach rows) — Evidence: 00e4c49d135db71d288e6cc2b14b3ce51a77f833
- [x] Task: Green: fix persistPartialGraph so edges into reconciled nodes survive; full suite and light gates — Evidence: 48a791bbeaf224558bc314733875526cebf3cb7e — Fix evidence r2: 3e0cfb7 — Fix evidence r3: 9ce40b7
