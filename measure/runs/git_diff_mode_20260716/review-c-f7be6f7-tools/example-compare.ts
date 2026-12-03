import { readFileSync } from "fs";
import { spawnSync } from "child_process";
import { isDeepStrictEqual } from "util";

// Compare the JSON example quoted in graphing-tools/README.md with real output of the same scenario.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-f7be6f7";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
const readme = readFileSync("/home/daniebo/Desktop/repo-graph/graphing-tools/README.md", "utf8");
const marker = "Example JSON from a scratch repository with one changed file:";
const start = readme.indexOf("```json", readme.indexOf(marker));
const end = readme.indexOf("```", start + 7);
const quoted = JSON.parse(readme.slice(start + 7, end));
const docRoot = "/home/daniebo/.cache/repo-graph-scratch/diff-doc-example";
const r = spawnSync("bun", [REPO_GRAPH, "diff", `${S}/example/graph.db`, "HEAD", "--json"], { cwd: `${S}/cwd`, env, encoding: "utf8" });
const real = JSON.parse(r.stdout);
const norm = (v: unknown) => JSON.parse(JSON.stringify(v).split(S + "/example").join(docRoot));
console.log("real exit", r.status, "| stdout lines", r.stdout.trim().split("\n").length);
console.log("quoted equals real after path substitution:", isDeepStrictEqual(quoted, norm(real)));
console.log("same key order top-level:", JSON.stringify(Object.keys(quoted)) === JSON.stringify(Object.keys(real)));
console.log("same key order in files[0]:", JSON.stringify(Object.keys(quoted.files[0])) === JSON.stringify(Object.keys(real.files[0])));
console.log("quoted top-level keys:", Object.keys(quoted).join(","));
