/**
 * Review C probe 7: affected per-depth semantics after the fix.
 *  - chain fixture a <- b <- c <- d; compare prev and head output at depths
 *    1, 2, 3, human and --json, on the reach-table path and the SQL path.
 *  - print the visible depth sets so an off-by-one is observable.
 *
 * Usage: TMPDIR=<own> bun probe7.ts <scratch-root>
 */
import { spawnSync } from "child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { Database } from "bun:sqlite";

const scratch = process.argv[2];
if (!scratch) throw new Error("Usage: probe7.ts <scratch-root>");
const head = join(scratch, "head", "graphing-tools", "repo-graph.ts");
const prev = join(scratch, "prev", "graphing-tools", "repo-graph.ts");
const work = join(scratch, "work");
const tmp = join(scratch, "tmp");
mkdirSync(work, { recursive: true });

function run(cli: "head" | "prev", argv: string[]): { exit: number | null; stdout: string; stderr: string } {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) base[key] = value;
  }
  const result = spawnSync("bun", [cli === "head" ? head : prev, ...argv], {
    cwd: work,
    env: { ...base, TMPDIR: tmp, NO_COLOR: "1" },
    encoding: "utf8",
    timeout: 120_000,
  });
  return { exit: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const root = join(scratch, "project-chain");
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
  compilerOptions: { target: "es2020", module: "commonjs", strict: true, moduleResolution: "node" },
  include: ["src/**/*"],
}, null, 2));
writeFileSync(join(root, "src", "a.ts"), 'export const a: number = 1;\n');
writeFileSync(join(root, "src", "b.ts"), 'import { a } from "./a";\nexport const b: number = a + 1;\n');
writeFileSync(join(root, "src", "c.ts"), 'import { b } from "./b";\nexport const c: number = b + 1;\n');
writeFileSync(join(root, "src", "d.ts"), 'import { c } from "./c";\nexport const d: number = c + 1;\n');
writeFileSync(join(root, "src", "side.ts"), 'export const side: number = 9;\n');

const chainDb = join(work, "chain.db");
if (existsSync(chainDb)) rmSync(chainDb);
const scan = run("head", ["scan", root, chainDb]);
if (scan.exit !== 0) throw new Error(`chain scan failed: ${scan.stderr}`);

function affectedText(stdout: string): string[] {
  return stdout.split("\n").filter((line) => line.trimStart().startsWith("./")).map((line) => line.trim());
}
function affectedNames(stdout: string): string[] {
  return affectedText(stdout).map((line) => line.split("/").pop() ?? line).sort();
}

for (const depth of ["1", "2", "3"]) {
  const argv = ["affected", chainDb, join(root, "src", "a.ts"), "--depth", depth];
  const headRow = run("head", argv);
  const prevRow = run("prev", argv);
  console.log(`\n## affected a.ts depth ${depth}: exit head=${headRow.exit} prev=${prevRow.exit} sameStdout=${headRow.stdout === prevRow.stdout}`);
  console.log(`  head names: ${JSON.stringify(affectedNames(headRow.stdout))}`);
  const jsonRow = run("head", [...argv, "--json"]);
  const parsed = JSON.parse(jsonRow.stdout) as { groups?: Array<Record<string, unknown>> };
  console.log(`  json exit=${jsonRow.exit} bytes=${jsonRow.stdout.length} groups=${parsed.groups ? parsed.groups.length : "?"}`);
}

// SQL path: drop the reach table and compare again.
const noReach = join(work, "chain-noreach.db");
if (existsSync(noReach)) rmSync(noReach);
copyFileSync(chainDb, noReach);
const db = new Database(noReach);
try {
  db.exec("DROP TABLE reach;");
} finally {
  db.close();
}
for (const depth of ["1", "2", "3"]) {
  const argv = ["affected", noReach, join(root, "src", "a.ts"), "--depth", depth];
  const headRow = run("head", argv);
  const prevRow = run("prev", argv);
  console.log(`## SQL-path affected depth ${depth}: exit head=${headRow.exit} prev=${prevRow.exit} sameStdout=${headRow.stdout === prevRow.stdout} head names=${JSON.stringify(affectedNames(headRow.stdout))}`);
}

// Guard stop still at affected-depth.
const guardRow = run("head", ["affected", chainDb, join(root, "src", "a.ts"), "--depth", "3"]);
console.log(`\n## normal affected exit=${guardRow.exit} stderr=${JSON.stringify(guardRow.stderr)}`);
