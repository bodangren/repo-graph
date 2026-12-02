import { copyFileSync, existsSync, mkdirSync } from "fs";

// Usage: bun run-cases.ts <scratch> <repo> <files> <case...>
// Each case is a baseline name (baseline-<name>.json) or "none".
const [scratch, repo, files, ...cases] = process.argv.slice(2);
const results: Record<string, unknown> = {};
for (const name of cases) {
  const cwd = `${scratch}/case-${name}`;
  mkdirSync(`${cwd}/benchmark`, { recursive: true });
  if (name !== "none") copyFileSync(`${scratch}/baseline-${name}.json`, `${cwd}/benchmark/baseline.json`);
  const proc = Bun.spawnSync(
    ["bun", `${repo}/graphing-tools/repo-graph.ts`, "benchmark", "--files", files!, "--output", `${cwd}/report.json`],
    { cwd, env: { ...process.env, TMPDIR: "/home/daniebo/.cache/repo-graph-scratch" } },
  );
  const stdout = proc.stdout.toString();
  const stderr = proc.stderr.toString();
  console.log(`=== case ${name}: exit=${proc.exitCode}`);
  console.log(`stdout: ${JSON.stringify(stdout)}`);
  console.log(`stderr: ${JSON.stringify(stderr)}`);
  const reportExists = existsSync(`${cwd}/report.json`);
  console.log(`report written: ${reportExists}`);
  console.log(`baseline after: ${existsSync(`${cwd}/benchmark/baseline.json`) ? "present" : "absent"}`);
  results[name] = { exit: proc.exitCode, reportExists };
}
console.log(JSON.stringify(results));
