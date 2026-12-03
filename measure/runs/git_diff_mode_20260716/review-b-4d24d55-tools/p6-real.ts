// P6: a real-world diff. Clone this repo to scratch, scan at the Phase 2 base, check out the audited head, run diff.
// node_modules is a symlink to the real one so imports of ts-morph and bun types resolve.
import { git, join, mkdirSync, rmSync, symlinkSync, spawnSync, SCRATCH, REPO, CLI, cleanEnv, runDiffTraced } from "./lib";
import { runWatched, brief } from "./watch";

const base = join(SCRATCH, "work", "p6");
rmSync(base, { recursive: true, force: true });
mkdirSync(base, { recursive: true });
const root = join(base, "clone");
const tmp = join(base, "tmp");
mkdirSync(tmp, { recursive: true });
spawnSync("git", ["clone", "-q", "--no-hardlinks", REPO, root], { env: cleanEnv(), encoding: "utf8" });
git(root, "checkout", "-q", "7c400e81278e226ba81f72b62bea884ab2b68299");
symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
const db = join(base, "real.db");
const sc = spawnSync("bun", [CLI, "scan", root, db], { env: cleanEnv({ TMPDIR: tmp }), encoding: "utf8", cwd: root });
console.log("scan exit", sc.status);
git(root, "checkout", "-q", "4d24d55bf45d89ba6613f86a7ef5d5fcc4957414");
const w = await runWatched(db, ["7c400e81278e226ba81f72b62bea884ab2b68299", "--json"], tmp, root, 170000, 9000);
console.log("real diff 7c400e8 vs working tree at 4d24d55:", brief(w));
try {
  const j = JSON.parse(w.out);
  for (const f of j.files) console.log("  ", f.path, f.status, JSON.stringify(f.nodes), JSON.stringify(f.edges), f.deltaReason ?? "");
} catch { console.log("   no json"); }
const t = runDiffTraced(db, ["7c400e81278e226ba81f72b62bea884ab2b68299", "--json"], tmp, join(base, "trace.txt"), root, 170000);
const opened = new Set(t.trace.split("\n").filter((l) => /openat/.test(l) && /O_RDONLY\|O_NOCTTY/.test(l) && /\.(d\.)?tsx?"/.test(l)).map((l) => (l.match(/"([^"]+)"/) ?? [])[1]));
console.log("distinct .ts/.d.ts files opened for read:", opened.size);
const outsideRoot = [...opened].filter((p) => p && !p.startsWith(root));
const underNm = outsideRoot.filter((p) => p!.includes("/node_modules/"));
console.log("   outside the clone root:", outsideRoot.length, " of which under node_modules:", underNm.length);
