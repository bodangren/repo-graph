import { execFileSync } from "child_process";
import { lstatSync, rmSync, statSync } from "fs";

// N9 live check with `timeout 15` as the outer guard. fifo.db and fifo-repo come from unsafe.ts (section 1).
// This script makes the FIFO live again, runs head and the r1 code, then removes the FIFO.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-1defba0";
const REPO = "/home/daniebo/Desktop/repo-graph";
const env = { ...process.env, TMPDIR: `${S}/tmp` };
const fifo = `${S}/fifo-target`;
rmSync(fifo, { force: true });
execFileSync("mkfifo", [fifo]);
console.log("fifo-target type:", statSync(fifo).isFIFO() ? "FIFO" : "not a FIFO", "| src/p.ts is a symlink:", lstatSync(`${S}/fifo-repo/src/p.ts`).isSymbolicLink(), "| resolves to a FIFO:", statSync(`${S}/fifo-repo/src/p.ts`).isFIFO());
const go = (label: string, entry: string, extra: string[]) => {
  const t0 = performance.now();
  const r = Bun.spawnSync(["timeout", "15", "bun", entry, "diff", `${S}/fifo.db`, "HEAD", ...extra], { cwd: `${S}/cwd`, env });
  console.log(`${label}: exit=${r.exitCode} ms=${Math.round(performance.now() - t0)} stdout_lines=${r.stdout.toString().split("\n").filter(Boolean).length} stderr=${JSON.stringify(r.stderr.toString())}`);
};
go("head  human   ", `${REPO}/graphing-tools/repo-graph.ts`, []);
go("head  --strict", `${REPO}/graphing-tools/repo-graph.ts`, ["--strict"]);
go("head  --json  ", `${REPO}/graphing-tools/repo-graph.ts`, ["--json"]);
go("r1    human   ", `${S}/r1-src/graphing-tools/repo-graph.ts`, []);
rmSync(fifo, { force: true });
