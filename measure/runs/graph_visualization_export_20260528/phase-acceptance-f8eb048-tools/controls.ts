import { readFileSync, writeFileSync } from "node:fs";

// Negative controls for live.ts: mutate the scratch copy of the engine, run the
// live probe against it (ENGINE env), and always restore. argv[2] = copy root,
// argv[3] = scratch dir, argv[4] = scanned database, argv[5] = live.ts path.
const [, , copy, scratch, liveDb, liveScript] = process.argv;
const target = `${copy}/graphing-tools/export-filter.ts`;
const orig = readFileSync(target, "utf8");

const controls: Array<{ id: string; label: string; from: string; to: string }> = [
  { id: "C-M6", label: "outgoing-only closure", from: "        else if (frontier.has(edge.target)) candidate = edge.source;\n", to: "" },
  { id: "C-X1", label: "placeholders walked in closure", from: "        if (placeholders.has(candidate) && !includePlaceholders) continue;\n", to: "" },
  {
    id: "C-X4",
    label: "UTF-16 string order for node ids",
    from: ".sort((a, b) => byteCompare(a.id, b.id));",
    to: ".sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));",
  },
  { id: "C-X9", label: "edge sort ignores type", from: " || byteCompare(a.type, b.type));", to: ");" },
];

function run(): string {
  const proc = Bun.spawnSync(["bun", liveScript, scratch, liveDb], {
    env: { ...process.env, ENGINE: target },
    stdout: "pipe",
    stderr: "pipe",
  });
  return (proc.stdout.toString() + proc.stderr.toString()).split("\n").filter((l) => l.startsWith("checks=") || l.startsWith("FAIL")).slice(0, 4).join(" || ");
}

try {
  console.log(`CONTROL baseline copy: ${run()}`);
  for (const c of controls) {
    const count = orig.split(c.from).length - 1;
    if (count !== 1) {
      console.log(`${c.id}: EDIT NOT APPLIED (matches=${count})`);
      continue;
    }
    writeFileSync(target, orig.replace(c.from, () => c.to));
    const out = run();
    writeFileSync(target, orig);
    console.log(`${c.id} ${c.label}: ${out}`);
  }
} finally {
  writeFileSync(target, orig);
  console.log(`RESTORED=${readFileSync(target, "utf8") === orig}`);
}
