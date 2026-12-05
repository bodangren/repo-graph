# CI/CD setup for the repo-graph GitHub Action

This guide shows how to add the repo-graph GitHub Action to a repository. It
shows how to read the impact report and how to repair a failed run.

## Add the action

Copy `.github/workflows/repo-graph.yml` from this repository into the consumer
repository. Replace the `<sha>` placeholder with a release commit sha.

Action reference: bodangren/repo-graph/.github/actions/repo-graph-action@<sha>

Checkout depth: `fetch-depth: 0` is required, because the base checkout needs the base commit in the local repository.

Action pin: reference the action by commit sha, because a floating tag can move to another commit.

Token: keep the default workflow token; a personal token never matches its own comment, so every run adds a duplicate comment.

The workflow runs on the `pull_request` trigger with the `opened` and
`synchronize` types. The job keeps `contents: read` and `pull-requests: write`.
The job stops after 10 minutes.

## Install and build

The action builds the binary on the runner in three steps.

Bun version: 1.3.14

Install step: `oven-sh/setup-bun` installs Bun, `bun install --frozen-lockfile` installs the dependencies from the lockfile, and `bun run build` compiles the binary.

Binary path: the build writes `bin/repo-graph`, and `bin/repo-graph.exe` on Windows.

The build runs at the action repository root. The binary comes from the
committed action source, and not from the pull-request tree.

## Cache, first pull request, and forks

Cache key: repo-graph-<os>-<base-sha>

The key holds the runner operating system and the base commit sha. The action
saves the base database after the scan, and only on a cache miss.

First pull request: the first pull request has no cached base database, so the base scan runs.

Cache hit: a cache hit skips the base checkout and the base scan.

Fork pull request: a fork pull request gets the report in the job summary and no comment, because its read-only token cannot write to the base repository.

## The impact report and the marker

Marker: <!-- repo-graph-impact -->

The action updates the first comment whose body starts with the marker. A
comment written by a person never matches, so the marker belongs to the bot
comment only.

Report metrics: Nodes added, Nodes removed, Nodes changed, Edges added, Edges removed.

The metric rows count the change between the base scan and the pull-request
tree. A count of `n/a` means that the count is unknown, not zero. The affected
entry points section lists the dependent files of every changed node.

## fail-on-impact and critical-paths

Critical path: set `fail-on-impact: true` and list the project-relative globs in `critical-paths` to fail the job on a critical change.

The globs are separated by commas or by newlines. A changed file, or a
dependent file, that matches a glob fails the job with exit code 1.

## Troubleshooting

Exit codes: 0 success; 1 critical impact; 2 usage error; 4 runtime error.

Memory limit: 4096 MiB

Memory stop: a scan above REPO_GRAPH_MAX_RSS_MB stops the run and exits with code 4.

Comment cap: 60000 characters

Comment list cap: the upsert reads 10 pages of 100 comments, so the marker must sit within the first 1,000 comments; a marker past that cap gives a duplicate comment.

Failed base checkout: the checkout error names the base sha, and the run stops before the scan.

## Security posture

Trusted posture: a same-repo pull_request branch can read the token; a fork pull_request cannot.

Pull-request .env residual: the compiled scan and diff children read a .env file from their working directory, so a .env can set GIT_CONFIG_GLOBAL, GIT_DIR, GIT_WORK_TREE, or REPO_GRAPH_MAX_RSS_MB; no token is reachable because runProcess drops every variable whose name matches /TOKEN/i.

Later fix: run the scan and diff children in a safe child working directory outside the pull-request tree.

Checkout credentials: the checkout holds `persist-credentials: false`, so the pull-request tree holds no token in `.git/config`.

Build flag: the build uses `--no-compile-autoload-bunfig`, so the compiled binary loads no pull-request `bunfig.toml` preload.

## Verification status

Later gate: the live runner receipt stays a later gate; this guide reports no live run.
