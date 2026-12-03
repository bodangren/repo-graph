import { spawnSync } from "child_process";
import { copyFileSync } from "fs";

// What happens when a user pastes the whole warning sentence (with its trailing period) into a shell.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-f7be6f7";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
copyFileSync(`${S}/example/graph.db`, `${S}/example/graph-copy.db`);
const db = `${S}/example/graph-copy.db`;
const file = `${S}/example/project/src/greet.ts`;
const sh = (cmd: string) => {
  const r = spawnSync("bash", ["-c", cmd], { cwd: `${S}/cwd`, env, encoding: "utf8", timeout: 120000 });
  return { code: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
const RG = `bun ${REPO_GRAPH}`;
const pasted = sh(`${RG} update '${db}' '${file}'.`);
console.log("pasted with trailing period: exit", pasted.code, "| stdout:", pasted.out.split("\n").filter((l) => !l.startsWith("Stage ")).join(" / ").slice(0, 400), "| stderr:", pasted.err.slice(0, 300));
const diffAfterPaste = sh(`${RG} diff '${db}' HEAD`);
console.log("diff after pasted update: exit", diffAfterPaste.code, "|", diffAfterPaste.err.split("\n")[0].slice(0, 160));
const clean = sh(`${RG} update '${db}' '${file}'`);
console.log("clean update: exit", clean.code, "| stdout:", clean.out.split("\n").filter((l) => !l.startsWith("Stage ")).join(" / ").slice(0, 300));
const diffAfterClean = sh(`${RG} diff '${db}' HEAD`);
console.log("diff after clean update: exit", diffAfterClean.code, "| stderr:", diffAfterClean.err.slice(0, 300));
console.log("stdout:", diffAfterClean.out.replace(/\n/g, " / "));
