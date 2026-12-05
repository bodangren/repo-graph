import { spawn } from "child_process";
import { appendFileSync, existsSync } from "fs";
import { readFile } from "fs/promises";
import { join, resolve, sep } from "path";
import * as core from "@actions/core";
import { runAction } from "../../../graphing-tools/action-run";
import type { RunDeps, RunEvent } from "../../../graphing-tools/action-run";
import type { GhComment, GitHubClient } from "../../../graphing-tools/action-github";

/**
 * The thin entrypoint of the composite action.
 *
 * It reads the runner environment and the event payload, builds the real run
 * dependencies, and calls the run module. The run module owns the base
 * checkout, the base scan, the head checkout, the diff, the comment, and the
 * fork guard.
 */

const DEFAULT_GITHUB_API = "https://api.github.com";

/** One fetch response as the entrypoint reads it. */
interface FetchResult {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/** The fetch shape that the entrypoint and its tests supply. */
type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string }
) => Promise<FetchResult>;

/** One process result as the entrypoint runner returns it. */
interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** The options that build the real run dependencies. */
export interface EntryOptions {
  env: Record<string, string | undefined>;
  event: unknown;
  exec: (argv: string[], opts: { cwd: string }) => Promise<CliResult>;
  fetchImpl: FetchLike;
  append: (path: string, text: string) => void;
  setFailed: (message: string) => void;
  repoRoot: string;
}

/**
 * Escape the characters that a workflow command uses.
 *
 * A carriage return becomes `%0D`, a line feed becomes `%0A`, and `::`
 * becomes `%3A%3A`, so a hostile path cannot inject a workflow command.
 *
 * @param text Text that reaches a step summary or a failure message.
 * @returns The escaped text.
 */
export function escapeCoreText(text: string): string {
  return text.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/::/g, "%3A%3A");
}

/** Resolve the working directory against the repository root, and keep it inside. */
function resolveWorkingDirectory(workingDirectory: string, repoRoot: string): string {
  const root = resolve(repoRoot);
  const target = resolve(root, workingDirectory);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`Usage: working-directory leaves the repository root: ${workingDirectory}`);
  }
  return target;
}

/** The built binary of the runner, with the Windows name. */
function defaultBinaryPath(repoRoot: string): string {
  const name = process.platform === "win32" ? "repo-graph.exe" : "repo-graph";
  return join(repoRoot, "bin", name);
}

/** Read the pull-request facts of the event payload. */
function readEventFacts(payload: unknown): RunEvent {
  const event = (payload ?? {}) as Record<string, unknown>;
  const pullRequest = (event["pull_request"] ?? {}) as Record<string, unknown>;
  const repository = (event["repository"] ?? {}) as Record<string, unknown>;
  const base = (pullRequest["base"] ?? {}) as Record<string, unknown>;
  const head = (pullRequest["head"] ?? {}) as Record<string, unknown>;
  const headRepository = (head["repo"] ?? {}) as Record<string, unknown>;
  return {
    repository: String(repository["full_name"] ?? ""),
    headRepoFullName: String(headRepository["full_name"] ?? ""),
    baseSha: String(base["sha"] ?? ""),
    headSha: String(head["sha"] ?? ""),
  };
}

/** The pull-request number of the event payload. */
function issueNumberOf(payload: unknown): number {
  const event = (payload ?? {}) as Record<string, unknown>;
  const pullRequest = (event["pull_request"] ?? {}) as Record<string, unknown>;
  return Number(pullRequest["number"] ?? 0);
}

/** Map one raw comment row to the comment shape of the run module. */
function mapComment(row: unknown): GhComment {
  const comment = (row ?? {}) as Record<string, unknown>;
  const user = (comment["user"] ?? {}) as Record<string, unknown>;
  return {
    id: Number(comment["id"] ?? 0),
    body: String(comment["body"] ?? ""),
    user: { login: String(user["login"] ?? ""), type: String(user["type"] ?? "") },
  };
}

