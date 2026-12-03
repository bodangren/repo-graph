# Test Strategy: Git Diff Mode — Changed Nodes/Edges and Blast Radius

Track: `git_diff_mode_20260716`. Scope: Phases 1 to 4 (Phase 4 as receipts and one artifact test).
Spec and plan revision: `24527eb` (spec review round 2 passed). Facts below were checked at `24527eb`.
Anti-patterns defended: A3, A4, A5, A6, A7, A9, A10, A11. A1, A2, and A8 target the supervisor and do not apply.
`measure/anti-patterns.md` lists A1 to A10. A11 (doc-to-code drift) comes from the canonical catalog. Section 17 maps each one.
PM gate rule (`metadata.json` `deviation_notes`): one Red cycle and one Green cycle for each phase.

## 1. What the tests prove and what they do not

- The tests prove the file list, the classification, the counts, the blast radius, the warnings, the exit codes, the JSON contract, and the read-only rule.
- The counts mean "change since the last scan of that file" (`spec.md:7`). The file list means "changed since the ref". No test, doc, or registry text may claim that a count shows the change since the ref (A6).
- No test compares a real duration with a constant. Test timeouts are limits, not assertions. The 30 s rule is receipt R2.
- Tests run the real `main()`, real git, real SQLite, and real ts-morph. They use no stub and no mock.
- Probe limit: `measure-guard` blocked every scratch write while no plan task was `[~]`. Counts marked `derived` come from reading the scanner code. Section 7.4 gives the rule that confirms them.
- Read-only probes that ran at `24527eb`: `FULL` through `H` (baseline in section 2); a read-only open of a non-SQLite file (`getProjectRoot` throws `file is not a database`, so only the process wrapper can map it to exit `4`); and the edge and node types of the repository `graph.db` (`param`, `param_flow`, `contains`, `imports`).

## 2. Gate commands

`H` is the heavy wrapper: `TMPDIR=/home/daniebo/.cache/repo-graph-scratch CI=true bash /home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh -c "<cmd>"`. Tests use `tmpdir()`, never `/tmp`.

`EXISTING_SET` is `bun test graphing-tools/verify.test.ts graphing-tools/verify-remediation.test.ts graphing-tools/verify-type-coverage.test.ts graphing-tools/contract.test.ts graphing-tools/cli.test.ts graphing-tools/repo-graph.test.ts graphing-tools/benchmark-cli.test.ts graphing-tools/affected.test.ts graphing-tools/persistence.test.ts graphing-tools/update.test.ts`.
It covers the git-helper move (verify), the contract union (contract, cli), the help and dispatch path (repo-graph), and the two new exports (affected, persistence).

`FULL` is `bun test` (no path filter). Baseline at `24527eb`, run through `H`: `1096 pass`, `7 skip`, `0 fail`, 57 files, 103 s. The `skip` count must stay `7` (A4: no new `it.skip`).

| Phase | RED_TEST_COMMAND (run through `H`) | Green gate | Closeout gate |
|-------|------------------------------------|------------|---------------|
| 1 | `bun test graphing-tools/diff.test.ts graphing-tools/diff-cli.test.ts` | The Red command, then `EXISTING_SET`. | `FULL`; `bun run typecheck`; `bun run typecheck:compat`; `bun run lint`; `bun run generate`; commit; `bun run doctor`; receipts RC-1, RC-2; mutations M1 to M7. |
| 2 | `bun test graphing-tools/diff-classify.test.ts` | The Phase 1 and Phase 2 files, then `EXISTING_SET`. | Same as Phase 1, plus receipts RC-3, RC-4; mutations M8 to M15. |
| 3 | `bun test graphing-tools/diff-blast.test.ts graphing-tools/diff-guard.test.ts` | Phases 1 to 3 files, then `EXISTING_SET`. | Same as Phase 2, plus receipt RC-5 and mutations M16 to M22. |
| 4 | `bun test graphing-tools/diff-docs.test.ts` (Red first, then the docs) | `FULL`. | `bun run check`; receipts R1 to R5; `git diff --exit-code measure/generated/` judged by moved paths (lesson 2026-12-03). |

A targeted run alone never closes a task. A task becomes `[x]` only after `FULL` exits `0` with `skip` equal to `7` (A5).

## 3. Intentionally-red aggregate suite

- From a Red commit to the Green commit of that phase, `FULL` fails. The only failing files are the new test files of that phase.
- Aggregate check at the end of each Red role: run `FULL`. Every failing test must sit in a new file of the phase. Any other failure blocks the phase.
- No other track is in progress at `24527eb`. The cross-track risk of the previous strategy does not apply.
- Tests that pass at Red by design: FX-1, FX-2, and FX-3 (fixture controls), D2-11, and the identifier checks inside ARC-3 and ARC-4 (they find no hit at Red). Mutation M12 proves D2-11 and the ARC-3 check. Mutation M21 and the D4 tests prove the ARC-4 check.
- No test of this track stays red after its own Green. A test that cannot turn green moves to `measure/tech-debt.md` with a reason. The orchestrator records the move in `metadata.json` `deviation_notes`.

## 4. phase_base_sha capture points

The orchestrator captures `phase_base_sha` with `git rev-parse HEAD`, once for each phase. The value never predates the commit `measure(plan): add git_diff_mode test strategy`. Do not embed a SHA in this file. Do not reuse a value.

- Phase 1: capture after the strategy commit and after the plan commit that applies amendments P1 and P2, before the Red role starts.
- Phase 2: capture after the Phase 1 checkpoint commit and the commit that applies P3, before the Red role starts.
- Phase 3: capture after the Phase 2 checkpoint commit and the commit that applies P4.
- Phase 4: capture after the Phase 3 checkpoint commit and the commit that applies P5.

## 5. Resolved ambiguities

These readings are the smallest that fit `spec.md`. Where the spec speaks, the reading follows it. "PM" marks a choice the PM can reverse. Each row names its test.

