/**
 * Review B Phase 2 probe — secret leakage, malformed client data, argv shape.
 *
 * Track: ci_cd_integration_20260528. Audited HEAD ea416ab. No network.
 */

const ROOT = "/home/daniebo/Desktop/repo-graph";
const { runAction } = (await import(`${ROOT}/graphing-tools/action-run.ts`)) as {
  runAction: (deps: unknown) => Promise<{
    exitCode: number;
    failed: boolean;
    outputs: { nodesChanged: string; edgesChanged: string; impactReport: string };
    summary?: string;
  }>;
};

const BINARY = "/action/bin/repo-graph";
const DB = "/runner-temp/repo-graph/base.db";
const SECRET = "ghp_REVIEW_SECRET_9f3c2a1b";
const RUNTIME_SECRET = "ACTIONS_RUNTIME_SECRET_77";

const DIFF = {
  ref: "base-sha",
  committed: true,
  files: [
    {
      path: "src/a.ts",
      gitStatus: "M",
      status: "modified",
      nodes: { added: 1, removed: 0, changed: 0 },
      edges: { added: 0, removed: 0 },
    },
  ],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  blastRadius: [],
  depth: 1,
  scope: "project",
  warnings: [],
};

interface CliResult {
  code: number;
  stdout: string;
}

function makeDeps(over: {
  client?: unknown;
  scan?: CliResult;
  diff?: CliResult;
  env?: Record<string, string | undefined>;
  event?: Record<string, string>;
  baseDbExists?: boolean;
  runCli?: (argv: string[], opts: { cwd: string }) => Promise<CliResult>;
}): {
  deps: Record<string, unknown>;
  failed: string[];
  summaries: string[];
  cli: Array<{ argv: string[]; cwd: string }>;
} {
  const failed: string[] = [];
  const summaries: string[] = [];
  const cli: Array<{ argv: string[]; cwd: string }> = [];
  const deps = {
    env: {
      "INPUT_GITHUB-TOKEN": SECRET,
      GITHUB_TOKEN: SECRET,
      ACTIONS_RUNTIME_TOKEN: RUNTIME_SECRET,
      ...(over.env ?? {}),
    },
    event: {
      repository: "o/r",
      headRepoFullName: "o/r",
      baseSha: "base-sha",
      headSha: "head-sha",
      ...(over.event ?? {}),
    },
    client: over.client ?? {
      async listComments() {
        return [{ id: 1, body: "plain review" }];
      },
      async createComment(body: string) {
        return { id: 9001, body };
      },
      async updateComment(id: number, body: string) {
        return { id, body };
      },
    },
    runCli:
      over.runCli ??
      (async (argv: string[], opts: { cwd: string }) => {
        cli.push({ argv, cwd: opts.cwd });
        if (argv.includes("scan")) return over.scan ?? { code: 0, stdout: "" };
        return over.diff ?? { code: 0, stdout: JSON.stringify(DIFF) };
      }),
    readFile: async () => "",
    baseDbExists: over.baseDbExists ?? true,
    baseDbPath: DB,
    binaryPath: BINARY,
    setFailed: (m: string) => failed.push(m),
    writeSummary: (t: string) => summaries.push(t),
  };
  return { deps, failed, summaries, cli };
}

function leaks(messages: string[]): boolean {
  return messages.some((m) => m.includes(SECRET) || m.includes(RUNTIME_SECRET));
}

// L1-L6: every failure path; no message carries a token.
{
  const cases: Array<[string, Parameters<typeof makeDeps>[0]]> = [
    ["scan-exit", { baseDbExists: false, scan: { code: 4, stdout: "scan failed" } }],
    ["diff-exit", { diff: { code: 4, stdout: "diff failed" } }],
    ["diff-json", { diff: { code: 0, stdout: "not json" } }],
    [
      "api-throw",
      {
        client: {
          async listComments() {
            throw new Error("HttpError: 403 Resource not accessible by integration");
          },
          async createComment(b: string) {
            return { id: 1, body: b };
          },
          async updateComment(id: number, b: string) {
            return { id, body: b };
          },
        },
      },
    ],
    ["missing-token", { env: { "INPUT_GITHUB-TOKEN": "" } }],
  ];
  for (const [name, over] of cases) {
    const h = makeDeps(over);
    const result = await runAction(h.deps);
    console.log(
      `L_${name.toUpperCase()}_EXIT`,
      result.exitCode,
      "LEAK",
      leaks(h.failed) || leaks(h.summaries)
    );
  }
}

