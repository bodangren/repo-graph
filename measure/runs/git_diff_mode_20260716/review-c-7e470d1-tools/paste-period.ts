import { copyFileSync } from "fs";

// Paste test WITH the trailing period of the stderr sentence, review C Phase 3.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, TMPDIR: `${S}/tmp` };
const cwd = `${S}/cwd`;
const rg = (...a: string[]) => {
  const r = Bun.spawnSync(["bun", REPO_GRAPH, ...a], { cwd, env });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};
copyFileSync(`${S}/base.db`, `${S}/period.db`);
const d = rg("diff", `${S}/period.db`, "HEAD");
const line = d.err.split("\n").find((l) => l.includes("src/zero.ts;"))!;
const withPeriod = line.slice(line.indexOf("repo-graph update"));
console.log("line ends with:", JSON.stringify(withPeriod.slice(-30)));
const pasted = withPeriod.replace(/^repo-graph /, `bun ${REPO_GRAPH} `);
const run = Bun.spawnSync(["bash", "-c", pasted], { cwd, env });
console.log("paste WITH trailing period: exit", run.exitCode, "stdout", JSON.stringify(run.stdout.toString().trim().slice(0, 200)), "stderr tail", JSON.stringify(run.stderr.toString().trim().slice(-220)));
const after = rg("diff", `${S}/period.db`, "HEAD", "--json");
const rep = JSON.parse(after.out);
const f = rep.files.find((x: any) => x.path === "src/zero.ts");
console.log("zero.ts after the paste:", JSON.stringify({ deltaReason: f.deltaReason, nodes: f.nodes }));
console.log("stale line for zero.ts still present:", rep.warnings.some((w: string) => w.startsWith("Diff stale file src/zero.ts")));
