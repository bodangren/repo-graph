import { statSync, readFileSync, existsSync } from "fs";
import { createHash } from "crypto";

// Real repo, read-only run for review C, Phase 3. Hashes graph.db before and after.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const db = "/home/daniebo/Desktop/repo-graph/graph.db";
const env = { ...process.env, TMPDIR: `${S}/tmp` };
if (!existsSync(db)) {
  console.log("no graph.db in the repo; skipped");
  process.exit(0);
}
const sha = () => createHash("sha256").update(readFileSync(db)).digest("hex").slice(0, 12);
const before = [sha(), statSync(db).mtimeMs];
for (const args of [["HEAD~12"], ["HEAD~12", "--json", "--depth", "3"], ["HEAD~3", "--depth", "11", "--strict"]]) {
  const t0 = performance.now();
  const r = Bun.spawnSync(["bun", REPO_GRAPH, "diff", db, ...args], { cwd: `${S}/cwd`, env });
  const out = r.stdout.toString();
  const err = r.stderr.toString();
  const el = err.split("\n").filter((l) => l !== "");
  console.log(`## real diff ${args.join(" ")}: exit ${r.exitCode} ms ${Math.round(performance.now() - t0)} stdout_bytes ${out.length} stderr_lines ${el.length} stderr_bytes ${err.length}`);
  if (args.includes("--json")) {
    const rep = JSON.parse(out);
    console.log("   files", rep.files.length, "blastRadius", rep.blastRadius.length, "depth", rep.depth, "warnings==stderr", JSON.stringify(rep.warnings) === JSON.stringify(el));
  }
  console.log("   first stderr lines:", JSON.stringify(el.slice(0, 2).map((l) => l.slice(0, 110))));
}
const after = [sha(), statSync(db).mtimeMs];
console.log("graph.db unchanged:", before[0] === after[0] && before[1] === after[1], before[0]);
