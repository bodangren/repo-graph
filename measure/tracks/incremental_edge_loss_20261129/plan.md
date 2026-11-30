# Implementation Plan: Fix incremental update edge loss (persistPartialGraph)

## Phase 1

- [~] Task: Red: failing test with the seven-file chain: update at n0 equals a clean scan (edge set and reach rows) — Evidence: 00e4c49d135db71d288e6cc2b14b3ce51a77f833
- [ ] Task: Green: fix persistPartialGraph so edges into reconciled nodes survive; full suite and light gates