| ID | Question | Resolution | Spec basis | Test | PM |
|----|----------|------------|------------|------|----|
| RA-1 (F8) | `isFileStale` returns `missing` for added and removed files. Does `--strict` or the parse budget apply? | No. Only `stale` is stale. An added or removed file is neither stale nor scan-current. It gets no warning, never triggers `--strict`, and takes no budget slot. A removed file needs no parse. An added file always gets its fresh parse. The closure budget bounds the parse. | `spec.md:26` ("`--strict` finds a stale changed file"), `:47` ("stale changed files"), `:88-89` | D4-3, D2-9 | Yes. Reverse: `--strict` would then fail for a new file the DB lacks. |
| RA-2 (F8) | A rename target whose nodes the DB already holds. | The D2 table decides: on disk with nodes is `modified`. `renamedFrom` stays. If `isFileStale` says current, the counts are null with `scan-current`. The old path is gone with no nodes, so it counts into `unknown` and has no entry. | `spec.md:32-39`, `:23`, `:46` | D2-8 | No |
| RA-3 (F9) | `computeAffected` returns the changed file as an `other` entry when the DB has no node for it. | Each call has one seed file. The report drops that file from its own `dependents`, also when a cycle reaches it. A changed file with no DB nodes has `dependentCount` 0 and `dependents: []`. Other changed files stay as dependents. Criterion 4 equality holds for changed files that the DB holds. | `spec.md:76-78`, `:108` | D3-4, D3-2 | No |
| RA-4 (F10) | `readStoredNodesForPaths` returns only `id`, `file_path`, `package_id`. | Green writes its own node-row reader (span, `summary`, `documentation`, `tags`) and edge-row reader in `graphing-tools/diff.ts`. It serializes each fresh node as `persistence.ts` does (`JSON.stringify` of `documentation` and `tags`) before it compares. `readStoredNodesForPaths` serves the classification table only. `incremental.ts` keeps its behavior. | `spec.md:30`, `:43-44` | D2-5 (a JSDoc function below the edit is not `changed`), D2-6, RC-3 | No |
| RA-5 (F11) | The closure sentence versus D3. The over-budget case. | Two separate budgets. Parse budget: 500 stale files, the rest report null `over-budget`, one stderr line, exit `0` (`spec.md:47`). Closure budget: `discoverIncrementalClosure` with 2000 files, depth 3, 1000 owners. Above it, exit `2`, stderr names the budget, stdout stays empty (`spec.md:48`). The closure only names `closure.scannedFiles` for the throwaway `Project`, which supplies import context. The blast radius comes only from D3 `computeAffected` (depth up to 10). The fallback "null-with-reason and exit 0" did not apply: the two spec lines name different budgets. | `spec.md:47-48`, `:76` | D2-9, D2-10, D2-6 | Yes. Reverse: D2-10 expects exit `0`, a stderr line, and a reason value. |
| RA-6 (F12) | Shapes of `warnings`, `group`, `totals`. | Section 6.2 holds the schema table. `warnings` holds strings equal to the stderr lines, same order. `group` is `source` or `test`. `totals` sums only files with non-null counts and has no `skipped` key. `dependentCount` is counted after the `--scope` filter, so it equals `dependents.length`. `files` sort by path. | `spec.md:52-69`, `:78`, `:80` | D2-12, D3-1, D3-9, D4-5 | Yes (`totals` ignores null files). |
| RA-7 (F13) | Missing Red tests. | Added: D3-3 (removed-file importers), D1-1 (Phase 1 JSON), D3-9 (Phase 3 JSON), D2-10 (closure exit), D2-2 (`unknown`), D2-8, D4-3. The plan bullet "scan-current still computes its blast radius" moves to Phase 3 (D3-8), because `blastRadius` appears in the Phase 3 output. | `spec.md:52`, `:46` | as listed | No |
| RA-8 (F14) | Task "Define diff command contract". Exit-4 path. Unknown root. Parse order. | The revision `24527eb` satisfies the task (spec D2 holds the schema). The orchestrator marks it `[x]` with evidence `spec.md D2 at 24527eb; test-strategy.md sections 5 and 6` before Phase 1 Red. Red uses section 6 as the contract. Exit `4` comes from the `import.meta.main` wrapper (`repo-graph.ts:836-842`); `main()` rethrows non-usage errors, so only a real process proves it (CLI-4). A DB without a project root exits `2`. Stale files take the 500 parses in ascending path order. | `spec.md:26` | CLI-4, D1-11, D2-9 | No |
| RA-9 | Phase 1 shows only `path` and `gitStatus`, yet D1 needs `removed`, `added`, `renamedFrom`. | `gitStatus` is the git letter after rename expansion: `A`, `M`, `D`, or `T`. A rename gives the old path `D` and the new path `A` plus `renamedFrom`. It never gives `R`. "Only `path` and `gitStatus`" means no Phase 2 field. `renamedFrom` belongs to D1. Phase 1 human output labels `D` as `removed`, `A` as `added`, `M` as `modified`. Phase 1 emits `unknown: 0` until Phase 2. | `spec.md:23`, `:52` | D1-1, D1-3, D1-4 | No |
| RA-10 | Flags in Phase 1. | The parser accepts all five flags in Phase 1 (`--committed`, `--json`/`-j`, `--depth`/`-d`, `--scope`, `--strict`). `--depth`, `--scope`, and `--strict` have no effect before Phase 3. `--depth` takes a whole number of 1 or more (`cli.ts:167` precedent). `--scope` is a literal string prefix on the project-relative path, so `src` also matches `src2/`; no test pins that quirk. | `spec.md:75-80` | CLI-1, CLI-2 | Yes (the prefix quirk). |
| RA-11 | Unresolved-call placeholder ids hold the call offset (`scanner-core.ts:669`). | An edit above an unresolved call moves the offset, so `edgeKey` shows one false removed edge and one false added edge. The spec says "key edges with `edgeKey`", so the literal reading counts the noise. No test pins the noise or its removal. The fixture has no unresolved call. Decide: accept and document, or add an offset-free key. | `spec.md:44` | none (section 15, row A-6) | Yes |

## 6. Observable pins

### 6.1 Verb, parser, messages, exit codes

| Item | Pin |
|------|-----|
| Usage | `DIFF_USAGE` in `cli.ts` equals `Usage: repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]`. `help diff` prints it. |
| Parsed args | `parseArgs(["bun","repo-graph","diff",...])` gives `{ subcommand: "diff", args: { dbPath, ref, committed, json, depth, scope, strict } }`. Defaults: `committed`, `json`, `strict` are `false`; `depth` and `scope` are `undefined`. Flags may come before or after the positionals. |
| Usage error | An `Error` whose message starts with `Usage`. `main` prints it to stderr and returns `2` (`ExitCode.Ambiguous`). It never throws and never returns `3`. Stdout stays empty. The `main` catch handles `argv[2] === "diff"`, as it does for `benchmark`. |
| Output channels | Code writes stdout with `console.log` and stderr with `console.error`. The diff verb prints no progress line on stderr. Stderr holds warnings only. |
| Exit `0` | Success, including an empty diff, null counts, a parse-budget skip, and a depth clamp. |
| Exit `1` | `--strict` and at least one changed file with status `stale` (Phase 3). The report still prints. |
| Exit `2` | Usage error; missing DB; DB without a project root; project root not inside a git work tree; invalid ref; closure over budget. Stdout stays empty, also with `--json`. |
| Exit `4` | Uncaught runtime failure (corrupt DB, I/O). Only the real process returns it. |
| Message: missing DB | stderr holds `Database not found: <dbPath>`. |
| Message: no project root | stderr holds `no project root`. |
| Message: not a work tree | stderr holds `not inside a git work tree` and the project root path. It never holds `does not name a commit` or `is not valid`. |
| Message: invalid ref | stderr holds the ref and the text of `resolveGitRef` (`does not name a commit` or `is not valid`). It never holds `git work tree`. |
| Message: closure | stderr holds `diff budget`, `2000 files`, and `1000 relationship owners`. |
| Order | parse, DB exists, open, project root, work-tree check, ref check, `git diff`. A non-git root with a bad ref gives the work-tree message. |
| Help | `help diff` holds the usage line, the five flags, and the sentence `does not rebuild the graph at <git-ref>`. The `Commands:` block has a line that matches `^  diff\s+\S`. |
| Git calls | `git rev-parse --is-inside-work-tree` (the output text must be `true`), then `resolveGitRef`, then one `git diff -z --name-status -M --relative <sha> --` (with `HEAD` after `<sha>` for `--committed`). `cwd` is `getProjectRoot(db)`. All calls use argv arrays. |
| Modules | `graphing-tools/git.ts` exports `runGit` and `resolveGitRef` (moved verbatim from `verify.ts`). `graphing-tools/diff.ts` holds the verb core. `edgeKey` (persistence.ts) and `computeAffected` (affected.ts) gain `export` and nothing else. |
| Helper | `graphing-tools/diff-fixtures.ts` is test support. No other non-test file imports it (ARC-1). |

