// Review A (f7be6f7): check each Phase 4 doc claim about `repo-graph diff` against the real CLI.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-f7be6f7-tools/probe-docs.ts <scratch-dir> <repo-root>
import { spawnSync } from "child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, renameSync } from "fs";
import { join } from "path";

const [S, R] = process.argv.slice(2) as [string, string];
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const out: string[] = [];
let bad = 0;
const check = (ok: boolean, label: string) => { out.push(`${ok ? "ok  " : "FAIL"} ${label}`); if (!ok) bad++; };
const gitIn = (root: string) => (...a: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: root, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
};
const rg = (...a: string[]) => spawnSync("bun", [join(R, "graphing-tools/repo-graph.ts"), ...a], { cwd: S, env, encoding: "utf8", maxBuffer: 1 << 28 });
const fn = (n: string) => `export function ${n}(): number {\n  return 1;\n}\n`;

rmSync(S, { recursive: true, force: true });
mkdirSync(S, { recursive: true });

// ── 1. Doc example: one changed file, no dependents ──
{
  const root = join(S, "example/project");
  const db = join(S, "example/graph.db");
  const git = gitIn(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/greet.ts"), "/** Greets a name. */\nexport function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n");
  git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "add greet");
  check(rg("scan", root, db).status === 0, "example scan exit 0");
  writeFileSync(join(root, "src/greet.ts"), readFileSync(join(root, "src/greet.ts"), "utf8") + "\nexport function farewell(name: string): string {\n  return `Goodbye, ${name}`;\n}\n");
  const r = rg("diff", db, "HEAD", "--json");
  check(r.status === 0, `example diff exit ${r.status}`);
  const j = JSON.parse(r.stdout);
  const want = {
    ref: "HEAD", committed: false,
    files: [{ path: "src/greet.ts", gitStatus: "M", status: "modified", nodes: { added: 2, removed: 0, changed: 1 }, edges: { added: 2, removed: 0 } }],
    unknown: 0, ignored: 0,
    totals: { nodes: { added: 2, removed: 0, changed: 1 }, edges: { added: 2, removed: 0 } },
    blastRadius: [{ file: "src/greet.ts", dependentCount: 0, dependents: [] }],
    depth: 1,
  };
  const { warnings, ...rest } = j;
  check(JSON.stringify(rest) === JSON.stringify(want), `example JSON (without warnings) equals the README example: ${JSON.stringify(rest)}`);
  check(warnings.length === 1 && /^Diff stale file src\/greet\.ts; counts: nodes added 2, removed 0, changed 1; edges added 2, removed 0\. The graph may miss other changes\. Refresh with repo-graph update '.*\/graph\.db' '.*\/src\/greet\.ts'\.$/.test(warnings[0]), `example warning shape: ${warnings[0]}`);
  check(Object.keys(j).join(",") === "ref,committed,files,unknown,ignored,totals,blastRadius,depth,warnings", `top-level key order: ${Object.keys(j).join(",")}`);
}

// ── 2. Dependents, scope, depth, strict, scan-current, rename, removal, unsafe path ──
const root = join(S, "repo");
const db = join(S, "g.db");
const git = gitIn(root);
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(join(root, "src2"), { recursive: true });
mkdirSync(join(root, "test"), { recursive: true });
writeFileSync(join(root, "tsconfig.json"), `{"compilerOptions":{"strict":true},"include":["src/**/*.ts","src2/**/*.ts","test/**/*.ts"]}\n`);
writeFileSync(join(root, "src/core.ts"), fn("core"));
writeFileSync(join(root, "src/use.ts"), `import { core } from "./core";\nexport const use = (): number => core();\n`);
writeFileSync(join(root, "src/deep.ts"), `import { use } from "./use";\nexport const deep = (): number => use();\n`);
writeFileSync(join(root, "src2/x.ts"), `import { core } from "../src/core";\nexport const x = (): number => core();\n`);
writeFileSync(join(root, "test/core.test.ts"), `import { core } from "../src/core";\nexport const t = (): number => core();\n`);
writeFileSync(join(root, "src/gone.ts"), fn("gone"));
writeFileSync(join(root, "src/old.ts"), fn("old1") + fn("old2") + fn("old3"));
writeFileSync(join(root, "src/linked.ts"), fn("linked"));
writeFileSync(join(root, "notes.md"), "notes\n");
git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "c1");
check(rg("scan", root, db).status === 0, "repo scan exit 0");
const dbBefore = readFileSync(db);

