# Rust port of repo-graph — spec

## Overview

Port the whole `repo-graph` CLI from TypeScript on Bun to Rust, so both can be benchmarked against each other.
The reference is the Bun version at commit `ae4836c`.

## Requirements

- R1: The Rust binary accepts every command, option, and environment variable of the Bun version.
- R2: Stdout, stderr, and exit codes are equal to the Bun version, except elapsed times and memory figures.
- R3: Graph databases are equal row by row, in the same row order, except indexing timestamps. Each version can read and update the databases of the other.
- R4: `scan` takes at most one third of Bun's time and one third of its peak memory on every benchmark repository. Other commands meet the same limits.
- R4b (goal set 2026-12-28, after R4): 100% compatible output, at least 10x faster on average across commands, and at least 10x less peak memory.
- R5: Every remaining difference is listed in `rust/README.md`.

## Out of scope

- The GitHub Action keeps building the Bun version. On 2026-12-28 the user decided to install the Rust version on their own machine.
- New features.

## Acceptance

- Scans of the benchmark repositories pass the database comparison.
- The command-line tests of the Bun version pass against the Rust binary, apart from tests that read TypeScript sources.
- A repeated benchmark that alternates between both versions shows R4.
