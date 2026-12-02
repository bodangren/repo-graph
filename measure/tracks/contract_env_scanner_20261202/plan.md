# Implementation Plan: Fix the next.config env scanner in graphing-tools/contracts.ts (F8, F10, F11, F12)

## Phase 1

- [~] Task: Red: failing tests for F8 (regex literals and comments inside template interpolations give phantom env keys), F10 (quoted keys without preceding whitespace, keys after comments), F11 (first unmasked env: { is not the config env property; nested env block), F12 (RangeError on 20,000 nested template interpolation openings) — Evidence: c78a05c
- [x] Task: Green: fix the scanner (an iterative or tokenizing scan is allowed) so all four are fixed; full suite and light gates — Evidence: bac36b7 — Fix evidence r3: a6c3b05 — Fix evidence r4: 30774fb
