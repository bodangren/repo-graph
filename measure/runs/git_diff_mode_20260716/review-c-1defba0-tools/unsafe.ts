import { execFileSync } from "child_process";
import { appendFileSync, copyFileSync, mkdirSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync, readFileSync } from "fs";
import { Database } from "bun:sqlite";
import { dirname, join } from "path";

// N9 re-check and unsafe-path / D4 delta checks for review C r2 (head 1defba0).
// Writes only under the scratch root. Every diff run has a 15 s timeout.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-1defba0";
const REPO = "/home/daniebo/Desktop/repo-graph";
const NEW = `${REPO}/graphing-tools/repo-graph.ts`;
const OLD = `${S}/r1-src/graphing-tools/repo-graph.ts`;
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TMPDIR: `${S}/tmp` };
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, env, encoding: "utf8" });
const rgSync = (...a: string[]) => execFileSync("bun", [NEW, ...a], { cwd: `${S}/cwd`, env, stdio: "ignore" });
const w = (root: string, rel: string, c: string) => {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, c);
};
const fn = (name: string) => `export function ${name}(): number {\n  return 1;\n}\n`;
const user = (name: string, from: string) => `import { ${from} } from "./${from}";\nexport function ${name}(): number {\n  return ${from}();\n}\n`;
type R = { code: number | null; signal: string | null; out: string; err: string; ms: number };
const run = (entry: string, args: string[]): R => {
  const t0 = performance.now();
  const r = Bun.spawnSync(["bun", entry, "diff", ...args], { cwd: `${S}/cwd`, env, timeout: 15000 });
  return { code: r.exitCode, signal: r.signalCode ?? null, out: r.stdout.toString(), err: r.stderr.toString(), ms: Math.round(performance.now() - t0) };
};
const lines = (s: string) => s.split("\n").filter((l) => l !== "");
let fails = 0;
const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`);
};

// ---------- 1. The N9 case: a tracked file replaced by a symlink to a FIFO ----------
{
  const root = `${S}/fifo-repo`;
  rmSync(root, { recursive: true, force: true });
  mkdirSync(`${root}/src`, { recursive: true });
  git(root, "init", "-q");
  w(root, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
  w(root, "src/p.ts", fn("p"));
  w(root, "src/q.ts", user("q", "p"));
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "f1");
  rgSync("scan", root, `${S}/fifo.db`);
  unlinkSync(join(root, "src/p.ts"));
  const fifo = `${S}/fifo-target`;
  rmSync(fifo, { force: true });
  execFileSync("mkfifo", [fifo]);
  symlinkSync(fifo, join(root, "src/p.ts"));
  console.log("## 1. N9: tracked src/p.ts is now a symlink to a FIFO");
  const h = run(NEW, [`${S}/fifo.db`, "HEAD"]);
  console.log(`   human: exit=${h.code} signal=${h.signal} ms=${h.ms} stdout=${JSON.stringify(h.out)} stderr=${JSON.stringify(h.err)}`);
  check("N9 human: finishes under 5 s, exit 0, no timeout signal", h.code === 0 && h.signal === null && h.ms < 5000, `ms=${h.ms}`);
  check("N9 human: exactly one stderr line 'Diff skipped unsafe path: src/p.ts'", JSON.stringify(lines(h.err)) === JSON.stringify(["Diff skipped unsafe path: src/p.ts"]));
  check("N9 human: no stale line", !/stale/i.test(h.err));
  check("N9 human: stdout holds the unsafe-path status line", h.out.includes("src/p.ts: modified (unsafe-path)"));
  const s = run(NEW, [`${S}/fifo.db`, "HEAD", "--strict"]);
  check("N9 --strict: exit 0 (an unsafe path never trips strict)", s.code === 0 && s.ms < 5000, `exit=${s.code} ms=${s.ms}`);
  check("N9 --strict: stderr equals the non-strict stderr", s.err === h.err);
  const j = run(NEW, [`${S}/fifo.db`, "HEAD", "--json", "--strict"]);
  const rep = JSON.parse(j.out);
  check("N9 --json --strict: exit 0", j.code === 0, `exit=${j.code}`);
  check("N9 --json: warnings equals stderr lines in order", JSON.stringify(rep.warnings) === JSON.stringify(lines(j.err)), JSON.stringify(rep.warnings));
  check("N9 --json: top key order unchanged", Object.keys(rep).join(",") === "ref,committed,files,unknown,ignored,totals,blastRadius,depth,warnings", Object.keys(rep).join(","));
  const f = rep.files[0];
  check("N9 --json: file is modified, unsafe-path, null counts", f.status === "modified" && f.deltaReason === "unsafe-path" && f.nodes.added === null && f.edges.added === null, JSON.stringify(f));
  const br = rep.blastRadius.find((b: any) => b.file === "src/p.ts");
  check("N9 --json: blast radius still computed (src/q.ts depends on src/p.ts)", br?.dependentCount === 1 && br.dependents[0].path === "src/q.ts", JSON.stringify(br));
  rmSync(fifo, { force: true });
}

// ---------- 2. Mixed repo: unsafe kinds, stale regular files, scan-current regular files ----------
{
  const root = `${S}/ux`;
  rmSync(root, { recursive: true, force: true });
  mkdirSync(`${root}/src`, { recursive: true });
  git(root, "init", "-q");
  w(root, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
  for (const n of ["a", "b", "c", "e", "g", "h", "k"]) w(root, `src/${n}.ts`, fn(n));
  for (const n of ["a", "b", "g", "h"]) w(root, `src/${n}-user.ts`, user(`${n}User`, n));
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "u1");
  rgSync("scan", root, `${S}/ux-full.db`);
  // unsafe: a -> FIFO symlink, c -> dangling symlink, k -> directory, e -> symlink to a copy that matches the stored mtime and size
  const fifo = `${S}/ux-fifo`;
  rmSync(fifo, { force: true });
  execFileSync("mkfifo", [fifo]);
  unlinkSync(join(root, "src/a.ts"));
  symlinkSync(fifo, join(root, "src/a.ts"));
  unlinkSync(join(root, "src/c.ts"));
  symlinkSync(`${S}/ux-missing-target`, join(root, "src/c.ts"));
  unlinkSync(join(root, "src/k.ts"));
  mkdirSync(join(root, "src/k.ts"));
  const rowDb = new Database(`${S}/ux-full.db`, { readonly: true });
  const row = rowDb.prepare("SELECT modified_at, size FROM files WHERE path = ?").get(join(root, "src/e.ts")) as { modified_at: number; size: number };
  rowDb.close();
  const eTarget = `${S}/ux-e-target.ts`;
  writeFileSync(eTarget, readFileSync(join(root, "src/e.ts")));
  let matched = false;
  for (const bump of [0, 0.0004, 0.0008, -0.0004]) {
    utimesSync(eTarget, row.modified_at / 1000 + bump, row.modified_at / 1000 + bump);
    if (Math.floor(statSync(eTarget).mtimeMs) === row.modified_at) {
      matched = true;
      break;
    }
  }
  unlinkSync(join(root, "src/e.ts"));
  symlinkSync(eTarget, join(root, "src/e.ts"));
  // stale regular files: b (add a function), g (edit a line)
  appendFileSync(join(root, "src/b.ts"), `export function b2(): number {\n  return 2;\n}\n`);
  appendFileSync(join(root, "src/g.ts"), `// edit\n`);
  // scan-current regular file: h (edit, then update the DB)
  appendFileSync(join(root, "src/h.ts"), `// edit\n`);
  copyFileSync(`${S}/ux-full.db`, `${S}/ux-curh.db`);
  rgSync("update", `${S}/ux-curh.db`, join(root, "src/h.ts"));
  // ux-allcur.db: b and g also current -> only unsafe + scan-current files remain
  copyFileSync(`${S}/ux-curh.db`, `${S}/ux-allcur.db`);
  rgSync("update", `${S}/ux-allcur.db`, join(root, "src/b.ts"), join(root, "src/g.ts"));
  console.log(`## 2. mixed repo (e.ts symlink matches stored mtime/size: ${matched})`);

  const h = run(NEW, [`${S}/ux-curh.db`, "HEAD"]);
  const el = lines(h.err);
  console.log(`   ux-curh.db HEAD: exit=${h.code} ms=${h.ms}`);
  for (const l of el) console.log("   stderr| " + l.slice(0, 330));
  check("mixed: exit 0, under 5 s", h.code === 0 && h.signal === null && h.ms < 5000, `ms=${h.ms}`);
  const unsafeLines = el.filter((l) => l.startsWith("Diff skipped unsafe path"));
  const staleLines = el.filter((l) => l.startsWith("Diff stale file"));
  const curLines = el.filter((l) => l.startsWith("Diff scan-current"));
  const wantUnsafe = matched ? ["src/a.ts", "src/c.ts", "src/k.ts"] : ["src/a.ts", "src/c.ts", "src/e.ts", "src/k.ts"];
  check("mixed: unsafe lines are exactly one per unsafe path, in path order", JSON.stringify(unsafeLines) === JSON.stringify(wantUnsafe.map((p) => `Diff skipped unsafe path: ${p}`)), JSON.stringify(unsafeLines));
  check("mixed: stale lines only for b.ts and g.ts, real integer counts, with the update command", staleLines.length === 2
    && /^Diff stale file src\/b\.ts; counts: nodes added 1, removed 0, changed 1; edges added 1, removed 0\./.test(staleLines[0]!)
    && /^Diff stale file src\/g\.ts; counts: nodes added 0, removed 0, changed 1; edges added 0, removed 0\./.test(staleLines[1]!)
    && staleLines.every((l) => /Refresh with repo-graph update '[^']+' '[^']+'\.$/.test(l) && !l.includes("null")), staleLines.map((l) => l.slice(0, 120)).join(" || "));
  check("mixed: no stale line names an unsafe path", !staleLines.some((l) => /src\/(a|c|e|k)\.ts/.test(l.split(";")[0]!)));
  check("mixed: one scan-current line for h.ts (and e.ts if it matches), null counts, update command", curLines.length === 1
    && curLines[0]!.includes("src/h.ts") && curLines[0]!.includes("counts are null") && curLines[0]!.includes("repo-graph update")
    && (matched ? curLines[0]!.includes("src/e.ts") : !curLines[0]!.includes("src/e.ts")), (curLines[0] ?? "").slice(0, 200));
  check("mixed: line order is unsafe, stale, scan-current", JSON.stringify(el.map((l) => l.split(" ").slice(0, 3).join(" "))) === JSON.stringify([...unsafeLines, ...staleLines, ...curLines].map((l) => l.split(" ").slice(0, 3).join(" "))));
  const j = run(NEW, [`${S}/ux-curh.db`, "HEAD", "--json"]);
  const rep = JSON.parse(j.out);
  check("mixed --json: warnings equals stderr lines in order", JSON.stringify(rep.warnings) === JSON.stringify(lines(j.err)) && JSON.stringify(lines(j.err)) === JSON.stringify(el));
  check("mixed --json: key order unchanged", Object.keys(rep).join(",") === "ref,committed,files,unknown,ignored,totals,blastRadius,depth,warnings");
  const reasons = Object.fromEntries(rep.files.map((f: any) => [f.path, f.deltaReason ?? "real"]));
  console.log("   deltaReason by file:", JSON.stringify(reasons));
  check("mixed --json: b.ts and g.ts have real counts; a, c, k have unsafe-path", reasons["src/b.ts"] === "real" && reasons["src/g.ts"] === "real" && reasons["src/a.ts"] === "unsafe-path" && reasons["src/c.ts"] === "unsafe-path" && reasons["src/k.ts"] === "unsafe-path");
  const s = run(NEW, [`${S}/ux-curh.db`, "HEAD", "--strict"]);
  check("mixed --strict (b and g stale): exit 1, report on stdout", s.code === 1 && s.out === h.out, `exit=${s.code}`);
  const s2 = run(NEW, [`${S}/ux-allcur.db`, "HEAD", "--strict"]);
  const s2l = lines(s2.err);
  console.log(`   ux-allcur.db HEAD --strict: exit=${s2.code} stderr lines=${s2l.length}`);
  for (const l of s2l) console.log("   stderr| " + l.slice(0, 200));
  check("unsafe + scan-current only, --strict: exit 0", s2.code === 0, `exit=${s2.code}`);
  check("unsafe + scan-current only: no stale line", !s2l.some((l) => l.startsWith("Diff stale")));
  const s3 = run(NEW, [`${S}/ux-allcur.db`, "HEAD", "--strict", "--json"]);
  check("unsafe + scan-current only, --strict --json: exit 0 and warnings equal stderr", s3.code === 0 && JSON.stringify(JSON.parse(s3.out).warnings) === JSON.stringify(lines(s3.err)));
  const d = run(NEW, [`${S}/ux-curh.db`, "HEAD", "--depth", "2", "--scope", "src/", "--json"]);
  const drep = JSON.parse(d.out);
  check("mixed --depth 2 --scope: exit 0, key order puts scope before warnings", d.code === 0 && Object.keys(drep).join(",") === "ref,committed,files,unknown,ignored,totals,blastRadius,depth,scope,warnings");
  const brA = drep.blastRadius.find((b: any) => b.file === "src/a.ts");
  check("mixed: blast radius computed for the FIFO file (a-user.ts)", brA?.dependentCount === 1 && brA.dependents[0].path === "src/a-user.ts", JSON.stringify(brA));
  rmSync(fifo, { force: true });
}