// F1: a fork summary echoes a hostile head repo name raw.
{
  const h = makeDeps({ event: { headRepoFullName: "evil/repo\n::warning::pwned" } });
  const result = await runAction(h.deps);
  console.log("F_EXIT", result.exitCode);
  console.log("F_SUMMARY", JSON.stringify(h.summaries[0]));
  console.log("F_SUMMARY_RAW_NEWLINE", (h.summaries[0] ?? "").includes("\n"));
  console.log("F_TOKEN_LEAK", leaks(h.summaries));
}

// S1: a throwing writeSummary on the fork path rejects runAction.
{
  const h = makeDeps({ event: { headRepoFullName: "fork/r" } });
  h.deps["writeSummary"] = () => {
    throw new Error("summary write failed");
  };
  let rejected = false;
  let message = "";
  try {
    await runAction(h.deps);
  } catch (error) {
    rejected = true;
    message = error instanceof Error ? error.message : String(error);
  }
  console.log("S1_REJECTED", rejected, "MESSAGE", JSON.stringify(message));
}

// M1-M4: malformed listComments shapes.
{
  const shapes: Array<[string, unknown]> = [
    ["null", null],
    ["object", {}],
    ["no-body", [{ id: 5 }]],
    ["null-item", [null]],
    ["string-body", [{ id: 5, body: 123 }]],
  ];
  for (const [name, page] of shapes) {
    const h = makeDeps({
      client: {
        async listComments() {
          return page as never;
        },
        async createComment(b: string) {
          return { id: 1, body: b };
        },
        async updateComment(id: number, b: string) {
          return { id, body: b };
        },
      },
    });
    const result = await runAction(h.deps);
    console.log(
      `M_${name.toUpperCase()}_EXIT`,
      result.exitCode,
      "FAILED",
      result.failed,
      "SETFAILED",
      h.failed.length
    );
  }
}

// I1: shell metacharacters in base-ref stay one argv element.
{
  const h = makeDeps({ env: { "INPUT_BASE-REF": "main; touch /tmp/pwned" } });
  const result = await runAction(h.deps);
  console.log("I1_EXIT", result.exitCode);
  console.log("I1_ARGV", JSON.stringify(h.cli[0]?.argv));
  console.log("I1_ONE_ELEMENT", h.cli[0]?.argv.length === 5);
}

// I2: a dash-led base-ref is rejected before the CLI runs.
{
  const h = makeDeps({ env: { "INPUT_BASE-REF": "--upload-pack=/bin/sh" } });
  const result = await runAction(h.deps);
  console.log("I2_EXIT", result.exitCode, "CLI_CALLS", h.cli.length);
}

// I3: a hostile changed-file path reaches the setFailed message raw.
{
  const diff = {
    ...DIFF,
    files: [
      {
        path: "src/evil\n::error::pwned.ts",
        gitStatus: "M",
        status: "modified",
        nodes: { added: 1, removed: 0, changed: 0 },
        edges: { added: 0, removed: 0 },
      },
    ],
  };
  const h = makeDeps({
    diff: { code: 0, stdout: JSON.stringify(diff) },
    env: {
      "INPUT_FAIL-ON-IMPACT": "true",
      "INPUT_CRITICAL-PATHS": "src/**",
    },
  });
  const result = await runAction(h.deps);
  console.log("I3_EXIT", result.exitCode);
  console.log("I3_SETFAILED", JSON.stringify(h.failed[0]));
  console.log("I3_RAW_NEWLINE", (h.failed[0] ?? "").includes("\n"));
}
