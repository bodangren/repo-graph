// P4b: a 50 MB declarations file as an added file, with a 7000 MB peak-RSS cap and a 120 s limit.
import { makeProject, commitAll, join, writeFileSync } from "./lib";
import { runWatched, brief } from "./watch";

const p = makeProject("p4b-big50");
const per = 22;
const count = Math.floor((50 * 1024 * 1024) / per);
const parts: string[] = [];
for (let i = 0; i < count; i++) parts.push(`export const x${i} = ${i};`);
writeFileSync(join(p.root, "src/huge.ts"), parts.join("\n") + "\n");
commitAll(p.root, "huge");
const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 120000, 7000);
console.log(`50 MB declarations file: ${brief(w)}`);
