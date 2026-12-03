// Run `repo-graph diff` with separate stdout and stderr capture. Usage: bun run.ts <db> <args...>
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const args = process.argv.slice(2);
const t0 = performance.now();
const r = Bun.spawnSync(["bun", REPO_GRAPH, "diff", ...args], {
  cwd: `${S}/cwd`,
  env: { ...process.env, TMPDIR: `${S}/tmp` },
});
const ms = Math.round(performance.now() - t0);
const out = r.stdout.toString();
const err = r.stderr.toString();
console.log(`## diff ${args.join(" ")}`);
console.log(`exit=${r.exitCode} ms=${ms} stdout_bytes=${out.length} stderr_bytes=${err.length}`);
console.log("--- stdout");
console.log(out.length > 6000 ? out.slice(0, 6000) + `...[+${out.length - 6000}]` : out.trimEnd());
console.log("--- stderr");
console.log(err.length > 3000 ? err.slice(0, 3000) + `...[+${err.length - 3000}]` : err.trimEnd());
