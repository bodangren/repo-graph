// P4a: build a genuine scanned project with N files (each imports up to 3 earlier files). Then run diff with K modified files, K varying.
// usage: bun p4-scale-gen.ts N K1,K2,...
import { SCRATCH, join, mkdirSync, rmSync, writeFileSync, readFileSync, git, spawnSync, cleanEnv, CLI } from "./lib";
import { runWatched } from "./watch";

const N = Number(process.argv[2] ?? 3000);
const Ks = (process.argv[3] ?? "500,1000,2000").split(",").map(Number);
const base = join(SCRATCH, "work", `p4-scale-${N}`);
rmSync(base, { recursive: true, force: true });
const root = join(base, "proj");
const tmp = join(base, "tmp");
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(tmp, { recursive: true });
writeFileSync(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true,"target":"es2020","module":"commonjs"},"include":["src/**/*.ts"]}\n');
for (let i = 0; i < N; i++) {
  const deps = [i - 1, i - 7, i - 31].filter((d) => d >= 0);
  const imports = deps.map((d) => `import { v${d} } from "./f${d}";`).join("\n");
  const sum = deps.length ? deps.map((d) => `v${d}`).join(" + ") : "0";
  writeFileSync(join(root, `src/f${i}.ts`), `${imports}\nexport const v${i}: number = ${sum} + ${i};\n`);
}
git(root, "init", "-q", ".");
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "base");
git(root, "tag", "base");
const db = join(base, "proj.db");
const t0 = Date.now();
const sc = spawnSync("bun", [CLI, "scan", root, db], { env: cleanEnv({ TMPDIR: tmp }), encoding: "utf8", timeout: 600000 });
console.log("scan exit", sc.status, "ms", Date.now() - t0);
for (const K of Ks) {
  for (let i = 0; i < K; i++) {
    const f = join(root, `src/f${i}.ts`);
    writeFileSync(f, readFileSync(f, "utf8") + "// changed\n");
  }
  const r = await runWatched(db, ["base", "--json"], tmp, root, 3_000_000, 200_000);
  let nbr = -1;
  try { nbr = JSON.parse(r.out).blastRadius.length; } catch {}
  console.log(`K=${K}: exit ${r.code} killedBy ${r.killedBy} ms ${r.ms} peakRssMB ${Math.round(r.peakRssKb / 1024)} stdoutKB ${Math.round(r.out.length / 1024)} stderrKB ${Math.round(r.err.length / 1024)} stderrLines ${r.err.split("\n").length - 1} blastRadiusEntries ${nbr}`);
  git(root, "checkout", "--", ".");
}
