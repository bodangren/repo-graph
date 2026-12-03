import { readFileSync, writeFileSync } from "node:fs";

// Mutation runner for the Phase 1 acceptance. It mutates export-filter.ts in a
// scratch copy only (argv[2]), runs export-filter.test.ts, and always restores.
const copy = process.argv[2];
const scratchTmp = process.argv[3];
const target = `${copy}/graphing-tools/export-filter.ts`;
const orig = readFileSync(target, "utf8");

interface Mutant {
  id: string;
  label: string;
  edits: Array<[string, string]>;
}

const mutants: Mutant[] = [
  {
    id: "M1",
    label: "placeholder found by type === 'unresolved'",
    edits: [["rows.filter((node) => isPlaceholder(node.tags))", 'rows.filter((node) => node.type === "unresolved")']],
  },
  {
    id: "M2",
    label: "node filters applied inside the closure walk",
    edits: [
      [
        "        if (!pool.has(candidate)) next.add(candidate);",
        "        if (!selectedNode(nodesById.get(candidate)!, placeholders, options.packages ?? [], realTypes, includePlaceholders)) continue;\n        if (!pool.has(candidate)) next.add(candidate);",
      ],
    ],
  },
  {
    id: "M3",
    label: "no triple dedupe",
    edits: [["const distinctEdges = [...new Map(edges.map((edge) => [edgeKey(edge), edge])).values()];", "const distinctEdges = edges;"]],
  },
  {
    id: "M4a",
    label: "NULL package_id matches",
    edits: [["(node.package_id === null || !packages.includes(node.package_id))", "(node.package_id !== null && !packages.includes(node.package_id))"]],
  },
  {
    id: "M4b",
    label: "first package only",
    edits: [["(node.package_id === null || !packages.includes(node.package_id))", "(node.package_id === null || node.package_id !== packages[0])"]],
  },
  {
    id: "M5",
    label: "root exception dropped",
    edits: [["  if (rootId !== undefined) prePrune.add(rootId);\n", ""]],
  },
  {
    id: "M6",
    label: "closure walks outgoing edges only",
    edits: [["        else if (frontier.has(edge.target)) candidate = edge.source;\n", ""]],
  },
  {
    id: "M7a",
    label: "depth clamp at 11",
    edits: [
      ["const depth = Math.min(requestedDepth, 10);", "const depth = Math.min(requestedDepth, 11);"],
      ["if (requestedDepth > 10) notes.push", "if (requestedDepth > 11) notes.push"],
    ],
  },
  {
    id: "M7b",
    label: "depth clamp warns twice",
    edits: [
      [
        "if (requestedDepth > 10) notes.push(`Note: depth ${requestedDepth} clamped to 10`);",
        "if (requestedDepth > 10) { notes.push(`Note: depth ${requestedDepth} clamped to 10`); notes.push(`Note: depth ${requestedDepth} clamped to 10`); }",
      ],
    ],
  },
  {
    id: "M8",
    label: "one query per node",
    edits: [
      [
        "rows.filter((node) => isPlaceholder(node.tags))",
        'rows.filter((node) => { db.prepare("SELECT 1").get(); return isPlaceholder(node.tags); })',
      ],
    ],
  },
  {
    id: "X1",
    label: "placeholders walked in closure (Review A N1 survivor)",
    edits: [["        if (placeholders.has(candidate) && !includePlaceholders) continue;\n", ""]],
  },
  {
    id: "X2",
    label: "dangling and filtered counts swapped",
    edits: [["if (!nodesById.has(other)) dangling++;\n      else filtered++;", "if (!nodesById.has(other)) filtered++;\n      else dangling++;"]],
  },
  {
    id: "X3",
    label: "edge-type prune removed",
    edits: [["  if (filterEdges) {\n    const connected", "  if (false as boolean) {\n    const connected"]],
  },
  {
    id: "X4",
    label: "default string sort for node ids",
    edits: [[".sort((a, b) => byteCompare(a.id, b.id));", ".sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));"]],
  },
  {
    id: "X5",
    label: "unresolved pseudo-type ignored",
    edits: [['const includePlaceholders = nodeTypes.includes("unresolved");', "const includePlaceholders = false;"]],
  },
  {
    id: "X6",
    label: "toRelativePath skipped for node file_path",
    edits: [['file_path: root === undefined || node.file_path === "" ? node.file_path : toRelativePath(node.file_path, root),', "file_path: node.file_path,"]],
  },
  {
    id: "X7",
    label: "empty-result note dropped",
    edits: [["  if (selectedNodes.length === 0) notes.push(EMPTY_NOTE);\n", ""]],
  },
  {
    id: "X8",
    label: "root pruned by the edge-type prune",
    edits: [["if (id !== rootId && !connected.has(id)) finalIds.delete(id);", "if (!connected.has(id)) finalIds.delete(id);"]],
  },
  {
    id: "X9",
    label: "edge sort ignores type",
    edits: [[" || byteCompare(a.type, b.type));", ");"]],
  },
  {
    id: "X10",
    label: "ambiguous candidates not relativized",
    edits: [['filePath: root === undefined || match.filePath === "" ? match.filePath : toRelativePath(match.filePath, root),', "filePath: match.filePath,"]],
  },
];

function runTests(): { pass: number; fail: number; failed: string[] } {
  const proc = Bun.spawnSync(["bun", "test", "graphing-tools/export-filter.test.ts"], {
    cwd: copy,
    env: { ...process.env, TMPDIR: scratchTmp, CI: "true" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const raw = proc.stdout.toString() + "\n" + proc.stderr.toString();
  const failed = [...raw.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]);
  const pass = Number(/^\s*(\d+) pass$/m.exec(raw)?.[1] ?? "-1");
  const fail = Number(/^\s*(\d+) fail$/m.exec(raw)?.[1] ?? "-1");
  return { pass, fail, failed: [...new Set(failed)] };
}

const only = process.argv[4] ? new Set(process.argv[4].split(",")) : undefined;
const baseline = runTests();
console.log(`BASELINE pass=${baseline.pass} fail=${baseline.fail}`);

try {
  for (const mutant of mutants) {
    if (only && !only.has(mutant.id)) continue;
    let text = orig;
    let applicable = true;
    for (const [from, to] of mutant.edits) {
      const count = text.split(from).length - 1;
      if (count !== 1) {
        console.log(`${mutant.id} ${mutant.label}: EDIT NOT APPLIED (matches=${count})`);
        applicable = false;
        break;
      }
      text = text.replace(from, () => to);
    }
    if (!applicable) continue;
    writeFileSync(target, text);
    const result = runTests();
    writeFileSync(target, orig);
    const status = result.fail > 0 ? "KILLED" : "SURVIVED";
    console.log(`${mutant.id} ${mutant.label}: ${status} pass=${result.pass} fail=${result.fail}`);
    const names = result.failed.map((name) => (name.split(" > ").pop() ?? name).split(" ")[0]);
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    const summary = [...counts.entries()].map(([id, n]) => (n > 1 ? `${id}x${n}` : id));
    console.log(`   failing (${result.failed.length}): ${summary.join(" ")}`);
  }
} finally {
  writeFileSync(target, orig);
  console.log(`RESTORED=${readFileSync(target, "utf8") === orig}`);
}
