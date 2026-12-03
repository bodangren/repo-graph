// Review C r2 scratch: in a scratch archive copy (S/mut), put the d60bd13 refusal strings back
// and link node_modules. Then the caller runs the CLI tests there to see if they pin the text.
// Usage: bun mutate.ts <scratch-root>
import { readFileSync, writeFileSync, symlinkSync, existsSync } from "node:fs";
import { join } from "node:path";

const S = process.argv[2]!;
const file = join(S, "mut/graphing-tools/repo-graph.ts");
let text = readFileSync(file, "utf8");
const pairs: Array<[string, string]> = [
  ["console.error(`Refused --output ${outputPath}: it is a directory.`);", "console.error(`Refused --output: target is a directory: ${outputPath}`);"],
  ["console.error(`Refused --output ${outputPath}: it is the database file.`);", "console.error(`Refused --output: target is the database file: ${outputPath}`);"],
];
for (const [from, to] of pairs) {
  if (!text.includes(from)) throw new Error("missing: " + from);
  text = text.replaceAll(from, to);
}
writeFileSync(file, text);
const link = join(S, "mut/node_modules");
if (!existsSync(link)) symlinkSync("/home/daniebo/Desktop/repo-graph/node_modules", link);
console.log("mutated: refusal strings reverted to the d60bd13 text in", file);
