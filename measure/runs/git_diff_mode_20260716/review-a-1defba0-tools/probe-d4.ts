// Review A r2 (1defba0): D4 probes for F1 and the D4 rules, at one or more heads.
// Every diff run goes through `timeout 15`. No FIFO is read without a timeout.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-1defba0-tools/probe-d4.ts <scratch-dir> <head-root> [<head-root> ...]
import { execFileSync, spawnSync } from "child_process";
import { mkdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "fs";
import { basename, join } from "path";

const [S, ...HEADS] = process.argv.slice(2) as [string, ...string[]];
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: join(S, "tmp") };
const fn = (n: string) => `/** ${n}. */\nexport function ${n}(): number {\n  return 1;\n}\n`;

function git(root: string, ...a: string[]) {
  const r = spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: root, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
}
function rg(head: string, cwd: string, ...a: string[]) {
  const t = Date.now();
  const r = spawnSync("timeout", ["15", "bun", join(head, "graphing-tools/repo-graph.ts"), ...a], { cwd, env, encoding: "utf8", maxBuffer: 1 << 28 });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", ms: Date.now() - t };
}

/** Fresh repo: src/real.ts (imported by src/user.ts), src/plain.ts, src/link.ts (regular at scan), scanned with the head under test. */
function fixture(dir: string, head: string) {
  rmSync(dir, { recursive: true, force: true });
  const root = join(dir, "repo");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "tsconfig.json"), `{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n`);
  writeFileSync(join(root, "src/real.ts"), fn("real"));
  writeFileSync(join(root, "src/user.ts"), `import { real } from "./real";\nexport function useReal(): number {\n  return real();\n}\n`);
  writeFileSync(join(root, "src/plain.ts"), fn("plain"));
  writeFileSync(join(root, "src/link.ts"), fn("linked"));
  git(root, "init", "-q"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "c1");
  const db = join(dir, "g.db");
  const scan = rg(head, dir, "scan", root, db);
  if (scan.code !== 0) throw new Error(`scan ${scan.code} ${scan.stderr}`);
  return { root, db };
}

type Setup = (root: string, dir: string) => void;
const cases: Array<[string, Setup]> = [
  ["A fifo", (root) => { rmSync(join(root, "src/real.ts")); execFileSync("mkfifo", [join(root, "src/real.ts")]); }],
  ["B link-outside-fifo", (root, dir) => { execFileSync("mkfifo", [join(dir, "out-fifo")]); rmSync(join(root, "src/real.ts")); symlinkSync(join(dir, "out-fifo"), join(root, "src/real.ts")); }],
  ["C link-outside-file", (root, dir) => { writeFileSync(join(dir, "out.ts"), fn("outside") + fn("outside2")); rmSync(join(root, "src/real.ts")); symlinkSync(join(dir, "out.ts"), join(root, "src/real.ts")); }],
  ["D link-retarget-equal", (root) => {
    const link = join(root, "src/link.ts"); const st = statSync(link); const m = Math.floor(st.mtimeMs) / 1000;
    const target = join(root, "src/target.ts"); writeFileSync(target, fn("linked").replace("linked.", "linxed."));
    if (statSync(target).size !== st.size) throw new Error("size");
    utimesSync(target, m, m); rmSync(link); symlinkSync(target, link);
  }],
  ["E link-dev-zero", (root) => { rmSync(join(root, "src/real.ts")); symlinkSync("/dev/zero", join(root, "src/real.ts")); }],
  ["F regular-stale", (root) => { writeFileSync(join(root, "src/plain.ts"), fn("plain") + fn("plain2")); }],
  ["G mixed stale+unsafe+current-link", (root, dir) => {
    writeFileSync(join(root, "src/plain.ts"), fn("plain") + fn("plain2"));
    writeFileSync(join(dir, "out.ts"), fn("outside")); rmSync(join(root, "src/real.ts")); symlinkSync(join(dir, "out.ts"), join(root, "src/real.ts"));
    const link = join(root, "src/link.ts"); const st = statSync(link); const m = Math.floor(st.mtimeMs) / 1000;
    const target = join(root, "src/target.ts"); writeFileSync(target, fn("linked").replace("linked.", "linxed."));
    utimesSync(target, m, m); rmSync(link); symlinkSync(target, link);
  }],
];

const kind = (l: string) => l.startsWith("Diff parse budget") ? "B" : l.startsWith("Diff skipped unsafe path") ? "U" : l.startsWith("Diff stale file") ? "S" : l.startsWith("Diff scan-current") ? "C" : l.startsWith("Diff depth") ? "D" : "?";
mkdirSync(join(S, "tmp"), { recursive: true });
for (const head of HEADS) {
  console.log(`=== head ${basename(head)} ===`);
  for (const [name, setup] of cases) {
    const dir = join(S, `${basename(head)}-${name.split(" ")[0]}`);
    const { root, db } = fixture(dir, head);
    setup(root, dir);
    const plain = rg(head, dir, "diff", db, "HEAD", "--json");
    const strict = rg(head, dir, "diff", db, "HEAD", "--json", "--strict");
    let files = "no JSON";
    let mirror = "n/a";
    try {
      const j = JSON.parse(strict.stdout);
      files = j.files.map((f: any) => `${f.path}:${f.status}:${f.deltaReason ?? "-"}:${f.nodes?.added ?? "x"}`).join(" ");
      const err = strict.stderr.split("\n").filter((l) => l.trim());
      mirror = String(JSON.stringify(j.warnings) === JSON.stringify(err));
    } catch { /* no JSON */ }
    const err = strict.stderr.split("\n").filter((l) => l.trim());
    console.log(`${name}: plain exit=${plain.code} ${plain.ms}ms | strict exit=${strict.code} ${strict.ms}ms | kinds=${err.map(kind).join("")} | mirror=${mirror}`);
    console.log(`   files ${files}`);
    for (const l of err) console.log(`   ! ${l.slice(0, 140)}`);
    for (const p of ["src/real.ts", "src/out-fifo"]) { try { rmSync(join(root, p)); } catch { /* gone */ } }
    rmSync(join(dir, "out-fifo"), { force: true });
  }
}
