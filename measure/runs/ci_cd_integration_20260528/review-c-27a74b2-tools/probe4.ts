import { readFileSync, writeFileSync } from "fs";
import { spawnSync } from "child_process";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-p1-27a74b2";
const md = readFileSync(`${S}/report-hostile.md`, "utf8");
const fixed = md.replace("<summary>Full diff</summary>\n", "<summary>Full diff</summary>\n\n");
writeFileSync(`${S}/report-hostile-blankline.md`, fixed);
const h = spawnSync("pandoc", ["-f", "gfm", "-t", "html", `${S}/report-hostile-blankline.md`], { encoding: "utf8" });
const lines = (h.stdout ?? "").split("\n");
const start = lines.findIndex((line) => line.includes("<details>"));
console.log(JSON.stringify(lines.slice(start, start + 12), null, 0));
console.log("pipeCell:", (h.stdout ?? "").includes("<code>a|b.ts</code>"));
console.log("backtickOpen:", (h.stdout ?? "").includes("<code>a\\</code>"));
