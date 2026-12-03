import { execFileSync } from "child_process";

// Extra checks for review C, Phase 3: key order with --scope, help text, 505 scan-current files. Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, TMPDIR: `${S}/tmp` };
const rg = (...a: string[]) => {
  const t0 = performance.now();
  const r = Bun.spawnSync(["bun", REPO_GRAPH, ...a], { cwd: `${S}/cwd`, env });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString(), ms: Math.round(performance.now() - t0) };
};

{
  const r = rg("diff", `${S}/base.db`, "HEAD", "--json", "--scope", "src/", "--depth", "2");
  console.log("## key order with --scope: top =", Object.keys(JSON.parse(r.out)).join(","));
  const f = JSON.parse(r.out).files.map((x: object) => Object.keys(x).join(","));
  console.log("files[] key orders:", [...new Set(f)].join(" | "));
  console.log("## raw JSON head:", r.out.slice(0, 160));
}

{
  const h = rg("help", "diff");
  console.log("## help diff (exit", h.code + ")\n" + h.out.trimEnd());
  const all = rg("help");
  console.log("## help Commands row:", all.out.split("\n").filter((l) => /^\s+diff\s/.test(l)).join("\n"));
}

// 505 scan-current files in one line
{
  execFileSync("bun", [REPO_GRAPH, "scan", `${S}/mass`, `${S}/mass-current.db`], { cwd: `${S}/cwd`, env, stdio: "ignore" });
  const j = rg("diff", `${S}/mass-current.db`, "HEAD", "--json", "--strict");
  const rep = JSON.parse(j.out);
  const el = j.err.split("\n").filter((l) => l !== "");
  console.log("## mass-current.db HEAD --strict --json: exit", j.code, "ms", j.ms, "stderr lines", el.length, "stderr bytes", j.err.length, "longest line", Math.max(...el.map((l) => l.length)));
  console.log("warnings==stderr", JSON.stringify(rep.warnings) === JSON.stringify(el), "first 120 chars:", el[0]?.slice(0, 120));
  console.log("files with scan-current:", rep.files.filter((f: any) => f.deltaReason === "scan-current").length, "over-budget:", rep.files.filter((f: any) => f.deltaReason === "over-budget").length);
}