### 6.2 JSON schema (frozen; emitted in stages)

Stage 1 is Phase 1. Stage 2 is Phase 2. Stage 3 is Phase 3. A test of an earlier stage never asserts an exact key set. The closed key sets are tested once, in D3-9.

| Key | Type | Stage | Rule |
|-----|------|-------|------|
| `ref` | string | 1 | The ref as typed. |
| `committed` | boolean | 1 | `true` only with `--committed`. |
| `files` | array | 1 | Changed `.ts` and `.tsx` paths that have a status, sorted by `path` ascending (plain `<`). Never an ignored file. Never an `unknown` file. |
| `unknown` | integer | 1 (always `0`), 2 | Changed TypeScript paths that are gone from disk and hold no DB nodes. |
| `ignored` | integer | 1 | Changed paths that do not end in `.ts` or `.tsx`. |
| `totals` | `{ nodes: { added, removed, changed }, edges: { added, removed } }` | 2 | Integers. The sum over files with non-null counts. `0` when no file has counts. |
| `blastRadius` | array | 3 | One entry for each `files` entry. Sorted by `dependentCount` descending, then `file` ascending. |
| `depth` | integer | 3 | The effective depth. Default `1`. A value above `10` becomes `10`. |
| `scope` | string | 3 | Present only with `--scope`. The value as passed. |
| `warnings` | string[] | 3 | One string for each stderr warning line. Same text, same order. |

`files[]` entry:

| Key | Type | Stage | Rule |
|-----|------|-------|------|
| `path` | string | 1 | Project-relative, `/` separators. |
| `gitStatus` | `A`, `M`, `D`, `T` | 1 | After rename expansion. Never `R`. |
| `renamedFrom` | string | 1 | Only on a rename target. The project-relative old path. |
| `status` | `modified`, `added`, `removed` | 2 | The D2 table. |
| `nodes` | `{ added, removed, changed }` | 2 | Each `integer` or `null`. |
| `edges` | `{ added, removed }` | 2 | Each `integer` or `null`. |
| `deltaReason` | `scan-current`, `over-budget` | 2 | Present if and only if the five counts are null. |

`blastRadius[]` entry: `file` (string, project-relative), `dependentCount` (integer, equals `dependents.length`), `dependents` (sorted by `path` ascending). `dependents[]` entry: `path` (project-relative), `group` (`source` or `test`; `test` if and only if `isTestFile(path)`).

### 6.3 Human output pins

Phase 1: each `files` path appears on one line with its label (`added`, `modified`, `removed`). A rename target line holds `renamed from <old path>`. One line is `Ignored: <n>` and one is `Unknown: <n>`.
Phase 2: a null-count file line holds its reason. One line is `Totals: nodes added <n>, removed <n>, changed <n>; edges added <n>, removed <n>`. Tests parse the labeled integers and compare them with the JSON totals (A3).
Phase 3: each changed file has a line `<file>: <n> dependents`. Below it, `source (<n>):` and `tests (<n>):` blocks list their paths, printed when `<n>` is above `0`. Tests check that `<n>` equals the number of listed paths.

## 7. Fixtures

All fixtures use `mkdtempSync(join(tmpdir(), "rg-diff-test-"))`. `afterAll` removes them. No test writes to a tracked path, calls `process.chdir`, or changes `process.env` without a `finally` restore. Each file builds its fixture once in `beforeAll` with a 120 000 ms limit. Bun's default test limit is 5000 ms, so every heavy test sets its own limit. Fixture git calls run with `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `-c user.name=T -c user.email=t@example.com -c commit.gpgsign=false`.

### 7.1 F-G: the main git repository (`makeDiffFixture()` in `graphing-tools/diff-fixtures.ts`)

`tsconfig.json` holds `include: ["src/**/*.ts", "src/**/*.tsx"]`. The scan database lives outside the repository: `main(["bun","repo-graph","scan",root,db])` runs on the C1 tree. Every function has one purpose and no unresolved call (no `console.*`, no method call on a value).

| File | C1 (base, scanned) | C2 (`change`) | C3 (`churn`) | Working tree |
|------|--------------------|---------------|--------------|--------------|
| `src/a.ts` | `alpha` (JSDoc, calls `helper`), `beta` (JSDoc), `helper` | `alpha` gains one line: `const doubled = beta(n);` and `return helper(doubled);` | | |
| `src/a.test.ts`, `src/latest.ts` | import and call `alpha` | | | |
| `src/b.ts` | `useAlpha` returns `alpha(1)` | | | edit to `alpha(1) + 1` (same line count) |
| `src/app/top.ts` | imports `useAlpha` from `../b` | | | |
| `src/c.tsx` | `return "c";` | `return "changed";` | | |
| `src/doc.ts` | `/** Original text. */` on `documented` | `/** Changed text. */` | | |
| `src/tagged.ts` | `function tagged` (not exported) | `export function tagged` (same line count) | | |
| `src/gone.ts`, `src/user.ts` | `gone`; `user.ts` imports it | `git rm gone.ts` | | |
| `src/old.ts`, `src/user2.ts` | `legacy`, `legacyTwo`; `user2.ts` imports `legacy` | `git mv old.ts renamed.ts` (100%) | | |
| `src/sp ace é.ts` | `return 1;` | `return 2;` | | |
| `src/stable.ts` | `stable` | | `git rm` | |
| `src/new.ts` | | added: arrow function plus an interface | | |
| `src/ghost.ts` | | added | `git rm` | |
| `src/extra.ts` | | | added | |
| `src/staged.ts` | | | | added and `git add` (not committed) |
| `src/untracked.ts` | | | | untracked |
| `README.md`, `data.json`, `src/script.js` | present | each edited | | |

Tag `v-base` marks C1. A tag named `rg;touch${IFS}pwned` marks C1 (shell-safety, D1-12). Added and deleted files have unrelated content, so `-M` pairs only `old.ts` with `renamed.ts`. FX-1 asserts that.

Reference refs (never relative to a moving HEAD in prose; the table gives the result at C3 plus the working tree):

| Ref | Mode | `files` (path gitStatus) | `ignored` |
|-----|------|--------------------------|-----------|
| `HEAD~2` | working tree | a M, b M, c.tsx M, doc M, extra A, gone D, new A, old D, renamed A (`renamedFrom` old), `sp ace é` M, stable D, staged A, tagged M (13 entries, all under `src/`) | 3 |
| `HEAD~2` | `--committed` | the 13 minus `b.ts` and `staged.ts` (11 entries) | 3 |
| `HEAD` | working tree | b M, staged A | 0 |
| `HEAD` | `--committed` | none | 0 |
| `HEAD~1` | `--committed` | extra A, ghost D, stable D (Phase 2 and 3 only; Phase 1 tests must not use this ref, because Phase 2 turns `ghost.ts` into `unknown`) | 0 |

Phase 1 tests use only the first four rows.

### 7.2 Other fixtures

