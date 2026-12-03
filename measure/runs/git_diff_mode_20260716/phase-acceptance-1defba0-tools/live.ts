// Live probe for Phase 3 acceptance (audited head 1defba0): a FIFO, a symlink to an outside FIFO,
// and a symlink to /dev/zero as the changed path. Each diff runs under `timeout 15`.
// Usage (cwd = scratch): bun <this>
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";

const REPO = "/home/daniebo/Desktop/repo-graph";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/acceptance-1defba0";
const CLI = join(REPO, "graphing-tools/repo-graph.ts");
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  TMPDIR: join(SCRATCH, "tmp"),
};

function run(cmd: string[], cwd: string): { code: number; out: string; err: string; ms: number } {
  const start = Date.now();
  const r = Bun.spawnSync(cmd, { cwd, env: ENV });
  return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString(), ms: Date.now() - start };
}

function git(root: string, ...args: string[]): void {
  const r = run(["git", "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], root);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.err}`);
}

function makeFixture(label: string): { base: string; root: string; db: string } {
  mkdirSync(join(SCRATCH, "tmp"), { recursive: true });
  const base = mkdtempSync(join(SCRATCH, `live-${label}-`));
  const root = join(base, "repo");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "tsconfig.json"), '{\n  "compilerOptions": { "strict": true, "target": "es2020", "module": "commonjs" },\n  "include": ["src/**/*.ts"]\n}\n');
  writeFileSync(join(root, "src/real.ts"), "/** Real entry. */\nexport function real(): number {\n  return 1;\n}\n");
  writeFileSync(join(root, "src/user.ts"), 'import { real } from "./real";\n\n/** Uses real. */\nexport function useReal(): number {\n  return real();\n}\n');
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  const db = join(base, "u.db");
  const scan = run(["bun", CLI, "scan", root, db], root);
  if (scan.code !== 0) throw new Error("scan failed: " + scan.err);
  return { base, root, db };
}

const results: string[] = [];
for (const kind of ["fifo", "fifo-link", "devzero-link"] as const) {
  const f = makeFixture(kind);
  const real = join(f.root, "src/real.ts");
  rmSync(real);
  if (kind === "fifo") {
    const m = run(["mkfifo", real], f.root);
    if (m.code !== 0) throw new Error("mkfifo failed");
  } else if (kind === "fifo-link") {
    const outside = join(f.base, "outside-fifo");
    run(["mkfifo", outside], f.root);
    symlinkSync(outside, real);
  } else {
    symlinkSync("/dev/zero", real);
  }
  for (const mode of ["--json --strict", "--strict", ""]) {
    const args = mode === "" ? [] : mode.split(" ");
    const r = run(["timeout", "15", "bun", CLI, "diff", f.db, "HEAD", ...args], f.root);
    const entry = (() => {
      if (!args.includes("--json")) return "-";
      try {
        const rep = JSON.parse(r.out) as { files: Array<Record<string, unknown>> };
        return JSON.stringify(rep.files.find((x) => x.path === "src/real.ts"));
      } catch {
        return "UNPARSABLE";
      }
    })();
    const errLines = r.err.split("\n").filter((l) => l.trim() !== "");
    results.push(`${kind} [${mode || "human"}]: exit ${r.code} (124 = timeout) in ${r.ms} ms; entry ${entry}; stderr ${JSON.stringify(errLines)}`);
  }
  rmSync(f.base, { recursive: true, force: true });
}
console.log(results.join("\n"));
