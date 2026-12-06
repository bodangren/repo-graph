/**
 * Review B Phase 2 fix-round probe — event SHA validation and checkout argv.
 *
 * Track: ci_cd_integration_20260528. Audited HEAD ceb4a69.
 * Imports the shipped run module by absolute path. No network.
 */

const ROOT = "/home/daniebo/Desktop/repo-graph";
const { runAction } = (await import(`${ROOT}/graphing-tools/action-run.ts`)) as {
  runAction: (deps: unknown) => Promise<{ exitCode: number; failed: boolean }>;
};

const BASE = "0123456789abcdef0123456789abcdef01234567";
const HEAD = "fedcba9876543210fedcba9876543210fedcba98";
const BINARY = "/action/bin/repo-graph";
const DB = "/runner-temp/repo-graph/base.db";

const DIFF = {
  ref: BASE,
  committed: true,
  files: [],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 0, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  blastRadius: [],
  depth: 1,
  scope: "project",
  warnings: [],
};

async function probe(
  baseSha: string,
  headSha: string,
  baseRef = "main"
): Promise<{ exit: number; calls: string[][]; first: string[] | undefined }> {
  const calls: string[][] = [];
  const deps = {
    env: { "INPUT_GITHUB-TOKEN": "token", "INPUT_BASE-REF": baseRef },
    event: { repository: "o/r", headRepoFullName: "o/r", baseSha, headSha },
    client: {
      async listComments() {
        return [];
      },
      async createComment(body: string) {
        return { id: 1, body, user: { login: "github-actions[bot]", type: "Bot" } };
      },
      async updateComment(id: number, body: string) {
        return { id, body };
      },
    },
    runCli: async (argv: string[]) => {
      calls.push(argv);
      if (argv.includes("diff")) return { code: 0, stdout: JSON.stringify(DIFF), stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    readFile: async () => "",
    baseDbExists: false,
    baseDbPath: DB,
    binaryPath: BINARY,
    setFailed: () => {},
    writeSummary: () => {},
  };
  const result = await runAction(deps);
  return { exit: result.exitCode, calls, first: calls[0] };
}

const cases: Array<[string, string, string]> = [
  ["dash-orphan", "--orphan", HEAD],
  ["semicolon", "HEAD;rm -rf /", HEAD],
  ["ref-name", "main", HEAD],
  ["six-hex", "abc123", HEAD],
  ["forty-one-hex", `${BASE}e`, HEAD],
  ["dash-led-hex", "-abcdef1", HEAD],
  ["empty", "", HEAD],
  ["whitespace-only", "   ", HEAD],
  ["head-invalid", BASE, "zzz-not-hex"],
  ["seven-hex", "abcdef1", "abcdef1"],
  ["eight-hex-ref", "deadbeef", "deadbeef"],
  ["upper-forty", BASE.toUpperCase(), HEAD.toUpperCase()],
  ["padded", `  ${BASE}  `, HEAD],
];

for (const [name, baseSha, headSha] of cases) {
  const r = await probe(baseSha, headSha);
  console.log(
    `${name} EXIT ${r.exit} CLI ${r.calls.length} FIRST ${JSON.stringify(r.first)}`
  );
}

// A dash-led base ref is rejected before the SHA check.
{
  const r = await probe(BASE, HEAD, "--upload-pack=/bin/sh");
  console.log(`dash-base-ref EXIT ${r.exit} CLI ${r.calls.length}`);
}
