// P2: hostile repository configuration, env inheritance, index side effects.
import { makeProject, changeProject, runDiff, git, existsSync, writeFileSync, chmodSync, statSync, readFileSync, join, SCRATCH, sha, readdirSync, spawnSync } from "./lib";

const { root, db, tmp } = makeProject("p2");
changeProject(root);
const W = join(SCRATCH, "work/p2");
const mark = (n: string) => join(W, "MARK-" + n);
const hook = (n: string) => {
  const p = join(W, "hook-" + n + ".sh");
  writeFileSync(p, `#!/bin/sh\ntouch ${mark(n)}\nexit 0\n`);
  chmodSync(p, 0o755);
  return p;
};
const check = (label: string, n: string, args: string[] = ["base"], env: Record<string, string> = {}) => {
  const r = runDiff(db, args, tmp, env);
  console.log(`## ${label}: exit=${r.code} marker=${existsSync(mark(n)) ? "CREATED (command ran)" : "absent"}`);
  console.log("   out:", JSON.stringify((r.out ?? "").slice(0, 200)), "err:", JSON.stringify((r.err ?? "").slice(0, 200)));
};

// 1. core.fsmonitor in the repo config (hostile .git/config)
git(root, "config", "core.fsmonitor", hook("fsm"));
check("core.fsmonitor hook in .git/config (working-tree diff)", "fsm");
git(root, "config", "--unset", "core.fsmonitor");

// 1b. committed mode with fsmonitor
git(root, "config", "core.fsmonitor", hook("fsm2"));
check("core.fsmonitor hook, --committed", "fsm2", ["base", "--committed"]);
git(root, "config", "--unset", "core.fsmonitor");

// 2. diff.external and textconv: --name-status must not run them
git(root, "config", "diff.external", hook("ext"));
writeFileSync(join(root, ".gitattributes"), "*.ts diff=evil\n");
git(root, "config", "diff.evil.textconv", hook("txt"));
git(root, "config", "diff.evil.command", hook("cmd"));
writeFileSync(join(root, "src/a.ts"), "export function a(): number { return 12; }\n");
check("diff.external", "ext");
check("textconv", "txt");
check("diff.evil.command", "cmd");
git(root, "checkout", "--", "src/a.ts");

// 3. core.pager / pager.diff
git(root, "config", "core.pager", hook("pager"));
git(root, "config", "pager.diff", hook("pager2"));
check("core.pager and pager.diff", "pager");
check("pager.diff", "pager2");

// 4. core.hooksPath (diff should not run hooks)
git(root, "config", "core.hooksPath", W);
writeFileSync(join(W, "post-index-change"), `#!/bin/sh\ntouch ${mark("pic")}\n`);
chmodSync(join(W, "post-index-change"), 0o755);
// make the index stale so git writes it
writeFileSync(join(root, "readme.txt"), "two\n");
check("post-index-change hook (hooksPath)", "pic");

// 5. GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE inherited from the environment
const other = join(SCRATCH, "work/p2-other");
spawnSync("rm", ["-rf", other]);
const o = makeProject("p2-other");
git(o.root, "mv", "src/a.ts", "src/zzz.ts");
git(o.root, "commit", "-q", "-m", "other");
const r1 = runDiff(db, ["base"], tmp, { GIT_DIR: join(o.root, ".git") });
console.log("## GIT_DIR=other repo: exit", r1.code, JSON.stringify(r1.out), JSON.stringify(r1.err));
const r2 = runDiff(db, ["base"], tmp, { GIT_DIR: join(root, ".git"), GIT_WORK_TREE: o.root });
console.log("## GIT_DIR=this + GIT_WORK_TREE=other: exit", r2.code, JSON.stringify(r2.out), JSON.stringify(r2.err));
const r3 = runDiff(db, ["base"], tmp, { GIT_CEILING_DIRECTORIES: join(root, "..") });
console.log("## GIT_CEILING_DIRECTORIES: exit", r3.code, JSON.stringify(r3.out));
const r4 = runDiff(db, ["base"], tmp, { GIT_EXTERNAL_DIFF: hook("gext"), GIT_PAGER: hook("gpager") });
console.log("## GIT_EXTERNAL_DIFF/GIT_PAGER env: exit", r4.code, "ext", existsSync(mark("gext")), "pager", existsSync(mark("gpager")));
const r5 = runDiff(db, ["base"], tmp, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: hook("envcfg") });
console.log("## GIT_CONFIG_COUNT env fsmonitor: exit", r5.code, "marker", existsSync(mark("envcfg")));

// 6. diff.renames=copies + -M, color config
git(root, "config", "diff.renames", "copies");
git(root, "config", "color.ui", "always");
git(root, "config", "diff.noprefix", "true");
writeFileSync(join(root, "src/copy.ts"), readFileSync(join(root, "src/a.ts"), "utf8"));
git(root, "add", "src/copy.ts");
git(root, "commit", "-q", "-m", "copy");
const r6 = runDiff(db, ["base", "--json"], tmp);
console.log("## diff.renames=copies, color.ui=always:", r6.code, r6.out);
git(root, "config", "--unset", "diff.renames");
git(root, "config", "--unset", "color.ui");

// 7. safe.directory / ownership: not testable as another user; check the failing-git message path instead.
const r7 = runDiff(db, ["base"], tmp, { PATH: "/nonexistent" });
console.log("## git missing from PATH:", r7.code, JSON.stringify(r7.out), JSON.stringify(r7.err));

// 8. index write side effect: touch a tracked file, record .git/index hash before and after
const idx = join(root, ".git/index");
git(root, "config", "--unset", "core.hooksPath");
const now = new Date();
const { utimesSync } = await import("fs");
utimesSync(join(root, "src/a.ts"), now, new Date(now.getTime() + 5000));
const before = sha(idx);
const r9 = runDiff(db, ["base"], tmp, { GIT_OPTIONAL_LOCKS: "0" });
const afterLocked = sha(idx);
console.log("## GIT_OPTIONAL_LOCKS=0 control: index changed:", before !== afterLocked, "exit", r9.code);
const r8 = runDiff(db, ["base"], tmp);
const after = sha(idx);
console.log("## default env: index hash changed by diff (stale stat info):", afterLocked !== after, "exit", r8.code);
