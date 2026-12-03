// Doc mutants against diff-docs.test.ts on a scratch copy of HEAD. Run: bun mutate-docs.ts <tree>
// <tree> is a `git archive HEAD` copy under the scratch folder. The repo itself is never edited.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const tree = process.argv[2];
if (!tree || !tree.startsWith("/home/daniebo/.cache/repo-graph-scratch/")) throw new Error("bad tree");
const files = {
  readme: join(tree, "README.md"),
  gt: join(tree, "graphing-tools/README.md"),
  skill: join(tree, ".agents/skills/build-graph/SKILL.md"),
};
const pristine = Object.fromEntries(Object.entries(files).map(([k, p]) => [k, readFileSync(p, "utf8")])) as Record<keyof typeof files, string>;
const env = { ...process.env, TMPDIR: join(tree, "..", "tmp"), CI: "true" };

function runTest() {
  const r = spawnSync("bun", ["test", "graphing-tools/diff-docs.test.ts"], { cwd: tree, env, encoding: "utf8" });
  const text = (r.stdout ?? "") + (r.stderr ?? "");
  const pass = Number(/(\d+) pass/.exec(text)?.[1] ?? NaN);
  const fail = Number(/(\d+) fail/.exec(text)?.[1] ?? NaN);
  const names = [...text.matchAll(/\(fail\) (.+?)(?: \[|$)/gm)].map((m) => m[1]);
  return { pass, fail, names };
}
function restore() {
  for (const k of Object.keys(files) as Array<keyof typeof files>) writeFileSync(files[k], pristine[k]);
}
type Mut = { id: string; file: keyof typeof files; from: string; to: string; all?: boolean; expect: "killed" | "survives" };
const muts: Mut[] = [
  { id: "M1 drop --strict from README usage line", file: "readme", from: "[--scope <dir>] [--strict]\n```", to: "[--scope <dir>]\n```", expect: "killed" },
  { id: "M2 add a flag to the skill usage line", file: "skill", from: "repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict]", to: "repo-graph diff <db> <git-ref> [--committed] [--json] [--depth N] [--scope <dir>] [--strict] [--bogus]", expect: "killed" },
  { id: "M3 delete the code 4 row", file: "gt", from: "| 4 | `diff` runtime error or unreadable (corrupt) database. |\n", to: "", expect: "killed" },
  { id: "M4 baseline sentence reversed in README", file: "readme", from: "does not rebuild the graph at <git-ref>", to: "rebuilds the graph at <git-ref>", expect: "killed" },
  { id: "M5 baseline sentence reversed in skill", file: "skill", from: "does not rebuild the graph at <git-ref>", to: "rebuilds the graph at <git-ref>", expect: "killed" },
  { id: "M6 drop every renamedFrom", file: "gt", from: "renamedFrom", to: "renamed_from", all: true, expect: "killed" },
  { id: "M7 drop the src2/ literal-prefix note", file: "gt", from: "`src` also matches `src2/`", to: "`src` matches `src`", expect: "killed" },
  { id: "M8 over-budget files included -> excluded", file: "gt", from: "over-budget files included", to: "over-budget files excluded", expect: "survives" },
  { id: "M9 swap meaning of exit rows 1 and 2", file: "gt", from: "| 1 | `diff --strict` found a stale changed file. The report is still available. |", to: "| 1 | `diff` usage, git ref, missing database, project root, or parse-closure budget error. |", expect: "survives" },
  { id: "M10 delete 'missing database' from row 2", file: "gt", from: "`diff` usage, git ref, missing database, project root, or parse-closure budget error.", to: "`diff` usage, git ref, project root, or parse-closure budget error.", expect: "survives" },
  { id: "M11 delete 'A diff usage error exits 2.' from README", file: "readme", from: " A diff usage error exits 2.", to: "", expect: "survives" },
  { id: "M12 rename the warnings key in the key list", file: "gt", from: "`depth`, and `warnings`", to: "`depth`, and `notes`", expect: "survives" },
];

const base = runTest();
console.log(`baseline: ${base.pass} pass, ${base.fail} fail`);
let bad = 0;
for (const m of muts) {
  restore();
  const src = pristine[m.file];
  if (!src.includes(m.from)) {
    console.log(`SKIP ${m.id}: anchor not found`);
    bad++;
    continue;
  }
  writeFileSync(files[m.file], m.all ? src.split(m.from).join(m.to) : src.replace(m.from, m.to));
  const r = runTest();
  const outcome = r.fail > 0 ? "killed" : "survives";
  const ok = outcome === m.expect;
  if (!ok) bad++;
  console.log(`${ok ? "as-expected" : "UNEXPECTED"} ${m.id}: ${outcome} (${r.pass} pass, ${r.fail} fail)${r.names.length ? " by " + r.names.join(" | ") : ""}`);
}
restore();
const after = runTest();
console.log(`restored: ${after.pass} pass, ${after.fail} fail; pristine bytes equal: ${(Object.keys(files) as Array<keyof typeof files>).every((k) => readFileSync(files[k], "utf8") === pristine[k])}`);
process.exit(bad ? 1 : 0);
