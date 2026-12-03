import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

// Negative controls for probe.ts. Each control breaks one behavior in a scratch copy (argv[2]),
// runs probe.ts against the copy in a fresh scratch folder (under argv[3]), prints the failing
// probe checks, and always restores the copy.
// Usage: bun controls.ts <copy> <scratchRoot> <probe.ts> [id,id,...]
const copy = process.argv[2]!;
const scratchRoot = process.argv[3]!;
const probe = process.argv[4]!;
const only = process.argv[5] ? new Set(process.argv[5].split(",")) : undefined;
const RG = `${copy}/graphing-tools/repo-graph.ts`;
const CLI = `${copy}/graphing-tools/cli.ts`;
const DOT = `${copy}/graphing-tools/export-dot.ts`;

interface Control {
  id: string;
  label: string;
  edits: Array<{ file: string; from: string; to: string; all?: boolean }>;
}

const controls: Control[] = [
  {
    id: "P-MR1",
    label: "refusal literals reverted to the old wording",
    edits: [
      { file: RG, from: "Refused --output ${outputPath}: it is a directory.", to: "Refused --output: target is a directory: ${outputPath}" },
      { file: RG, from: "Refused --output ${outputPath}: it is the database file.", to: "Refused --output: target is the database file: ${outputPath}", all: true },
    ],
  },
  {
    id: "P-M13",
    label: "stdout via process.stdout.write plus process.exit",
    edits: [{ file: RG, from: "      console.log(document);\n      return ExitCode.Success;", to: '      process.stdout.write(document + "\\n");\n      process.exit(0);\n      return ExitCode.Success;' }],
  },
  {
    id: "P-M14",
    label: "no realpath refusal",
    edits: [{ file: RG, from: "      if (realpathSync(outputPath) === dbRealPath) {\n        console.error(`Refused --output ${outputPath}: it is the database file.`);\n        return ExitCode.Ambiguous;\n      }\n", to: "" }],
  },
  {
    id: "P-X8",
    label: "no match exits 2",
    edits: [{ file: RG, from: "      console.error(`(no matches): ${selection.query}`);\n      return ExitCode.NotFound;", to: "      console.error(`(no matches): ${selection.query}`);\n      return ExitCode.Ambiguous;" }],
  },
  { id: "P-X10", label: "no mkdir of the output folder", edits: [{ file: RG, from: "    mkdirSync(outputDir, { recursive: true });\n", to: "" }] },
  { id: "P-X11", label: "depth 0 accepted by the parser", edits: [{ file: CLI, from: "!/^[1-9]\\d*$/.test(value)", to: "!/^\\d+$/.test(value)" }] },
  { id: "P-X16", label: "undirected edge operator", edits: [{ file: DOT, from: '" -> "', to: '" -- "' }] },
  { id: "P-M9b", label: "cluster path default sort (expected survivor for the probe too)", edits: [{ file: DOT, from: '.filter((path) => path !== "").sort(byteCompare)', to: '.filter((path) => path !== "").sort()' }] },
];

const files = [...new Set(controls.flatMap((c) => c.edits.map((e) => e.file)))];
const originals = new Map(files.map((f) => [f, readFileSync(f, "utf8")] as const));
let n = 0;
try {
  for (const control of controls) {
    if (only && !only.has(control.id)) continue;
    const texts = new Map(originals);
    let ok = true;
    for (const e of control.edits) {
      const text = texts.get(e.file)!;
      const count = text.split(e.from).length - 1;
      if (e.all ? count < 1 : count !== 1) {
        console.log(`${control.id}: EDIT NOT APPLIED (${e.file} matches=${count})`);
        ok = false;
        break;
      }
      texts.set(e.file, e.all ? text.split(e.from).join(e.to) : text.replace(e.from, () => e.to));
    }
    if (!ok) continue;
    for (const [f, t] of texts) writeFileSync(f, t);
    const dir = `${scratchRoot}/ctl-${++n}`;
    mkdirSync(dir, { recursive: true });
    const proc = Bun.spawnSync(["bun", probe, copy, dir], { cwd: dir, env: { ...process.env, CI: "true" }, stdout: "pipe", stderr: "pipe" });
    for (const [f, t] of originals) writeFileSync(f, t);
    const out = proc.stdout.toString();
    const fails = out.split("\n").filter((l) => l.startsWith("FAIL "));
    const summary = /CHECKS=(\d+) FAILED=(\d+)/.exec(out);
    console.log(`${control.id} ${control.label}: probe ${fails.length > 0 ? "DETECTS" : "MISSES"} (checks=${summary?.[1] ?? "?"} failed=${summary?.[2] ?? "?"}, exit=${proc.exitCode})`);
    for (const l of fails.slice(0, 6)) console.log(`   ${l.slice(0, 170)}`);
  }
} finally {
  for (const [f, t] of originals) writeFileSync(f, t);
  console.log(`RESTORED=${[...originals].every(([f, t]) => readFileSync(f, "utf8") === t)}`);
}
