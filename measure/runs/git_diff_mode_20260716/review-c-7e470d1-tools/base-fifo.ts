import { execFileSync } from "child_process";
import { mkdirSync, rmSync, symlinkSync } from "fs";

// Same FIFO-symlink diff as fifo.ts, but with the phase base code (d51896d) from git archive.
// Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO = "/home/daniebo/Desktop/repo-graph";
const BASE = "d51896d712b8eb36ff1b3151e366d6f1e231b2ad";
const env = { ...process.env, TMPDIR: `${S}/tmp` };
rmSync(`${S}/base-src`, { recursive: true, force: true });
mkdirSync(`${S}/base-src`, { recursive: true });
const tar = execFileSync("git", ["archive", BASE, "graphing-tools", "benchmark", "package.json", "tsconfig.json"], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 });
execFileSync("tar", ["-x", "-C", `${S}/base-src`], { input: tar });
symlinkSync(`${REPO}/node_modules`, `${S}/base-src/node_modules`);
rmSync(`${S}/fifo-target`, { force: true });
execFileSync("mkfifo", [`${S}/fifo-target`]);
const t0 = performance.now();
const r = Bun.spawnSync(["bun", `${S}/base-src/graphing-tools/repo-graph.ts`, "diff", `${S}/fifo.db`, "HEAD"], { cwd: `${S}/cwd`, env, timeout: 20000 });
console.log("phase base (d51896d) fifo symlink diff: exit", r.exitCode, "signal", r.signalCode, "ms", Math.round(performance.now() - t0));
console.log("stdout", JSON.stringify(r.stdout.toString().slice(0, 300)), "stderr", JSON.stringify(r.stderr.toString().slice(0, 300)));
rmSync(`${S}/fifo-target`, { force: true });
