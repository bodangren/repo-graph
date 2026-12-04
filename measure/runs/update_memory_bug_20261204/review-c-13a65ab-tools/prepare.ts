/**
 * Round-2 setup: copy the round-1 probe scripts into this tools dir and
 * link node_modules into the scratch archives head/prev/old.
 *
 * Usage: bun prepare.ts <scratch-root> <repo-root> <source-tools-dir> <dest-tools-dir>
 */
import { copyFileSync, existsSync, mkdirSync, symlinkSync } from "fs";
import { join } from "path";

const [scratch, repo, sourceDir, destDir] = process.argv.slice(2);
if (!scratch || !repo || !sourceDir || !destDir) {
  throw new Error("Usage: prepare.ts <scratch-root> <repo-root> <source-tools-dir> <dest-tools-dir>");
}

mkdirSync(destDir, { recursive: true });
for (const name of [
  "fixture.ts",
  "fixture-large.ts",
  "fixture-huge.ts",
  "link-deps.ts",
  "probe.ts",
  "probe2.ts",
  "probe3.ts",
  "probe5.ts",
]) {
  copyFileSync(join(sourceDir, name), join(destDir, name));
  console.log(`copied ${name}`);
}

const modules = join(repo, "node_modules");
if (!existsSync(modules)) throw new Error(`missing ${modules}`);
for (const tree of ["head", "prev", "old"]) {
  const link = join(scratch, tree, "node_modules");
  if (existsSync(link)) continue;
  symlinkSync(modules, link, "dir");
  console.log(`linked ${link}`);
}
