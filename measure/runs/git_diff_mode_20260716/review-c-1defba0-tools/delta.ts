import { execFileSync } from "child_process";
import { mkdirSync, rmSync, symlinkSync } from "fs";

// Differential check for review C r2: the same command against the r1 audited code (7e470d1, from
// git archive) and the audited head (the working tree at 1defba0). Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-1defba0";
const REPO = "/home/daniebo/Desktop/repo-graph";
const R1 = "7e470d12b829a5c2b2c81a488ef613f8397ff188";
const env = { ...process.env, TMPDIR: `${S}/tmp` };

rmSync(`${S}/r1-src`, { recursive: true, force: true });
mkdirSync(`${S}/r1-src`, { recursive: true });
const tar = execFileSync("git", ["archive", R1, "graphing-tools", "benchmark", "package.json", "tsconfig.json"], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 });
execFileSync("tar", ["-x", "-C", `${S}/r1-src`], { input: tar });
symlinkSync(`${REPO}/node_modules`, `${S}/r1-src/node_modules`);

type R = { code: number | null; out: string; err: string; ms: number };
const run = (entry: string, args: string[]): R => {
  const t0 = performance.now();
  const r = Bun.spawnSync(["bun", entry, ...args], { cwd: `${S}/cwd`, env, timeout: 60000 });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString(), ms: Math.round(performance.now() - t0) };
};
const OLD = `${S}/r1-src/graphing-tools/repo-graph.ts`;
const NEW = `${REPO}/graphing-tools/repo-graph.ts`;
const db = (n: string) => `${S}/${n}`;

const cases: Array<{ name: string; args: string[]; expectDiff?: boolean }> = [
  { name: "base.db HEAD", args: ["diff", db("base.db"), "HEAD"] },
  { name: "base.db HEAD --json", args: ["diff", db("base.db"), "HEAD", "--json"] },
  { name: "base.db HEAD --depth 3", args: ["diff", db("base.db"), "HEAD", "--depth", "3"] },
  { name: "base.db HEAD --depth 3 --json", args: ["diff", db("base.db"), "HEAD", "--depth", "3", "--json"] },
  { name: "base.db HEAD --depth 11 --json", args: ["diff", db("base.db"), "HEAD", "--depth", "11", "--json"] },
  { name: "base.db HEAD --scope src/", args: ["diff", db("base.db"), "HEAD", "--scope", "src/"] },
  { name: "base.db HEAD --scope src2/ --json", args: ["diff", db("base.db"), "HEAD", "--scope", "src2/", "--json"] },
  { name: "base.db HEAD --strict", args: ["diff", db("base.db"), "HEAD", "--strict"] },
  { name: "base.db HEAD --strict --json", args: ["diff", db("base.db"), "HEAD", "--strict", "--json"] },
  { name: "base.db HEAD --committed", args: ["diff", db("base.db"), "HEAD", "--committed"] },
  { name: "base.db HEAD --committed --strict", args: ["diff", db("base.db"), "HEAD", "--committed", "--strict"] },
  { name: "cur.db HEAD", args: ["diff", db("cur.db"), "HEAD"] },
  { name: "cur.db HEAD --depth 11 --json", args: ["diff", db("cur.db"), "HEAD", "--depth", "11", "--json"] },
  { name: "cur.db HEAD --strict", args: ["diff", db("cur.db"), "HEAD", "--strict"] },
  { name: "all.db HEAD --strict", args: ["diff", db("all.db"), "HEAD", "--strict"] },
  { name: "all.db HEAD --strict --json", args: ["diff", db("all.db"), "HEAD", "--strict", "--json"] },
  { name: "rel db with spaces HEAD", args: ["diff", "../db dir/my graph.db", "HEAD"] },
  { name: "mass.db HEAD", args: ["diff", db("mass.db"), "HEAD"] },
  { name: "mass.db HEAD --json", args: ["diff", db("mass.db"), "HEAD", "--json"] },
  { name: "mass.db HEAD --strict", args: ["diff", db("mass.db"), "HEAD", "--strict"] },
  { name: "mass-current.db HEAD --strict --json", args: ["diff", db("mass-current.db"), "HEAD", "--strict", "--json"] },
  { name: "lnk.db HEAD (symlink to regular file; D4 differs)", args: ["diff", db("lnk.db"), "HEAD"], expectDiff: true },
  { name: "lnk.db HEAD --strict (D4 differs)", args: ["diff", db("lnk.db"), "HEAD", "--strict"], expectDiff: true },
  { name: "lnk.db HEAD --json (D4 differs)", args: ["diff", db("lnk.db"), "HEAD", "--json"], expectDiff: true },
  { name: "err: unknown ref", args: ["diff", db("base.db"), "no-such-ref", "--json"] },
  { name: "err: missing db", args: ["diff", db("nope.db"), "HEAD", "--json"] },
  { name: "err: --bogus", args: ["diff", db("base.db"), "HEAD", "--bogus"] },
  { name: "err: --depth no value", args: ["diff", db("base.db"), "HEAD", "--depth"] },
  { name: "err: --scope no value", args: ["diff", db("base.db"), "HEAD", "--scope"] },
  { name: "err: --scope --strict", args: ["diff", db("base.db"), "HEAD", "--scope", "--strict"] },
  { name: "err: --depth=3", args: ["diff", db("base.db"), "HEAD", "--depth=3"] },
  { name: "err: --strict twice", args: ["diff", db("base.db"), "HEAD", "--strict", "--strict"] },
  { name: "err: --depth twice", args: ["diff", db("base.db"), "HEAD", "--depth", "2", "--depth", "3"] },
  { name: "err: missing ref", args: ["diff", db("base.db")] },
  { name: "err: --depth 0", args: ["diff", db("base.db"), "HEAD", "--depth", "0"] },
  { name: "err: --depth abc", args: ["diff", db("base.db"), "HEAD", "--depth", "abc"] },
  { name: "err: --depth -1", args: ["diff", db("base.db"), "HEAD", "--depth", "-1"] },
  { name: "help diff", args: ["help", "diff"] },
  { name: "help", args: ["help"] },
];

const firstDiff = (a: string, b: string): string => {
  const x = a.split("\n");
  const y = b.split("\n");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] !== y[i]) return `line ${i + 1}: r1=${JSON.stringify((x[i] ?? "<none>").slice(0, 200))} | head=${JSON.stringify((y[i] ?? "<none>").slice(0, 200))}`;
  }
  return "";
};

let equal = 0;
let differ = 0;
let unexpected = 0;
for (const c of cases) {
  const o = run(OLD, c.args);
  const n = run(NEW, c.args);
  const same = o.code === n.code && o.out === n.out && o.err === n.err;
  const tag = same ? "EQUAL" : c.expectDiff ? "DIFF(expected D4 case)" : "DIFF(UNEXPECTED)";
  if (same) equal++;
  else if (c.expectDiff) differ++;
  else unexpected++;
  console.log(`${tag}  ${c.name}  exit r1=${o.code} head=${n.code}  stdout ${o.out.length}/${n.out.length}  stderr ${o.err.length}/${n.err.length}  ms ${o.ms}/${n.ms}`);
  if (!same) {
    if (o.code !== n.code) console.log(`   exit differs: r1=${o.code} head=${n.code}`);
    if (o.out !== n.out) console.log(`   stdout ${firstDiff(o.out, n.out)}`);
    if (o.err !== n.err) console.log(`   stderr ${firstDiff(o.err, n.err)}`);
  }
}
console.log(`SUMMARY equal=${equal} expected-diff=${differ} unexpected-diff=${unexpected} of ${cases.length}`);
