// Code-correctness checks for the survivor classes of the Phase 2 mutation run.
// Usage: bun survivors.ts <repo> <db>   (db: a scan database in scratch)
import { spawnSync } from "child_process";
import { join } from "path";

const repo = process.argv[2]!;
const db = process.argv[3]!;
const { exportDot } = await import(join(repo, "graphing-tools/export-dot.ts"));
const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// M12e class: a surrogate pair straddles code point 199
const nm = "x".repeat(198) + "\u{1F600}" + "yy";
let doc: string = exportDot({ nodes: [{ id: "i1", type: "function", name: nm, file_path: "", package_id: null }], edges: [] });
const label = doc.match(/label="([^"]*)"/)![1]!;
console.log("M12e class: code points", [...label].length, "| ends with ellipsis", label.endsWith("…"), "| emoji kept", label.includes("\u{1F600}"), "| lone surrogate", lone.test(label));

// M9b class: cluster paths U+FF5E versus U+1F600 (UTF-8 byte order puts U+FF5E first)
const A = "./a～.ts";
const B = "./a\u{1F600}.ts";
doc = exportDot({
  nodes: [
    { id: "n1", type: "function", name: "n1", file_path: B, package_id: null },
    { id: "n2", type: "function", name: "n2", file_path: A, package_id: null },
  ],
  edges: [],
});
const clusters = [...doc.matchAll(/cluster_(\d+) \{\n\s+label="([^"]*)"/g)].map((m) => `${m[1]}:${m[2]}`);
console.log("M9b class: clusters", JSON.stringify(clusters), "| U+FF5E cluster first:", clusters[0]!.includes("～"));

// M9c class: edge sources U+FF5E versus U+1F600
doc = exportDot({
  nodes: [],
  edges: [
    { source: "a\u{1F600}", target: "t", type: "calls" },
    { source: "a～", target: "t", type: "calls" },
  ],
});
const edgeLines = doc.split("\n").filter((l) => l.includes(" -> "));
console.log("M9c class: first edge source is U+FF5E:", edgeLines[0]!.includes("～"));

// X13 class: loose nodes after the clusters
doc = exportDot({
  nodes: [
    { id: "z", type: "function", name: "z", file_path: "", package_id: null },
    { id: "a", type: "function", name: "a", file_path: "./a.ts", package_id: null },
  ],
  edges: [],
});
const lines = doc.split("\n");
console.log("X13 class: cluster closes before the loose node:", lines.findIndex((l) => l.trim() === "}") < lines.findIndex((l) => l.includes('"z"')));

// X12 / X23 class: a value that starts with a dash is a missing value, for every value option
const cli = join(repo, "graphing-tools/repo-graph.ts");
for (const args of [["--package", "-x"], ["--node-type", "-x"], ["--edge-type", "-x"], ["--from", "-x"], ["--output", "-x"], ["--package", "--from"], ["--from", "alpha", "--depth", "-x"]]) {
  const r = spawnSync("bun", [cli, "export-dot", db, ...args], { encoding: "buffer" });
  console.log(`dash value [${args.join(" ")}]: exit ${r.status}, stdout bytes ${r.stdout.length}, stderr starts with Usage: ${r.stderr.toString().startsWith("Usage")}`);
}

// X18b class: the help holds a description line for each option, not only the usage line
const help = spawnSync("bun", [cli, "help", "export-dot"], { encoding: "utf8" }).stdout.split("\n");
console.log("help line count:", help.filter((l) => l !== "").length);
for (const flag of ["--output <file>, -o <file>", "--package <id>", "--node-type <type>", "--edge-type <type>", "--from <node>", "--depth <n>"]) {
  const row = help.slice(1).find((l) => l.trim().startsWith(flag));
  console.log(`help row for ${flag}:`, row === undefined ? "MISSING" : JSON.stringify(row.trim().slice(0, 70)));
}