/** Build the GitHub client that the comment upsert uses. */
function createGitHubClient(options: {
  apiUrl: string;
  token: string;
  repository: string;
  issueNumber: number;
  fetchImpl: FetchLike;
}): GitHubClient {
  const headers = (): Record<string, string> => ({
    accept: "application/vnd.github+json",
    authorization: `Bearer ${options.token}`,
    "x-github-api-version": "2022-11-28",
  });
  const commentsUrl = (): string =>
    `${options.apiUrl.replace(/\/+$/, "")}/repos/${options.repository}/issues/${options.issueNumber}/comments`;
  return {
    listComments: async (opts) => {
      const url = `${commentsUrl()}?per_page=${opts.per_page}&page=${opts.page}`;
      const response = await options.fetchImpl(url, { method: "GET", headers: headers() });
      if (!response.ok) {
        throw new Error(`GitHub API failure: the comment list returned ${response.status}.`);
      }
      const rows = (await response.json()) as unknown;
      return Array.isArray(rows) ? rows.map(mapComment) : [];
    },
    createComment: async (body) => {
      const response = await options.fetchImpl(commentsUrl(), {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ body }),
      });
      if (!response.ok) {
        throw new Error(`GitHub API failure: the comment creation returned ${response.status}.`);
      }
      return mapComment(await response.json());
    },
    updateComment: async (id, body) => {
      const response = await options.fetchImpl(`${commentsUrl()}/${id}`, {
        method: "PATCH",
        headers: headers(),
        body: JSON.stringify({ body }),
      });
      if (!response.ok) {
        throw new Error(`GitHub API failure: the comment update returned ${response.status}.`);
      }
      return mapComment(await response.json());
    },
  };
}

/**
 * Build the real run dependencies of the action.
 *
 * The working directory resolves against the repository root, the base
 * database path and the binary path come from the environment, and the
 * failure handler escapes the message and writes it to the job summary.
 *
 * @param options Environment, event payload, and the injected process, network, and file ports.
 * @returns The run dependencies of the run module.
 */
export function createRunDeps(options: EntryOptions): RunDeps {
  const env: Record<string, string | undefined> = { ...options.env };
  env["INPUT_WORKING-DIRECTORY"] = resolveWorkingDirectory(
    env["INPUT_WORKING-DIRECTORY"] ?? ".",
    options.repoRoot
  );
  const baseDbPath = env["REPO_GRAPH_BASE_DB"] ?? "";
  const writeSummary = (text: string): void => {
    const path = env["GITHUB_STEP_SUMMARY"];
    if (!path) return;
    options.append(path, text);
  };
  const setFailed = (message: string): void => {
    const escaped = escapeCoreText(message);
    options.setFailed(escaped);
    writeSummary(escaped);
  };
  return {
    env,
    event: readEventFacts(options.event),
    client: createGitHubClient({
      apiUrl: env["GITHUB_API_URL"] ?? DEFAULT_GITHUB_API,
      token: env["INPUT_GITHUB-TOKEN"] ?? "",
      repository: env["GITHUB_REPOSITORY"] ?? "",
      issueNumber: issueNumberOf(options.event),
      fetchImpl: options.fetchImpl,
    }),
    runCli: (argv, opts) => options.exec(argv, opts),
    readFile: (path) => readFile(path, "utf8"),
    baseDbExists: baseDbPath !== "" && existsSync(baseDbPath),
    baseDbPath,
    binaryPath: env["REPO_GRAPH_BINARY"] ?? defaultBinaryPath(options.repoRoot),
    setFailed,
    writeSummary,
  };
}

/** Run one process and collect its exit code, stdout, and stderr. */
function runProcess(argv: string[], opts: { cwd: string }): Promise<CliResult> {
  return new Promise((done) => {
    const child = spawn(argv[0] ?? "", argv.slice(1), { cwd: opts.cwd, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => done({ code: code ?? 0, stdout, stderr }));
    child.on("error", () => done({ code: 1, stdout, stderr }));
  });
}

/** Read the event payload of the runner, when it exists. */
async function readEventPayload(): Promise<unknown> {
  const eventPath = process.env["GITHUB_EVENT_PATH"];
  if (!eventPath) return {};
  return JSON.parse(await readFile(eventPath, "utf8")) as unknown;
}

/** Run the action, set the outputs, and set the exit code. */
async function main(): Promise<void> {
  const deps = createRunDeps({
    env: process.env,
    event: await readEventPayload(),
    exec: runProcess,
    fetchImpl: fetch as unknown as FetchLike,
    append: (path, text) => {
      appendFileSync(path, text);
    },
    setFailed: (message) => core.setFailed(message),
    repoRoot: process.env["GITHUB_WORKSPACE"] ?? process.cwd(),
  });
  const result = await runAction(deps);
  core.setOutput("nodes-changed", result.outputs.nodesChanged);
  core.setOutput("edges-changed", result.outputs.edgesChanged);
  core.setOutput("impact-report", result.outputs.impactReport);
  process.exitCode = result.exitCode;
}

if (import.meta.main) {
  await main();
}
