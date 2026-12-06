// Probes the token scrub of the real runProcess from the fixed entrypoint.
import { runProcess } from "/home/daniebo/Desktop/repo-graph/.github/actions/repo-graph-action/entry.ts";

const parent: Record<string, string | undefined> = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  REPO_GRAPH_MAX_RSS_MB: "4096",
  "INPUT_GITHUB-TOKEN": "secret-1",
  GITHUB_TOKEN: "secret-2",
  GH_TOKEN: "secret-3",
  ACTIONS_RUNTIME_TOKEN: "secret-4",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "secret-5",
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.invalid/oidc",
  LOWER_token_key: "secret-6",
};

const result = await runProcess(
  "bun",
  ["-e", "console.log(JSON.stringify(Object.keys(process.env).sort()))"],
  { env: parent, cwd: "/home/daniebo/Desktop/repo-graph/measure/runs/ci_cd_integration_20260528/probe-bunfig/r2" }
);
console.log("child exit: " + result.code);
console.log("child env keys: " + result.stdout.trim());
const keys = JSON.parse(result.stdout.trim()) as string[];
const leaked = keys.filter((key) => /TOKEN/i.test(key) && key !== "ACTIONS_ID_TOKEN_REQUEST_URL");
console.log("token-like keys leaked (excluding the harmless URL): " + JSON.stringify(leaked));
console.log("kept PATH: " + keys.includes("PATH") + "; kept HOME: " + keys.includes("HOME") +
  "; kept REPO_GRAPH_MAX_RSS_MB: " + keys.includes("REPO_GRAPH_MAX_RSS_MB") +
  "; kept ACTIONS_ID_TOKEN_REQUEST_URL: " + keys.includes("ACTIONS_ID_TOKEN_REQUEST_URL"));
