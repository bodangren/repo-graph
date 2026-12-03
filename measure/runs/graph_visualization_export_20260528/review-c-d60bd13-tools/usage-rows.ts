// Review C scratch: every usage-error row of test-strategy section 9 against the real process.
// Usage: bun usage-rows.ts <scratch-root>
import { join } from "node:path";
import { readdirSync } from "node:fs";

const S = process.argv[2]!;
const db = join(S, "repo.db");
const rows: Array<[string, string[]]> = [
  ["missing db: none", []],
  ["missing db: only --output x", ["--output", "x"]],
  ["extra positional", [db, "extra"]],
  ["unknown --bogus", [db, "--bogus"]],
  ["unknown -x", [db, "-x"]],
  ["unknown --json", [db, "--json"]],
  ["unknown --title x", [db, "--title", "x"]],
  ["missing value --output last", [db, "--output"]],
  ["missing value -o last", [db, "-o"]],
  ["missing value --package last", [db, "--package"]],
  ["missing value --node-type last", [db, "--node-type"]],
  ["missing value --edge-type last", [db, "--edge-type"]],
  ["missing value --from last", [db, "--from"]],
  ["missing value --depth last", [db, "--depth"]],
  ["--output --package a", [db, "--output", "--package", "a"]],
  ["--from --depth 2", [db, "--from", "--depth", "2"]],
  ["empty --output", [db, "--output", ""]],
  ["empty --package", [db, "--package", ""]],
  ["empty --node-type", [db, "--node-type", ""]],
  ["empty --edge-type", [db, "--edge-type", ""]],
  ["empty --from", [db, "--from", ""]],
  ["bad depth abc", [db, "--from", "alpha", "--depth", "abc"]],
  ["bad depth 0", [db, "--from", "alpha", "--depth", "0"]],
  ["bad depth -1", [db, "--from", "alpha", "--depth", "-1"]],
  ["bad depth 2.5", [db, "--from", "alpha", "--depth", "2.5"]],
  ["bad depth 1e1", [db, "--from", "alpha", "--depth", "1e1"]],
  ["bad depth empty", [db, "--from", "alpha", "--depth", ""]],
  ["depth without from", [db, "--depth", "2"]],
  ["repeat --output", [db, "--output", "a", "--output", "b"]],
  ["repeat -o/--output", [db, "-o", "a", "--output", "b"]],
  ["repeat --from", [db, "--from", "a", "--from", "b"]],
  ["repeat --depth", [db, "--from", "a", "--depth", "1", "--depth", "1"]],
  ["equals --output=x", [db, "--output=x"]],
  ["equals --from=a", [db, "--from=a"]],
  ["equals --depth=2", [db, "--depth=2"]],
  ["equals --package=a", [db, "--package=a"]],
];
let bad = 0;
const cwd = join(S, "cwd");
const before = readdirSync(cwd).join(",");
for (const [label, rest] of rows) {
  const r = Bun.spawnSync(["bun", "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts", "export-dot", ...rest], {
    cwd,
    env: { ...process.env, TMPDIR: join(S, "tmp") },
  });
  const out = r.stdout.toString();
  const err = r.stderr.toString().trim();
  const styleOk = /^Usage error: .+\. Usage: repo-graph export-dot /.test(err) && err.split("\n").length === 1;
  const ok = r.exitCode === 2 && out === "" && styleOk;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "BAD "} exit=${r.exitCode} stdout=${out.length}B  ${label}\n      ${err.replace(/ Usage: repo-graph export-dot .*$/, " [usage line]")}`);
}
console.log(`\nrows=${rows.length} bad=${bad}; cwd listing unchanged=${readdirSync(cwd).join(",") === before}`);
