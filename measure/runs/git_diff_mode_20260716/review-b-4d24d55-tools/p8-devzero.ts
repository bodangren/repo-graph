// P8: a committed symlink src/dev.ts -> /dev/zero (or a FIFO), imported by a changed file. Does diff read it?
import { makeProject, commitAll, join, writeFileSync, symlinkSync, spawnSync } from "./lib";
import { runWatched, brief } from "./watch";

const target = process.argv[2] ?? "/dev/zero";
const p = makeProject("p8-" + (target === "/dev/zero" ? "zero" : "fifo"));
let linkTarget = target;
if (target === "fifo") {
  linkTarget = join(p.base, "the.fifo");
  spawnSync("mkfifo", [linkTarget]);
}
symlinkSync(linkTarget, join(p.root, "src/dev.ts"));
writeFileSync(join(p.root, "src/a.ts"), 'import "./dev";\nexport function a(): number { return 3; }\n');
commitAll(p.root, "symlink dependency");
const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 25000, 3000);
console.log(`import of a committed symlink to ${linkTarget}: ${brief(w)}`);
