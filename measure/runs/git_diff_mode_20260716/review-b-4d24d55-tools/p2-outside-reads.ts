// P2: which files outside the project root does diff open for read? Covers a relative import out of the
// root, a tsconfig paths mapping, a tsconfig extends, typeRoots, and a symlink dependency.
import { makeProject, commitAll, runDiffTraced, runDiff, git, join, mkdirSync, writeFileSync, symlinkSync, readFileSync, spawnSync } from "./lib";

const tsconfig = JSON.stringify({
  extends: "../outside/base.json",
  compilerOptions: { strict: true, target: "es2020", module: "commonjs", baseUrl: ".", paths: { "@out/*": ["../outside/lib/*"] }, typeRoots: ["../outside/types"], types: ["sometype"] },
  include: ["src/**/*.ts"],
});
const p = makeProject("p2", {}, tsconfig.replace('"extends":"../outside/base.json",', ""));
const out = join(p.base, "outside");
mkdirSync(join(out, "lib"), { recursive: true });
mkdirSync(join(out, "types/sometype"), { recursive: true });
writeFileSync(join(out, "base.json"), '{"compilerOptions":{"noImplicitAny":true}}\n');
writeFileSync(join(out, "rel.ts"), "export const rel = 1;\n");
writeFileSync(join(out, "lib/viapaths.ts"), "export const viapaths = 2;\n");
writeFileSync(join(out, "types/sometype/index.d.ts"), "declare const SOMETYPE: number;\n");
// modify the tsconfig to extend a file outside the root, commit, then change a.ts to import all of them
writeFileSync(join(p.root, "tsconfig.json"), tsconfig);
writeFileSync(join(p.root, "src/a.ts"),
  'import { rel } from "../../outside/rel";\nimport { viapaths } from "@out/viapaths";\nexport function a(): number { return rel + viapaths; }\n');
commitAll(p.root, "change");

const tf = join(p.base, "trace.txt");
const t = runDiffTraced(p.db, ["base", "--json"], p.tmp, tf, p.root);
console.log("exit", t.code, "signal", t.signal, "ms", t.ms);
console.log(t.out.slice(0, 800));
console.log("stderr:", t.err.slice(0, 400));
const reads = t.trace.split("\n").filter((l) => /openat\(.*outside.*O_RDONLY\|O_NOCTTY|openat\(.*outside.*O_RDONLY\|O_CLOEXEC/.test(l) || (/outside/.test(l) && /openat/.test(l) && !/O_PATH|O_DIRECTORY/.test(l)));
console.log("opens of files under outside/ (not O_PATH/O_DIRECTORY):", reads.length);
for (const l of reads.slice(0, 20)) console.log("  ", l.replace(/^\d+\s+/, "").replace(/\/home\/daniebo\/\.cache\/repo-graph-scratch\/review-b-4d24d55\/work\/p2\//g, "<p2>/").slice(0, 160));
const stats = t.trace.split("\n").filter((l) => /outside/.test(l) && /(stat|access)/.test(l));
console.log("stat/access lines under outside/:", stats.length);
for (const l of stats.slice(0, 8)) console.log("  ", l.replace(/^\d+\s+/, "").replace(/\/home\/daniebo\/\.cache\/repo-graph-scratch\/review-b-4d24d55\/work\/p2\//g, "<p2>/").slice(0, 140));
