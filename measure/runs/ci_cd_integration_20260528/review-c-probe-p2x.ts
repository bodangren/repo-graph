import { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { runAction, type RunDeps } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-run.ts";

const REPO = "/home/daniebo/.cache/repo-graph-scratch/ci-p2x/repo";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/rv-c-p2x";
const BASE = "e18667db55b6dfa5de10eb878e37e4ca14923026";
const HEAD = "255e7d639ff45a74cca0412063f47815f476524f";
const CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const DB = resolve(SCRATCH, "base.db");
const FORK = "my-fork/ci-cd";

interface Call {
  argv: string[];
  cwd: string;
  code: number;
  stdout: string;
  stderr: string;
}

function runner(calls: Call[], repo: string, extraEnv: Record<string, string> = {}) {
  return async (argv: string[], opts: { cwd: string }) => {
    const cwd = resolve(repo, opts.cwd);
    const command = argv[0] === "git"
      ? ["git", ...argv.slice(1)]
      : ["bun", CLI, ...argv.slice(1)];
    const proc = Bun.spawnSync(command, { cwd, env: { ...process.env, ...extraEnv } });
    const result = {
      code: proc.exitCode ?? 1,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
    };
    calls.push({ argv, cwd, ...result });
    return result;
  };
}

function client() {
  const creates: string[] = [];
  const updates: Array<{ id: number; body: string }> = [];
  return {
    creates,
    updates,
    value: {
      async listComments() {
        return [] as Array<{ id: number; body: string; user?: { login: string; type: string } }>;
      },
      async createComment(body: string) {
        creates.push(body);
        return { id: 1, body, user: { login: "github-actions[bot]", type: "Bot" } };
      },
      async updateComment(id: number, body: string) {
        updates.push({ id, body });
        return { id, body, user: { login: "github-actions[bot]", type: "Bot" } };
      },
    },
  };
}

function deps(options: {
  calls: Call[];
  repo: string;
  client: ReturnType<typeof client>["value"];
  baseDbExists: boolean;
  fork: boolean;
  env?: Record<string, string | undefined>;
  event?: Partial<{ baseSha: string; headSha: string }>;
  extraEnv?: Record<string, string>;
  setFailed: string[];
  summaries: string[];
}): RunDeps {
  return {
    env: { "INPUT_GITHUB-TOKEN": "token", ...(options.env ?? {}) },
    event: {
      repository: "owner/repo",
      headRepoFullName: options.fork ? FORK : "owner/repo",
      baseSha: options.event?.baseSha ?? BASE,
      headSha: options.event?.headSha ?? HEAD,
    },
    client: options.client,
    runCli: runner(options.calls, options.repo, options.extraEnv),
    readFile: async () => "",
    baseDbExists: options.baseDbExists,
    baseDbPath: DB,
    binaryPath: "/action/bin/repo-graph",
    setFailed: (message) => options.setFailed.push(message),
    writeSummary: (text) => options.summaries.push(text),
    runUrl: "https://example.test/run/7",
  };
}

function nodeCount(): number {
  const db = new Database(DB);
  try {
    return (db.query("select count(*) as n from nodes").get() as { n: number }).n;
  } finally {
    db.close();
  }
}

console.log("=== C1 cache-miss run with working-directory apps/x ===");
{
  const calls: Call[] = [];
  const failed: string[] = [];
  const summaries: string[] = [];
  const c = client();
  const result = await runAction(
    deps({
      calls,
      repo: REPO,
      client: c.value,
      baseDbExists: false,
      fork: false,
      env: { "INPUT_WORKING-DIRECTORY": "apps/x" },
      setFailed: failed,
      summaries,
    })
  );
  console.log("exit", result.exitCode, "failed", result.failed);
  console.log("call order", calls.map((call) => call.argv.join(" ")));
  console.log("all cwd apps/x", calls.every((call) => call.cwd === resolve(REPO, "apps/x")));
  console.log("scan argv", calls.find((call) => call.argv.includes("scan"))?.argv);
  console.log("base db nodes", nodeCount());
  const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: REPO }).stdout.toString().trim();
  console.log("repo HEAD", head, "equals head", head === HEAD);
  console.log("setFailed", failed);
  console.log("comment creates", c.creates.length);
}

console.log("=== C2 fork summary ===");
{
  const calls: Call[] = [];
  const failed: string[] = [];
  const summaries: string[] = [];
  const c = client();
  const result = await runAction(
    deps({
      calls,
      repo: REPO,
      client: c.value,
      baseDbExists: true,
      fork: true,
      setFailed: failed,
      summaries,
    })
  );
  console.log("exit", result.exitCode, "failed", result.failed);
  console.log("client calls", c.creates.length + c.updates.length);
  console.log("summary count", summaries.length);
  console.log("summary first line", JSON.stringify(summaries[0]?.split("\n")[0]));
  console.log("summary has report heading", summaries[0]?.includes("repo-graph Impact Report"));
  console.log("summary equals result.summary", summaries[0] === result.summary);
  await Bun.write(resolve(SCRATCH, "fork-summary.md"), summaries[0] ?? "");
}

