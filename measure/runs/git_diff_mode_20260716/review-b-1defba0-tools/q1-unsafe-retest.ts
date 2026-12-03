// Q1: r2 retest of S18 plus new bypass cases. Each case is its own project, run under a RSS and time watchdog (both --strict settings),
// then once more under strace (3 s kill). Checks: exit code, time, RSS, deltaReason, stale warning, outside marker, DB hash, read-opens of
// the changed path and of the outside targets, and whether a read-open of the changed path happens after the first stderr "Diff " write
// (that is, after classifyFiles has finished and the D4 loop and blast radius run).
import { makeProject, commitAll, runDiffTraced, anyTouch, join, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync, utimesSync, statSync, spawnSync, sha } from "./lib";
import { runWatched } from "./watch";

type P = ReturnType<typeof makeProject>;
interface Case { commit: boolean; setup: (p: P, outside: string) => void; needles: string[]; changed: string }
const SAME = "export function a(): number { return 1; }\n";
const cases: Record<string, Case> = {
  "zero-symlink": { commit: true, changed: "src/a.ts", needles: ["/dev/zero"], setup: (p) => { rmSync(join(p.root, "src/a.ts")); symlinkSync("/dev/zero", join(p.root, "src/a.ts")); } },
  "fifo-worktree": { commit: false, changed: "src/a.ts", needles: [], setup: (p) => { rmSync(join(p.root, "src/a.ts")); spawnSync("mkfifo", [join(p.root, "src/a.ts")]); } },
  "fifo-symlink": { commit: true, changed: "src/a.ts", needles: ["outside/fifo.ts"], setup: (p, o) => { const f = join(o, "fifo.ts"); spawnSync("mkfifo", [f]); rmSync(join(p.root, "src/a.ts")); symlinkSync(f, join(p.root, "src/a.ts")); } },
  "outside-file-nomatch": { commit: true, changed: "src/a.ts", needles: ["outside/secret.ts"], setup: (p, o) => { writeFileSync(join(o, "secret.ts"), 'export const SECRET_MARKER = "OUTSIDE-SECRET";\n'); rmSync(join(p.root, "src/a.ts")); symlinkSync(join(o, "secret.ts"), join(p.root, "src/a.ts")); } },
  "outside-file-match": { commit: true, changed: "src/a.ts", needles: ["outside/same.ts"], setup: (p, o) => {
    const st = statSync(join(p.root, "src/a.ts"));
    writeFileSync(join(o, "same.ts"), SAME);
    utimesSync(join(o, "same.ts"), st.atimeMs / 1000, st.mtimeMs / 1000);
    rmSync(join(p.root, "src/a.ts")); symlinkSync(join(o, "same.ts"), join(p.root, "src/a.ts")); } },
  "outside-parent-symlink": { commit: true, changed: "src/lib/x.ts", needles: ["outside/lib/x.ts"], setup: (p, o) => {
    mkdirSync(join(o, "lib"), { recursive: true });
    writeFileSync(join(o, "lib/x.ts"), 'export const SECRET_MARKER = "OUTSIDE-SECRET";\n');
    rmSync(join(p.root, "src/lib"), { recursive: true, force: true });
    symlinkSync(join(o, "lib"), join(p.root, "src/lib")); } },
  // NEW: parent symlink to an outside dir whose file has the same content, size and mtime as the stored one (D2 must not label it current)
  "outside-parent-symlink-identical": { commit: true, changed: "src/lib/x.ts", needles: ["outside/lib/x.ts"], setup: (p, o) => {
    const st = statSync(join(p.root, "src/lib/x.ts"));
    mkdirSync(join(o, "lib"), { recursive: true });
    writeFileSync(join(o, "lib/x.ts"), "export const x = 1;\n");
    utimesSync(join(o, "lib/x.ts"), st.atimeMs / 1000, st.mtimeMs / 1000);
    rmSync(join(p.root, "src/lib"), { recursive: true, force: true });
    symlinkSync(join(o, "lib"), join(p.root, "src/lib")); } },
  // NEW: parent symlink inside the root (src/lib -> src/lib2) - safe by the root rule; D4 must still not open anything
  "inroot-parent-symlink": { commit: true, changed: "src/lib/x.ts", needles: [], setup: (p) => {
    mkdirSync(join(p.root, "src/lib2"), { recursive: true });
    writeFileSync(join(p.root, "src/lib2/x.ts"), "export const x = 2;\n");
    rmSync(join(p.root, "src/lib"), { recursive: true, force: true });
    symlinkSync(join(p.root, "src/lib2"), join(p.root, "src/lib")); } },
  // NEW: hardlink in the root to an outside file with different content
  "hardlink-outside": { commit: true, changed: "src/a.ts", needles: ["outside/hard.ts"], setup: (p, o) => {
    writeFileSync(join(o, "hard.ts"), 'export const SECRET_MARKER = "OUTSIDE-SECRET";\n');
    rmSync(join(p.root, "src/a.ts")); linkSync(join(o, "hard.ts"), join(p.root, "src/a.ts")); } },
  "dangling-symlink": { commit: true, changed: "src/a.ts", needles: [], setup: (p, o) => { rmSync(join(p.root, "src/a.ts")); symlinkSync(join(o, "nothing-here.ts"), join(p.root, "src/a.ts")); } },
  "symlink-loop": { commit: true, changed: "src/a.ts", needles: [], setup: (p) => { rmSync(join(p.root, "src/a.ts")); symlinkSync("a.ts", join(p.root, "src/a.ts")); } },
  "symlink-to-outside-dir": { commit: true, changed: "src/a.ts", needles: [], setup: (p, o) => { mkdirSync(join(o, "dir"), { recursive: true }); rmSync(join(p.root, "src/a.ts")); symlinkSync(join(o, "dir"), join(p.root, "src/a.ts")); } },
  "inroot-symlink-match": { commit: true, changed: "src/a.ts", needles: [], setup: (p) => {
    const st = statSync(join(p.root, "src/a.ts"));
    writeFileSync(join(p.root, "src/real.ts"), SAME);
    utimesSync(join(p.root, "src/real.ts"), st.atimeMs / 1000, st.mtimeMs / 1000);
    rmSync(join(p.root, "src/a.ts")); symlinkSync("real.ts", join(p.root, "src/a.ts")); } },
  "dir-in-place": { commit: true, changed: "src/a.ts", needles: [], setup: (p) => { rmSync(join(p.root, "src/a.ts")); mkdirSync(join(p.root, "src/a.ts")); } },
};

