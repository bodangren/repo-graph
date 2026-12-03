// Review A (f7be6f7): re-run receipts R1, R2, R3 from test-strategy.md section 19 in a scratch dir.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-f7be6f7-tools/probe-receipts.ts <scratch-dir> <repo-root>
import { createHash } from "crypto";
import { spawnSync } from "child_process";
import { readFileSync, rmSync, mkdirSync, writeFileSync, existsSync, readdirSync } from "fs";
import { join } from "path";

const [S, R] = process.argv.slice(2) as [string, string];
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const run = (cmd: string, args: string[], cwd = S) => spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 1 << 29 });
const rg = (...a: string[]) => run("bun", [join(R, "graphing-tools/repo-graph.ts"), ...a]);
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const out: string[] = [];

rmSync(S, { recursive: true, force: true });
mkdirSync(S, { recursive: true });

// R1: scratch clone smoke, three line variants inside toRelativePath.
const clone = join(S, "clone");
const c = run("git", ["clone", "-q", R, clone]);
out.push(`R1 clone exit ${c.status}; clone HEAD ${run("git", ["rev-parse", "HEAD"], clone).stdout.trim()}`);
const cdb = join(S, "clone.db");
const sc = rg("scan", clone, cdb);
out.push(`R1 scan exit ${sc.status}: ${(sc.stdout + sc.stderr).split("\n").filter((l) => l.startsWith("Scanned")).join(" ")}`);
const paths = join(clone, "graphing-tools/paths.ts");
const original = readFileSync(paths, "utf8");
const anchor = "  if (!absolutePath.startsWith(root)) return absolutePath;\n";
const variants: Record<string, string> = {
  comment: "  // review probe line\n",
  constant: "  const probe = 1;\n",
  call: "  const probe = relative(root, root);\n",
  log: "  console.log(absolutePath);\n",
};
for (const [name, line] of Object.entries(variants)) {
  writeFileSync(paths, original.replace(anchor, anchor + line));
  const r = rg("diff", cdb, "HEAD", "--json");
  const j = JSON.parse(r.stdout);
  const f = j.files.find((x: any) => x.path === "graphing-tools/paths.ts");
  out.push(`R1 ${name}: exit ${r.status}; files ${j.files.length}; status ${f?.status}; nodes ${JSON.stringify(f?.nodes)}; edges ${JSON.stringify(f?.edges)}; stale lines ${j.warnings.filter((w: string) => w.startsWith("Diff stale file")).length}; update cmd ${j.warnings.some((w: string) => w.includes("repo-graph update"))}`);
}
writeFileSync(paths, original);

// R2 and R3: scan the repo, then time diff HEAD~50 --json; DB hash before and after.
const gdb = join(S, "graph.db");
const sg = rg("scan", R, gdb);
out.push(`R2 scan exit ${sg.status}: ${(sg.stdout + sg.stderr).split("\n").filter((l) => l.startsWith("Scanned")).join(" ")}`);
const before = sha(gdb);
const t0 = performance.now();
const d = rg("diff", gdb, "HEAD~50", "--json");
const ms = performance.now() - t0;
const after = sha(gdb);
const j = JSON.parse(d.stdout);
out.push(`R2 diff HEAD~50 --json: exit ${d.status}; wall ${(ms / 1000).toFixed(2)} s; files.length ${j.files.length} (<= 500: ${j.files.length <= 500}); keys ${Object.keys(j).sort().join(" ")}; ignored ${j.ignored}; unknown ${j.unknown}`);
out.push(`R3 sha256 before ${before}; after ${after}; equal ${before === after}; dir entries ${readdirSync(S).join(" ")}`);
out.push(`R3 sidecars: ${["graph.db-wal", "graph.db-shm", "graph.db-journal"].filter((n) => existsSync(join(S, n))).join(" ") || "none"}`);
console.log(out.join("\n"));
