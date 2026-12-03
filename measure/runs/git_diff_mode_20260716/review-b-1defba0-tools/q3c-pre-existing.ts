// Q3c: is the output change under a hostile reach table (q3 variants swap-targets, false-route) caused by the S19 shared flag?
// The unchanged `affected` verb reads the reach table with the old per-call canUseReachTable. Compare it, per changed file,
// with the diff blast radius for the same DBs. If `affected` shows the same difference, the trust in a marker-consistent
// reach table is pre-existing (documented in canUseReachTable) and not new in 1defba0.
// usage: bun q3c-pre-existing.ts  (needs q3-reach-variants.ts to have run: reuses its scratch project and variant DBs)
import { join, SCRATCH, spawnSync, cleanEnv, CLI, runDiff } from "./lib";

const base = join(SCRATCH, "work", "q3-reach");
const root = join(base, "proj");
const tmp = join(base, "tmp");
const N = 30;
const abs = (i: number) => join(root, `src/f${i}.ts`);

function affectedFor(db: string, file: string, depth: number): string[] {
  const r = spawnSync("bun", [CLI, "affected", db, file, "--json", "--depth", String(depth)], { env: cleanEnv({ TMPDIR: tmp }), encoding: "utf8", cwd: root });
  try {
    const j = JSON.parse(r.stdout);
    const list = (j.affected ?? j.files ?? j) as Array<{ path: string }>;
    return list.map((e) => e.path.replace(/^\.\//, "")).filter((p) => p !== `src/${file.split("/").pop()}`).sort();
  } catch { return [`unparsed: exit ${r.status} ${r.stdout.slice(0, 80)} ${r.stderr.slice(0, 80)}`]; }
}

for (const variant of ["swap-targets-equal-totals", "false-route-matching-marker"]) {
  const db = join(base, `v-${variant}.db`);
  const normal = join(base, "v-normal.db");
  for (const depth of [1, 2, 3]) {
    const dn = runDiff(normal, ["base", "--json", "--depth", String(depth)], tmp, { cwd: root });
    const dv = runDiff(db, ["base", "--json", "--depth", String(depth)], tmp, { cwd: root });
    const brN = new Map((JSON.parse(dn.out).blastRadius as Array<{ file: string; dependents: Array<{ path: string }> }>).map((e) => [e.file, e.dependents.map((d) => d.path).sort()]));
    const brV = new Map((JSON.parse(dv.out).blastRadius as Array<{ file: string; dependents: Array<{ path: string }> }>).map((e) => [e.file, e.dependents.map((d) => d.path).sort()]));
    const differing: string[] = [];
    for (let i = 0; i < N; i++) {
      const f = `src/f${i}.ts`;
      if (JSON.stringify(brN.get(f)) !== JSON.stringify(brV.get(f))) differing.push(f);
    }
    // the same files through the unchanged affected verb
    const affDiffering: string[] = [];
    for (const f of differing) {
      const i = Number(f.match(/f(\d+)/)![1]);
      const an = JSON.stringify(affectedFor(normal, abs(i), depth));
      const av = JSON.stringify(affectedFor(db, abs(i), depth));
      if (an !== av) affDiffering.push(f);
    }
    console.log(`${variant} depth ${depth}: diff blastRadius differs for ${differing.length} files [${differing.slice(0, 4).join(",")}]; unchanged affected verb differs for ${affDiffering.length} of them [${affDiffering.slice(0, 4).join(",")}]`);
    if (differing.length > 0) {
      const f = differing[0]!;
      console.log(`   e.g. ${f}: normal=${JSON.stringify(brN.get(f))} variant=${JSON.stringify(brV.get(f))}`);
    }
  }
}