writeFileSync(join(root, "src/core.ts"), fn("core") + fn("core2"));
{
  const r = rg("diff", db, "HEAD", "--json");
  const j = JSON.parse(r.stdout);
  const entry = j.blastRadius.find((e: any) => e.file === "src/core.ts");
  check(r.status === 0, `plain diff exit ${r.status}`);
  check(entry.dependentCount === entry.dependents.length, `dependentCount equals dependents length (${entry.dependentCount})`);
  check(JSON.stringify(entry.dependents) === JSON.stringify([...entry.dependents].sort((a: any, b: any) => a.path < b.path ? -1 : 1)), "dependents sorted by path");
  const groups = Object.fromEntries(entry.dependents.map((d: any) => [d.path, d.group]));
  out.push(`     depth 1 dependents: ${JSON.stringify(groups)}`);
  check(groups["test/core.test.ts"] === "test" && groups["src/use.ts"] === "source", "groups source and test");
  check(!("src/deep.ts" in groups), "depth 1 omits src/deep.ts");
  const r3 = JSON.parse(rg("diff", db, "HEAD", "--json", "--depth", "3").stdout);
  check(r3.blastRadius[0].dependents.some((d: any) => d.path === "src/deep.ts"), "depth 3 includes src/deep.ts");

  const rs = rg("diff", db, "HEAD", "--json", "--scope", "src");
  const js = JSON.parse(rs.stdout);
  const sp = js.blastRadius[0].dependents.map((d: any) => d.path);
  out.push(`     --scope src dependents: ${sp.join(" ")}`);
  check(sp.includes("src2/x.ts") && !sp.includes("test/core.test.ts"), "--scope src keeps src2/x.ts (literal prefix) and drops test/");
  check(js.scope === "src" && Object.keys(js).join(",") === "ref,committed,files,unknown,ignored,totals,blastRadius,depth,scope,warnings", `scope key present: ${Object.keys(js).join(",")}`);
  check(js.blastRadius[0].dependentCount === sp.length, "count equals listed dependents after scope");
  const rsx = JSON.parse(rg("diff", db, "HEAD", "--json", "--scope", "nothing/").stdout);
  check(rsx.files.length === 1 && rsx.blastRadius.length === 1 && rsx.blastRadius[0].dependentCount === 0, "scope does not filter changed files");

  const rd = rg("diff", db, "HEAD", "--json", "--depth", "11");
  const jd = JSON.parse(rd.stdout);
  check(rd.status === 0 && jd.depth === 10 && jd.warnings.includes("Diff depth exceeds 10; clamped to 10.") && rd.stderr.includes("clamped to 10"), `depth 11 clamps to 10 (depth ${jd.depth}, exit ${rd.status})`);
  check(JSON.parse(rg("diff", db, "HEAD", "--json", "--depth", "10").stdout).warnings.every((w: string) => !w.includes("clamped")), "depth 10 gives no clamp warning");

  const rst = rg("diff", db, "HEAD", "--strict");
  check(rst.status === 1, `--strict with a stale file exits 1 (got ${rst.status}); stdout has report: ${rst.stdout.includes("src/core.ts: modified")}`);
  check(rst.stdout.includes("src/core.ts: modified"), "--strict exit 1 still prints the report");
}

// --committed: commit the change, then edit the work tree again.
git("add", "-A"); git("commit", "-q", "-m", "c2");
writeFileSync(join(root, "src/use.ts"), `import { core } from "./core";\nexport const use = (): number => core() + 1;\n`);
{
  const wt = JSON.parse(rg("diff", db, "HEAD~1", "--json").stdout).files.map((f: any) => f.path);
  const cm = JSON.parse(rg("diff", db, "HEAD~1", "--json", "--committed").stdout);
  const cp = cm.files.map((f: any) => f.path);
  out.push(`     HEAD~1 working tree: ${wt.join(" ")}; --committed: ${cp.join(" ")}`);
  check(wt.includes("src/use.ts") && !cp.includes("src/use.ts") && cp.includes("src/core.ts"), "--committed lists committed changes only");
  check(cm.committed === true, "committed key true");
}
git("checkout", "-q", "--", "src/use.ts");