- F-H (monorepo shape): a repository whose project root is the subdirectory `pkg/` (`pkg/tsconfig.json`, `pkg/src/p.ts`). One commit changes `pkg/src/p.ts` and a file outside `pkg/`. The scan runs on `pkg/`.
- F-I (scale, Phase 2): 501 files `src/f0000.ts` to `src/f0500.ts`, one function each, committed and scanned. Then every file gets an appended comment line, and `src/zadded.ts` is created and `git add`ed. A real scan is preferred. Hand-inserted `files` and `nodes` rows are allowed if the scan takes over 60 s.
- DB helpers: `makeBareDb(projectRoot | undefined)` (`createSchema` plus `setMeta`), `copyDb(fixture)` (file copy, so a test never mutates the shared database), `makeCurrentDb(fixture, files[])` (copy, then `main(["bun","repo-graph","update",copy,...absPaths])`), `withSyntheticImporters(copy, n)` (n `file` nodes with `imports` edges that target `file:<root>/src/a.ts`), `corruptDb(dir)` (garbage bytes).
- Non-git directory: a temp directory with one `.ts` file and a scan. The test sets `GIT_CEILING_DIRECTORIES` to its parent (restored in `finally`) and asserts that `git rev-parse --is-inside-work-tree` fails there (A4).
- Oracles, independent of `diff.ts`: `scan` of the final working tree into `ref.db` and plain `COUNT(*)` SQL (nodes by `file_path`; edges whose source node has that `file_path`); the existing `affected` command for dependents.

### 7.3 Test files

| Phase | New files |
|-------|-----------|
| 1 | `graphing-tools/diff-fixtures.ts`, `graphing-tools/diff.test.ts`, `graphing-tools/diff-cli.test.ts` |
| 2 | `graphing-tools/diff-classify.test.ts` |
| 3 | `graphing-tools/diff-blast.test.ts`, `graphing-tools/diff-guard.test.ts` |
| 4 | `graphing-tools/diff-docs.test.ts` |

Red tests reach modules through `main()`, `parseArgs`, `fs` reads, and dynamic imports with a non-literal specifier. `bun run typecheck` therefore stays green at Red. Red records any function name it picks in the file header (precedent: `verify.test.ts`). Green follows the header.

### 7.4 Rule for `derived` values

A value marked `derived` follows from the scanner code. Red confirms each one with the existing `scan` and `affected` commands on the fixture and records the observed value in the Red log. A mismatch goes to the orchestrator and not into the test.

## 8. Phase 1 — Red: discovery and the verb

Risk: `medium` (a new verb that starts git with user input, and a moved helper). Review applicability: security applies (git with a user ref; the DB sets the git cwd); UX/API applies (flags, exit codes, messages, JSON); adversarial testing applies (section 15); browser does not apply.

| ID | File | Asserts | Red now | Falsified by |
|----|------|---------|---------|--------------|
| FX-1 | diff.test.ts | Fixture control: the C1 scan holds nodes for all 14 C1 TypeScript paths; `git diff -M --name-status HEAD~2` shows exactly one `R`; `src/untracked.ts` is untracked; `src/staged.ts` is staged. | passes (control) | A fixture with a second rename or a missing file (A4). |
| D1-1 | diff.test.ts | `diff <db> HEAD~2 --json`: exit `0`; stdout parses; `ref` is `HEAD~2`; `committed` is `false`; `files` (`path`, `gitStatus`) equal the 13-row table in order; `renamedFrom` is `src/old.ts` on `src/renamed.ts` only; `unknown` is `0`; `ignored` is `3`; `README.md`, `data.json`, `src/script.js` are absent; `src/c.tsx` and `src/sp ace é.ts` are present. | fails | Missing `-z` (quoted path), a leaked untracked or non-TypeScript file, a wrong letter, a wrong sort. |
| D1-2 | diff.test.ts | `--committed` gives the 11-row list, `committed` is `true`, and `src/b.ts` and `src/staged.ts` are absent. | fails | A flag that is parsed and ignored. |
| D1-3 | diff.test.ts | Human mode on `HEAD~2`: `src/gone.ts` has `removed`, `src/a.ts` has `modified`, `src/new.ts` has `added`; the rename target line holds `renamed from src/old.ts`; one line is `Ignored: 3`; one is `Unknown: 0`. | fails | A missing label or count. |
| D1-4 | diff.test.ts | Rename and delete in JSON: `src/old.ts` is `D`; `src/renamed.ts` is `A` with `renamedFrom`; `src/gone.ts` is `D`; no entry is `R`; entries that are not rename targets have no `renamedFrom` key (`in` check). | fails | A rename reported as `M` or `R`; a `renamedFrom` on a plain add. |
| D1-5 | diff.test.ts | Untracked and staged boundary. Preconditions: `src/untracked.ts` exists and is untracked. Then `src/untracked.ts` is absent from `files` and `src/staged.ts` is present as `A`. | fails | A listing built with `status` or `ls-files --others`. |
| D1-6 | diff.test.ts | Ref forms. The tag `v-base`, the full sha, the 7-character sha, and `HEAD~2` give equal `files` arrays. | fails | A ref that is used unresolved. |
| D1-7 | diff.test.ts | Empty and small diffs. `HEAD --committed`: exit `0`, `files` is `[]`, `ignored` is `0`. `HEAD` (working tree): `src/b.ts` `M` and `src/staged.ts` `A`. | fails | A crash on an empty diff. |
| D1-8 | diff.test.ts | F-H. `diff <db> HEAD~1 --committed --json`: `files` is `[{ path: "src/p.ts", gitStatus: "M" }]` (relative to the project root); the outside file is absent. | fails | `cwd` set to another directory, or a missing `--relative` (path `pkg/src/p.ts`). |
| D1-9 | diff.test.ts | Invalid refs: `no-such-ref`, `HEAD~99`, `HEAD^{tree}`, `a..b`, `HEAD..HEAD~1`, `HEAD HEAD`. Each row: exit `2`, stderr holds the ref and `does not name a commit` or `is not valid`, stderr has no `git work tree`, stdout is empty. | fails | An exit `4`, a stack trace, or the work-tree message. |
| D1-10 | diff.test.ts | Not a work tree. Row a: a non-git root with `HEAD`. Row b: the same root with `no-such-ref` (still the work-tree message). Row c: project root `<fixture>/.git` (`rev-parse` prints `false` and exits `0`). Each row: exit `2`, stderr holds `not inside a git work tree` and the root, stderr has no `does not name a commit`, stdout is empty. Preconditions per section 7.2. | fails | A check that reads only the exit code; a ref check that runs first (M6). |
| D1-11 | diff.test.ts | Row a: a DB from `makeBareDb(undefined)` gives exit `2` and `no project root`. Row b: a missing DB path gives exit `2` and `Database not found: <path>`, also with `--json`. Both leave stdout empty. | fails | A crash, or exit `1` as `verify` does. |
| D1-12 | diff.test.ts | Shell safety. The ref `rg;touch${IFS}pwned` resolves to C1: exit `0`, `files` equal the `v-base` result. Neither the project root nor `process.cwd()` gains an entry that starts with `pwned`. | fails | Any shell interpolation (M4). |
| D1-13 | diff.test.ts | Read-only, both modes: the SHA-256 and mtime of the DB file stay equal; no `-wal`, `-shm`, or `-journal` file appears; `git status --porcelain=v1 -z` of the repository stays equal. | fails | A write path. |
| CLI-1 | diff-cli.test.ts | Parser: no flag, each flag alone, all flags, both orders, `-j`, `-d 3`, flags before the positionals. `depth` is a number. | fails | A wrong shape. |
| CLI-2 | diff-cli.test.ts | Usage table (below). Each row: `main` returns exactly `2`, stderr holds a line that starts with `Usage`, stdout is empty. | fails | An exit `3`, a throw, or a started run. |
| CLI-3 | diff-cli.test.ts | `help diff` prints the usage line, the five flags, and the baseline sentence. The `Commands:` block has a line that matches `^  diff\s+\S`. | fails | A missing row or sentence (A6, A11). |
| CLI-4 | diff-cli.test.ts | Real process (`Bun.spawn`, `cwd` set to a non-git temp directory): a valid `--json` run exits `0` with the D1-1 `files`; an invalid ref exits `2`; `--bogus` exits `2`; a missing DB exits `2`; a garbage DB (`corruptDb`) exits `4` with non-empty stderr that does not start with `Usage`. | fails | A broken process-level exit path, or a git call that uses the process `cwd`. |
| ARC-1 | diff-cli.test.ts | Static, after comment stripping. `git.ts` exports `runGit` and `resolveGitRef`. `verify.ts` defines neither and imports `./git`. `diff.ts` imports `./git` and holds no `execFileSync`, `execSync`, `spawn`, `child_process`, or `shell: true`. `git.ts` holds no `shell: true` and no `execSync(`. No non-test file imports `diff-fixtures`. | fails | Duplicate git code (spec review F3), or a shell call. |
| ARC-2 | diff-cli.test.ts | Static. The body of `handleDiff` in `repo-graph.ts` holds `readonly: true`. | fails | A read-write open. Mutation M7 proves it. |

