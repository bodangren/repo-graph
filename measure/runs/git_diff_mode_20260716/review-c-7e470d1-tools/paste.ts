import { copyFileSync, existsSync, mkdirSync, writeFileSync, symlinkSync, unlinkSync, rmSync } from "fs";
import { execFileSync } from "child_process";

// Paste test for the remediation command, review C Phase 3. Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, TMPDIR: `${S}/tmp` };
const cwd = `${S}/cwd`;
const rg = (...a: string[]) => {
  const r = Bun.spawnSync(["bun", REPO_GRAPH, ...a], { cwd, env });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};
console.log("repo-graph on PATH:", Bun.which("repo-graph") ?? "(none)");

// 1. A relative db path with spaces, a file path with spaces.
copyFileSync(`${S}/base.db`, `${S}/db dir/my graph.db`);
const rel = "../db dir/my graph.db";
const d = rg("diff", rel, "HEAD");
const line = d.err.split("\n").find((l) => l.includes("sp ace.ts;"))!;
console.log("stale line for the spaced path:\n" + line);
const cmd = line.slice(line.indexOf("repo-graph update"));
console.log("remediation:", cmd);
// run the pasted text with bash, with `repo-graph` replaced by the dev entry point
const pasted = cmd.replace(/^repo-graph /, `bun ${REPO_GRAPH} `).replace(/\.$/, "");
const run = Bun.spawnSync(["bash", "-c", pasted], { cwd, env });
console.log("pasted update: exit", run.exitCode, "stdout:", run.stdout.toString().trim().slice(0, 200), "stderr:", run.stderr.toString().trim().slice(-200));
const after = rg("diff", rel, "HEAD", "--json");
const rep = JSON.parse(after.out);
const f = rep.files.find((x: any) => x.path === "src/my dir/sp ace.ts");
console.log("after update: spaced file", JSON.stringify({ status: f.status, deltaReason: f.deltaReason, nodes: f.nodes }));
console.log("after update warnings mention scan-current:", rep.warnings.some((w: string) => w.startsWith("Diff scan-current files") && w.includes("sp ace.ts")));
console.log("after update stale line for spaced path gone:", !rep.warnings.some((w: string) => w.startsWith("Diff stale file src/my dir/sp ace.ts")));

// 2. The pasted scan-current line (several files in one command)
const all = rg("diff", `${S}/all.db`, "HEAD");
const cur = all.err.split("\n").find((l) => l.startsWith("Diff scan-current"))!;
const cmd2 = cur.slice(cur.indexOf("repo-graph update")).replace(/^repo-graph /, `bun ${REPO_GRAPH} `).replace(/\.$/, "");
copyFileSync(`${S}/all.db`, `${S}/all-copy.db`);
const run2 = Bun.spawnSync(["bash", "-c", cmd2.replace(`${S}/all.db`, `${S}/all-copy.db`)], { cwd, env });
console.log("pasted scan-current update: exit", run2.exitCode, "stderr tail:", run2.stderr.toString().trim().slice(-160));

// 3. The pasted line for an unsafe-path symlink stale file
const l = rg("diff", `${S}/lnk.db`, "HEAD");
const sl = l.err.split("\n").find((x) => x.startsWith("Diff stale"))!;
copyFileSync(`${S}/lnk.db`, `${S}/lnk-copy.db`);
const cmd3 = sl.slice(sl.indexOf("repo-graph update")).replace(/^repo-graph /, `bun ${REPO_GRAPH} `).replace(/\.$/, "").replace(`${S}/lnk.db`, `${S}/lnk-copy.db`);
const run3 = Bun.spawnSync(["bash", "-c", cmd3], { cwd, env });
console.log("pasted symlink update: exit", run3.exitCode, "stdout", run3.stdout.toString().trim().slice(0, 200), "stderr tail:", run3.stderr.toString().trim().slice(-200));
const l2 = rg("diff", `${S}/lnk-copy.db`, "HEAD");
console.log("after symlink update, diff: exit", l2.code, "first line", l2.out.split("\n")[0], "| stderr first", l2.err.split("\n")[0]?.slice(0, 120));
