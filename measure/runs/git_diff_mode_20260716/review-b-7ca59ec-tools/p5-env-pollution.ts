// P5: do the Red test fixtures isolate git from an inherited GIT_DIR? Run against a DECOY repo only.
import { git, rmSync, mkdirSync, writeFileSync, join, SCRATCH, spawnSync, REPO } from "./lib";

const decoy = join(SCRATCH, "work/p5-decoy");
const tmp = join(SCRATCH, "work/p5-tmp");
rmSync(decoy, { recursive: true, force: true });
rmSync(tmp, { recursive: true, force: true });
mkdirSync(decoy, { recursive: true });
mkdirSync(tmp, { recursive: true });
git(decoy, "init", "-q", ".");
writeFileSync(join(decoy, "keep.txt"), "decoy\n");
git(decoy, "add", "-A");
git(decoy, "commit", "-q", "-m", "decoy base");
const before = git(decoy, "rev-list", "--count", "--all").trim();

const r = spawnSync("bun", ["test", "graphing-tools/diff.test.ts"], {
  cwd: REPO,
  env: { ...process.env, TMPDIR: tmp, CI: "true", GIT_DIR: join(decoy, ".git") },
  encoding: "utf8",
  timeout: 120000,
});
const tail = (r.stdout + r.stderr).split("\n").filter((l) => /pass|fail/.test(l)).slice(-3).join(" | ");
const after = git(decoy, "rev-list", "--count", "--all").trim();
console.log("## decoy commits before:", before, "after:", after, "(a change means a fixture wrote into the GIT_DIR repo)");
console.log("   decoy log:", JSON.stringify(git(decoy, "log", "--oneline", "--all").trim().split("\n").slice(0, 6)));
console.log("   test tail:", tail);
rmSync(tmp, { recursive: true, force: true });
