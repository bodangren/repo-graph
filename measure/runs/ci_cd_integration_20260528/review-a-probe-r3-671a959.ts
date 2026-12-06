/**
 * Review A probe: the R3 receipt and the installed binary.
 *
 * Re-runs the R3 steps: --version, a small scan, a small diff with JSON.
 * Compares the installed binary with the built binary by sha256.
 */
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

const scratch = "/home/daniebo/.cache/repo-graph-scratch/review-a-p3/r3";
const project = join(scratch, "project");
mkdirSync(project, { recursive: true });
writeFileSync(join(project, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }));
writeFileSync(join(project, "util.ts"), "export function add(a: number, b: number): number {\n  return a + b;\n}\n");
writeFileSync(join(project, "cli.ts"), 'import { add } from "./util";\nconsole.log(add(1, 2));\n');

const binary = "/home/daniebo/Desktop/repo-graph/bin/repo-graph";
const installed = "/home/daniebo/.local/bin/repo-graph";

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function run(cmd: string, args: string[], cwd: string): { status: number | null; stdout: string } {
  const result = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 120000 });
  return { status: result.status, stdout: result.stdout ?? "" };
}

const version = run(binary, ["--version"], scratch);
console.log("bin --version:", version.status, JSON.stringify(version.stdout.trim()));

const scan = run(binary, ["scan", project, join(scratch, "small.db")], scratch);
console.log("small scan exit:", scan.status);

// A small git repository for the diff.
const git = (args: string[]) => run("git", args, project);
git(["init", "-q"]);
git(["add", "."]);
git(["-c", "user.email=probe@example.invalid", "-c", "user.name=probe", "commit", "-qm", "base"]);
const baseSha = git(["rev-parse", "HEAD"]).stdout.trim();
const baseScan = run(binary, ["scan", project, join(scratch, "base.db")], scratch);
writeFileSync(join(project, "cli.ts"), 'import { add } from "./util";\nconsole.log(add(2, 3));\n');
const diff = run(binary, ["diff", join(scratch, "base.db"), baseSha, "--json"], project);
let diffOk = false;
try {
  const parsed = JSON.parse(diff.stdout) as { totals?: unknown };
  diffOk = typeof parsed === "object" && parsed !== null && "totals" in parsed;
} catch {
  diffOk = false;
}
console.log("small diff exit:", diff.status, "json with totals:", diffOk, "base scan exit:", baseScan.status);

const builtHash = sha256(binary);
const installedHash = sha256(installed);
console.log("built sha256:    ", builtHash);
console.log("installed sha256:", installedHash);
console.log("hashes equal:", builtHash === installedHash);
const installedVersion = run(installed, ["--version"], scratch);
console.log("installed --version:", installedVersion.status, JSON.stringify(installedVersion.stdout.trim()));
