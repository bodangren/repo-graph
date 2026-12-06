/**
 * Review B Phase 2 probe — comment identity and hostile marker comments.
 *
 * Track: ci_cd_integration_20260528. Audited HEAD ea416ab.
 * Imports the shipped Phase 2 modules by absolute path. No network.
 */

const ROOT = "/home/daniebo/Desktop/repo-graph";
const { upsertComment, MARKER } = (await import(
  `${ROOT}/graphing-tools/action-github.ts`
)) as {
  upsertComment: (client: unknown, marker: string, body: string) => Promise<"created" | "updated">;
  MARKER: string;
};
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

interface Comment {
  id: number;
  body: string;
  user?: { login: string; type: string };
}

interface Calls {
  list: Array<{ per_page: number; page: number }>;
  create: string[];
  update: Array<{ id: number | undefined; body: string }>;
}

function clientFor(
  pages: Comment[][],
  opts: { updateThrows?: Error } = {}
): { client: unknown; calls: Calls } {
  const calls: Calls = { list: [], create: [], update: [] };
  const client = {
    async listComments(o: { per_page: number; page: number }) {
      calls.list.push({ ...o });
      return pages[o.page - 1] ?? [];
    },
    async createComment(body: string) {
      calls.create.push(body);
      return { id: 9001, body };
    },
    async updateComment(id: number | undefined, body: string) {
      if (opts.updateThrows) throw opts.updateThrows;
      calls.update.push({ id, body });
      return { id, body };
    },
  };
  return { client, calls };
}

const DIFF = {
  ref: "base-sha",
  committed: true,
  files: [{ path: "src/a.ts", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } }],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  blastRadius: [],
  depth: 1,
  scope: "project",
  warnings: [],
};

function deps(client: unknown, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    env: { "INPUT_GITHUB-TOKEN": "token" },
    event: { repository: "o/r", headRepoFullName: "o/r", baseSha: "base-sha", headSha: "head-sha" },
    client,
    runCli: async (argv: string[]) =>
      argv.includes("diff") ? { code: 0, stdout: JSON.stringify(DIFF) } : { code: 0, stdout: "" },
    readFile: async () => "",
    baseDbExists: true,
    baseDbPath: DB,
    binaryPath: BINARY,
    setFailed: () => {},
    writeSummary: () => {},
    ...over,
  };
}

// A: a human comment planted before the bot comment wins.
const humanFirst: Comment = {
  id: 11,
  body: `${MARKER}\nhand-written note by a human`,
  user: { login: "mallory", type: "User" },
};
const botSecond: Comment = {
  id: 12,
  body: `${MARKER}\nold bot report`,
  user: { login: "github-actions[bot]", type: "Bot" },
};
{
  const { client, calls } = clientFor([[humanFirst, botSecond]]);
  const result = await upsertComment(client, MARKER, `${MARKER}\nnew report`);
  console.log("A_RESULT", result);
  console.log("A_UPDATED_ID", calls.update[0]?.id);
  console.log("A_CREATED", calls.create.length);
  console.log("A_AUTHOR_CHECK_ABSENT", calls.update[0]?.id === 11);
  console.log("A_UPDATED_AUTHOR", humanFirst.user?.login);
}

// B: the workflow token cannot edit the human comment -> 403 -> report denied.
{
  const { client } = clientFor([[humanFirst]], {
    updateThrows: new Error("HttpError: Resource not accessible by integration (403)"),
  });
  const failed: string[] = [];
  const result = await runAction(deps(client, { setFailed: (m: string) => failed.push(m) }));
  console.log("B_EXIT", result.exitCode);
  console.log("B_FAILED", result.failed);
  console.log("B_SETFAILED", failed.length);
  console.log("B_MESSAGE", JSON.stringify(failed[0]));
  console.log("B_REPORT_DENIED", result.outputs.impactReport === "");
}

// C: a comment with no id reaches updateComment with undefined.
{
  const noId = { body: `${MARKER}\nplanted` } as unknown as Comment;
  const { client, calls } = clientFor([[noId]]);
  const result = await upsertComment(client, MARKER, `${MARKER}\nnew report`);
  console.log("C_RESULT", result);
  console.log("C_UPDATE_ID", calls.update[0]?.id);
  console.log("C_UPDATE_ID_UNDEFINED", calls.update[0]?.id === undefined);
}

// D: the bot's own comment is found only by body, never by author.
{
  const { client, calls } = clientFor([[botSecond]]);
  const result = await upsertComment(client, MARKER, `${MARKER}\nnew report`);
  console.log("D_RESULT", result);
  console.log("D_UPDATED_ID", calls.update[0]?.id);
}

// E: a human comment with leading whitespace still matches.
{
  const lead = { id: 13, body: `   \n ${MARKER}\nnote`, user: { login: "mallory", type: "User" } };
  const { client, calls } = clientFor([[lead]]);
  await upsertComment(client, MARKER, `${MARKER}\nnew report`);
  console.log("E_UPDATED_ID", calls.update[0]?.id);
  console.log("E_LEADING_WHITESPACE_MATCH", calls.update[0]?.id === 13);
}
