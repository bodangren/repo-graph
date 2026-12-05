# CI/CD setup for the repo-graph GitHub Action

This guide shows how to add the repo-graph GitHub Action to a repository. It
also shows how to read the impact report and repair a failed run.

## Add the action

Copy `.github/workflows/repo-graph.yml` from this repository into the consumer
repository. Replace the `<sha>` placeholder with a release commit sha.

Action reference: `bodangren/repo-graph/.github/actions/repo-graph-action@<sha>`

Checkout depth: `fetch-depth: 0` is required, because the base checkout needs the base commit in the local repository.

Action pin: Reference the action by commit sha. A floating tag can move to another commit.

Token: Keep the default workflow token. A personal token never matches its own comment. Every run then adds a duplicate comment.

Inputs: The action accepts `base-ref`, `working-directory`, `github-token`, `comment-on-pr`, `fail-on-impact`, and `critical-paths`.

Outputs: The action sets `nodes-changed`, `edges-changed`, and `impact-report`.

A consumer-set `base-ref` has no effect. The entry step sets it from the pull-request base sha.

The workflow runs on the `pull_request` trigger. It uses the `opened` and
`synchronize` types. The job keeps `contents: read` and `pull-requests: write`.
The job stops after 10 minutes.

## Install and build

The action builds the binary on the runner in three steps.

Bun version: 1.3.14

Install step: `oven-sh/setup-bun` installs Bun. `bun install --frozen-lockfile` installs the dependencies from the lockfile. `bun run build` compiles the binary.

Binary path: The build writes `bin/repo-graph`. It writes `bin/repo-graph.exe` on Windows.

The build runs at the action repository root. The binary comes from the
committed action source. It does not come from the pull-request tree.

## Cache, first pull request, and forks

Cache key: `repo-graph-<os>-<base-sha>`

The key holds the runner operating system. It also holds the base commit sha.
The action saves the base database after the scan. It saves the database only
on a cache miss.

First pull request: The first pull request has no cached base database. The base scan therefore runs.

Cache hit: A cache hit skips the base checkout. It also skips the base scan.

Fork pull request: A fork pull request gets the report in the job summary. It gets no comment. Its read-only token cannot write to the base repository.

## The impact report and the marker

Marker: `<!-- repo-graph-impact -->`

The action updates the first comment whose body starts with the marker. A
comment written by a person never matches. The marker therefore belongs to the
bot comment only.

Report metrics: Nodes added, Nodes removed, Nodes changed, Edges added, Edges removed.

The metric rows count the change between the base scan and the pull-request
tree. A count of `n/a` means that the count is unknown. It does not mean zero.
The affected entry points section lists the dependent files of every changed node.

## fail-on-impact and critical-paths

Critical path: Set `fail-on-impact: true`. List the project-relative globs in `critical-paths`. The job then fails on a critical change.

The globs are separated by commas or by newlines. A changed file that matches
a glob fails the job. A dependent file that matches a glob also fails the job.
Each failure uses exit code 1.

## Troubleshooting

Exit codes: 0 success; 1 critical impact; 2 usage error; 4 runtime error.

Memory limit: 4096 MiB

Memory stop: A scan above REPO_GRAPH_MAX_RSS_MB stops the run. It exits with code 4. Raise the limit in the job env. Narrow the scan scope instead.

Comment cap: 60000 characters

Comment list cap: The upsert reads 10 pages of 100 comments. The marker must sit within the first 1,000 comments. A marker past that cap gives a duplicate comment.

Failed base checkout: The checkout error names the base sha. The run stops before the scan. Keep `fetch-depth: 0` so the base commit is present.

## Security posture

Trusted posture: A same-repo `pull_request` branch can read the token. A fork `pull_request` cannot.

Pull-request .env residual: The compiled scan and diff children read a .env file in their working directory. A .env file can set GIT_CONFIG_GLOBAL, GIT_DIR, GIT_WORK_TREE, or REPO_GRAPH_MAX_RSS_MB. A committed config can set `core.fsmonitor`, and git then runs that value as a hook. The child environment holds no token variable because `runProcess` drops every variable whose name matches `/TOKEN/i`. Injected child code can read the parent process environment through `/proc` on Linux. The token is therefore not isolated from a same-repo pull request.

Later fix: Run the scan and diff children in a safe child working directory. Keep the directory outside the pull-request tree.

Checkout credentials: The checkout holds `persist-credentials: false`. The pull-request tree therefore holds no token in `.git/config`.

Build flag: The build uses `--no-compile-autoload-bunfig`. The compiled binary therefore loads no pull-request `bunfig.toml` preload.

## Verification status

Later gate: The live runner receipt stays a later gate. This guide reports no live run.
