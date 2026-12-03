// Mass-stale checks for review C, Phase 3 (505 stale files). Reads only.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, TMPDIR: `${S}/tmp` };
const run = (...a: string[]) => {
  const t0 = performance.now();
  const r = Bun.spawnSync(["bun", REPO_GRAPH, "diff", ...a], { cwd: `${S}/cwd`, env });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString(), ms: Math.round(performance.now() - t0) };
};
const j = run(`${S}/mass.db`, "HEAD", "--json");
const h = run(`${S}/mass.db`, "HEAD");
const rep = JSON.parse(j.out);
const el = j.err.split("\n").filter((l) => l !== "");
console.log("exit json/human", j.code, h.code, "ms", j.ms, h.ms);
console.log("files", rep.files.length, "stdout bytes json/human", j.out.length, h.out.length);
console.log("stderr lines", el.length, "bytes", j.err.length, "human stderr == json stderr", j.err === h.err);
console.log("warnings==stderr", JSON.stringify(rep.warnings) === JSON.stringify(el), rep.warnings.length);
const kinds: Record<string, number> = {};
for (const l of el) {
  const k = l.split(" ").slice(0, 3).join(" ");
  kinds[k] = (kinds[k] ?? 0) + 1;
}
console.log("line kinds:", JSON.stringify(kinds));
console.log("first line:", el[0]);
console.log("second line:", el[1]?.slice(0, 300));
console.log("last line:", el[el.length - 1]?.slice(0, 400));
console.log("stale lines with null counts:", el.filter((l) => l.startsWith("Diff stale") && l.includes("added null")).length);
console.log("max line length:", Math.max(...el.map((l) => l.length)));
const over = rep.files.filter((f: any) => f.deltaReason === "over-budget").map((f: any) => f.path);
console.log("over-budget files:", JSON.stringify(over));
const staleOver = el.filter((l) => l.startsWith("Diff stale") && over.some((p: string) => l.includes(p + ";")));
console.log("stale lines for over-budget files:", staleOver.length);
console.log(staleOver[0]?.slice(0, 260));
const sj = run(`${S}/mass.db`, "HEAD", "--strict");
console.log("strict exit", sj.code);
console.log(h.out.split("\n").slice(500, 512).join("\n"));
