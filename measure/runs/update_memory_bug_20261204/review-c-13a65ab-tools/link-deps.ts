/**
 * Link node_modules into the scratch archives (no shell ln, no redirection).
 *
 * Usage: bun link-deps.ts <scratch-root> <repo-root>
 */
import { existsSync, symlinkSync } from "fs";
import { join } from "path";

const scratch = process.argv[2];
const repo = process.argv[3];
if (!scratch || !repo) throw new Error("Usage: link-deps.ts <scratch-root> <repo-root>");
const modules = join(repo, "node_modules");
if (!existsSync(modules)) throw new Error(`missing ${modules}`);
for (const tree of ["head", "old"]) {
  const link = join(scratch, tree, "node_modules");
  if (existsSync(link)) continue;
  symlinkSync(modules, link, "dir");
  console.log(`linked ${link} -> ${modules}`);
}