Usage table (CLI-2). Each row is a separate argument list after `diff`:

| Class | Rows |
|-------|------|
| Missing positional | none; `<db>` only |
| Extra positional | `<db> <ref> extra` |
| Unknown option | `<db> <ref> --bogus`; `<db> -x` |
| Missing value | `--depth` as the last argument; `--scope` as the last argument; `--scope --json` |
| Bad depth | `--depth abc`, `0`, `-1`, `2.5`, `1e1`, `""` |
| Repeated option | `--depth 1 --depth 2`; `--scope a --scope b` |
| Equals form | `--depth=3`, `--scope=src` |

Mutation receipts (Green runs each once, then reverts; `git diff` must be empty after each revert; the log records the failing IDs):
M1 remove `-M` (D1-1, D1-4 fail). M2 remove `-z` (D1-1 fails on `src/sp ace é.ts`). M3 run git from another cwd or drop `--relative` (D1-8 fails). M4 build the git call as one shell string (D1-12 and ARC-1 fail). M5 ignore `--committed` (D1-2 fails). M6 call `resolveGitRef` before the work-tree check (D1-10 row b fails). M7 open the DB without `{ readonly: true }` (ARC-2 fails).

## 9. Phase 2 — Red: classification

Risk: `medium` (the core comparison; a throwaway parse; never a write). Review applicability: security applies in part (the read-only handle and the budgets as resource bounds); UX/API applies (JSON and human output); adversarial testing applies; browser does not apply.
Red extends nothing in the Phase 1 files. FX-2 is a fixture control for every DB variant. It reads the exported `isFileStale`. The main DB gives `stale` for `src/a.ts` and `missing` for `src/new.ts` and `src/old.ts`. Each `makeCurrentDb` variant gives `current` for exactly the files it updated. `update` can fall back to a full scan, which would make more files current. So each variant also asserts that `src/stable.ts` still holds DB nodes and that `src/new.ts` is still `missing`.
The node and edge counts in D2-5 and D2-6 are `derived` (section 7.4). Param nodes and `param_flow` edges count like any other node and edge, because they carry the `file_path` of the file.

| ID | Asserts | Red now | Falsified by |
|----|---------|---------|--------------|
| FX-2 | Fixture control as above, for the main DB and for each variant that the Phase 2 tests use. | passes (control) | A `makeCurrentDb` that does not make a file current, or that triggers a full scan (A4). |
| D2-1 | `diff <db> HEAD~2 --json`: `status` is `modified` for a, b, c.tsx, doc, `sp ace é`, tagged; `added` for extra, new, renamed, staged; `removed` for gone, old, stable. `unknown` is `0`. | fails | A wrong row of the D2 table. |
| D2-2 | `HEAD~1 --committed`: `unknown` is `1`; `files` paths are exactly `src/extra.ts` and `src/stable.ts`; `src/ghost.ts` has no entry. | fails | A gone file with no nodes reported as `removed`. |
| D2-3 | Removed files. `src/gone.ts`, `src/old.ts`, `src/stable.ts`: `nodes.removed` and `edges.removed` equal the SQL counts on the DB (oracle); `added` and `changed` are `0`. Precondition: each count is above `0`. | fails | A count of zero (A4), or a miscounted edge. |
| D2-4 | Added files. `src/new.ts`, `src/renamed.ts`, `src/extra.ts`, `src/staged.ts`: `nodes.added` and `edges.added` equal the counts on `ref.db` (oracle); the other counts are `0`. Precondition: each count is above `0`. | fails | A parse that omits the file or its edges. |
| D2-5 | Criterion 1. `src/a.ts`: `nodes` is `{ added: 0, removed: 0, changed: 2 }` and `edges` is `{ added: 1, removed: 0 }` (`derived`: the file node and `alpha` change; `beta` and `helper` only move; one new resolved `calls` edge, and call metadata holds no line number, `scanner-core.ts:662`). | fails | An absolute-line compare (changed above 2); a JSON-text versus object mismatch on `beta`'s JSDoc (RA-4). |
| D2-6 | The `changed` fields. Same-line-count body edits: `src/b.ts` and `src/c.tsx` give `nodes` all `0` and `edges` all `0`. `src/doc.ts` (JSDoc text) gives `nodes.changed` `1`. `src/tagged.ts` (`export` added) gives `nodes.changed` `1`. `src/sp ace é.ts` gives all `0`. | fails | A compare without `summary`, `documentation`, or `tags`; a `Project` without the import files (`b.ts` shows false edges, M10). |
| D2-7 | Scan-current. A DB copy with `src/c.tsx` made current: the `c.tsx` entry has all five counts `null`, `deltaReason` is `scan-current`, `status` is `modified`; `totals` equal the sum over the other files; a human line holds `scan-current`. | fails | `0/0/0` reported for a current file. |
| D2-8 | Rename target with DB nodes (RA-2). A DB copy after `update <old.ts> <renamed.ts>`, ref `HEAD~2 --committed`: `src/renamed.ts` is `modified` with `renamedFrom` `src/old.ts`, null counts, `scan-current`; `src/old.ts` has no entry; `unknown` is `1`. | fails | A table row ignored (M14). |
| D2-9 | Parse budget on F-I (`HEAD`, working tree, `--json`): exit `0`; exactly 500 `modified` entries have integer counts and no `deltaReason`; `src/f0500.ts` has five `null` counts and `deltaReason` `over-budget`; `src/zadded.ts` is `added` with integer counts; one stderr line holds `over-budget`, `500`, and `src/f0500.ts`. Limit 300 000 ms. | fails | A budget of 499 or 501 (M11); an added file that takes a slot (M13); a wrong order. |
| D2-10 | Closure budget. A DB copy with 1001 synthetic importers of `src/a.ts`, ref `HEAD~2 --committed`, with and without `--json`: exit `2`; stderr holds `diff budget`, `2000 files`, `1000 relationship owners`; stdout is empty. | fails | An exit `0` or `4`; a message with no budget (M15). |
| D2-11 | Read-only through the full path (stale, added, removed, scan-current): SHA-256, mtime, and sidecar files of the DB stay equal; `git status --porcelain=v1 -z` stays equal. | passes (guard) | A write path. Mutation M12 proves it. |
| D2-12 | Stage 2 contract on `HEAD~2`: every entry has `status`, `nodes`, `edges`; counts are an integer or `null`; the five counts are all `null` if and only if `deltaReason` is present; `totals` hold five integers equal to the sum over entries with integers; `unknown` and `ignored` are integers. Human mode: one `Totals:` line whose labeled integers equal the JSON totals. | fails | A shape drift (A3: labeled fields only). |
| ARC-3 | `edgeKey` is exported from `persistence.ts` and returns `"s\u0000t\u0000calls\u0000forward\u00001\u0000"` for `{ source: "s", target: "t", type: "calls", direction: "forward", weight: 1, metadata: null }`. After comment stripping, `diff.ts` holds none of `runUpdate`, `persistGraph`, `persistPartialGraph`, `persistPartialSnapshotAtomically`. | fails for the export; the identifier check passes | A changed key format (silently changes incremental persistence); a write call. |