// scan-current: update core.ts then diff --strict.
{
  check(rg("update", db, join(root, "src/core.ts")).status === 0, "update core.ts exit 0");
  const r = rg("diff", db, "HEAD~1", "--json", "--strict");
  const j = JSON.parse(r.stdout);
  const f = j.files.find((x: any) => x.path === "src/core.ts");
  check(r.status === 0 && f.deltaReason === "scan-current" && f.nodes.added === null, `scan-current: exit ${r.status}, reason ${f.deltaReason}, keys ${Object.keys(f).join(",")}`);
  check(j.warnings.some((w: string) => w.startsWith("Diff scan-current files src/core.ts; counts are null.")), "scan-current warning");
}

// rename, removal, unsafe path, ignored non-TS.
const dbBefore2 = readFileSync(db);
git("mv", "src/old.ts", "src/new.ts");
git("rm", "-q", "src/gone.ts");
rmSync(join(root, "src/linked.ts"));
writeFileSync(join(S, "outside.ts"), fn("outside") + fn("outside2"));
symlinkSync(join(S, "outside.ts"), join(root, "src/linked.ts"));
writeFileSync(join(root, "notes.md"), "notes 2\n");
{
  const r = rg("diff", db, "HEAD", "--json", "--strict");
  const j = JSON.parse(r.stdout);
  const by = Object.fromEntries(j.files.map((f: any) => [f.path, f]));
  out.push(`     files: ${j.files.map((f: any) => `${f.path}:${f.gitStatus}/${f.status}${f.deltaReason ? "/" + f.deltaReason : ""}${f.renamedFrom ? "<-" + f.renamedFrom : ""}`).join(" ")}; ignored ${j.ignored}; exit ${r.status}`);
  check(by["src/new.ts"]?.renamedFrom === "src/old.ts" && Object.keys(by["src/new.ts"]).join(",").startsWith("path,gitStatus,renamedFrom,status"), `rename target carries renamedFrom: keys ${Object.keys(by["src/new.ts"] ?? {}).join(",")}`);
  check(by["src/gone.ts"]?.status === "removed", "deleted file is removed");
  check(by["src/linked.ts"]?.deltaReason === "unsafe-path", "outside symlink is unsafe-path");
  check(j.ignored === 1, "notes.md counted as ignored");
  check(r.status === 0, `strict with only added/removed/unsafe-path files exits 0 (got ${r.status})`);
  check(readFileSync(db).equals(dbBefore2), "diff did not write to the DB");
}

// ── 3. Exit codes 2 and 4 ──
{
  const noRef = rg("diff", db, "no-such-ref");
  const bogus = rg("diff", "--bogus");
  const noArgs = rg("diff", db);
  const noDb = rg("diff", join(S, "missing.db"), "HEAD");
  writeFileSync(join(S, "corrupt.db"), "this is not a sqlite database at all, just text".repeat(200));
  const corrupt = rg("diff", join(S, "corrupt.db"), "HEAD");
  const noGitRoot = join(S, "nogit");
  mkdirSync(join(noGitRoot, "src"), { recursive: true });
  writeFileSync(join(noGitRoot, "src/a.ts"), fn("a"));
  rg("scan", noGitRoot, join(S, "nogit.db"));
  const noGit = rg("diff", join(S, "nogit.db"), "HEAD");
  out.push(`     exits: no-such-ref ${noRef.status}; --bogus ${bogus.status}; missing ref arg ${noArgs.status}; missing DB ${noDb.status} (${noDb.stderr.trim()}); corrupt DB ${corrupt.status}; not a git tree ${noGit.status} (${noGit.stderr.trim().slice(0, 80)})`);
  check(noRef.status === 2 && bogus.status === 2 && noArgs.status === 2 && noGit.status === 2, "usage, ref and work-tree errors exit 2");
  check(noDb.status === 2, "missing DB exits 2 (the README table names database errors under 4)");
  check(corrupt.status === 4, `corrupt DB exits 4 (got ${corrupt.status})`);
}
check(true, `first DB bytes before later updates were captured (${dbBefore.length} bytes)`);
console.log(out.join("\n"));
console.log(`checks failed: ${bad}`);