const only = process.argv[2];
for (const [name, c] of Object.entries(cases)) {
  if (only && !name.includes(only)) continue;
  const p = makeProject("q1-" + name, { "src/lib/x.ts": "export const x = 1;\n" });
  const outside = join(p.base, "outside");
  mkdirSync(outside, { recursive: true });
  c.setup(p, outside);
  if (c.commit) commitAll(p.root, "change");
  const dbBefore = sha(p.db);
  for (const strict of [false, true]) {
    const args = ["base", "--json", ...(strict ? ["--strict"] : [])];
    const r = await runWatched(p.db, args, p.tmp, p.root, 1_200_000, 12_000);
    let summary = "stdout not JSON";
    if (r.out) {
      try {
        const j = JSON.parse(r.out);
        summary = JSON.stringify(j.files.map((f: any) => ({ p: f.path, s: f.status, r: f.deltaReason, n: f.nodes?.added })));
        const stale = (j.warnings as string[]).filter((w) => w.startsWith("Diff stale file"));
        const unsafe = (j.warnings as string[]).filter((w) => w.startsWith("Diff skipped unsafe path"));
        const cur = (j.warnings as string[]).filter((w) => w.startsWith("Diff scan-current"));
        summary += ` staleLines=${stale.length} unsafeLines=${unsafe.length} scanCurrentLines=${cur.length}`;
      } catch { /* leave */ }
    }
    console.log(`CASE ${name} strict=${strict}: exit=${r.code} killedBy=${r.killedBy} ms=${r.ms} peakRssMB=${Math.round(r.peakRssKb / 1024)} marker=${(r.out + r.err).includes("OUTSIDE-SECRET")} ${summary}`);
  }
  console.log("  DB hash unchanged:", dbBefore === sha(p.db));
  // strace pass
  const t = runDiffTraced(p.db, ["base", "--json"], p.tmp, join(p.base, "trace.txt"), p.root, 4000);
  const lines = t.trace.split("\n");
  const firstDiffWrite = lines.findIndex((l) => /write\(2, "Diff /.test(l));
  const readOpen = (l: string): boolean => /openat/.test(l) && /O_RDONLY/.test(l) && !/O_PATH|O_DIRECTORY/.test(l) && !/ENOENT/.test(l);
  const changedOpens = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.includes(c.changed) && readOpen(l));
  const after = changedOpens.filter(({ i }) => firstDiffWrite >= 0 && i > firstDiffWrite);
  const needleOpens = c.needles.flatMap((n) => anyTouch(t.trace, n).filter(readOpen));
  console.log(`  strace: exit=${t.code} signal=${t.signal} ms=${t.ms} firstDiffWriteLine=${firstDiffWrite} readOpens(changed path)=${changedOpens.length} afterD2=${after.length} readOpens(outside targets)=${needleOpens.length}`);
  for (const { l } of changedOpens.slice(0, 2)) console.log("    ", l.replace(/^\d+\s+/, "").slice(0, 150));
}