// ---------- 3. Edge: a modified file with nodes but no files row (r1 and head compared) ----------
{
  const root = `${S}/nf`;
  rmSync(root, { recursive: true, force: true });
  mkdirSync(`${root}/src`, { recursive: true });
  git(root, "init", "-q");
  w(root, "tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
  w(root, "src/j.ts", fn("j"));
  w(root, "src/j-user.ts", user("jUser", "j"));
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "n1");
  rgSync("scan", root, `${S}/nf.db`);
  const db = new Database(`${S}/nf.db`);
  db.prepare("DELETE FROM files WHERE path = ?").run(join(root, "src/j.ts"));
  db.close();
  appendFileSync(join(root, "src/j.ts"), `// edit\n`);
  const o = run(OLD, [`${S}/nf.db`, "HEAD", "--strict"]);
  const n = run(NEW, [`${S}/nf.db`, "HEAD", "--strict"]);
  console.log("## 3. nodes without a files row (not reachable by scan or update)");
  console.log(`   r1  : exit=${o.code} stdout=${JSON.stringify(o.out.split("\n")[0])} stderr_lines=${lines(o.err).length}`);
  console.log(`   head: exit=${n.code} stdout=${JSON.stringify(n.out.split("\n")[0])} stderr_lines=${lines(n.err).length}`);
  for (const l of lines(n.err)) console.log("   head stderr| " + l.slice(0, 260));
}

console.log(`UNSAFE.TS SUMMARY: ${fails} check(s) failed`);
