import { runAction } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-run.ts";

const report = {
  files: [],
  totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  warnings: [],
};

const summaries: string[] = [];
const result = await runAction({
  env: { "INPUT_GITHUB-TOKEN": "t" },
  event: { repository: "o/r", headRepoFullName: "f/r", baseSha: "b", headSha: "h" },
  client: {
    listComments: async () => [],
    createComment: async (body) => ({ id: 1, body }),
    updateComment: async (id, body) => ({ id, body }),
  },
  runCli: async (argv) =>
    argv.includes("scan") ? { code: 0, stdout: "" } : { code: 0, stdout: JSON.stringify(report) },
  readFile: async () => "",
  baseDbExists: true,
  baseDbPath: "/x/base.db",
  binaryPath: "/x/repo-graph",
  setFailed: (message) => console.log("setFailed:", message),
  writeSummary: (text) => {
    summaries.push(text);
  },
});

console.log("summary count:", summaries.length);
console.log("summary includes report heading:", summaries[0]?.includes("repo-graph Impact Report"));
console.log("report length:", result.outputs.impactReport.length);
console.log("summary text:", JSON.stringify(summaries[0]));
console.log("result summary:", JSON.stringify(result.summary));
