// Review A (f7be6f7): R1 counts for one added line at each position inside toRelativePath.
// Reuses the clone and clone.db that probe-receipts.ts built.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-f7be6f7-tools/probe-r1-positions.ts <receipts-dir> <repo-root>
import { spawnSync } from "child_process";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const [S, R] = process.argv.slice(2) as [string, string];
const rg = (...a: string[]) => spawnSync("bun", [join(R, "graphing-tools/repo-graph.ts"), ...a], { cwd: S, encoding: "utf8", maxBuffer: 1 << 28 });
const paths = join(S, "clone/graphing-tools/paths.ts");
const original = readFileSync(paths, "utf8");
const lines = original.split("\n");
const start = lines.findIndex((l) => l.startsWith("export function toRelativePath"));
const lineTexts = ["  // review probe line", "  const probe = 1;", "  console.log(absolutePath);"];
for (let after = start; after <= start + 3; after++) {
  for (const text of lineTexts) {
    const copy = lines.slice();
    copy.splice(after + 1, 0, text);
    writeFileSync(paths, copy.join("\n"));
    const j = JSON.parse(rg("diff", join(S, "clone.db"), "HEAD", "--json").stdout);
    const f = j.files.find((x: any) => x.path === "graphing-tools/paths.ts");
    console.log(`after line ${after + 1} (${JSON.stringify(lines[after]!.trim().slice(0, 40))}) + ${JSON.stringify(text.trim())}: nodes ${JSON.stringify(f.nodes)} edges ${JSON.stringify(f.edges)}`);
  }
}
writeFileSync(paths, original);
