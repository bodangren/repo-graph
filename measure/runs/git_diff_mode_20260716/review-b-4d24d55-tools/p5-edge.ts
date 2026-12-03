// P5: edge cases that can crash, hang or read more than the changed set. Usage: bun p5-edge.ts <scenario>
import { makeProject, commitAll, git, join, mkdirSync, writeFileSync, rmSync, symlinkSync, spawnSync, runDiffTraced, CLI, cleanEnv } from "./lib";
import { runWatched, brief } from "./watch";

const scenario = process.argv[2] ?? "";

async function dirAsFile(): Promise<void> {
  const p = makeProject("p5-dir", { "src/x.ts": "export function x(): number { return 1; }\n" });
  rmSync(join(p.root, "src/x.ts"));
  mkdirSync(join(p.root, "src/x.ts"));
  writeFileSync(join(p.root, "src/x.ts/inner.ts"), "export const inner = 1;\n");
  commitAll(p.root, "file to dir");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 60000);
  console.log("dir replaces stored file:", brief(w));
  console.log("   out:", w.out.slice(0, 400));
}

async function fifo(): Promise<void> {
  const p = makeProject("p5-fifo", { "src/f.ts": "export function f(): number { return 1; }\n" });
  rmSync(join(p.root, "src/f.ts"));
  spawnSync("mkfifo", [join(p.root, "src/f.ts")]);
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 20000);
  console.log("fifo replaces stored file (not committed):", brief(w));
  console.log("   out:", w.out.slice(0, 400));
}

async function dotdot(): Promise<void> {
  const p = makeProject("p5-dotdot");
  writeFileSync(join(p.root, "..x.ts"), "export const dd = 1;\n");
  commitAll(p.root, "dotdot");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 60000);
  console.log("root file '..x.ts':", brief(w));
  console.log("   out:", w.out.slice(0, 300));
}

async function includeWalk(target: string): Promise<void> {
  const p = makeProject("p5-walk");
  const w0 = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 60000);
  writeFileSync(join(p.root, "src/a.ts"), "export function a(): number { return 2; }\n");
  commitAll(p.root, "chg a");
  const w1 = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 60000);
  symlinkSync(target, join(p.root, "src/walk.ts"));
  commitAll(p.root, "add symlink");
  const w2 = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 170000);
  console.log(`include walk, no symlink: ${brief(w1)}`);
  console.log(`include walk, src/walk.ts -> ${target}: ${brief(w2)}`);
  void w0;
}

async function depChain(n: number): Promise<void> {
  const p = makeProject("p5-chain");
  mkdirSync(join(p.root, "node_modules/chain"), { recursive: true });
  for (let i = 0; i < n; i++) {
    const next = i + 1 < n ? `import { v${i + 1} } from "./f${i + 1}";\nexport const v${i}: number = v${i + 1};\n` : `export const v${i}: number = 0;\n`;
    writeFileSync(join(p.root, `node_modules/chain/f${i}.d.ts`), next.replace(/export const (v\d+): number = (.*);/, "export declare const $1: number;"));
  }
  writeFileSync(join(p.root, "node_modules/chain/package.json"), '{"name":"chain","types":"f0.d.ts"}\n');
  writeFileSync(join(p.root, "src/a.ts"), 'import { v0 } from "chain";\nexport function a(): number { return v0; }\n');
  // node_modules is untracked on purpose (git ignores nothing here); only src/a.ts is in the git diff.
  git(p.root, "add", "src/a.ts");
  git(p.root, "commit", "-q", "-m", "a");
  const tf = join(p.base, "trace.txt");
  const t = runDiffTraced(p.db, ["base", "--json"], p.tmp, tf, p.root, 170000);
  const opened = new Set(t.trace.split("\n").filter((l) => /node_modules\/chain\/f\d+\.d\.ts/.test(l) && /openat/.test(l) && /O_RDONLY\|O_NOCTTY/.test(l)).map((l) => (l.match(/f\d+\.d\.ts/) ?? [""])[0]));
  console.log(`dep chain of ${n} d.ts files in node_modules, one changed src file importing it: exit=${t.code} ms=${t.ms} chain files opened for read=${opened.size}`);
  console.log("   out:", t.out.slice(0, 260));
}

async function malformed(): Promise<void> {
  const p = makeProject("p5-bad");
  writeFileSync(join(p.root, "src/a.ts"), 'import { x } from ;\nexport function a(): number { return 1; }\n');
  commitAll(p.root, "bad import");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 60000);
  console.log("changed file with a syntax error in an import:", brief(w));
  // compare: the scan verb on the same project
  const sc = spawnSync("bun", [CLI, "scan", p.root, join(p.base, "scan2.db")], { env: cleanEnv({ TMPDIR: p.tmp }), encoding: "utf8", cwd: p.root });
  console.log("   scan verb on the same project: exit", sc.status, JSON.stringify((sc.stderr + sc.stdout).slice(0, 200)));
  const bad2 = makeProject("p5-bad2");
  writeFileSync(join(bad2.root, "src/a.ts"), 'export function a(: number { return ;\n const = ;\n');
  commitAll(bad2.root, "bad body");
  const w2 = await runWatched(bad2.db, ["base", "--json"], bad2.tmp, bad2.root, 60000);
  console.log("changed file with other syntax errors:", brief(w2));
  console.log("   out:", w2.out.slice(0, 300));
}

async function backslash(): Promise<void> {
  const p = makeProject("p5-bs", { "src/back\\slash.ts": "export function f(): number { return 1; }\n" });
  writeFileSync(join(p.root, "src/back\\slash.ts"), "export function f(): number { return 2; }\nexport const g = 1;\n");
  commitAll(p.root, "chg");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 60000);
  console.log("tracked file with a backslash in the name, stored in DB and modified:", brief(w));
  console.log("   out:", w.out.slice(0, 400));
}

switch (scenario) {
  case "dir": await dirAsFile(); break;
  case "fifo": await fifo(); break;
  case "dotdot": await dotdot(); break;
  case "walk": await includeWalk(process.argv[3] ?? "/usr/share"); break;
  case "chain": await depChain(Number(process.argv[3] ?? 500)); break;
  case "malformed": await malformed(); break;
  case "backslash": await backslash(); break;
  default: console.log("unknown scenario");
}
