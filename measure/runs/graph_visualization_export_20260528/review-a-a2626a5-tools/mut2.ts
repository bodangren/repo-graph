// Review A r2 mutation runner for the code that 0f94d85 changed. It edits only the scratch copy
// under ~/.cache and restores each file; a tar -d check against HEAD runs at the end.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-a2626a5";
const COPY = join(S, "copy");
const TMP = join(S, "tmp");
const CLIENT = "graphing-tools/export-html-client.ts";
const LAYOUT = "graphing-tools/export-layout.ts";

type Edit = { file: string; find: string; replace: string };
const mutants: Array<{ name: string; edits: Edit[] }> = [
  { name: "X1 scale factors swapped (width and height)", edits: [{ file: CLIENT, find: "    x: (x - rect.left) * canvasWidth / rect.width,\n    y: (y - rect.top) * canvasHeight / rect.height", replace: "    x: (x - rect.left) * canvasHeight / rect.height,\n    y: (y - rect.top) * canvasWidth / rect.width" }] },
  { name: "X2 no scale (CSS px as canvas px)", edits: [{ file: CLIENT, find: "    x: (x - rect.left) * canvasWidth / rect.width,\n    y: (y - rect.top) * canvasHeight / rect.height", replace: "    x: (x - rect.left),\n    y: (y - rect.top)" }] },
  { name: "X3 wrong rect origin (top and left swapped)", edits: [{ file: CLIENT, find: "    x: (x - rect.left) * canvasWidth / rect.width,\n    y: (y - rect.top) * canvasHeight / rect.height", replace: "    x: (x - rect.top) * canvasWidth / rect.width,\n    y: (y - rect.left) * canvasHeight / rect.height" }] },
  { name: "X4 rect origin ignored", edits: [{ file: CLIENT, find: "    x: (x - rect.left) * canvasWidth / rect.width,\n    y: (y - rect.top) * canvasHeight / rect.height", replace: "    x: x * canvasWidth / rect.width,\n    y: y * canvasHeight / rect.height" }] },
  { name: "X5 wheel uses offsetX/offsetY again", edits: [{ file: CLIENT, find: "    view = zoomAt(view, canvasPoint.x, canvasPoint.y, event.deltaY < 0 ? 1.15 : 0.87, 0.1, 8);", replace: "    view = zoomAt(view, event.offsetX, event.offsetY, event.deltaY < 0 ? 1.15 : 0.87, 0.1, 8);" }] },
  { name: "X6 pan uses raw client deltas", edits: [{ file: CLIENT, find: "      view.x = originX + point.x - start.x;\n      view.y = originY + point.y - start.y;", replace: "      view.x = originX + deltaX;\n      view.y = originY + deltaY;" }] },
  { name: "X7 colour from the node index", edits: [{ file: CLIENT, find: "      context.fillStyle = nodeColor(node.type); context.fill();", replace: "      context.fillStyle = nodeColor(String(j % 6)); context.fill();" }] },
  { name: "X8 legend swatch colour from the item index", edits: [{ file: CLIENT, find: "      swatch.style.backgroundColor = item.color;", replace: "      swatch.style.backgroundColor = nodeColor(String(itemIndex));" }] },
  { name: "X9 legend label via innerHTML", edits: [{ file: CLIENT, find: "      label.textContent = item.type + \" (\" + item.count + \") \";", replace: "      label.innerHTML = item.type + \" (\" + item.count + \") \";" }] },
  { name: "X10 spring force sign flipped", edits: [{ file: LAYOUT, find: "      const force = (distance - 12) * 0.8 / degreeScale;", replace: "      const force = (12 - distance) * 0.8 / degreeScale;" }] },
  { name: "X11 edge force removed", edits: [{ file: LAYOUT, find: "      const force = (distance - 12) * 0.8 / degreeScale;", replace: "      const force = 0 * degreeScale;" }] },
  { name: "X12 drag-end click suppression removed", edits: [{ file: CLIENT, find: "    if (dragMoved) { dragMoved = false; return; }\n", replace: "" }] },
  { name: "X13 fitView back to Math.min.apply", edits: [{ file: CLIENT, find: "  var minX = xs[0], maxX = xs[0], minY = ys[0], maxY = ys[0];\n  for (var i = 1; i < xs.length; i++) {\n    if (xs[i] < minX) minX = xs[i];\n    if (xs[i] > maxX) maxX = xs[i];\n    if (ys[i] < minY) minY = ys[i];\n    if (ys[i] > maxY) maxY = ys[i];\n  }", replace: "  var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);\n  var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);" }] },
  { name: "X14 neighbour sample cap removed (32 to 1e9)", edits: [{ file: LAYOUT, find: "            if (sampled >= 32) break;\n          }\n          if (sampled >= 32) break;", replace: "            if (sampled >= 1e9) break;\n          }\n          if (sampled >= 1e9) break;" }] },
  { name: "X15 spring force with cooling and old gain (stable form)", edits: [{ file: LAYOUT, find: "      const force = (distance - 12) * 0.8 / degreeScale;", replace: "      const force = (distance - 12) * 0.8 / degreeScale * Math.min(1, 0.5 / Math.max(1, degreeScale));" }] },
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
    line = `${mutant.name}: exit=${run.exitCode} ${pass} pass, ${fail} fail :: ${fails.length === 0 ? "SURVIVED" : fails.slice(0, 6).join(" | ") + (fails.length > 6 ? ` | (+${fails.length - 6})` : "")}`;
  }
  for (const [path, text] of originals) writeFileSync(path, text);
  console.log(line);
}
const check = Bun.spawnSync(["tar", "-d", "-f", join(S, "head.tar"), "-C", COPY, CLIENT, LAYOUT]);
console.log(`restored (tar -d against HEAD): ${check.exitCode === 0 ? "true" : check.stdout.toString()}`);
