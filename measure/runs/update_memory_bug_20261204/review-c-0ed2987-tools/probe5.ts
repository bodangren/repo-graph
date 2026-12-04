/**
 * Review C probe 5: unchanged verbs keep their exit codes and stderr.
 *
 * Usage: TMPDIR=<own> bun probe5.ts <scratch-root>
 */
import { spawnSync } from "child_process";
import { join } from "path";

const scratch = process.argv[2];
if (!scratch) throw new Error("Usage: probe5.ts <scratch-root>");
const head = join(scratch, "head", "graphing-tools", "repo-graph.ts");
const old = join(scratch, "old", "graphing-tools", "repo-graph.ts");
const work = join(scratch, "work");
const db = join(work, "base.db");
const tmp = join(scratch, "tmp");

function run(cli: "head" | "old", argv: string[]): { exit: number | null; stdout: string; stderr: string } {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) base[key] = value;
  }
  const result = spawnSync("bun", [cli === "head" ? head : old, ...argv], {
    cwd: work,
    env: { ...base, TMPDIR: tmp, NO_COLOR: "1" },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { exit: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const rows: Array<[string, string[]]> = [
  ["deps known", ["deps", db, "hub"]],
  ["deps unknown", ["deps", db, "nosuch"]],
  ["inspect known", ["inspect", db, "hub"]],
  ["inspect unknown", ["inspect", db, "nosuch"]],
  ["path known", ["path", db, "./src/hub.ts", "./src/util.ts"]],
  ["path unknown", ["path", db, "nosuch", "./src/util.ts"]],
  ["query ok", ["query", db, "select 1"]],
  ["query broken", ["query", db, "select nope"]],
  ["files", ["files", db]],
  ["search", ["search", db, "hub"]],
  ["stats --json", ["stats", db, "--json"]],
  ["diff missing ref", ["diff", db, "nosuchref"]],
  ["verify usage", ["verify", db]],
  ["help update", ["help", "update"]],
  ["export-dot default", ["export-dot", db]],
  ["audit", ["audit", db]],
  ["explore", ["explore", db, "hub"]],
];

for (const [name, argv] of rows) {
  const headRow = run("head", argv);
  const oldRow = run("old", argv);
  const sameExit = headRow.exit === oldRow.exit;
  const sameStderr = headRow.stderr === oldRow.stderr;
  const sameStdout = headRow.stdout === oldRow.stdout;
  console.log(`${name.padEnd(18)} exit head=${headRow.exit} old=${oldRow.exit} ${sameExit ? "SAME" : "DIFF"} stderr ${sameStderr ? "same" : `DIFF head=${JSON.stringify(headRow.stderr.slice(0, 160))} old=${JSON.stringify(oldRow.stderr.slice(0, 160))}`} stdout ${sameStdout ? "same" : `DIFF bytes head=${headRow.stdout.length} old=${oldRow.stdout.length}`} stderrLen head=${headRow.stderr.length}`);
}
