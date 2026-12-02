import { mkdirSync } from "fs";
import { join } from "path";
import { generateProject, BENCHMARK_SEED } from "../../../../benchmark/generator";
import { runSuite } from "../../../../benchmark/suite";
import { runCallers, runDeps, runPath, runStats } from "../../../../graphing-tools/commands";

// Usage: bun path-rows.ts <scratch-dir> <files>
const [scratch, filesArg] = process.argv.slice(2);
const files = Number(filesArg);
const projectDir = join(scratch!, `path-rows-${files}`);
mkdirSync(projectDir, { recursive: true });
generateProject(projectDir, { files, seed: BENCHMARK_SEED });

const calls: Array<{ from: string; to: string; exitCode: number; output: string }> = [];
const suite = await runSuite(projectDir, {
  dbPath: join(projectDir, "graph.db"),
  seed: BENCHMARK_SEED,
  queries: {
    deps: (db, name) => runDeps(db, name, false),
    callers: (db, name) => runCallers(db, name),
    stats: (db) => runStats(db),
    path: (db, from, to) => {
      const result = runPath(db, from, to);
      calls.push({ from, to, exitCode: result.exitCode, output: result.output.split("\n")[0] ?? "" });
      return result;
    },
  },
});
const found = calls.filter((c) => c.exitCode === 0).length;
console.log(`files=${files} path calls=${calls.length} found=${found} notFound=${calls.length - found}`);
console.log(`distinct pairs=${new Set(calls.map((c) => `${c.from}>${c.to}`)).size}`);
console.log(`first pairs: ${calls.slice(0, 5).map((c) => `${c.from}->${c.to}(${c.exitCode})`).join(" ")}`);
console.log(`sample output: ${calls[0]?.output}`);
console.log(`startupExcludedMs=${suite.startupExcludedMs} path=${JSON.stringify(suite.metrics.path)}`);