console.log("=== C3 memory-limit scan failure ===");
{
  const calls: Call[] = [];
  const failed: string[] = [];
  const summaries: string[] = [];
  const c = client();
  const result = await runAction(
    deps({
      calls,
      repo: REPO,
      client: c.value,
      baseDbExists: false,
      fork: false,
      env: { "INPUT_WORKING-DIRECTORY": "apps/x" },
      extraEnv: { REPO_GRAPH_MAX_RSS_MB: "1" },
      setFailed: failed,
      summaries,
    })
  );
  delete process.env["REPO_GRAPH_MAX_RSS_MB"];
  console.log("exit", result.exitCode, "failed", result.failed);
  console.log("call order", calls.map((call) => call.argv.slice(0, 3).join(" ")));
  console.log("setFailed length", failed[0]?.length);
  console.log("setFailed text", JSON.stringify(failed[0]));
  console.log("setFailed has memory message", failed[0]?.includes("memory budget exceeded"));
  console.log("summary count", summaries.length, "summary", JSON.stringify(summaries[0]));
}

console.log("=== new message: bad base sha ===");
{
  const calls: Call[] = [];
  const failed: string[] = [];
  const summaries: string[] = [];
  const c = client();
  const result = await runAction(
    deps({
      calls,
      repo: REPO,
      client: c.value,
      baseDbExists: true,
      fork: false,
      event: { baseSha: "zzz-not-hex" },
      setFailed: failed,
      summaries,
    })
  );
  console.log("exit", result.exitCode, "cli calls", calls.length);
  console.log("setFailed", JSON.stringify(failed[0]));
}

console.log("=== new message: missing base sha in the clone ===");
{
  const calls: Call[] = [];
  const failed: string[] = [];
  const summaries: string[] = [];
  const c = client();
  const result = await runAction(
    deps({
      calls,
      repo: REPO,
      client: c.value,
      baseDbExists: false,
      fork: false,
      event: { baseSha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef" },
      setFailed: failed,
      summaries,
    })
  );
  console.log("exit", result.exitCode, "call order", calls.map((call) => call.argv.join(" ")));
  console.log("setFailed", JSON.stringify(failed[0]));
  console.log("mentions fetch-depth", failed[0]?.toLowerCase().includes("fetch-depth"));
}

console.log("=== new message: dirty tree ===");
{
  const dirty = resolve(SCRATCH, "dirty-repo");
  Bun.spawnSync(["rm", "-rf", dirty]);
  Bun.spawnSync(["cp", "-a", REPO, dirty]);
  const target = resolve(dirty, "apps", "x", "cli.ts");
  const original = await Bun.file(target).text();
  await Bun.write(target, `${original}\n// uncommitted local change\n`);
  const calls: Call[] = [];
  const failed: string[] = [];
  const summaries: string[] = [];
  const c = client();
  const result = await runAction(
    deps({
      calls,
      repo: dirty,
      client: c.value,
      baseDbExists: false,
      fork: false,
      env: { "INPUT_WORKING-DIRECTORY": "apps/x" },
      setFailed: failed,
      summaries,
    })
  );
  console.log("exit", result.exitCode, "call order", calls.map((call) => call.argv.join(" ")));
  console.log("setFailed", JSON.stringify(failed[0]));
  console.log("mentions stash/commit", /stash|commit/i.test(failed[0] ?? ""));
}

console.log("=== 2000-character cut ===");
{
  const failed: string[] = [];
  const long = "A".repeat(2500);
  const result = await runAction({
    env: { "INPUT_GITHUB-TOKEN": "token" },
    event: { repository: "owner/repo", headRepoFullName: "owner/repo", baseSha: BASE, headSha: HEAD },
    client: client().value,
    runCli: async (argv) => {
      if (argv[0] === "git") return { code: 0, stdout: "", stderr: "" };
      if (argv.includes("scan")) return { code: 4, stdout: "", stderr: long };
      return { code: 0, stdout: "{}", stderr: "" };
    },
    readFile: async () => "",
    baseDbExists: false,
    baseDbPath: DB,
    binaryPath: "/action/bin/repo-graph",
    setFailed: (message) => failed.push(message),
    writeSummary: () => {},
  });
  const message = failed[0] ?? "";
  console.log("exit", result.exitCode, "message length", message.length);
  console.log("message tail", JSON.stringify(message.slice(-60)));
  console.log("has truncation marker", /truncat|\.\.\.|…|\[cut\]/i.test(message));
}
