// Review A (7e470d1): S15 Map change and warnings order.
// 600 added files, 501 stale files (one over budget), one stale outside symlink.
// Compares the Phase 2 head (p2) and the Phase 3 head (p3) on the same DB and working tree.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-7e470d1-tools/probe-s15.ts <scratch-dir> <p2-root> <p3-root>
import { spawnSync } from "child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "fs";
import { join } from "path";

const [S, P2, P3] = process.argv.slice(2) as [string, string, string];
const root = join(S, "repo");
const db = join(S, "g.db");
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const out: string[] = [];
let bad = 0;
const check = (ok: boolean, label: string) => { out.push(`${ok ? "ok  " : "FAIL"} ${label}`); if (!ok) bad++; };
const git = (...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: root, env, encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); };
const rg = (copy: string, ...a: string[]) => spawnSync("bun", [join(copy, "graphing-tools/repo-graph.ts"), ...a], { cwd: S, env, encoding: "utf8", maxBuffer: 1 << 29 });
const fn = (n: string) => `export function ${n}(): number {\n  return 1;\n}\n`;
const pad = (i: number) => String(i).padStart(4, "0");

rmSync(S, { recursive: true, force: true });
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "tsconfig.json"), `{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n`);
for (let i = 0; i <= 500; i++) writeFileSync(join(root, `src/m${pad(i)}.ts`), fn(`m${pad(i)}`));
writeFileSync(join(root, "src/outx.ts"), fn("outx"));
git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "c1");
const scan = rg(P3, "scan", root, db);
check(scan.status === 0, `scan exit ${scan.status}`);
for (let i = 0; i <= 500; i++) writeFileSync(join(root, `src/m${pad(i)}.ts`), fn(`m${pad(i)}`) + fn(`m${pad(i)}b`));
for (let i = 0; i < 600; i++) writeFileSync(join(root, `src/a${pad(i)}.ts`), `import { m0000 } from "./m0000";\nexport const a${pad(i)} = (): number => m0000() + ${i};\n`);
writeFileSync(join(S, "outside.ts"), fn("outside") + fn("outside2"));
rmSync(join(root, "src/outx.ts")); symlinkSync(join(S, "outside.ts"), join(root, "src/outx.ts"));
git("add", "-A");

const dbBefore = readFileSync(db);
const t2 = Date.now(); const r2 = rg(P2, "diff", db, "HEAD", "--json"); const d2 = Date.now() - t2;
const t3 = Date.now(); const r3 = rg(P3, "diff", db, "HEAD", "--json"); const d3 = Date.now() - t3;
check(r2.status === 0 && r3.status === 0, `exit p2=${r2.status} p3=${r3.status} (p2 ${d2} ms, p3 ${d3} ms)`);
const j2 = JSON.parse(r2.stdout); const j3 = JSON.parse(r3.stdout);
check(j3.files.length === 1102, `files ${j3.files.length} (600 added + 501 modified + outx)`);
for (const key of ["ref", "committed", "files", "unknown", "ignored", "totals"]) {
  check(JSON.stringify(j2[key]) === JSON.stringify(j3[key]), `p2 and p3 equal on key ${key}`);
}
const err2 = r2.stderr.split("\n").filter((l) => l.trim()); const err3 = r3.stderr.split("\n").filter((l) => l.trim());
check(JSON.stringify(err2) === JSON.stringify(err3.slice(0, err2.length)), `p3 stderr starts with the p2 stderr lines (${err2.length})`);
check(JSON.stringify(j3.warnings) === JSON.stringify(err3), `p3 warnings mirror stderr (${err3.length} lines)`);
const kinds = err3.map((l) => l.startsWith("Diff parse budget") ? "B" : l.startsWith("Diff skipped unsafe path") ? "U" : l.startsWith("Diff stale file") ? "S" : l.startsWith("Diff scan-current") ? "C" : l.startsWith("Diff depth") ? "D" : "?");
out.push(`     p3 stderr kinds: ${kinds.slice(0, 3).join("")}...${kinds.slice(-3).join("")} (B=${kinds.filter((k) => k === "B").length} U=${kinds.filter((k) => k === "U").length} S=${kinds.filter((k) => k === "S").length})`);
check(/^BU+S+$/.test(kinds.join("")), "order: budget line, unsafe lines, then D4 stale lines");
const over = j3.files.find((f: any) => f.deltaReason === "over-budget");
out.push(`     over-budget file: ${over?.path}`);
const overLine = err3.find((l) => l.startsWith(`Diff stale file ${over?.path};`));
out.push(`     its D4 line: ${overLine?.slice(0, 150)}`);
const outLine = err3.find((l) => l.startsWith("Diff stale file src/outx.ts;"));
out.push(`     outx.ts D4 line present: ${outLine !== undefined}`);
check(readFileSync(db).equals(dbBefore), "DB bytes unchanged");
console.log(out.join("\n"));
console.log(`checks failed: ${bad}`);
