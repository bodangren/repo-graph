# Implementation Plan: Fix the next.config env scanner in graphing-tools/contracts.ts (F8, F10, F11, F12)

## Phase 1

Phase 1 status: closed 2026-12-02. F8, F10, F11, F12 of gortex_ideas_20261129 fixed (scanner reads the next.config env from the TypeScript AST; Review A r1 2d2d91b, r2 1627079, r3 200e60b withdrew F1 to F14). Round limit reached; F17 to F21 stay in tech-debt.md. Not independently accepted by a Review A pass.

- [x] Task: Red: failing tests for F8 (regex literals and comments inside template interpolations give phantom env keys), F10 (quoted keys without preceding whitespace, keys after comments), F11 (first unmasked env: { is not the config env property; nested env block), F12 (RangeError on 20,000 nested template interpolation openings) — Evidence: c78a05c — Gate: mid-red role gate passed
- [x] Task: Green: fix the scanner (an iterative or tokenizing scan is allowed) so all four are fixed; full suite and light gates — Evidence: bac36b7 — Fix evidence r3: a6c3b05 — Fix evidence r4: 30774fb
