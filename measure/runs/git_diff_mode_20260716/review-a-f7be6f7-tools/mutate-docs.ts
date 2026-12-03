// Review A (f7be6f7) docs mutation runner. One mutant at a time in a scratch copy of HEAD.
// Run: bun measure/runs/git_diff_mode_20260716/review-a-f7be6f7-tools/mutate-docs.ts
import { execFileSync, spawnSync } from "child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";

const REPO = "/home/daniebo/Desktop/repo-graph";
const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-a-f7be6f7";
const COPY = join(SCRATCH, "copy");
const TMP = join(SCRATCH, "t-mut");

const RM = "README.md";
const GR = "graphing-tools/README.md";
const SK = ".agents/skills/build-graph/SKILL.md";
type Mutant = { id: string; file: string; from: string; to: string; all?: boolean; note: string };
const mutants: Mutant[] = [
  { id: "D1", file: RM, note: "remove --strict from the README.md diff line", from: "[--scope <dir>] [--strict]\n```\n\nBy default", to: "[--scope <dir>]\n```\n\nBy default" },
  { id: "D2", file: GR, note: "exit code 4 row becomes 3", from: "| 4 | `diff` runtime", to: "| 3 | `diff` runtime" },
  { id: "D2b", file: GR, note: "swap the meanings of rows 1 and 2 (semantic)", from: "| 1 | `diff --strict` found a stale changed file. The report is still available. |\n| 2 | `diff` usage, git ref, project root, or parse-closure budget error. |", to: "| 1 | `diff` usage, git ref, project root, or parse-closure budget error. |\n| 2 | `diff --strict` found a stale changed file. The report is still available. |" },
  { id: "D3", file: RM, note: "delete the README.md baseline sentence", from: " and does not rebuild the graph at <git-ref>.", to: "." },
  { id: "D3b", file: SK, note: "delete the skill baseline sentence", from: "The command does not rebuild the graph at <git-ref>.\n", to: "" },
  { id: "D4", file: GR, note: "rename the blastRadius key in the docs", from: "blastRadius", to: "blast_radius", all: true },
  { id: "D4b", file: GR, note: "rename the warnings key in the key list", from: "`depth`, and `warnings`", to: "`depth`, and `warning`" },
  { id: "D5", file: SK, note: "add --verbose to the skill diff line only", from: "[--scope <dir>] [--strict]\nrepo-graph benchmark", to: "[--scope <dir>] [--strict] [--verbose]\nrepo-graph benchmark" },
  { id: "D6", file: GR, note: "delete the src2/ literal-prefix example", from: "This is a literal prefix, so `src` also matches `src2/`. ", to: "" },
  { id: "D7", file: GR, note: "rename the over-budget value", from: "`over-budget` means", to: "`overbudget` means" },
  { id: "D8", file: GR, note: "drop the diff exit table, keep one sentence", from: "| 0 | `diff` report completed.", to: "| 0 | report completed." },
];

const restoreCopy = () => {
  rmSync(COPY, { recursive: true, force: true });
  mkdirSync(COPY, { recursive: true });
  const tar = execFileSync("git", ["-C", REPO, "archive", "HEAD"], { maxBuffer: 1 << 30 });
  execFileSync("tar", ["-x", "-C", COPY], { input: tar });
  symlinkSync(join(REPO, "node_modules"), join(COPY, "node_modules"));
};

mkdirSync(TMP, { recursive: true });
const runTests = () => spawnSync("bun", ["test", "graphing-tools/diff-docs.test.ts"], {
  cwd: COPY, encoding: "utf8", env: { ...process.env, TMPDIR: TMP, CI: "true" }, maxBuffer: 1 << 28,
});
const summary = (r: ReturnType<typeof runTests>) => {
  const text = r.stdout + r.stderr;
  const pass = /(\d+) pass/.exec(text)?.[1];
  const fail = /(\d+) fail/.exec(text)?.[1];
  const failed = [...text.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]!.replace("diff verb docs contract > ", ""));
  return { pass, fail, failed };
};

restoreCopy();
const base = summary(runTests());
console.log(`baseline: pass ${base.pass} fail ${base.fail ?? 0}`);
for (const m of mutants) {
  restoreCopy();
  const path = join(COPY, m.file);
  const text = readFileSync(path, "utf8");
  const count = text.split(m.from).length - 1;
  if (count === 0 || (!m.all && count > 1)) {
    console.log(`${m.id} SKIP anchor count ${count}: ${m.note}`);
    continue;
  }
  writeFileSync(path, m.all ? text.split(m.from).join(m.to) : text.replace(m.from, m.to));
  const s = summary(runTests());
  const verdict = Number(s.fail ?? 0) > 0 ? "KILLED" : "SURVIVED";
  console.log(`${m.id} ${verdict} (pass ${s.pass}, fail ${s.fail ?? 0}) ${m.note}${s.failed.length ? ` :: ${s.failed.join(" | ")}` : ""}`);
}
restoreCopy();
const after = summary(runTests());
console.log(`restored copy: pass ${after.pass} fail ${after.fail ?? 0}`);
