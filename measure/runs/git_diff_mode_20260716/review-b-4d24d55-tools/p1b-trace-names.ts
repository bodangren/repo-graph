// P1b: re-read the trace of p1 and list every open of an in-root symlink path, with the opening syscall flags.
import { readFileSync } from "fs";
import { join } from "path";
import { SCRATCH } from "./lib";

const trace = readFileSync(join(SCRATCH, "work/p1/trace.txt"), "utf8").split("\n");
const names = ["src/a.ts", "src/c.ts", "src/link.ts", "src/up.ts", "src/dirlink.ts", "src/dang.ts", "src/viaLink.ts", "src/d.ts", "outside"];
for (const n of names) {
  const hits = trace.filter((l) => l.includes("/proj/" + n) || (n === "outside" && l.includes("outside")));
  console.log(`=== ${n}: ${hits.length} lines`);
  for (const l of hits.slice(0, 14)) console.log("  ", l.replace(/\/home\/daniebo\/\.cache\/repo-graph-scratch\/review-b-4d24d55\/work\/p1\//g, "<p1>/").slice(0, 200));
}
// who are the processes?
const pids = new Map<string, string>();
for (const l of trace) {
  const m = l.match(/^(\d+)\s+(?:execve|openat)\(.*\)/);
  if (m && l.includes("git")) pids.set(m[1]!, (pids.get(m[1]!) ?? "") + "g");
}
console.log("pids with git-ish lines:", [...pids.keys()].slice(0, 10));
