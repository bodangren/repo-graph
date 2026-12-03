// P1: staleness guard (D4) on unsafe changed paths. The new runDiff loop calls isFileStale (readFileSync) on every "modified" file,
// including files that classifyFiles already marked unsafe-path. Each case is its own project, run under a RSS and time watchdog.
import { makeProject, commitAll, runDiffTraced, anyTouch, SCRATCH, join, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, utimesSync, statSync, spawnSync, sha } from "./lib";
import { runWatched } from "./watch";

type Setup = (p: ReturnType<typeof makeProject>, outside: string) => void;
const cases: Record<string, { commit: boolean; setup: Setup }> = {
  "zero-symlink": { commit: true, setup: (p) => { rmSync(join(p.root, "src/a.ts")); symlinkSync("/dev/zero", join(p.root, "src/a.ts")); } },
  "fifo-worktree": { commit: false, setup: (p) => { rmSync(join(p.root, "src/a.ts")); spawnSync("mkfifo", [join(p.root, "src/a.ts")]); } },
  "fifo-symlink": { commit: true, setup: (p, o) => { const f = join(o, "fifo.ts"); spawnSync("mkfifo", [f]); rmSync(join(p.root, "src/a.ts")); symlinkSync(f, join(p.root, "src/a.ts")); } },
  "outside-file-nomatch": { commit: true, setup: (p, o) => { writeFileSync(join(o, "secret.ts"), 'export const SECRET_MARKER = "OUTSIDE-SECRET";\n'); rmSync(join(p.root, "src/a.ts")); symlinkSync(join(o, "secret.ts"), join(p.root, "src/a.ts")); } },
  "outside-file-match": { commit: true, setup: (p, o) => {
    const st = statSync(join(p.root, "src/a.ts"));
    writeFileSync(join(o, "same.ts"), "export function a(): number { return 1; }\n");
    utimesSync(join(o, "same.ts"), st.atimeMs / 1000, st.mtimeMs / 1000);
    rmSync(join(p.root, "src/a.ts")); symlinkSync(join(o, "same.ts"), join(p.root, "src/a.ts")); } },
  "outside-parent-symlink": { commit: true, setup: (p, o) => {
    // a tracked directory src/lib replaced by a symlink to an outside directory holding a file with the same name
    mkdirSync(join(o, "lib"), { recursive: true });
    writeFileSync(join(o, "lib/x.ts"), 'export const SECRET_MARKER = "OUTSIDE-SECRET";\n');
    rmSync(join(p.root, "src/lib"), { recursive: true, force: true });
    symlinkSync(join(o, "lib"), join(p.root, "src/lib")); } },
  "dir-in-place": { commit: true, setup: (p) => { rmSync(join(p.root, "src/a.ts")); mkdirSync(join(p.root, "src/a.ts")); } },
};

for (const [name, c] of Object.entries(cases)) {
  const p = makeProject("p1-" + name, { "src/lib/x.ts": "export const x = 1;\n" });
  const outside = join(p.base, "outside");
  mkdirSync(outside, { recursive: true });
  c.setup(p, outside);
  if (c.commit) commitAll(p.root, "change");
  const dbBefore = sha(p.db);
  for (const strict of [false, true]) {
    const args = ["base", ...(c.commit ? [] : []), "--json", ...(strict ? ["--strict"] : [])];
    const r = await runWatched(p.db, args, p.tmp, p.root, 1_200_000, 12_000);
    console.log(`CASE ${name} strict=${strict}: exit=${r.code} signal=${r.signal} killedBy=${r.killedBy} ms=${r.ms} peakRssMB=${Math.round(r.peakRssKb / 1024)} stdoutBytes=${r.out.length}`);
    console.log("  stderr:", JSON.stringify(r.err.slice(0, 700)));
    if (r.out) {
      try {
        const j = JSON.parse(r.out);
        console.log("  files:", JSON.stringify(j.files.map((f: any) => ({ p: f.path, s: f.status, r: f.deltaReason, n: f.nodes }))));
        console.log("  warnings:", JSON.stringify(j.warnings));
      } catch (e) { console.log("  stdout not JSON:", r.out.slice(0, 200)); }
    }
    console.log("  marker in output:", (r.out + r.err).includes("OUTSIDE-SECRET"));
  }
  console.log("  DB hash unchanged:", dbBefore === sha(p.db));
}