Mutation receipts: M8 compare absolute `line_start` and `line_end` (D2-5 fails). M9 drop `documentation` and `tags` from the compare (D2-6 fails). M10 parse the changed files only, without the closure files (D2-6 fails on `b.ts`). M11 set the budget to 501 (D2-9 fails). M12 call `runUpdate` (D2-11 and ARC-3 fail). M13 count added files against the budget (D2-9 fails). M14 map a rename target with nodes to `added` (D2-8 fails). M15 return exit `0` for an over-budget closure (D2-10 fails).

Receipts after Green: RC-3 `git diff <phase_base_sha>..HEAD -- graphing-tools/incremental.ts` prints nothing (RA-4). RC-4 `git diff -U0 <phase_base_sha>..HEAD -- graphing-tools/persistence.ts` prints no removed line except the one `function edgeKey(` signature.

## 10. Phase 3 — Red: blast radius and staleness guard

Risk: `medium` (traversal reuse, and the `--strict` exit contract). Review applicability: security does not apply (no new input boundary); UX/API applies (exit codes, warnings, JSON, output sections); adversarial testing applies; browser does not apply.
`dependents` below come from the fixture of section 7.1 and are `derived`. Red confirms them with `affected` (section 7.4).

| ID | Asserts | Red now | Falsified by |
|----|---------|---------|--------------|
| FX-3 | The FX-2 control for each variant that the Phase 3 tests use (`a.ts` current; `c.tsx` current; the five files current). | passes (control) | A variant that is not what its test assumes (A4). |
| D3-1 | `diff <db> HEAD~2 --json`: `blastRadius` has 13 entries in this order: `src/a.ts` (3), `src/b.ts` (1), `src/gone.ts` (1), `src/old.ts` (1), then the nine entries with `0` by path: `src/c.tsx`, `src/doc.ts`, `src/extra.ts`, `src/new.ts`, `src/renamed.ts`, `src/sp ace é.ts`, `src/stable.ts`, `src/staged.ts`, `src/tagged.ts`. `depth` is `1`. `src/a.ts` dependents are `src/a.test.ts`, `src/b.ts`, `src/latest.ts`. `src/b.ts` has `src/app/top.ts`. Every `dependentCount` equals `dependents.length`; dependents sort by path. | fails | A sort by path only (M19); a wrong hop count. |
| D3-2 | For every changed file that the DB holds, the `dependents` path set equals the `paths` of `repo-graph affected <db> <abs> --depth N --json` for N = 1, 2, 3 (oracle). At depth 2, `src/a.ts` includes `src/app/top.ts`. | fails | A private traversal (Criterion 4). |
| D3-3 | Removed files (Criterion 2). `src/gone.ts` lists `src/user.ts`; `src/old.ts` lists `src/user2.ts`; `src/stable.ts` lists none. Preconditions: each file is absent on disk and has `status` `removed`. | fails | A removed file with an empty radius. |
| D3-4 | Added files. `src/new.ts`, `src/extra.ts`, `src/staged.ts`, `src/renamed.ts`: `dependentCount` `0`, `dependents` `[]`. No entry lists its own `file`. Precondition: `affected` on `src/new.ts` reports `src/new.ts` itself (the hazard is real). | fails | A kept self-entry (M16). |
| D3-5 | `--scope src/app/ --depth 2`: `src/a.ts` dependents are `["src/app/top.ts"]` and its count is `1`; `files` still hold all 13 entries; `scope` is `"src/app/"`. Without the flag, the `scope` key is absent (`in` check). `--scope nomatch/` gives every `dependents` `[]` and keeps 13 `files`. | fails | A scope that filters changed files (M18). |
| D3-6 | Test split. `src/a.test.ts` has group `test`; `src/b.ts` and `src/latest.ts` have group `source` (`latest.ts` is the bare-word control). Human mode: the `tests (<n>):` block of `src/a.ts` holds `src/a.test.ts` only; the `source (<n>):` block holds the other two. | fails | A bare-word or unanchored classifier (M17, A7). |
| D3-7 | Depth clamp. `--depth 11` and `--depth 100`: `depth` is `10` and exactly one stderr line matches `/depth/i`. `--depth 10` and `--depth 5`: no stderr line matches `/depth/i`. | fails | A clamp at 11 or two warnings (M20). |
| D3-8 | Scan-current still has a blast radius. A DB copy with `src/a.ts` made current: the `a.ts` counts are `null` with `scan-current`; its `dependents` equal the D3-1 set. | fails | A skipped traversal for a current file (M22). |
| D3-9 | Closed contract (Criterion 3) on `HEAD~2`: the top-level keys are exactly `blastRadius`, `committed`, `depth`, `files`, `ignored`, `ref`, `totals`, `unknown`, `warnings`. With `--scope` the key `scope` joins them. `files[]` keys are within the table of section 6.2 and hold the required ones. `blastRadius[]` keys are exactly `dependentCount`, `dependents`, `file`. `dependents[]` keys are exactly `group`, `path`. `warnings` is a `string[]`. Stdout is one JSON document and stderr holds no JSON. | fails | A key that drifts or leaks. |
| D4-1 | Partition on a DB copy with `src/c.tsx` current, ref `HEAD~2`, no `--strict`: exit `0`. Each stale path (`a.ts`, `b.ts`, `doc.ts`, `sp ace é.ts`, `tagged.ts`) is on a stderr line that holds `stale` and `repo-graph update`. `src/c.tsx` is on a line that holds `scan-current` and `repo-graph update`. No stale path is on a `scan-current` line. The stale files have integer counts; `c.tsx` has `null`. No added or removed path is in any warning. | fails | A missing warning, or a wrong partition. |
| D4-2 | Same DB, `--strict --json`: exit `1`; stdout still parses as the full report; `warnings` hold the stale line. | fails | A report lost on exit `1`. |
| D4-3 | `HEAD~1 --committed --strict` on the main DB (added, removed, `unknown` only): exit `0`; stderr is empty. | fails | `--strict` on `missing` (M21, RA-1). |
| D4-4 | A DB copy with `a.ts`, `c.tsx`, `doc.ts`, `sp ace é.ts`, `tagged.ts` current, `HEAD~2 --committed --strict`: exit `0`; a `scan-current` line names all five and holds `repo-graph update`; their counts are `null`. Precondition: `isFileStale` is `current` for each. | fails | `--strict` on a current file (M21). |
| D4-5 | Mirror. For `HEAD~2 --depth 11 --json` on the partition DB, the non-empty stderr lines equal `warnings` (same text, same order). | fails | A warning that skips the JSON, or a progress line on stderr. |
| ARC-4 | `computeAffected` is exported from `affected.ts` and `computeAffected(db, [abs], { depth: 1, testsOnly: false, filter: undefined, projectRoot })` returns entries with `path`. After comment stripping, `diff.ts` holds neither `getStaleFiles` nor `buildFreshnessBlock`. | fails for the export; the identifier check passes | A copied traversal; a hash of every file in the DB. |

