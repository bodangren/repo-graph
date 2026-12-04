/**
 * Probe p9: the per-depth loop cost with an invalid --depth value.
 *
 * The fix runs the affected walk once per depth level. The CLI reads --depth
 * with Number() and does not validate it (cli.ts:36-39). This probe sends a
 * huge depth and an Infinity depth to the real CLI on a 7-file chain and
 * records whether the command returns within a short timeout.
 */
import { join } from "path";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { runChild } from "../review-b-0ed2987-tools/lib.ts";

const base = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "rg-rb-p9-"));
const root = join(base, "repo");
mkdirSync(root, { recursive: true });
writeFileSync(join(root, "ch0.ts"), "/** Chain base. */\nexport function ch0(): number { return 0; }\n");
for (let i = 1; i <= 6; i += 1) {
  writeFileSync(
    join(root, `ch${i}.ts`),
    `import { ch${i - 1} } from "./ch${i - 1}";\nexport function ch${i}(): number { return ch${i - 1}() + 1; }\n`,
  );
}
const dbPath = join(base, "graph.db");
const scanned = await runChild(["scan", root, dbPath], {}, 60_000);
if (scanned.exitCode !== 0) throw new Error(`scan failed: ${scanned.stderr}`);

const cases: Array<{ label: string; depth: string }> = [
  { label: "normal-3", depth: "3" },
  { label: "zero", depth: "0" },
  { label: "negative", depth: "-1" },
  { label: "letters", depth: "abc" },
  { label: "huge-1e9", depth: "1000000000" },
  { label: "infinity", depth: "Infinity" },
];

const rows: unknown[] = [];
for (const test of cases) {
  const seed = join(root, "ch0.ts");
  const run = await runChild(
    ["affected", dbPath, seed, "--depth", test.depth, "--json"],
    {},
    8_000,
  );
  rows.push({
    label: test.label,
    depth: test.depth,
    exit: run.exitCode,
    killed: run.killed,
    elapsedMs: Math.round(run.elapsedMs),
    stdoutFirst: run.stdout.slice(0, 120),
    stderrFirst: run.stderr.split("\n")[0],
  });
  console.error("[p9]", test.label, run.exitCode, run.killed, Math.round(run.elapsedMs));
}

console.log(JSON.stringify({ probe: "p9-depth", rows }, null, 2));
rmSync(base, { recursive: true, force: true });
