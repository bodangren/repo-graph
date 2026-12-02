// Review A r3 mutation probe. It edits only the scratch copy under WT and restores each file.
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";

const WT = "/home/daniebo/.cache/repo-graph-scratch/review-a-6f1904a/wt";
const TMP = "/home/daniebo/.cache/repo-graph-scratch/review-a-6f1904a/tmp";
mkdirSync(TMP, { recursive: true });

type Mut = { id: string; file: string; from: string; to: string };
const PAIRS = "const pathPairs: [string, string][] = seededSample(reachable, Math.min(20, reachable.length), seed)\n      .map((index) => [`evaluate${index}`, `value${index}`]);";
const muts: Mut[] = [
  { id: "M0-none", file: "benchmark/suite.ts", from: "", to: "" },
  { id: "M1-B1-full-revert", file: "benchmark/suite.ts", from: PAIRS,
    to: "const pathNames = picked.slice(200, 220);\n    const pathPairs: [string, string][] = [];\n    for (let k = 0; k < 10; k++) pathPairs.push([pathNames[2 * k] ?? picked[0]!, pathNames[2 * k + 1] ?? picked[1]!]);\n    for (let k = 0; k < 10; k++) pathPairs.push([picked[0]!, picked[1]!]);" },
  { id: "M1b-one-fixed-pair", file: "benchmark/suite.ts", from: PAIRS,
    to: PAIRS + "\n    if (pathPairs.length > 0) pathPairs.fill(pathPairs[0]!);" },
  { id: "M7-reversed-pairs", file: "benchmark/suite.ts", from: "[`evaluate${index}`, `value${index}`]", to: "[`value${index}`, `evaluate${index}`]" },
  { id: "M2-suite-startup-0", file: "benchmark/suite.ts", from: "startupExcludedMs: options.startupExcludedMs ?? scanStarted,", to: "startupExcludedMs: 0," },
  { id: "M8-verb-startup-0", file: "benchmark/verb.ts", from: "startupExcludedMs: started });", to: "startupExcludedMs: 0 });" },
  { id: "M3-compare-accepts-negative", file: "benchmark/baseline.ts", from: 'typeof raw !== "number" || raw < 0 ? null : raw', to: 'typeof raw === "number" ? raw : null' },
  { id: "M4-drop-null-file-check", file: "benchmark/baseline.ts", from: "if (parsed === null) throw", to: "if (false) throw" },
  { id: "M5-drop-value-check", file: "benchmark/baseline.ts", from: "(!Number.isFinite(value) || value < 0)", to: "(false)" },
  { id: "M5a-drop-negative-check", file: "benchmark/baseline.ts", from: "(!Number.isFinite(value) || value < 0)", to: "(!Number.isFinite(value))" },
  { id: "M5b-drop-finite-check", file: "benchmark/baseline.ts", from: "(!Number.isFinite(value) || value < 0)", to: "(value < 0)" },
  { id: "M9-readBaseline-full-revert", file: "benchmark/baseline.ts", from: "  let parsed: unknown;\n  try {", to: "  return JSON.parse(readFileSync(path, \"utf8\")) as BaselineFile;\n  let parsed: unknown;\n  try {" },
  { id: "M10-drop-file-name-in-parse-error", file: "benchmark/baseline.ts", from: "    renamed.message = `Invalid baseline file ${path}: ${message}`;\n", to: "" },
];

const only = process.argv.slice(2);
const out: Record<string, unknown> = {};
for (const m of muts) {
  if (only.length > 0 && !only.includes(m.id)) continue;
  const p = join(WT, m.file);
  const orig = readFileSync(p, "utf8");
  if (m.from !== "") {
    if (!orig.includes(m.from)) { out[m.id] = "PATTERN NOT FOUND"; continue; }
    writeFileSync(p, orig.replace(m.from, m.to));
  }
  try {
    const r = Bun.spawnSync(["bun", "test", "benchmark/", "graphing-tools/benchmark-cli.test.ts"], {
      cwd: WT, env: { ...process.env, CI: "true", TMPDIR: TMP }, stdout: "pipe", stderr: "pipe",
    });
    const text = r.stdout.toString() + r.stderr.toString();
    const fails = [...new Set(text.split("\n").filter((l) => l.startsWith("(fail)")).map((l) => l.replace(/ \[[\d.]+m?s\]$/, "")))];
    const summary = text.split("\n").filter((l) => /^\s*\d+ (pass|skip|fail)$/.test(l) || l.startsWith("Ran ")).map((l) => l.trim());
    out[m.id] = { exit: r.exitCode, summary, fails };
  } finally {
    writeFileSync(p, orig);
  }
}
console.log(JSON.stringify(out, null, 2));