Mutation receipts: M16 drop the self-entry filter (the real kill is D3-2; D3-4 fails only with the added-file short circuit removed too). M17 classify tests with the bare word `test` (D3-6 fails). M18 apply `--scope` to the changed files (D3-5 fails). M19 sort by path only (D3-1 fails). M20 clamp at 11 or warn twice (D3-7 fails). M21 make `--strict` fail on `missing` or `scan-current` (D4-3 and D4-4 fail). M22 skip the traversal for a current file (D3-8 fails).

Receipt RC-5 after Green: `git diff -U0 <phase_base_sha>..HEAD -- graphing-tools/affected.ts | grep -E '^-[^-]'` prints two lines (the old `function computeAffected(` export line and the reach-table cache change).

## 11. Phase 4 — acceptance and hardening

Risk: `low` (docs and receipts). Review applicability: UX/API applies to the docs; security, adversarial testing, and browser do not apply.
Phase 4 starts with one artifact test, then the doc edits (the only Red/Green inside Phase 4).

| ID | Asserts | Falsified by |
|----|---------|--------------|
| DOC-1 | `README.md`, `graphing-tools/README.md`, and the `## Commands` section of `.agents/skills/build-graph/SKILL.md` each hold a line that matches `^repo-graph diff\b` and names `--committed`, `--json`, `--depth`, `--scope`, and `--strict`. `README.md` and the skill hold the sentence `does not rebuild the graph at <git-ref>`. The Exit Codes section of `graphing-tools/README.md` mentions `diff` and `--strict`. `graphing-tools/README.md` names the keys `blastRadius`, `deltaReason`, and `renamedFrom`. | A doc that lists fewer flags than the usage constant (A11); the bare word "diff" (A7). |

Receipts (commands, not tests). Run from the repo root through `H`. Record the exit code and the output in the role log.

| ID | Pass condition |
|----|----------------|
| R1 | Scratch clone smoke. `S=$(mktemp -d /home/daniebo/.cache/repo-graph-scratch/diff-accept-XXXXXX)`; clone this repository into `$S/clone`; scan it; add one line inside `toRelativePath` in `graphing-tools/paths.ts`; run `diff <db> HEAD --json`. Exit `0`; `paths.ts` has `status` `modified`; record the observed `nodes` and `edges` counts. A different count than D2-5 is judged against D2-5, not forced. |
| R2 | Performance. Scan this repository into `$S/graph.db`. Run `bash -c "time bun graphing-tools/repo-graph.ts diff $S/graph.db HEAD~50 --json > $S/out.json"`. Exit `0`; wall time under 30 s; record `files.length` (must be at most 500). The D2-9 duration from the Green log is the scale figure. |
| R3 | Read-only. `sha256sum` of `$S/graph.db` before and after R2 are equal. |
| R4 | Compiled binary. `bun run build`; then `./bin/repo-graph diff $S/graph.db HEAD~1 --json` exits `0`; `./bin/repo-graph diff $S/graph.db no-such-ref` exits `2`; `./bin/repo-graph diff --bogus` exits `2`. No install step. |
| R5 | `bun run check` exits `0`; `bun run generate` moved the paths of the new files in `measure/generated/architecture.json` (judge by moved paths, not by an empty diff). |

## 12. Acceptance-criteria matrix

| # | Criterion (short form, `spec.md:105-111`) | Proof |
|---|-------------------------------------------|-------|
| 1 | One added line inside one function gives `modified` with correct node counts. | D2-5, D2-6, R1 |
| 2 | A deleted file is `removed` and lists its former importers. | D2-1, D2-3, D3-3 |
| 3 | `--json` parses and matches the schema (contract test). | D1-1 (stage 1), D2-12 (stage 2), D3-9 (closed), CLI-4 |
| 4 | `--depth 3` equals `affected` for the same files. | D3-2 |
| 5 | Test dependents are separate from source dependents. | D3-1, D3-6 |
| 6 | An invalid ref exits `2` with an actionable message. | D1-9, CLI-4 |
| 7 | Stale warns with real counts and `--strict` exits `1`. Scan-current warns with null counts and never triggers `--strict`. | D4-1, D4-2, D4-4, D2-7 |

Behavior rules: D1 is D1-1 to D1-13. D2 is D2-1 to D2-12. D3 is D3-1 to D3-9. D4 is D4-1 to D4-5. The read-only rule is D1-13, D2-11, ARC-2. POSIX-safe git is D1-12 and ARC-1. "Existing tests pass without modification" is `FULL`, `EXISTING_SET`, and receipt RC-1. The 30 s rule is R2.

Receipt RC-1: `git diff --name-status --diff-filter=MD <phase_base_sha>..HEAD -- '*.test.ts'` prints nothing. RC-2: `git diff --stat <phase_base_sha>..HEAD -- graphing-tools/verify.ts` shows only the helper removal and the `./git` import.

## 13. Green rules

- Green does not edit an assertion of a Red test. A needed change goes back to the orchestrator.
- Green keeps `runGit` and `resolveGitRef` text verbatim in `git.ts` (add `export`). The unchanged verify tests prove the move.
- Green writes JSDoc for each exported function (`AGENTS.md`).
- Green never persists. It opens the DB with `{ readonly: true }` and parses in memory.

## 14. Architecture guardrails and changed-contract risks

