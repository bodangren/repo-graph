// Review A r3 mutation runner for the Phase 3 r5 code (layout stability and client fixes).
// It edits only a scratch copy under ~/.cache and restores each file.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-e4738e1";
const COPY = join(S, "mutcopy");
const TMP = join(S, "tmp");
const CLIENT = "graphing-tools/export-html-client.ts";
const LAYOUT = "graphing-tools/export-layout.ts";

type Edit = { file: string; find: string; replace: string };
const mutants: Array<{ name: string; edits: Edit[] }> = [
  { name: "L1 velocity cap removed", edits: [{ file: LAYOUT, find: "      const scale = speed > velocityLimit ? velocityLimit / speed : 1;", replace: "      const scale = 1;" }] },
  { name: "L2 step cap removed", edits: [{ file: LAYOUT, find: "      const stepScale = distance > stepLimit ? stepLimit / distance : 1;", replace: "      const stepScale = 1;" }] },
  { name: "L3 cooling held constant", edits: [{ file: LAYOUT, find: "    const cooling = 0.18 * (1 - step / iterations);", replace: "    const cooling = 0.18;" }] },
  { name: "L4 degree scale uses min endpoint degree", edits: [{ file: LAYOUT, find: "      const degreeScale = Math.max(1, degree[source]!, degree[target]!);", replace: "      const degreeScale = Math.min(Math.max(1, degree[source]!), Math.max(1, degree[target]!));" }] },
  { name: "L5 close-pair repulsion floor removed", edits: [{ file: LAYOUT, find: "            if (distance < 20) {\n              const angle = distance > 0\n                ? Math.atan2(deltaY, deltaX)\n                : (i * 2.399963229728653) % (Math.PI * 2);\n              const push = (20 - distance) * 2;\n              fx[i] += Math.cos(angle) * push;\n              fy[i] += Math.sin(angle) * push;\n            }", replace: "" }] },
  { name: "L6 duplicate edge dedupe removed", edits: [{ file: LAYOUT, find: "    if (edgeKeys.has(key)) continue;\n", replace: "" }] },
  { name: "L7 self edge allowed", edits: [{ file: LAYOUT, find: "      || source === target\n", replace: "" }] },
  { name: "L8 iteration cap back to 24", edits: [{ file: LAYOUT, find: "  const iterations = Math.max(2, Math.min(160, Math.floor(1_600_000 / count)));", replace: "  const iterations = Math.max(2, Math.min(24, Math.floor(240000 / count)));" }] },
  { name: "L9 coordinate rounding removed", edits: [{ file: LAYOUT, find: "    x: Array.from(x, roundCoordinate),\n    y: Array.from(y, roundCoordinate),", replace: "    x: Array.from(x),\n    y: Array.from(y)," }] },
  { name: "L10 both velocity and step caps removed", edits: [
    { file: LAYOUT, find: "      const scale = speed > velocityLimit ? velocityLimit / speed : 1;", replace: "      const scale = 1;" },
    { file: LAYOUT, find: "      const stepScale = distance > stepLimit ? stepLimit / distance : 1;", replace: "      const stepScale = 1;" },
  ] },
  { name: "L11 old F2 force formula restored", edits: [{ file: LAYOUT, find: "      const degreeScale = Math.max(1, degree[source]!, degree[target]!);\n      const force = (distance - 12) * 8 / degreeScale;", replace: "      const degreeScale = Math.sqrt(Math.max(1, degree[source]!) * Math.max(1, degree[target]!));\n      const force = (distance - 12) * 0.8 / degreeScale;" }] },
  { name: "C1 hit radius back to 10/k", edits: [{ file: CLIENT, find: "    var cssPerBitmap = canvas.width && rect.width ? rect.width / canvas.width : 1;\n    var drawnRadiusCss = 8 * view.k * cssPerBitmap;\n    var hitRadiusWorld = Math.max(10, drawnRadiusCss + 2) / (view.k * cssPerBitmap);\n    selected = hitTestNode(xs, ys, point.x, point.y, hitRadiusWorld);", replace: "    selected = hitTestNode(xs, ys, point.x, point.y, 10 / view.k);" }] },
  { name: "C2 legend swatch colour from item index", edits: [{ file: CLIENT, find: "      swatch.style.backgroundColor = item.color;", replace: "      swatch.style.backgroundColor = nodeColor(String(itemIndex));" }] },
  { name: "C3 drag-end click suppression removed", edits: [{ file: CLIENT, find: "      if (nearDragEnd) return;\n", replace: "" }] },
  { name: "C4 drag reset at pointerdown removed", edits: [{ file: CLIENT, find: "  canvas.addEventListener(\"pointerdown\", function(event) {\n    dragEnd = null;", replace: "  canvas.addEventListener(\"pointerdown\", function(event) {" }] },
  { name: "C5 drag-end threshold never matches", edits: [{ file: CLIENT, find: "      var nearDragEnd = Math.hypot(event.clientX - dragEnd.x, event.clientY - dragEnd.y) <= 5;", replace: "      var nearDragEnd = Math.hypot(event.clientX - dragEnd.x, event.clientY - dragEnd.y) <= -1;" }] },
];

const only = process.argv[2];
const files = "graphing-tools/export-html.test.ts graphing-tools/export-html-cli.test.ts graphing-tools/export-cli.test.ts".split(" ");
for (const mutant of mutants) {
  if (only !== undefined && !mutant.name.startsWith(only)) continue;
  const originals = new Map<string, string>();
  let applied = true;
  for (const edit of mutant.edits) {
    const path = join(COPY, edit.file);
    const current = readFileSync(path, "utf8");
    if (!originals.has(path)) originals.set(path, current);
    if (!current.includes(edit.find)) { applied = false; break; }
    writeFileSync(path, current.replace(edit.find, edit.replace));
  }
  let line: string;
  if (!applied) {
    line = `${mutant.name}: NOT APPLIED (find text missing)`;
  } else {
    const run = Bun.spawnSync([process.execPath, "test", ...files], { cwd: COPY, env: { ...process.env, TMPDIR: TMP, CI: "true" }, stdout: "pipe", stderr: "pipe" });
    const text = run.stdout.toString() + run.stderr.toString();
    const fails = [...new Set(text.split("\n").filter((l) => l.startsWith("(fail)")).map((l) => l.replace(/^\(fail\) /, "").replace(/ \[[\d.]+m?s\]$/, "")))];
    const pass = text.match(/^\s*(\d+) pass\s*$/m)?.[1] ?? "?";
    const fail = text.match(/^\s*(\d+) fail\s*$/m)?.[1] ?? "?";
    line = `${mutant.name}: exit=${run.exitCode} ${pass} pass, ${fail} fail :: ${fails.length === 0 ? "SURVIVED" : fails.slice(0, 5).join(" | ") + (fails.length > 5 ? ` | (+${fails.length - 5})` : "")}`;
  }
  for (const [path, text] of originals) writeFileSync(path, text);
  console.log(line);
}
