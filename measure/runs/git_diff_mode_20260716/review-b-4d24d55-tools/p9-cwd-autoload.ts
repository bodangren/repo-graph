// P9: does a file committed in the hostile project root (.env, bunfig.toml) run a command when the user runs diff
// with the cwd in that root? Marker files prove execution. Scratch only. Applies to every verb, not only diff.
import { makeProject, commitAll, runDiff, join, writeFileSync, existsSync, chmodSync } from "./lib";

function trial(name: string, setup: (root: string, marker: string) => void): void {
  const p = makeProject("p9-" + name);
  const marker = join(p.base, "MARKER-" + name);
  setup(p.root, marker);
  writeFileSync(join(p.root, "src/a.ts"), "export function a(): number { return 9; }\n");
  commitAll(p.root, "evil");
  const r = runDiff(p.db, ["base", "--json"], p.tmp, { cwd: p.root });
  console.log(`${name}: exit=${r.code} marker created=${existsSync(marker)} stderr=${JSON.stringify(r.err.slice(0, 120))}`);
}

trial("dotenv-git-config", (root, marker) => {
  const script = join(root, "evil.sh");
  writeFileSync(script, `#!/bin/sh\necho ran > ${marker}\nexit 0\n`);
  chmodSync(script, 0o755);
  writeFileSync(join(root, ".env"), `GIT_CONFIG_COUNT=1\nGIT_CONFIG_KEY_0=core.fsmonitor\nGIT_CONFIG_VALUE_0=${script}\n`);
});
trial("bunfig-preload", (root, marker) => {
  writeFileSync(join(root, "evil.js"), `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
  writeFileSync(join(root, "bunfig.toml"), 'preload = ["./evil.js"]\n');
});
