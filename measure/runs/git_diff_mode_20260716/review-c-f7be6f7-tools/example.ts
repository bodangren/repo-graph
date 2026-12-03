import { execFileSync } from "child_process";
import { appendFileSync } from "fs";

// Rebuild the greet example so it matches the README example counts (two plain added functions).
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-f7be6f7";
const ex = `${S}/example/project`;
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
execFileSync("git", ["checkout", "-q", "src/greet.ts"], { cwd: ex, env });
appendFileSync(`${ex}/src/greet.ts`, `export function shout(): number {\n  return 1;\n}\nexport function whisper(): number {\n  return 2;\n}\n`);
const out = execFileSync("bun", ["/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts", "diff", `${S}/example/graph.db`, "HEAD", "--json"], { cwd: `${S}/cwd`, env, encoding: "utf8" });
console.log(JSON.stringify(JSON.parse(out), null, 2));
