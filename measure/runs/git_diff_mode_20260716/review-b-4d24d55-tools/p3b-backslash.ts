// P3b: why does a tracked file named with a backslash come out as over-budget? Test the safeDiskPath calls in bun directly.
import { lstatSync, realpathSync, writeFileSync, mkdirSync, rmSync, existsSync } from "fs";
import { relative, sep, isAbsolute, join } from "path";
import { SCRATCH } from "./lib";

const base = join(SCRATCH, "work", "p3e");
rmSync(base, { recursive: true, force: true });
mkdirSync(join(base, "src"), { recursive: true });
const names = ["plain.ts", "back\\slash.ts", "quote\"x.ts", "colon:x.ts", "sp ace.ts", "unié.ts", "nl\nx.ts"];
for (const n of names) {
  const f = join(base, "src", n);
  writeFileSync(f, "export const a = 1;\n");
  let r: string;
  try { r = realpathSync(f); } catch (e) { r = "THROW " + String(e).slice(0, 80); }
  let n2: string;
  try { n2 = realpathSync.native(f); } catch (e) { n2 = "THROW " + String(e).slice(0, 80); }
  console.log(JSON.stringify(n), "exists", existsSync(f), "lstat link", lstatSync(f).isSymbolicLink(), "realpath", JSON.stringify(r === f ? "same" : r), "native", JSON.stringify(n2 === f ? "same" : n2));
  const rel = relative(realpathSync(base), r);
  console.log("   rel", JSON.stringify(rel), "outside?", rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel));
}