- Additive contract only: `Subcommand` gains `diff`; `ExitCode` stays `{ Success: 0, NotFound: 1, Ambiguous: 2, Misuse: 3, RuntimeError: 4 }` (guarded by `benchmark-cli.test.ts` CLI-3).
- Edge identity (`edgeKey`) feeds incremental persistence. ARC-3 pins the key format. A changed key would change `update` results.
- `eslint.config.js` element `tools` is `graphing-tools/*`, so `git.ts`, `diff.ts`, and `diff-fixtures.ts` pass. ESLint selects no `.ts` file today (`tech-debt.md`), so ARC tests are the boundary guard.
- `tsc` includes `graphing-tools/**/*.ts`, so test type errors fail `bun run typecheck`. Red avoids literal imports of missing modules.
- Compiled binary: `bun build --compile` follows `repo-graph.ts` into `diff.ts` and `git.ts`. Receipt R4 proves it.
- Generated facts: run `bun run generate` before each commit under `measure/`. `generated_at` changes every run, so judge by moved paths (lesson 2026-12-03).
- `benchmark-cli.test.ts` ARC-1 scans every non-test `graphing-tools/*.ts` for `../benchmark/`. The new files must not import it.

## 15. Adversarial and boundary cases (input for the adversarial role)

| ID | Case | Expected result | Covered by |
|----|------|-----------------|------------|
| A-1 | Ref with shell characters | Resolves as argv; no side effect | D1-12 |
| A-2 | Ref that is a range, a tree, or has a space or a leading dash | Exit `2` | D1-9, CLI-2 |
| A-3 | `rev-parse` prints `false` with exit `0` | Work-tree message, exit `2` | D1-10 row c |
| A-4 | A hostile repository config (for example `core.fsmonitor`) runs a command when git starts in the DB project root | Not specified; the same exposure as `verify --diff`. Security review decides. | none |
| A-5 | Changed `.ts` file with a syntax error | Not specified. Recommended: the report completes and exits `0`. | none |
| A-6 | Unresolved calls after an edit (RA-11) | Not specified; false edge pair | none |
| A-7 | A file that git lists as deleted and the DB never scanned | `unknown`, no entry | D2-2 |
| A-8 | Non-TypeScript rename (`.md` to `.md`) | Not specified (count of `ignored`: 1 or 2) | none |
| A-9 | `--scope` that is a sibling prefix (`src` and `src2/`) | Not specified (RA-10) | none |
| A-10 | Over-budget closure with a project that has a huge reverse fan-in | Exit `2` | D2-10 |
| A-11 | A diff of more than 500 stale files | 500 parsed, the rest null | D2-9 |

Each row that says "Not specified" is a spec gap. Green chooses a behavior and records the choice in the Green log. No test pins those rows.

## 16. Risk and review summary

| Phase | Risk | Security | UX/API | Adversarial | Browser |
|-------|------|----------|--------|-------------|---------|
| 1 | medium | applies | applies | applies | n/a |
| 2 | medium | applies in part | applies | applies | n/a |
| 3 | medium | n/a | applies | applies | n/a |
| 4 | low | n/a | applies (docs) | n/a | n/a |

## 17. Anti-pattern coverage per phase

| Anti-pattern | Phase 1 | Phase 2 | Phase 3 | Phase 4 |
|--------------|---------|---------|---------|---------|
| A3 labeled integers | Counts come from named JSON fields (`ignored`, `unknown`). Human counts use `Ignored: <n>`. No `\d+` search. | Oracle counts by named SQL; `Totals:` labeled line parsed and compared to JSON. | `source (<n>):` blocks parsed and compared to the listed paths. | n/a |
| A4 vacuous pass | FX-1 control; D1-5 and D1-10 preconditions; exit `0` always pairs with a content check. | FX-2; oracle counts must be above `0`; D2-11 and the ARC-3 identifier check pass at Red, so mutation M12 proves them. | D3-4 and D4-4 preconditions; ARC-4. | R1 records observed counts. |
| A5 false claim | Red log lists failing and passing IDs from a real run. | Same. | Same. | A task is `[x]` only after `FULL` exits `0` with `skip` `7`. |
| A6 registry overstatement | CLI-3 pins the baseline sentence. | No text claims "change since the ref" for counts. | Same. | The registry note names the baseline decision and the nodes-versus-ref limit. |
| A7 over-broad filter | Ignored count uses the anchored extension rule. | n/a | `isTestFile` with `latest.ts` control (D3-6). Warnings found by labeled substrings, not bare words. | DOC-1 uses anchored lines. |
| A9 archived-path reference | No test reads `measure/tracks/git_diff_mode_20260716/`. Fixtures live in `tmpdir()`. | Same. | Same. | The closeout moves the track to `measure/archive/`. |
| A10 generated drift | `bun run generate` before the strategy and each phase commit. | Same. | Same. | R5. |
| A11 doc-to-code drift | CLI-3 checks the help text against the parser. | n/a | n/a | DOC-1 checks each doc line against the usage constant. |

## 18. Plan amendments (spec and plan edits owed)

The strategy role does not edit `spec.md` or `plan.md`. The orchestrator applies these edits. If an edit stays undone, this file records the decision.

| ID | Edit | Due before |
|----|------|------------|
| P1 | Mark plan Phase 1 task "Define diff command contract" `[x]` with `Evidence: spec.md D2 at 24527eb; test-strategy.md sections 5 and 6` (RA-8). | Phase 1 Red |
| P2 | Phase 1 Red: name `graphing-tools/diff.test.ts`, `graphing-tools/diff-cli.test.ts`, and the helper `graphing-tools/diff-fixtures.ts`. Add the tests D1-1 (JSON fields), D1-11, D1-12, D1-13, ARC-1, ARC-2 (review F13). | Phase 1 Red |
| P3 | Phase 2 Red: name `graphing-tools/diff-classify.test.ts`. Add D2-2, D2-3, D2-8, D2-10. Move the bullet "scan-current file ... still computes its blast radius" to Phase 3 (D3-8). | Phase 2 Red |
| P4 | Phase 3 Red: name `graphing-tools/diff-blast.test.ts` and `graphing-tools/diff-guard.test.ts`. Add D3-3, D3-4, D3-9, D4-3. | Phase 3 Red |
| P5 | Phase 4: add `graphing-tools/diff-docs.test.ts` (DOC-1) before the doc task, and the receipts R1 to R5. | Phase 4 |
| P6 | `spec.md`: D1 exit table adds `2` for an over-budget closure and an unknown project root; D2 renames the closure rule "Parse closure"; D2 and D3 state RA-3, RA-6; D4 states RA-1. | Phase 1 Red (advisory) |

## 19. Artifact tests, live-behavior tests, and receipts

| Kind | Tests | What a pass proves |
|------|-------|--------------------|
| Live behavior | D1-1 to D1-13, CLI-1, CLI-2, CLI-4, D2-1 to D2-12, D3-1 to D3-9, D4-1 to D4-5 | The code does what the spec says, against real git, a real database, and a real process. |
| Static or artifact | ARC-1, ARC-2, ARC-3 (identifier part), ARC-4 (identifier part), CLI-3, DOC-1 | A file holds a line, an export, or an absence. A pass does not prove behavior. Mutations M4, M7, M12, M21 and anchored lines give the proof. |
| Fixture control | FX-1, FX-2, FX-3 | The fixture holds its preconditions. |
| Receipt | RC-1 to RC-5, R1 to R5, M1 to M22 | A recorded command result. A receipt does not run in `bun test`. |

## 20. Falsification summary

Every test in sections 8 to 11 names its falsifying condition. The tests that pass at Red (FX-1, FX-2, FX-3, D2-11, and the identifier parts of ARC-3 and ARC-4) get their proof from controls and from mutation receipts M12 and M21. A test without a falsifying condition is a defect of this strategy and goes back to the Strategy role.
